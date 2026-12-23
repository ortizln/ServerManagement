'use strict';

const os = require('node:os');
const { getDb, generatePushToken } = require('./db');
const { nowIso } = require('./utils');

function seedSampleData(monitorEngine) {
  const db = getDb();
  const ts = nowIso();

  // Etiquetas de ejemplo
  const tagDefs = [
    ['Producción', '#5cdd8b'],
    ['HomeLab', '#1c92d2'],
    ['Base de Datos', '#f8a306'],
    ['Red / DNS', '#9b59b6'],
  ];
  const tagIds = {};
  for (const [name, color] of tagDefs) {
    db.prepare('INSERT OR IGNORE INTO tags (name, color, created_at) VALUES (?, ?, ?)').run(name, color, ts);
    const row = db.prepare('SELECT id FROM tags WHERE name = ?').get(name);
    tagIds[name] = row.id;
  }

  // Servidor local detectado automáticamente
  let localServer = db.prepare('SELECT id FROM servers WHERE is_local = 1 LIMIT 1').get();
  if (!localServer) {
    const info = db
      .prepare(
        `INSERT INTO servers
          (name, hostname, role, os, ssh_user, ssh_port, provider, location, specs, notes, is_local, tags, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        `Host Local (${os.hostname()})`,
        '127.0.0.1',
        'Panel de Control',
        `${os.platform()} ${os.release()}`,
        'admin',
        22,
        'Local',
        'Red interna',
        `${os.cpus().length} vCPU · ${Math.round(os.totalmem() / 1024 ** 3)} GB RAM`,
        'Servidor anfitrión donde corre KumaPanel.',
        1,
        JSON.stringify(['HomeLab']),
        ts,
        ts
      );
    localServer = { id: Number(info.lastInsertRowid) };
  }

  // Evitar duplicar si ya hay monitores
  const existingMonitors = db.prepare('SELECT COUNT(*) AS count FROM monitors').get();
  if (Number(existingMonitors.count) > 0) {
    return { created: false, message: 'Ya existen monitores en la base de datos.' };
  }

  // Grupo principal
  const groupInfo = db
    .prepare(
      `INSERT INTO monitors
        (name, type, interval_sec, active, server_id, description, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run('Infraestructura Principal', 'group', 60, 1, localServer.id, 'Servicios clave de ejemplo', ts, ts);
  const groupId = Number(groupInfo.lastInsertRowid);

  // Monitores reales (locales e independientes de Internet para que siempre haya actividad)
  const samples = [
    {
      name: 'KumaPanel API (Local)',
      type: 'http',
      url: `http://127.0.0.1:${process.env.PORT || 3001}/api/health`,
      expected_status: '200',
      interval_sec: 30,
      parent_id: groupId,
      server_id: localServer.id,
      tags: ['Producción', 'HomeLab'],
      description: 'Auto-comprobación de salud del propio panel.',
    },
    {
      name: 'DNS Cloudflare (1.1.1.1)',
      type: 'ping',
      hostname: '1.1.1.1',
      interval_sec: 60,
      parent_id: groupId,
      server_id: localServer.id,
      tags: ['Red / DNS'],
      description: 'Conectividad ICMP hacia Internet.',
    },
    {
      name: 'Resolución DNS google.com',
      type: 'dns',
      hostname: 'google.com',
      dns_record_type: 'A',
      interval_sec: 60,
      parent_id: groupId,
      server_id: localServer.id,
      tags: ['Red / DNS'],
      description: 'Verifica resolución de registros A.',
    },
    {
      name: 'Puerto TCP 443 (cloudflare.com)',
      type: 'tcp',
      hostname: 'cloudflare.com',
      port: 443,
      interval_sec: 60,
      parent_id: groupId,
      server_id: localServer.id,
      tags: ['Producción'],
      description: 'Comprobación de conectividad HTTPS TCP.',
    },
    {
      name: 'Respaldo Nocturno (Cron Push)',
      type: 'push',
      interval_sec: 300,
      push_token: generatePushToken(),
      server_id: localServer.id,
      tags: ['HomeLab', 'Base de Datos'],
      description: 'Envía un curl al finalizar tu script de respaldo diario.',
    },
  ];

  const defaultNotif = db.prepare("SELECT id FROM notifications WHERE is_default = 1 LIMIT 1").get();
  const statusPage = db.prepare('SELECT id FROM status_pages ORDER BY id ASC LIMIT 1').get();
  const createdMonitors = [];

  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i];
    const info = db
      .prepare(
        `INSERT INTO monitors
          (name, type, url, hostname, port, expected_status, dns_record_type, interval_sec, active, parent_id, server_id, push_token, description, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        s.name,
        s.type,
        s.url || '',
        s.hostname || '',
        s.port ?? null,
        s.expected_status || '200-299',
        s.dns_record_type || 'A',
        s.interval_sec || 60,
        s.parent_id ?? null,
        s.server_id ?? null,
        s.push_token ?? null,
        s.description || '',
        ts,
        ts
      );
    const monitorId = Number(info.lastInsertRowid);
    createdMonitors.push(monitorId);

    for (const tagName of s.tags || []) {
      if (tagIds[tagName]) {
        db.prepare('INSERT OR IGNORE INTO monitor_tags (monitor_id, tag_id) VALUES (?, ?)').run(monitorId, tagIds[tagName]);
      }
    }
    if (defaultNotif) {
      db.prepare('INSERT OR IGNORE INTO monitor_notifications (monitor_id, notification_id) VALUES (?, ?)').run(
        monitorId,
        defaultNotif.id
      );
    }
    if (statusPage) {
      db.prepare('INSERT INTO status_page_monitors (status_page_id, monitor_id, group_name, sort_order) VALUES (?, ?, ?, ?)').run(
        statusPage.id,
        monitorId,
        s.type === 'push' ? 'Automatizaciones' : 'Infraestructura Core',
        i
      );
    }
  }

  if (monitorEngine) {
    for (const id of [groupId, ...createdMonitors]) {
      const m = db.prepare('SELECT * FROM monitors WHERE id = ?').get(id);
      if (m) monitorEngine.scheduleMonitor(m, 300);
    }
  }

  return { created: true, count: createdMonitors.length + 1 };
}

module.exports = {
  seedSampleData,
};
