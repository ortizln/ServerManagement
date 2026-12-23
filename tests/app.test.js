'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kumapanel-test-'));
process.env.DB_PATH = path.join(tmpDir, 'test.db');
process.env.DATA_DIR = tmpDir;

const { createApp } = require('../server');
const { closeDb } = require('../src/db');
const { isStatusCodeAccepted, isSafeHostname, isSafeContainerName, slugify } = require('../src/utils');

test('utilidades de validación y parseo', () => {
  assert.equal(isStatusCodeAccepted(200, '200-299'), true);
  assert.equal(isStatusCodeAccepted(204, '200-299'), true);
  assert.equal(isStatusCodeAccepted(404, '200-299'), false);
  assert.equal(isStatusCodeAccepted(301, '200, 301-302'), true);
  assert.equal(isSafeHostname('192.168.1.10'), true);
  assert.equal(isSafeHostname('srv-01.mi-lab.local'), true);
  assert.equal(isSafeHostname('127.0.0.1; rm -rf /'), false);
  assert.equal(isSafeHostname('-n'), false);
  assert.equal(isSafeContainerName('nginx_proxy-1.0'), true);
  assert.equal(isSafeContainerName('nginx && echo hi'), false);
  assert.equal(slugify('Estado de Producción!'), 'estado-de-produccion');
});

test('flujo completo API: auth, monitores reales, push, mantenimiento, status page y respaldo', async () => {
  const app = createApp();
  const addr = await app.start(0, '127.0.0.1');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  let cookie = '';

  const req = async (method, urlPath, body) => {
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) {
      cookie = setCookie.split(';')[0];
    }
    const json = await res.json().catch(() => null);
    return { status: res.status, json, res };
  };

  try {
    // Health público
    const health = await req('GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);

    // Estado auth inicial
    const authInit = await req('GET', '/api/auth/status');
    assert.equal(authInit.status, 200);
    assert.equal(authInit.json.needsSetup, true);
    assert.equal(authInit.json.authenticated, false);

    // Ruta privada bloqueada
    const blocked = await req('GET', '/api/monitors');
    assert.equal(blocked.status, 401);

    // Setup inicial
    const setup = await req('POST', '/api/auth/setup', {
      username: 'admin',
      password: 'password123',
      loadSampleData: false,
    });
    assert.equal(setup.status, 201);
    assert.equal(setup.json.user.username, 'admin');
    assert.ok(cookie.startsWith('kuma_session='));

    // Crear servidor
    const srv = await req('POST', '/api/servers', {
      name: 'Nodo Test',
      hostname: '127.0.0.1',
      role: 'App Server',
      ssh_user: 'ubuntu',
      ssh_port: 2222,
    });
    assert.equal(srv.status, 201);
    const serverId = srv.json.server.id;

    // Crear tag
    const tag = await req('POST', '/api/tags', { name: 'Lab', color: '#1c92d2' });
    assert.equal(tag.status, 201);
    const tagId = tag.json.tag.id;

    // Crear monitor HTTP real contra /api/health
    const httpMon = await req('POST', '/api/monitors', {
      name: 'API Local',
      type: 'http',
      url: `${baseUrl}/api/health`,
      expected_status: '200',
      keyword: '"ok":true',
      interval_sec: 60,
      server_id: serverId,
      tagIds: [tagId],
    });
    assert.equal(httpMon.status, 201);
    const httpMonId = httpMon.json.monitor.id;

    // Ejecutar check manual real
    const checkRes = await req('POST', `/api/monitors/${httpMonId}/check`);
    assert.equal(checkRes.status, 200);
    assert.equal(checkRes.json.heartbeat.status, 1);
    assert.equal(checkRes.json.heartbeat.status_code, 200);

    // Crear monitor Push y enviar señal
    const pushMon = await req('POST', '/api/monitors', {
      name: 'Backup Cron',
      type: 'push',
      interval_sec: 120,
    });
    assert.equal(pushMon.status, 201);
    const token = pushMon.json.monitor.push_token;
    assert.ok(token);

    const pushHit = await fetch(`${baseUrl}/api/push/${token}?status=up&msg=Respaldo%20OK&ping=42`);
    assert.equal(pushHit.status, 200);
    const pushData = await pushHit.json();
    assert.equal(pushData.heartbeat.status, 1);
    assert.equal(pushData.heartbeat.ping_ms, 42);

    // Ventana de mantenimiento manual
    const maint = await req('POST', '/api/maintenances', {
      title: 'Actualización de prueba',
      strategy: 'manual',
      monitorIds: [httpMonId],
    });
    assert.equal(maint.status, 201);
    const maintId = maint.json.maintenance.id;
    const toggle = await req('POST', `/api/maintenances/${maintId}/toggle`);
    assert.equal(toggle.status, 200);
    assert.equal(toggle.json.maintenance.isCurrentlyActive, true);

    const checkMaint = await req('POST', `/api/monitors/${httpMonId}/check`);
    assert.equal(checkMaint.json.heartbeat.status, 3); // MAINTENANCE

    // Desactivar mantenimiento y verificar recuperación
    await req('POST', `/api/maintenances/${maintId}/toggle`);
    const checkBack = await req('POST', `/api/monitors/${httpMonId}/check`);
    assert.equal(checkBack.json.heartbeat.status, 1);

    // Configurar Status Page default con el monitor HTTP
    const pages = await req('GET', '/api/status-pages');
    const defaultPage = pages.json.statusPages.find((p) => p.slug === 'default');
    assert.ok(defaultPage);
    await req('PUT', `/api/status-pages/${defaultPage.id}`, {
      monitors: [{ monitor_id: httpMonId, group_name: 'Core' }],
      incident_active: true,
      incident_title: 'Pruebas en curso',
      incident_style: 'info',
    });

    const pub = await fetch(`${baseUrl}/api/status-pages/public/default`);
    assert.equal(pub.status, 200);
    const pubJson = await pub.json();
    assert.equal(pubJson.page.overallStatus, 'operational');
    assert.equal(pubJson.page.groups[0].monitors[0].name, 'API Local');
    assert.equal(pubJson.page.incident.title, 'Pruebas en curso');

    // Probar notificación local
    const notifs = await req('GET', '/api/notifications');
    const localNotif = notifs.json.notifications.find((n) => n.type === 'local');
    assert.ok(localNotif);
    const testNotif = await req('POST', `/api/notifications/${localNotif.id}/test`);
    assert.equal(testNotif.status, 200);
    assert.equal(testNotif.json.ok, true);

    // Métricas reales del sistema
    const sys = await req('GET', '/api/system/stats');
    assert.equal(sys.status, 200);
    assert.ok(sys.json.stats.memory.totalBytes > 0);
    assert.ok(sys.json.stats.cpu.cores >= 1);

    // Exportar respaldo
    const backup = await req('GET', '/api/backup/export');
    assert.equal(backup.status, 200);
    assert.ok(Array.isArray(backup.json.monitors));
    assert.equal(backup.json.monitors.length, 2);

    // Clonar y pausar
    const cloned = await req('POST', `/api/monitors/${httpMonId}/clone`);
    assert.equal(cloned.status, 201);
    assert.equal(cloned.json.monitor.active, false);

    // Servir HTML principal y status page
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    assert.ok((await htmlRes.text()).includes('KumaPanel'));

    const statusHtmlRes = await fetch(`${baseUrl}/status/default`);
    assert.equal(statusHtmlRes.status, 200);
    assert.ok((await statusHtmlRes.text()).includes('status-root'));

    // Logout y login incorrecto/correcto
    await req('POST', '/api/auth/logout');
    cookie = '';
    const badLogin = await req('POST', '/api/auth/login', { username: 'admin', password: 'wrong' });
    assert.equal(badLogin.status, 401);

    const goodLogin = await req('POST', '/api/auth/login', { username: 'admin', password: 'password123' });
    assert.equal(goodLogin.status, 200);
    assert.ok(cookie.startsWith('kuma_session='));
  } finally {
    await app.stop();
    closeDb();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore on Windows locked cleanup
    }
  }
});
