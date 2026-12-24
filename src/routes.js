'use strict';

const { getDb, getAllSettings, setSetting, generatePushToken, generateAgentToken, pruneOldHeartbeats } = require('./db');
const {
  hasAnyUser,
  isAuthEnabled,
  createUser,
  createSession,
  destroySession,
  getSessionUser,
  verifyPassword,
  buildSessionCookie,
  buildClearCookie,
  updateUserPassword,
  getTwoFactorStatus,
  beginTwoFactorSetup,
  confirmTwoFactorSetup,
  cancelTwoFactorSetup,
  verifySecondFactor,
  disableTwoFactor,
  regenerateRecoveryCodes,
  createLoginChallenge,
  verifyLoginChallenge,
} = require('./auth');
const { MONITOR_TYPES, NOTIFICATION_TYPES } = require('./config');
const { isMonitorInMaintenance } = require('./monitorEngine');
const { sendTestNotification } = require('./notifications');
const { collectSystemStats } = require('./systemStats');
const {
  listDockerContainers,
  listServerDockerContainers,
  runServerDockerAction,
  fetchServerDockerLogs,
} = require('./dockerDiscovery');
const {
  ENGINES,
  DEFAULT_REMOTE_DIR,
  DEFAULT_PORTS,
  getBackupSecret,
  encryptSecret,
  listRemoteDatabases,
} = require('./backupEngine');
const {
  FREQUENCIES,
  computeNextRunAt,
  processBackupQueue,
  getAllBackupSchedules,
} = require('./backupScheduler');
const {
  ACTIONS: SERVICE_ACTIONS,
  resolveServiceTarget,
  runServiceAction,
  fetchServiceLogs,
} = require('./serviceControl');
const { buildMonitorStatusBadge, buildMonitorUptimeBadge } = require('./badges');
const { seedSampleData } = require('./seed');
const {
  sendJson,
  sendError,
  readJsonBody,
  slugify,
  sanitizeJsonString,
  parseJsonSafe,
  nowIso,
  toInt,
  isValidHttpUrl,
} = require('./utils');

function matchRoute(pathname, pattern) {
  const pathParts = pathname.split('/').filter(Boolean);
  const patParts = pattern.split('/').filter(Boolean);
  if (pathParts.length !== patParts.length) return null;
  const params = {};
  for (let i = 0; i < patParts.length; i += 1) {
    if (patParts[i].startsWith(':')) {
      params[patParts[i].slice(1)] = decodeURIComponent(pathParts[i]);
    } else if (patParts[i] !== pathParts[i]) {
      return null;
    }
  }
  return params;
}

function enrichMonitor(row, monitorEngine, { includeRecentBeats = 30 } = {}) {
  const db = getDb();
  const tags = db
    .prepare(
      `SELECT t.id, t.name, t.color
       FROM tags t
       JOIN monitor_tags mt ON mt.tag_id = t.id
       WHERE mt.monitor_id = ?
       ORDER BY t.name ASC`
    )
    .all(row.id);

  const notificationIds = db
    .prepare('SELECT notification_id FROM monitor_notifications WHERE monitor_id = ?')
    .all(row.id)
    .map((r) => r.notification_id);

  const recentBeats = db
    .prepare(
      `SELECT id, status, ping_ms, msg, status_code, time, important
       FROM heartbeats
       WHERE monitor_id = ?
       ORDER BY time DESC, id DESC
       LIMIT ?`
    )
    .all(row.id, includeRecentBeats)
    .reverse();

  const stats = monitorEngine.getMonitorStats(row.id);
  const maint = isMonitorInMaintenance(row.id);

  return {
    ...row,
    active: Boolean(row.active),
    ignore_tls: Boolean(row.ignore_tls),
    check_tls: Boolean(row.check_tls),
    headers: parseJsonSafe(row.headers, {}),
    tags,
    notificationIds,
    recentBeats,
    stats,
    inMaintenance: maint.active,
    maintenanceTitle: maint.active ? maint.maintenance.title : null,
  };
}

function getAllEnrichedMonitors(monitorEngine) {
  const db = getDb();
  const rows = db.prepare("SELECT * FROM monitors ORDER BY type = 'group' DESC, name ASC, id ASC").all();
  return rows.map((r) => enrichMonitor(r, monitorEngine, { includeRecentBeats: 30 }));
}

function getAllServers(monitorEngine) {
  const db = getDb();
  const servers = db.prepare('SELECT * FROM servers ORDER BY is_local DESC, name ASC, id ASC').all();
  return servers.map((s) => {
    const monitors = db.prepare('SELECT id, name, type, active FROM monitors WHERE server_id = ?').all(s.id);
    let up = 0;
    let down = 0;
    let pending = 0;
    let maintenance = 0;
    for (const m of monitors) {
      if (!m.active) continue;
      const st = monitorEngine.getMonitorStats(m.id).currentStatus;
      if (st === 1) up += 1;
      else if (st === 0) down += 1;
      else if (st === 3) maintenance += 1;
      else pending += 1;
    }
    const recentPoints = db
      .prepare(
        `SELECT cpu_percent, mem_percent, disk_percent, load_1m, uptime_sec, containers_running, time
         FROM server_metrics
         WHERE server_id = ?
         ORDER BY time DESC, id DESC
         LIMIT 24`
      )
      .all(s.id)
      .reverse();
    const lastAt = s.last_metrics_at ? Date.parse(s.last_metrics_at) : 0;
    const agentOnline = lastAt > 0 && Date.now() - lastAt < 3 * 60 * 1000;
    const { ssh_password_enc, ...publicServer } = s;
    return {
      ...publicServer,
      has_ssh_password: Boolean(ssh_password_enc),
      is_local: Boolean(s.is_local),
      tags: parseJsonSafe(s.tags, []),
      lastMetrics: parseJsonSafe(s.last_metrics, null),
      agentOnline,
      recentMetrics: recentPoints,
      monitorSummary: { total: monitors.length, up, down, pending, maintenance },
    };
  });
}

function getAllMaintenances() {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM maintenances ORDER BY id DESC').all();
  return rows.map((m) => {
    const monitorIds = db
      .prepare('SELECT monitor_id FROM maintenance_monitors WHERE maintenance_id = ?')
      .all(m.id)
      .map((r) => r.monitor_id);
    const now = Date.now();
    let isCurrentlyActive = false;
    if (m.active) {
      if (m.strategy === 'manual' && m.manual_enabled) isCurrentlyActive = true;
      if (m.strategy === 'scheduled' && m.start_time && m.end_time) {
        const s = Date.parse(m.start_time);
        const e = Date.parse(m.end_time);
        isCurrentlyActive = Number.isFinite(s) && Number.isFinite(e) && now >= s && now <= e;
      }
    }
    return {
      ...m,
      active: Boolean(m.active),
      manual_enabled: Boolean(m.manual_enabled),
      isCurrentlyActive,
      monitorIds,
    };
  });
}

function normalizeHost(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/:\d+$/, '')
    .replace(/\.$/, '');
}

function getPageDomains(pageId) {
  const db = getDb();
  return db
    .prepare('SELECT domain FROM status_page_domains WHERE status_page_id = ? ORDER BY domain ASC')
    .all(pageId)
    .map((row) => row.domain);
}

function syncPageDomains(pageId, domains) {
  if (!Array.isArray(domains)) return;
  const db = getDb();
  const normalized = [];
  const seen = new Set();
  for (const raw of domains) {
    const domain = normalizeHost(raw);
    if (!domain || seen.has(domain)) continue;
    seen.add(domain);
    normalized.push(domain);
  }
  // Un dominio solo puede pertenecer a una página: se reasigna si hace falta.
  const deleteByDomain = db.prepare('DELETE FROM status_page_domains WHERE domain = ?');
  for (const domain of normalized) deleteByDomain.run(domain);
  db.prepare('DELETE FROM status_page_domains WHERE status_page_id = ?').run(pageId);
  const insert = db.prepare('INSERT INTO status_page_domains (status_page_id, domain) VALUES (?, ?)');
  for (const domain of normalized) insert.run(pageId, domain);
}

function getStatusPageSlugByHost(host) {
  const normalized = normalizeHost(host);
  if (!normalized) return null;
  const db = getDb();
  const row = db
    .prepare(
      `SELECT sp.slug
       FROM status_page_domains d
       JOIN status_pages sp ON sp.id = d.status_page_id
       WHERE d.domain = ? AND sp.published = 1
       LIMIT 1`
    )
    .get(normalized);
  return row?.slug || null;
}

function getAllStatusPages() {
  const db = getDb();
  const pages = db.prepare('SELECT * FROM status_pages ORDER BY id ASC').all();
  return pages.map((p) => {
    const monitors = db
      .prepare(
        `SELECT spm.monitor_id, spm.group_name, spm.sort_order, m.name, m.type
         FROM status_page_monitors spm
         JOIN monitors m ON m.id = spm.monitor_id
         WHERE spm.status_page_id = ?
         ORDER BY spm.group_name ASC, spm.sort_order ASC, m.name ASC`
      )
      .all(p.id);
    return {
      ...p,
      published: Boolean(p.published),
      show_powered_by: Boolean(p.show_powered_by),
      incident_active: Boolean(p.incident_active),
      monitors,
      domains: getPageDomains(p.id),
    };
  });
}

function getPublicStatusPage(slug, monitorEngine) {
  const db = getDb();
  const page = db.prepare('SELECT * FROM status_pages WHERE slug = ? AND published = 1').get(slug);
  if (!page) return null;

  const links = db
    .prepare(
      `SELECT spm.monitor_id, spm.group_name, spm.sort_order, m.id, m.name, m.type, m.active, m.description
       FROM status_page_monitors spm
       JOIN monitors m ON m.id = spm.monitor_id
       WHERE spm.status_page_id = ?
       ORDER BY spm.group_name ASC, spm.sort_order ASC, m.name ASC`
    )
    .all(page.id);

  const groupsMap = new Map();
  let totalDown = 0;
  let totalMaint = 0;
  let totalUp = 0;

  for (const item of links) {
    const stats = monitorEngine.getMonitorStats(item.id);
    const beats = db
      .prepare(
        `SELECT status, ping_ms, msg, time
         FROM heartbeats
         WHERE monitor_id = ?
         ORDER BY time DESC, id DESC
         LIMIT 36`
      )
      .all(item.id)
      .reverse();
    const maint = isMonitorInMaintenance(item.id);
    const status = maint.active ? 3 : stats.currentStatus;
    if (status === 0) totalDown += 1;
    else if (status === 3) totalMaint += 1;
    else if (status === 1) totalUp += 1;

    if (!groupsMap.has(item.group_name || 'Servicios')) {
      groupsMap.set(item.group_name || 'Servicios', []);
    }
    groupsMap.get(item.group_name || 'Servicios').push({
      id: item.id,
      name: item.name,
      type: item.type,
      active: Boolean(item.active),
      description: item.description || '',
      status,
      uptime24h: stats.uptime24h,
      uptime30d: stats.uptime30d,
      avgPing24h: stats.avgPing24h,
      beats,
    });
  }

  let overallStatus = 'operational';
  if (totalDown > 0 && totalUp === 0 && links.length > 0) overallStatus = 'major_outage';
  else if (totalDown > 0) overallStatus = 'partial_outage';
  else if (totalMaint > 0 && totalUp === 0) overallStatus = 'maintenance';

  return {
    slug: page.slug,
    title: page.title,
    description: page.description,
    theme: page.theme,
    show_powered_by: Boolean(page.show_powered_by),
    footer_text: page.footer_text,
    incident: page.incident_active
      ? {
          title: page.incident_title,
          content: page.incident_content,
          style: page.incident_style,
        }
      : null,
    overallStatus,
    updatedAt: nowIso(),
    groups: Array.from(groupsMap.entries()).map(([name, monitors]) => ({ name, monitors })),
  };
}

function getAllNotifications() {
  const db = getDb();
  return db
    .prepare('SELECT * FROM notifications ORDER BY is_default DESC, name ASC, id ASC')
    .all()
    .map((n) => ({
      ...n,
      config: parseJsonSafe(n.config, {}),
      is_default: Boolean(n.is_default),
      active: Boolean(n.active),
    }));
}

function syncMonitorRelations(monitorId, { tagIds, notificationIds }) {
  const db = getDb();
  if (Array.isArray(tagIds)) {
    db.prepare('DELETE FROM monitor_tags WHERE monitor_id = ?').run(monitorId);
    const ins = db.prepare('INSERT OR IGNORE INTO monitor_tags (monitor_id, tag_id) VALUES (?, ?)');
    for (const rawId of tagIds) {
      const tid = Number.parseInt(rawId, 10);
      if (Number.isFinite(tid)) ins.run(monitorId, tid);
    }
  }
  if (Array.isArray(notificationIds)) {
    db.prepare('DELETE FROM monitor_notifications WHERE monitor_id = ?').run(monitorId);
    const ins = db.prepare('INSERT OR IGNORE INTO monitor_notifications (monitor_id, notification_id) VALUES (?, ?)');
    for (const rawId of notificationIds) {
      const nid = Number.parseInt(rawId, 10);
      if (Number.isFinite(nid)) ins.run(monitorId, nid);
    }
  }
}

function getGlobalIncidents(limit = 80) {
  const db = getDb();
  return db
    .prepare(
      `SELECT h.id, h.monitor_id, m.name AS monitor_name, m.type AS monitor_type,
              h.status, h.ping_ms, h.msg, h.status_code, h.time
       FROM heartbeats h
       JOIN monitors m ON m.id = h.monitor_id
       WHERE h.important = 1
       ORDER BY h.time DESC, h.id DESC
       LIMIT ?`
    )
    .all(limit);
}

function validateMonitorPayload(body, isUpdate = false) {
  const errors = [];
  const name = String(body.name || '').trim();
  const type = String(body.type || 'http').toLowerCase();

  if (!isUpdate || body.name !== undefined) {
    if (!name) errors.push('El nombre del monitor es obligatorio.');
  }
  if (!isUpdate || body.type !== undefined) {
    if (!MONITOR_TYPES.has(type)) errors.push(`Tipo de monitor no válido: ${type}`);
  }

  if (type === 'http' || type === 'json-query') {
    const url = String(body.url || '').trim();
    if (!isValidHttpUrl(url)) errors.push('Introduce una URL válida que empiece con http:// o https://');
  } else if (type === 'websocket') {
    const url = String(body.url || '')
      .trim()
      .replace(/^https:/i, 'wss:')
      .replace(/^http:/i, 'ws:');
    if (!/^wss?:\/\/[^\s]+$/i.test(url)) {
      errors.push('Introduce una URL WebSocket válida (ws:// o wss://)');
    }
  } else if (type === 'steam') {
    if (!String(body.hostname || '').trim()) {
      errors.push('El hostname o IP del servidor Steam es obligatorio.');
    }
  } else if (type === 'tcp') {
    if (!String(body.hostname || '').trim()) errors.push('El hostname o IP es obligatorio para TCP.');
    const port = Number.parseInt(body.port, 10);
    if (!Number.isFinite(port) || port < 1 || port > 65535) errors.push('El puerto TCP debe estar entre 1 y 65535.');
  } else if (type === 'ping' || type === 'dns') {
    if (!String(body.hostname || '').trim()) errors.push('El hostname o IP es obligatorio.');
  } else if (type === 'docker') {
    if (!String(body.docker_container || body.hostname || '').trim()) {
      errors.push('El nombre del contenedor Docker es obligatorio.');
    }
  }

  return { valid: errors.length === 0, errors };
}

function buildBootstrapData(monitorEngine, currentUserId = null) {
  const db = getDb();
  return {
    settings: getAllSettings(),
    twoFactor: currentUserId ? getTwoFactorStatus(currentUserId) : { enabled: false, pending: false, recoveryCodesLeft: 0 },
    monitors: getAllEnrichedMonitors(monitorEngine),
    tags: db.prepare('SELECT * FROM tags ORDER BY name ASC').all(),
    notifications: getAllNotifications(),
    notificationLogs: db.prepare('SELECT * FROM notification_logs ORDER BY id DESC LIMIT 100').all(),
    servers: getAllServers(monitorEngine),
    maintenances: getAllMaintenances(),
    statusPages: getAllStatusPages(),
    incidents: getGlobalIncidents(60),
    systemStats: collectSystemStats(),
    serverTime: nowIso(),
  };
}

function createApiHandler({ monitorEngine, backupScheduler, emitEvent }) {
  return async function handleApi(req, res, urlObj) {
    const pathname = urlObj.pathname;
    const method = req.method.toUpperCase();

    try {
      // --- RUTAS PÚBLICAS ---
      if (method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, { ok: true, status: 'up', time: nowIso(), uptimeSec: Math.round(process.uptime()) });
        return true;
      }

      if (method === 'GET' && pathname === '/api/auth/status') {
        const needsSetup = !hasAnyUser();
        const authEnabled = isAuthEnabled();
        const sessionUser = getSessionUser(req);
        sendJson(res, 200, {
          ok: true,
          needsSetup,
          authEnabled,
          authenticated: Boolean(sessionUser) || (!needsSetup && !authEnabled),
          user: sessionUser ? { id: sessionUser.id, username: sessionUser.username } : null,
          twoFactorEnabled: sessionUser ? getTwoFactorStatus(sessionUser.id).enabled : false,
          appName: getAllSettings().app_name || 'KumaPanel',
        });
        return true;
      }

      if (method === 'POST' && pathname === '/api/auth/setup') {
        if (hasAnyUser()) {
          sendError(res, 409, 'La cuenta administradora ya fue configurada.');
          return true;
        }
        const body = await readJsonBody(req);
        const user = createUser(body.username, body.password);
        const session = createSession(user.id);
        if (body.loadSampleData) {
          seedSampleData(monitorEngine);
        }
        sendJson(
          res,
          201,
          { ok: true, user },
          { 'Set-Cookie': buildSessionCookie(session.rawToken, session.expiresAt) }
        );
        return true;
      }

      if (method === 'POST' && pathname === '/api/auth/login') {
        const body = await readJsonBody(req);
        const username = String(body.username || '').trim();
        const password = String(body.password || '');
        const db = getDb();
        const user = db
          .prepare('SELECT id, username, password_hash, totp_enabled, totp_secret FROM users WHERE username = ?')
          .get(username);
        if (!user || !verifyPassword(password, user.password_hash)) {
          sendError(res, 401, 'Usuario o contraseña incorrectos.');
          return true;
        }
        if (user.totp_enabled && user.totp_secret) {
          const code = body.totpCode === undefined || body.totpCode === null ? '' : String(body.totpCode).trim();
          if (!code) {
            const challenge = createLoginChallenge(user.id);
            sendJson(res, 200, {
              ok: true,
              twoFactorRequired: true,
              challengeToken: challenge.token,
              expiresAt: challenge.expiresAt,
            });
            return true;
          }
          try {
            verifySecondFactor(user.id, code);
          } catch (err) {
            sendError(res, 401, err.message);
            return true;
          }
        }
        const session = createSession(user.id);
        sendJson(
          res,
          200,
          { ok: true, user: { id: user.id, username: user.username } },
          { 'Set-Cookie': buildSessionCookie(session.rawToken, session.expiresAt) }
        );
        return true;
      }

      // Segundo paso del login cuando el usuario tiene 2FA activado
      if (method === 'POST' && pathname === '/api/auth/login/2fa') {
        const body = await readJsonBody(req);
        let user = null;
        try {
          user = verifyLoginChallenge(body.challengeToken, String(body.code || ''));
        } catch (err) {
          sendError(res, 401, err.message);
          return true;
        }
        if (!user) {
          sendError(res, 401, 'La verificación 2FA expiró o no es válida. Inicia sesión de nuevo.');
          return true;
        }
        const session = createSession(user.id);
        sendJson(
          res,
          200,
          { ok: true, user: { id: user.id, username: user.username } },
          { 'Set-Cookie': buildSessionCookie(session.rawToken, session.expiresAt) }
        );
        return true;
      }

      if (method === 'POST' && pathname === '/api/auth/logout') {
        const sessionUser = getSessionUser(req);
        if (sessionUser?.token) destroySession(sessionUser.token);
        sendJson(res, 200, { ok: true }, { 'Set-Cookie': buildClearCookie() });
        return true;
      }

      // Push heartbeat público
      const pushMatch = matchRoute(pathname, '/api/push/:token');
      if (pushMatch && (method === 'GET' || method === 'POST')) {
        const body = method === 'POST' ? await readJsonBody(req).catch(() => ({})) : {};
        const status = urlObj.searchParams.get('status') || body.status || 'up';
        const msg = urlObj.searchParams.get('msg') || body.msg || 'OK';
        const pingRaw = urlObj.searchParams.get('ping') ?? body.ping;
        const pingMs = pingRaw !== null && pingRaw !== undefined && pingRaw !== '' ? Number(pingRaw) : null;
        const result = monitorEngine.handlePush(pushMatch.token, {
          status,
          msg,
          pingMs: Number.isFinite(pingMs) ? pingMs : null,
        });
        if (!result) {
          sendError(res, 404, 'Token de monitor Push no encontrado.');
          return true;
        }
        sendJson(res, 200, { ok: true, msg: 'Heartbeat push registrado', heartbeat: result.heartbeat });
        return true;
      }

      // Resolución de dominio personalizado → página de estado
      if (method === 'GET' && pathname === '/api/status-pages/public/resolve') {
        const slug = getStatusPageSlugByHost(urlObj.searchParams.get('host') || req.headers.host || '');
        if (!slug) {
          sendError(res, 404, 'No hay una página de estado publicada para este dominio.');
          return true;
        }
        sendJson(res, 200, { ok: true, slug });
        return true;
      }

      // Página de estado pública
      const publicPageMatch = matchRoute(pathname, '/api/status-pages/public/:slug');
      if (publicPageMatch && method === 'GET') {
        const data = getPublicStatusPage(publicPageMatch.slug, monitorEngine);
        if (!data) {
          sendError(res, 404, 'Página de estado no encontrada o no publicada.');
          return true;
        }
        sendJson(res, 200, { ok: true, page: data });
        return true;
      }

      // Badges SVG públicos (/api/monitors/:id/badge/:kind)
      const badgeMatch = matchRoute(pathname, '/api/monitors/:id/badge/:kind');
      if (badgeMatch && method === 'GET') {
        const dbPub = getDb();
        const mon = dbPub.prepare('SELECT * FROM monitors WHERE id = ?').get(Number.parseInt(badgeMatch.id, 10));
        if (!mon) {
          sendError(res, 404, 'Monitor no encontrado.');
          return true;
        }
        const stats = monitorEngine.getMonitorStats(mon.id);
        const svg =
          badgeMatch.kind === 'uptime'
            ? buildMonitorUptimeBadge(mon, stats, urlObj.searchParams.get('period') === '30d' ? '30d' : '24h')
            : buildMonitorStatusBadge(mon, stats);
        res.writeHead(200, {
          'Content-Type': 'image/svg+xml; charset=utf-8',
          'Cache-Control': 'no-cache, max-age=0',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(svg);
        return true;
      }

      // Ingesta de métricas remotas de servidor (autenticado por agent_token)
      const srvMetricsPushMatch = matchRoute(pathname, '/api/servers/:id/metrics');
      if (srvMetricsPushMatch && method === 'POST') {
        const id = Number.parseInt(srvMetricsPushMatch.id, 10);
        const dbPub = getDb();
        const serverRow = dbPub.prepare('SELECT * FROM servers WHERE id = ?').get(id);
        if (!serverRow) {
          sendError(res, 404, 'Servidor no encontrado.');
          return true;
        }
        let providedToken =
          req.headers['x-agent-token'] ||
          urlObj.searchParams.get('token') ||
          '';
        if (!providedToken && req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
          providedToken = req.headers.authorization.slice(7).trim();
        }
        if (!serverRow.agent_token || String(providedToken).trim() !== serverRow.agent_token) {
          sendError(res, 401, 'Token de agente inválido.');
          return true;
        }
        const body = await readJsonBody(req);
        const clampPct = (v) => {
          const n = Number(v);
          return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n * 10) / 10)) : null;
        };
        const toNum = (v) => {
          const n = Number(v);
          return Number.isFinite(n) ? n : null;
        };
        const ts = nowIso();
        const metrics = {
          cpu_percent: clampPct(body.cpu_percent ?? body.cpuPercent ?? body.cpu),
          mem_percent: clampPct(body.mem_percent ?? body.memPercent ?? body.memory_percent),
          mem_used_bytes: toNum(body.mem_used_bytes ?? body.memUsedBytes),
          mem_total_bytes: toNum(body.mem_total_bytes ?? body.memTotalBytes),
          disk_percent: clampPct(body.disk_percent ?? body.diskPercent),
          disk_used_bytes: toNum(body.disk_used_bytes ?? body.diskUsedBytes),
          disk_total_bytes: toNum(body.disk_total_bytes ?? body.diskTotalBytes),
          load_1m: toNum(body.load_1m ?? body.load1m ?? body.load),
          uptime_sec: toNum(body.uptime_sec ?? body.uptimeSec ?? body.uptime),
          containers_running: toNum(body.containers_running ?? body.containersRunning),
          time: ts,
        };
        dbPub
          .prepare(
            `INSERT INTO server_metrics
              (server_id, cpu_percent, mem_percent, mem_used_bytes, mem_total_bytes,
               disk_percent, disk_used_bytes, disk_total_bytes, load_1m, uptime_sec, containers_running, raw_json, time)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            id,
            metrics.cpu_percent,
            metrics.mem_percent,
            metrics.mem_used_bytes,
            metrics.mem_total_bytes,
            metrics.disk_percent,
            metrics.disk_used_bytes,
            metrics.disk_total_bytes,
            metrics.load_1m,
            metrics.uptime_sec,
            metrics.containers_running,
            sanitizeJsonString(body, '{}'),
            ts
          );
        dbPub.prepare('UPDATE servers SET last_metrics = ?, last_metrics_at = ?, updated_at = ? WHERE id = ?').run(
          JSON.stringify(metrics),
          ts,
          ts,
          id
        );
        emitEvent('servers_changed', { servers: getAllServers(monitorEngine) });
        sendJson(res, 200, { ok: true, metrics });
        return true;
      }

      // --- CONTROL DE ACCESO PARA RUTAS PRIVADAS ---
      const needsSetup = !hasAnyUser();
      const authEnabled = isAuthEnabled();
      const sessionUser = getSessionUser(req);
      const requireSession = () => {
        if (!sessionUser) {
          sendError(res, 401, 'Inicia sesión para gestionar la verificación en dos pasos.');
          return false;
        }
        return true;
      };

      if (authEnabled && (needsSetup || !sessionUser)) {
        sendError(res, 401, needsSetup ? 'Configuración inicial requerida.' : 'Sesión no iniciada.');
        return true;
      }

      const db = getDb();

      // --- BOOTSTRAP ---
      if (method === 'GET' && pathname === '/api/bootstrap') {
        sendJson(res, 200, { ok: true, data: buildBootstrapData(monitorEngine, sessionUser?.id) });
        return true;
      }

      // --- VERIFICACIÓN EN DOS PASOS (2FA) ---
      if (method === 'GET' && pathname === '/api/auth/2fa/status') {
        if (!requireSession()) return true;
        sendJson(res, 200, { ok: true, twoFactor: getTwoFactorStatus(sessionUser.id) });
        return true;
      }

      if (method === 'POST' && pathname === '/api/auth/2fa/setup') {
        if (!requireSession()) return true;
        try {
          const setup = beginTwoFactorSetup(sessionUser.id);
          emitEvent('two_factor_changed', {});
          sendJson(res, 200, { ok: true, ...setup });
        } catch (err) {
          sendError(res, 400, err.message);
        }
        return true;
      }

      if (method === 'POST' && pathname === '/api/auth/2fa/enable') {
        if (!requireSession()) return true;
        const body = await readJsonBody(req);
        try {
          confirmTwoFactorSetup(sessionUser.id, String(body.code || ''));
          sendJson(res, 200, { ok: true, twoFactor: getTwoFactorStatus(sessionUser.id) });
        } catch (err) {
          sendError(res, 400, err.message);
        }
        return true;
      }

      if (method === 'POST' && pathname === '/api/auth/2fa/cancel') {
        if (!requireSession()) return true;
        cancelTwoFactorSetup(sessionUser.id);
        sendJson(res, 200, { ok: true, twoFactor: getTwoFactorStatus(sessionUser.id) });
        return true;
      }

      if (method === 'POST' && pathname === '/api/auth/2fa/disable') {
        if (!requireSession()) return true;
        const body = await readJsonBody(req);
        try {
          disableTwoFactor(sessionUser.id, body.password, String(body.code || ''));
          sendJson(res, 200, { ok: true, twoFactor: getTwoFactorStatus(sessionUser.id) });
        } catch (err) {
          sendError(res, 400, err.message);
        }
        return true;
      }

      if (method === 'POST' && pathname === '/api/auth/2fa/recovery-codes') {
        if (!requireSession()) return true;
        const body = await readJsonBody(req);
        try {
          const recoveryCodes = regenerateRecoveryCodes(sessionUser.id, body.password, String(body.code || ''));
          sendJson(res, 200, { ok: true, recoveryCodes });
        } catch (err) {
          sendError(res, 400, err.message);
        }
        return true;
      }

      // --- MONITORES ---
      if (method === 'GET' && pathname === '/api/monitors') {
        sendJson(res, 200, { ok: true, monitors: getAllEnrichedMonitors(monitorEngine) });
        return true;
      }

      // Acciones masivas
      if (method === 'POST' && pathname === '/api/monitors/bulk') {
        const body = await readJsonBody(req);
        const action = String(body.action || '');
        if (action === 'pause_all') {
          db.prepare('UPDATE monitors SET active = 0, updated_at = ?').run(nowIso());
          const all = db.prepare('SELECT id FROM monitors').all();
          for (const m of all) monitorEngine.unscheduleMonitor(m.id);
          emitEvent('bootstrap_refresh', {});
          sendJson(res, 200, { ok: true, action, count: all.length });
          return true;
        }
        if (action === 'resume_all') {
          db.prepare('UPDATE monitors SET active = 1, updated_at = ?').run(nowIso());
          const all = db.prepare('SELECT * FROM monitors WHERE active = 1').all();
          for (const m of all) monitorEngine.scheduleMonitor(m, 300 + Math.floor(Math.random() * 1200));
          emitEvent('bootstrap_refresh', {});
          sendJson(res, 200, { ok: true, action, count: all.length });
          return true;
        }
        if (action === 'check_all') {
          const all = db.prepare('SELECT id FROM monitors WHERE active = 1').all();
          await Promise.all(all.map((m) => monitorEngine.runCheck(m.id, { manual: true }).catch(() => null)));
          sendJson(res, 200, { ok: true, action, count: all.length });
          return true;
        }
        sendError(res, 400, 'Acción masiva no válida.');
        return true;
      }

      if (method === 'POST' && pathname === '/api/monitors') {
        const body = await readJsonBody(req);
        const check = validateMonitorPayload(body, false);
        if (!check.valid) {
          sendError(res, 400, check.errors[0], check.errors);
          return true;
        }
        const ts = nowIso();
        const type = String(body.type || 'http').toLowerCase();
        const pushToken = type === 'push' ? generatePushToken() : null;
        const info = db
          .prepare(
            `INSERT INTO monitors
              (name, type, url, hostname, port, method, expected_status, keyword, json_path, json_operator, json_expected,
               dns_record_type, docker_container, headers, body, ignore_tls, check_tls, tls_warn_days, interval_sec,
               timeout_sec, max_retries, retry_interval_sec, active, parent_id, server_id, push_token, service_name, description, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            String(body.name).trim(),
            type,
            String(body.url || '').trim(),
            String(body.hostname || '').trim(),
            body.port ? toInt(body.port, null, 1, 65535) : null,
            String(body.method || 'GET').toUpperCase(),
            String(body.expected_status || '200-299').trim(),
            String(body.keyword || ''),
            String(body.json_path || '').trim(),
            String(body.json_operator || '==').trim(),
            String(body.json_expected ?? ''),
            String(body.dns_record_type || 'A').toUpperCase(),
            String(body.docker_container || '').trim(),
            sanitizeJsonString(body.headers, '{}'),
            String(body.body || ''),
            body.ignore_tls ? 1 : 0,
            body.check_tls === false ? 0 : 1,
            toInt(body.tls_warn_days, 14, 1, 365),
            toInt(body.interval_sec, 60, 10, 86400),
            toInt(body.timeout_sec, 15, 2, 120),
            toInt(body.max_retries, 2, 0, 10),
            toInt(body.retry_interval_sec, 15, 5, 300),
            body.active === false ? 0 : 1,
            body.parent_id ? toInt(body.parent_id, null) : null,
            body.server_id ? toInt(body.server_id, null) : null,
            pushToken,
            String(body.service_name || '').trim(),
            String(body.description || ''),
            ts,
            ts
          );
        const monitorId = Number(info.lastInsertRowid);
        syncMonitorRelations(monitorId, {
          tagIds: body.tagIds || [],
          notificationIds: body.notificationIds || [],
        });
        const created = db.prepare('SELECT * FROM monitors WHERE id = ?').get(monitorId);
        if (created.active) {
          monitorEngine.scheduleMonitor(created, 400);
        }
        const enriched = enrichMonitor(created, monitorEngine);
        emitEvent('monitors_changed', { action: 'create', monitor: enriched });
        sendJson(res, 201, { ok: true, monitor: enriched });
        return true;
      }

      const monMatch = matchRoute(pathname, '/api/monitors/:id');
      if (monMatch) {
        const id = Number.parseInt(monMatch.id, 10);
        const existing = db.prepare('SELECT * FROM monitors WHERE id = ?').get(id);
        if (!existing) {
          sendError(res, 404, 'Monitor no encontrado.');
          return true;
        }

        if (method === 'GET') {
          sendJson(res, 200, { ok: true, monitor: enrichMonitor(existing, monitorEngine, { includeRecentBeats: 60 }) });
          return true;
        }

        if (method === 'PUT') {
          const body = await readJsonBody(req);
          const merged = { ...existing, ...body };
          const check = validateMonitorPayload(merged, true);
          if (!check.valid) {
            sendError(res, 400, check.errors[0], check.errors);
            return true;
          }
          const newType = String(merged.type || existing.type).toLowerCase();
          const pushToken = newType === 'push' ? existing.push_token || generatePushToken() : existing.push_token;
          db.prepare(
            `UPDATE monitors SET
               name = ?, type = ?, url = ?, hostname = ?, port = ?, method = ?, expected_status = ?,
               keyword = ?, json_path = ?, json_operator = ?, json_expected = ?, dns_record_type = ?,
               docker_container = ?, headers = ?, body = ?, ignore_tls = ?, check_tls = ?, tls_warn_days = ?,
               interval_sec = ?, timeout_sec = ?, max_retries = ?, retry_interval_sec = ?, active = ?,
               parent_id = ?, server_id = ?, push_token = ?, service_name = ?, description = ?, updated_at = ?
             WHERE id = ?`
          ).run(
            String(merged.name).trim(),
            newType,
            String(merged.url || '').trim(),
            String(merged.hostname || '').trim(),
            merged.port ? toInt(merged.port, null, 1, 65535) : null,
            String(merged.method || 'GET').toUpperCase(),
            String(merged.expected_status || '200-299').trim(),
            String(merged.keyword || ''),
            String(merged.json_path || '').trim(),
            String(merged.json_operator || '==').trim(),
            String(merged.json_expected ?? ''),
            String(merged.dns_record_type || 'A').toUpperCase(),
            String(merged.docker_container || '').trim(),
            sanitizeJsonString(merged.headers, '{}'),
            String(merged.body || ''),
            merged.ignore_tls ? 1 : 0,
            merged.check_tls === false || merged.check_tls === 0 ? 0 : 1,
            toInt(merged.tls_warn_days, 14, 1, 365),
            toInt(merged.interval_sec, 60, 10, 86400),
            toInt(merged.timeout_sec, 15, 2, 120),
            toInt(merged.max_retries, 2, 0, 10),
            toInt(merged.retry_interval_sec, 15, 5, 300),
            merged.active ? 1 : 0,
            merged.parent_id ? toInt(merged.parent_id, null) : null,
            merged.server_id ? toInt(merged.server_id, null) : null,
            pushToken,
            String(merged.service_name || existing.service_name || '').trim(),
            String(merged.description || ''),
            nowIso(),
            id
          );
          if (body.tagIds !== undefined || body.notificationIds !== undefined) {
            syncMonitorRelations(id, { tagIds: body.tagIds, notificationIds: body.notificationIds });
          }
          const updated = db.prepare('SELECT * FROM monitors WHERE id = ?').get(id);
          if (updated.active) monitorEngine.scheduleMonitor(updated, 500);
          else monitorEngine.unscheduleMonitor(id);

          const enriched = enrichMonitor(updated, monitorEngine);
          emitEvent('monitors_changed', { action: 'update', monitor: enriched });
          sendJson(res, 200, { ok: true, monitor: enriched });
          return true;
        }

        if (method === 'DELETE') {
          monitorEngine.unscheduleMonitor(id);
          db.prepare('DELETE FROM monitors WHERE id = ?').run(id);
          emitEvent('monitors_changed', { action: 'delete', monitorId: id });
          sendJson(res, 200, { ok: true });
          return true;
        }
      }

      // --- CONTROL DE SERVICIOS (Docker / systemd-journal) ---
      const svcMatch = matchRoute(pathname, '/api/monitors/:id/service');
      if (svcMatch && method === 'POST') {
        const id = Number.parseInt(svcMatch.id, 10);
        const monitor = db.prepare('SELECT * FROM monitors WHERE id = ?').get(id);
        if (!monitor) {
          sendError(res, 404, 'Monitor no encontrado.');
          return true;
        }
        const body = await readJsonBody(req);
        const action = String(body.action || '').toLowerCase();
        if (!SERVICE_ACTIONS.has(action)) {
          sendError(res, 400, 'Acción no válida. Usa start, stop o restart.');
          return true;
        }
        const target = resolveServiceTarget(monitor);
        if (!target) {
          sendError(
            res,
            400,
            'Este monitor no tiene servicio asociado: usa un monitor Docker o indica el nombre del servicio systemd en la edición del monitor.'
          );
          return true;
        }
        const server = monitor.server_id
          ? db.prepare('SELECT * FROM servers WHERE id = ?').get(monitor.server_id)
          : null;
        try {
          const result = await runServiceAction({ server, ...target, action });
          // Re-comprobamos el monitor para que el panel refleje el nuevo estado
          monitorEngine.runCheck(id, { manual: true }).catch(() => {});
          sendJson(res, 200, { ok: true, ...result });
        } catch (err) {
          sendError(res, 502, err.message);
        }
        return true;
      }

      const svcLogsMatch = matchRoute(pathname, '/api/monitors/:id/service/logs');
      if (svcLogsMatch && method === 'GET') {
        const id = Number.parseInt(svcLogsMatch.id, 10);
        const monitor = db.prepare('SELECT * FROM monitors WHERE id = ?').get(id);
        if (!monitor) {
          sendError(res, 404, 'Monitor no encontrado.');
          return true;
        }
        const target = resolveServiceTarget(monitor);
        if (!target) {
          sendError(res, 400, 'Este monitor no tiene servicio asociado para consultar sus logs.');
          return true;
        }
        const server = monitor.server_id
          ? db.prepare('SELECT * FROM servers WHERE id = ?').get(monitor.server_id)
          : null;
        try {
          const result = await fetchServiceLogs({
            server,
            ...target,
            lines: toInt(urlObj.searchParams.get('lines'), 100, 10, 500),
          });
          sendJson(res, 200, { ok: true, ...result });
        } catch (err) {
          sendError(res, 502, err.message);
        }
        return true;
      }

      const monActionMatch = matchRoute(pathname, '/api/monitors/:id/:action');
      if (monActionMatch) {
        const id = Number.parseInt(monActionMatch.id, 10);
        const action = monActionMatch.action;
        const monitor = db.prepare('SELECT * FROM monitors WHERE id = ?').get(id);
        if (!monitor) {
          sendError(res, 404, 'Monitor no encontrado.');
          return true;
        }

        if (method === 'POST' && action === 'pause') {
          db.prepare('UPDATE monitors SET active = 0, updated_at = ? WHERE id = ?').run(nowIso(), id);
          monitorEngine.unscheduleMonitor(id);
          const updated = enrichMonitor(db.prepare('SELECT * FROM monitors WHERE id = ?').get(id), monitorEngine);
          emitEvent('monitors_changed', { action: 'update', monitor: updated });
          sendJson(res, 200, { ok: true, monitor: updated });
          return true;
        }

        if (method === 'POST' && action === 'resume') {
          db.prepare('UPDATE monitors SET active = 1, updated_at = ? WHERE id = ?').run(nowIso(), id);
          const fresh = db.prepare('SELECT * FROM monitors WHERE id = ?').get(id);
          monitorEngine.scheduleMonitor(fresh, 300);
          const updated = enrichMonitor(fresh, monitorEngine);
          emitEvent('monitors_changed', { action: 'update', monitor: updated });
          sendJson(res, 200, { ok: true, monitor: updated });
          return true;
        }

        if (method === 'POST' && action === 'check') {
          const heartbeat = await monitorEngine.runCheck(id, { manual: true });
          const updated = enrichMonitor(db.prepare('SELECT * FROM monitors WHERE id = ?').get(id), monitorEngine);
          sendJson(res, 200, { ok: true, heartbeat, monitor: updated });
          return true;
        }

        if (method === 'POST' && action === 'clone') {
          const ts = nowIso();
          const info = db
            .prepare(
              `INSERT INTO monitors
                (name, type, url, hostname, port, method, expected_status, keyword, json_path, json_operator, json_expected,
                 dns_record_type, docker_container, headers, body, ignore_tls, check_tls, tls_warn_days, interval_sec,
                 timeout_sec, max_retries, retry_interval_sec, active, parent_id, server_id, push_token, service_name, description, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              `${monitor.name} (copia)`,
              monitor.type,
              monitor.url,
              monitor.hostname,
              monitor.port,
              monitor.method,
              monitor.expected_status,
              monitor.keyword,
              monitor.json_path || '',
              monitor.json_operator || '==',
              monitor.json_expected || '',
              monitor.dns_record_type,
              monitor.docker_container,
              monitor.headers,
              monitor.body,
              monitor.ignore_tls,
              monitor.check_tls,
              monitor.tls_warn_days || 14,
              monitor.interval_sec,
              monitor.timeout_sec,
              monitor.max_retries,
              monitor.retry_interval_sec,
              0,
              monitor.parent_id,
              monitor.server_id,
              monitor.type === 'push' ? generatePushToken() : null,
              monitor.service_name || '',
              monitor.description,
              ts,
              ts
            );
          const newId = Number(info.lastInsertRowid);
          const tags = db.prepare('SELECT tag_id FROM monitor_tags WHERE monitor_id = ?').all(id).map((r) => r.tag_id);
          const notifs = db
            .prepare('SELECT notification_id FROM monitor_notifications WHERE monitor_id = ?')
            .all(id)
            .map((r) => r.notification_id);
          syncMonitorRelations(newId, { tagIds: tags, notificationIds: notifs });
          const cloned = enrichMonitor(db.prepare('SELECT * FROM monitors WHERE id = ?').get(newId), monitorEngine);
          emitEvent('monitors_changed', { action: 'create', monitor: cloned });
          sendJson(res, 201, { ok: true, monitor: cloned });
          return true;
        }

        if (method === 'GET' && action === 'heartbeats') {
          const range = urlObj.searchParams.get('range') || '24h';
          const rangeMsMap = {
            '1h': 60 * 60 * 1000,
            '6h': 6 * 60 * 60 * 1000,
            '24h': 24 * 60 * 60 * 1000,
            '7d': 7 * 24 * 60 * 60 * 1000,
            '30d': 30 * 24 * 60 * 60 * 1000,
          };
          const cutoff = new Date(Date.now() - (rangeMsMap[range] || rangeMsMap['24h'])).toISOString();
          const beats = db
            .prepare(
              `SELECT * FROM heartbeats
               WHERE monitor_id = ? AND time >= ?
               ORDER BY time ASC, id ASC
               LIMIT 500`
            )
            .all(id, cutoff);
          const important = db
            .prepare(
              `SELECT * FROM heartbeats
               WHERE monitor_id = ? AND important = 1
               ORDER BY time DESC, id DESC
               LIMIT 50`
            )
            .all(id);
          sendJson(res, 200, { ok: true, heartbeats: beats, events: important, stats: monitorEngine.getMonitorStats(id) });
          return true;
        }
      }

      // Exportar CSV de heartbeats
      const csvMatch = matchRoute(pathname, '/api/monitors/:id/heartbeats/csv');
      if (csvMatch && method === 'GET') {
        const id = Number.parseInt(csvMatch.id, 10);
        const mon = db.prepare('SELECT id, name FROM monitors WHERE id = ?').get(id);
        if (!mon) {
          sendError(res, 404, 'Monitor no encontrado.');
          return true;
        }
        const range = urlObj.searchParams.get('range') || '7d';
        const rangeMsMap = {
          '1h': 60 * 60 * 1000,
          '6h': 6 * 60 * 60 * 1000,
          '24h': 24 * 60 * 60 * 1000,
          '7d': 7 * 24 * 60 * 60 * 1000,
          '30d': 30 * 24 * 60 * 60 * 1000,
        };
        const cutoff = new Date(Date.now() - (rangeMsMap[range] || rangeMsMap['7d'])).toISOString();
        const beats = db
          .prepare('SELECT time, status, ping_ms, status_code, msg FROM heartbeats WHERE monitor_id = ? AND time >= ? ORDER BY time DESC LIMIT 5000')
          .all(id, cutoff);
        const csvEsc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
        const statusText = { 0: 'DOWN', 1: 'UP', 2: 'PENDING', 3: 'MAINTENANCE' };
        const rows = [
          'time,status,ping_ms,status_code,message',
          ...beats.map((b) =>
            [csvEsc(b.time), csvEsc(statusText[b.status] || b.status), csvEsc(b.ping_ms ?? ''), csvEsc(b.status_code ?? ''), csvEsc(b.msg || '')].join(',')
          ),
        ];
        const safeName = slugify(mon.name);
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${safeName}-heartbeats-${range}.csv"`,
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(rows.join('\n'));
        return true;
      }

      // --- INCIDENTES GLOBALES ---
      if (method === 'GET' && pathname === '/api/incidents') {
        sendJson(res, 200, { ok: true, incidents: getGlobalIncidents(100) });
        return true;
      }

      // --- DOCKER DISCOVERY ---
      if (method === 'GET' && pathname === '/api/docker/containers') {
        const result = await listDockerContainers();
        sendJson(res, 200, { ok: true, ...result });
        return true;
      }

      const srvDockerListMatch = matchRoute(pathname, '/api/servers/:id/docker/containers');
      if (srvDockerListMatch && method === 'GET') {
        const id = Number.parseInt(srvDockerListMatch.id, 10);
        const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(id);
        if (!server) {
          sendError(res, 404, 'Servidor no encontrado.');
          return true;
        }
        const result = await listServerDockerContainers(server);
        sendJson(res, 200, { ok: true, server: { id: server.id, name: server.name, hostname: server.hostname }, ...result });
        return true;
      }

      const srvDockerActionMatch = matchRoute(pathname, '/api/servers/:id/docker/action');
      if (srvDockerActionMatch && method === 'POST') {
        const id = Number.parseInt(srvDockerActionMatch.id, 10);
        const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(id);
        if (!server) {
          sendError(res, 404, 'Servidor no encontrado.');
          return true;
        }
        const body = await readJsonBody(req);
        try {
          const result = await runServerDockerAction(server, body.container, body.action);
          sendJson(res, 200, result);
        } catch (err) {
          const msg = err.message || 'Error ejecutando acción Docker.';
          sendError(res, /inválid|no válid/i.test(msg) ? 400 : 502, msg);
        }
        return true;
      }

      const srvDockerLogsMatch = matchRoute(pathname, '/api/servers/:id/docker/logs');
      if (srvDockerLogsMatch && method === 'GET') {
        const id = Number.parseInt(srvDockerLogsMatch.id, 10);
        const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(id);
        if (!server) {
          sendError(res, 404, 'Servidor no encontrado.');
          return true;
        }
        const container = urlObj.searchParams.get('container') || '';
        const lines = toInt(urlObj.searchParams.get('lines'), 120, 10, 500);
        try {
          const result = await fetchServerDockerLogs(server, container, lines);
          sendJson(res, 200, result);
        } catch (err) {
          const msg = err.message || 'Error consultando logs Docker.';
          sendError(res, /inválid/i.test(msg) ? 400 : 502, msg);
        }
        return true;
      }

      // --- SERVIDORES (Inventario personal) ---
      if (method === 'GET' && pathname === '/api/servers') {
        sendJson(res, 200, { ok: true, servers: getAllServers(monitorEngine) });
        return true;
      }

      if (method === 'POST' && pathname === '/api/servers') {
        const body = await readJsonBody(req);
        if (!String(body.name || '').trim() || !String(body.hostname || '').trim()) {
          sendError(res, 400, 'Nombre y hostname/IP son obligatorios.');
          return true;
        }
        const ts = nowIso();
        const sshPasswordEnc = body.ssh_password
          ? encryptSecret(
              body.ssh_password,
              getBackupSecret(
                (k, fb) => {
                  const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(k);
                  return r ? r.value : fb;
                },
                setSetting
              )
            )
          : '';
        const info = db
          .prepare(
            `INSERT INTO servers
              (name, hostname, role, os, ssh_user, ssh_port, ssh_password_enc, provider, location, specs, notes, is_local, tags, agent_token, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            String(body.name).trim(),
            String(body.hostname).trim(),
            String(body.role || 'Servidor').trim(),
            String(body.os || 'Linux').trim(),
            String(body.ssh_user || 'root').trim(),
            toInt(body.ssh_port, 22, 1, 65535),
            sshPasswordEnc,
            String(body.provider || '').trim(),
            String(body.location || '').trim(),
            String(body.specs || '').trim(),
            String(body.notes || ''),
            body.is_local ? 1 : 0,
            JSON.stringify(Array.isArray(body.tags) ? body.tags : []),
            generateAgentToken(),
            ts,
            ts
          );
        const created = getAllServers(monitorEngine).find((s) => s.id === Number(info.lastInsertRowid));
        emitEvent('servers_changed', { servers: getAllServers(monitorEngine) });
        sendJson(res, 201, { ok: true, server: created });
        return true;
      }

      const srvMetricsReadMatch = matchRoute(pathname, '/api/servers/:id/metrics');
      if (srvMetricsReadMatch && method === 'GET') {
        const id = Number.parseInt(srvMetricsReadMatch.id, 10);
        const range = urlObj.searchParams.get('range') || '24h';
        const rangeMs = { '1h': 3600e3, '6h': 6 * 3600e3, '24h': 24 * 3600e3, '7d': 7 * 86400e3 }[range] || 24 * 3600e3;
        const cutoff = new Date(Date.now() - rangeMs).toISOString();
        const metrics = db
          .prepare('SELECT * FROM server_metrics WHERE server_id = ? AND time >= ? ORDER BY time ASC LIMIT 400')
          .all(id, cutoff);
        sendJson(res, 200, { ok: true, metrics });
        return true;
      }

      const srvRotateMatch = matchRoute(pathname, '/api/servers/:id/rotate-token');
      if (srvRotateMatch && method === 'POST') {
        const id = Number.parseInt(srvRotateMatch.id, 10);
        const existing = db.prepare('SELECT id FROM servers WHERE id = ?').get(id);
        if (!existing) {
          sendError(res, 404, 'Servidor no encontrado.');
          return true;
        }
        const token = generateAgentToken();
        db.prepare('UPDATE servers SET agent_token = ?, updated_at = ? WHERE id = ?').run(token, nowIso(), id);
        const all = getAllServers(monitorEngine);
        emitEvent('servers_changed', { servers: all });
        sendJson(res, 200, { ok: true, agent_token: token, server: all.find((s) => s.id === id) });
        return true;
      }

      const srvMatch = matchRoute(pathname, '/api/servers/:id');
      if (srvMatch) {
        const id = Number.parseInt(srvMatch.id, 10);
        const existing = db.prepare('SELECT * FROM servers WHERE id = ?').get(id);
        if (!existing) {
          sendError(res, 404, 'Servidor no encontrado.');
          return true;
        }
        if (method === 'PUT') {
          const body = await readJsonBody(req);
          const merged = { ...existing, ...body };
          let sshPasswordEnc = existing.ssh_password_enc || '';
          if (body.clear_ssh_password) {
            sshPasswordEnc = '';
          } else if (body.ssh_password !== undefined && String(body.ssh_password) !== '') {
            sshPasswordEnc = encryptSecret(
              body.ssh_password,
              getBackupSecret(
                (k, fb) => {
                  const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(k);
                  return r ? r.value : fb;
                },
                setSetting
              )
            );
          }
          db.prepare(
            `UPDATE servers SET
               name = ?, hostname = ?, role = ?, os = ?, ssh_user = ?, ssh_port = ?, ssh_password_enc = ?,
               provider = ?, location = ?, specs = ?, notes = ?, is_local = ?, tags = ?, updated_at = ?
             WHERE id = ?`
          ).run(
            String(merged.name || existing.name).trim(),
            String(merged.hostname || existing.hostname).trim(),
            String(merged.role || 'Servidor').trim(),
            String(merged.os || 'Linux').trim(),
            String(merged.ssh_user || 'root').trim(),
            toInt(merged.ssh_port, 22, 1, 65535),
            sshPasswordEnc,
            String(merged.provider || '').trim(),
            String(merged.location || '').trim(),
            String(merged.specs || '').trim(),
            String(merged.notes || ''),
            merged.is_local ? 1 : 0,
            JSON.stringify(Array.isArray(body.tags) ? body.tags : parseJsonSafe(existing.tags, [])),
            nowIso(),
            id
          );
          const all = getAllServers(monitorEngine);
          emitEvent('servers_changed', { servers: all });
          sendJson(res, 200, { ok: true, server: all.find((s) => s.id === id) });
          return true;
        }
        if (method === 'DELETE') {
          db.prepare('DELETE FROM servers WHERE id = ?').run(id);
          emitEvent('servers_changed', { servers: getAllServers(monitorEngine) });
          sendJson(res, 200, { ok: true });
          return true;
        }
      }

      // --- MÉTRICAS DEL SISTEMA LOCAL ---
      if (method === 'GET' && pathname === '/api/system/stats') {
        sendJson(res, 200, { ok: true, stats: collectSystemStats() });
        return true;
      }

      // --- ETIQUETAS (TAGS) ---
      if (method === 'GET' && pathname === '/api/tags') {
        sendJson(res, 200, { ok: true, tags: db.prepare('SELECT * FROM tags ORDER BY name ASC').all() });
        return true;
      }

      if (method === 'POST' && pathname === '/api/tags') {
        const body = await readJsonBody(req);
        const name = String(body.name || '').trim();
        const color = /^#[0-9a-fA-F]{3,8}$/.test(String(body.color || '')) ? body.color : '#5cdd8b';
        if (!name) {
          sendError(res, 400, 'El nombre de la etiqueta es obligatorio.');
          return true;
        }
        const info = db.prepare('INSERT INTO tags (name, color, created_at) VALUES (?, ?, ?)').run(name, color, nowIso());
        const tag = db.prepare('SELECT * FROM tags WHERE id = ?').get(Number(info.lastInsertRowid));
        emitEvent('tags_changed', { tags: db.prepare('SELECT * FROM tags ORDER BY name ASC').all() });
        sendJson(res, 201, { ok: true, tag });
        return true;
      }

      const tagMatch = matchRoute(pathname, '/api/tags/:id');
      if (tagMatch) {
        const id = Number.parseInt(tagMatch.id, 10);
        if (method === 'PUT') {
          const body = await readJsonBody(req);
          const color = /^#[0-9a-fA-F]{3,8}$/.test(String(body.color || '')) ? body.color : '#5cdd8b';
          db.prepare('UPDATE tags SET name = ?, color = ? WHERE id = ?').run(String(body.name || '').trim(), color, id);
          emitEvent('tags_changed', { tags: db.prepare('SELECT * FROM tags ORDER BY name ASC').all() });
          sendJson(res, 200, { ok: true });
          return true;
        }
        if (method === 'DELETE') {
          db.prepare('DELETE FROM tags WHERE id = ?').run(id);
          emitEvent('tags_changed', { tags: db.prepare('SELECT * FROM tags ORDER BY name ASC').all() });
          sendJson(res, 200, { ok: true });
          return true;
        }
      }

      // --- NOTIFICACIONES ---
      if (method === 'GET' && pathname === '/api/notifications') {
        sendJson(res, 200, { ok: true, notifications: getAllNotifications() });
        return true;
      }

      if (method === 'POST' && pathname === '/api/notifications') {
        const body = await readJsonBody(req);
        const name = String(body.name || '').trim();
        const type = String(body.type || 'webhook').toLowerCase();
        if (!name) {
          sendError(res, 400, 'El nombre del canal es obligatorio.');
          return true;
        }
        if (!NOTIFICATION_TYPES.has(type)) {
          sendError(res, 400, `Tipo de notificación inválido: ${type}`);
          return true;
        }
        const ts = nowIso();
        const info = db
          .prepare(
            'INSERT INTO notifications (name, type, config, is_default, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
          )
          .run(name, type, sanitizeJsonString(body.config, '{}'), body.is_default ? 1 : 0, body.active === false ? 0 : 1, ts, ts);
        const all = getAllNotifications();
        emitEvent('notifications_changed', { notifications: all });
        sendJson(res, 201, { ok: true, notification: all.find((n) => n.id === Number(info.lastInsertRowid)) });
        return true;
      }

      const notifTestMatch = matchRoute(pathname, '/api/notifications/:id/test');
      if (notifTestMatch && method === 'POST') {
        const id = Number.parseInt(notifTestMatch.id, 10);
        const channel = db.prepare('SELECT * FROM notifications WHERE id = ?').get(id);
        if (!channel) {
          sendError(res, 404, 'Canal de notificación no encontrado.');
          return true;
        }
        const result = await sendTestNotification(channel);
        emitEvent('notification_log', { refreshed: true });
        sendJson(res, result.ok ? 200 : 502, result);
        return true;
      }

      const notifMatch = matchRoute(pathname, '/api/notifications/:id');
      if (notifMatch) {
        const id = Number.parseInt(notifMatch.id, 10);
        const existing = db.prepare('SELECT * FROM notifications WHERE id = ?').get(id);
        if (!existing) {
          sendError(res, 404, 'Canal no encontrado.');
          return true;
        }
        if (method === 'PUT') {
          const body = await readJsonBody(req);
          db.prepare(
            'UPDATE notifications SET name = ?, type = ?, config = ?, is_default = ?, active = ?, updated_at = ? WHERE id = ?'
          ).run(
            String(body.name || existing.name).trim(),
            NOTIFICATION_TYPES.has(String(body.type || existing.type)) ? String(body.type || existing.type) : existing.type,
            body.config !== undefined ? sanitizeJsonString(body.config, '{}') : existing.config,
            body.is_default !== undefined ? (body.is_default ? 1 : 0) : existing.is_default,
            body.active !== undefined ? (body.active ? 1 : 0) : existing.active,
            nowIso(),
            id
          );
          const all = getAllNotifications();
          emitEvent('notifications_changed', { notifications: all });
          sendJson(res, 200, { ok: true, notification: all.find((n) => n.id === id) });
          return true;
        }
        if (method === 'DELETE') {
          db.prepare('DELETE FROM notifications WHERE id = ?').run(id);
          emitEvent('notifications_changed', { notifications: getAllNotifications() });
          sendJson(res, 200, { ok: true });
          return true;
        }
      }

      if (method === 'GET' && pathname === '/api/notification-logs') {
        sendJson(res, 200, { ok: true, logs: db.prepare('SELECT * FROM notification_logs ORDER BY id DESC LIMIT 150').all() });
        return true;
      }

      if (method === 'DELETE' && pathname === '/api/notification-logs') {
        db.prepare('DELETE FROM notification_logs').run();
        sendJson(res, 200, { ok: true });
        return true;
      }

      // --- BITÁCORAS DE RESPALDO ---
      if (method === 'GET' && pathname === '/api/backups') {
        const limit = toInt(urlObj.searchParams.get('limit'), 200, 1, 1000);
        const offset = toInt(urlObj.searchParams.get('offset'), 0, 0, 100000);
        const serverId = urlObj.searchParams.get('server_id') || null;
        const databaseName = urlObj.searchParams.get('database_name') || null;
        const type = urlObj.searchParams.get('type') || null;

        let query = 'SELECT * FROM backups';
        const params = [];
        const conditions = [];
        if (serverId) {
          conditions.push('server_id = ?');
          params.push(toInt(serverId, null));
        }
        if (databaseName) {
          conditions.push('database_name = ?');
          params.push(databaseName);
        }
        if (type) {
          conditions.push('type = ?');
          params.push(type);
        }
        if (conditions.length) query += ' WHERE ' + conditions.join(' AND ');
        query += ' ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?';
        params.push(limit, offset);

        const rows = db.prepare(query).all(...params);
        const total = db.prepare('SELECT COUNT(*) as cnt FROM backups').get().cnt;
        sendJson(res, 200, { ok: true, backups: rows, total });
        return true;
      }

      if (method === 'POST' && pathname === '/api/backups') {
        const body = await readJsonBody(req);
        const serverId = body.server_id ? toInt(body.server_id, null) : null;
        const databaseName = String(body.database_name || '').trim();
        const type = String(body.type || 'manual');
        if (!serverId && !databaseName) {
          sendError(res, 400, 'Indica el servidor o la base de datos para registrar el backup.');
          return true;
        }
        const ts = nowIso();
        const info = db
          .prepare(
            `INSERT INTO backups (server_id, server_name, database_name, type, status, started_at, message, created_at)
             VALUES (?, ?, ?, ?, 'completed', ?, ?, ?)`
          )
          .run(
            serverId,
            serverId ? (db.prepare('SELECT name FROM servers WHERE id = ?').get(serverId)?.name || '') : '',
            databaseName,
            type,
            ts,
            String(body.message || ''),
            ts
          );
        const backup = db.prepare('SELECT * FROM backups WHERE id = ?').get(Number(info.lastInsertRowid));
        sendJson(res, 201, { ok: true, backup });
        return true;
      }

      // Ejecución real del backup por SSH en el servidor remoto
      if (method === 'POST' && pathname === '/api/backups/run') {
        const body = await readJsonBody(req);
        const serverId = toInt(body.server_id, null);
        const engine = String(body.engine || 'postgres').toLowerCase();
        const databases = (Array.isArray(body.databases) ? body.databases : [body.database_name])
          .map((d) => String(d || '').trim())
          .filter(Boolean);

        if (!serverId) {
          sendError(res, 400, 'Indica el servidor donde ejecutar el backup.');
          return true;
        }
        if (!ENGINES.has(engine)) {
          sendError(res, 400, `Motor de base de datos no válido: ${engine}`);
          return true;
        }
        if (databases.length === 0) {
          sendError(res, 400, 'Indica al menos una base de datos para respaldar.');
          return true;
        }
        const dbUser = String(body.db_user || '').trim();
        if (!dbUser) {
          sendError(res, 400, 'El usuario de la base de datos es obligatorio.');
          return true;
        }

        const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(serverId);
        if (!server) {
          sendError(res, 404, 'Servidor no encontrado.');
          return true;
        }

        const type = body.type === 'automatico' ? 'automatico' : 'manual';
        const remoteDir = String(body.remote_dir || '').trim() || DEFAULT_REMOTE_DIR;
        const dbPort = toInt(body.db_port, DEFAULT_PORTS[engine], 1, 65535);
        const retentionDays = toInt(body.retention_days, 0, 0, 3650);
        const compress = body.compress === false ? false : true;
        const ts = nowIso();
        const insert = db.prepare(
          `INSERT INTO backups (server_id, server_name, database_name, engine, type, status, started_at, message, created_at)
           VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?)`
        );
        const created = [];
        for (const dbName of databases) {
          const info = insert.run(serverId, server.name, dbName, engine, type, ts, 'Backup en curso...', ts);
          created.push(db.prepare('SELECT * FROM backups WHERE id = ?').get(Number(info.lastInsertRowid)));
        }

        // Se lanza en segundo plano: la petición responde ya con las entradas en curso.
        processBackupQueue(
          created,
          {
            server,
            engine,
            dbHost: String(body.db_host || '').trim() || '127.0.0.1',
            dbPort,
            dbUser,
            dbPassword: String(body.db_password || ''),
            remoteDir,
            retentionDays,
            compress,
            type,
          },
          emitEvent
        ).catch((err) => console.error('[BACKUPS]', err));

        sendJson(res, 202, { ok: true, backups: created, remoteDir });
        return true;
      }

      // Detectar bases de datos disponibles en un servidor remoto vía SSH
      if (method === 'POST' && pathname === '/api/backups/discover') {
        const body = await readJsonBody(req);
        const serverId = toInt(body.server_id, null);
        const engine = String(body.engine || 'postgres').toLowerCase();
        const dbUser = String(body.db_user || '').trim();
        if (!serverId) {
          sendError(res, 400, 'Indica el servidor donde buscar bases de datos.');
          return true;
        }
        if (!ENGINES.has(engine)) {
          sendError(res, 400, `Motor de base de datos no válido: ${engine}`);
          return true;
        }
        if (!dbUser) {
          sendError(res, 400, 'El usuario de la base de datos es obligatorio.');
          return true;
        }
        const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(serverId);
        if (!server) {
          sendError(res, 404, 'Servidor no encontrado.');
          return true;
        }
        try {
          const result = await listRemoteDatabases({
            server,
            engine,
            dbHost: String(body.db_host || '').trim() || '127.0.0.1',
            dbPort: toInt(body.db_port, DEFAULT_PORTS[engine], 1, 65535),
            dbUser,
            dbPassword: String(body.db_password || ''),
          });
          sendJson(res, 200, { ok: true, databases: result.databases });
        } catch (err) {
          sendError(res, 502, err.message);
        }
        return true;
      }

      // --- TAREAS PROGRAMADAS DE BACKUP ---
      if (method === 'GET' && pathname === '/api/backup-schedules') {
        sendJson(res, 200, { ok: true, schedules: getAllBackupSchedules() });
        return true;
      }

      if (method === 'POST' && pathname === '/api/backup-schedules') {
        const body = await readJsonBody(req);
        const name = String(body.name || '').trim();
        const serverId = toInt(body.server_id, null);
        const engine = String(body.engine || 'postgres').toLowerCase();
        const dbUser = String(body.db_user || '').trim();
        const databases = (Array.isArray(body.databases) ? body.databases : String(body.databases || '').split(/[\n,]/))
          .map((d) => String(d || '').trim())
          .filter(Boolean);
        const frequency = String(body.frequency || 'daily').toLowerCase();

        if (!name) {
          sendError(res, 400, 'El nombre de la tarea programada es obligatorio.');
          return true;
        }
        if (!serverId) {
          sendError(res, 400, 'Selecciona un servidor para la tarea programada.');
          return true;
        }
        const server = db.prepare('SELECT id FROM servers WHERE id = ?').get(serverId);
        if (!server) {
          sendError(res, 404, 'Servidor no encontrado.');
          return true;
        }
        if (!ENGINES.has(engine)) {
          sendError(res, 400, `Motor de base de datos no válido: ${engine}`);
          return true;
        }
        if (!dbUser) {
          sendError(res, 400, 'El usuario de la base de datos es obligatorio.');
          return true;
        }
        if (databases.length === 0) {
          sendError(res, 400, 'Indica al menos una base de datos para respaldar.');
          return true;
        }
        if (!FREQUENCIES.has(frequency)) {
          sendError(res, 400, `Frecuencia no válida: ${frequency}`);
          return true;
        }

        const runTime = /^\d{1,2}:\d{2}$/.test(String(body.run_time || '').trim()) ? String(body.run_time).trim() : '02:00';
        const intervalHours = toInt(body.interval_hours, 24, 1, 720);
        const dayOfWeek = toInt(body.day_of_week, 1, 0, 6);
        const retentionDays = toInt(body.retention_days, 14, 0, 3650);
        const compress = body.compress === false ? 0 : 1;
        const enabled = body.enabled === false ? 0 : 1;
        const secret = getBackupSecret(
          (k, fb) => {
            const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(k);
            return r ? r.value : fb;
          },
          setSetting
        );
        const passwordEnc = encryptSecret(body.db_password || '', secret);
        const ts = nowIso();
        const nextRunAt = enabled
          ? computeNextRunAt({ frequency, run_time: runTime, interval_hours: intervalHours, day_of_week: dayOfWeek })
          : null;

        const info = db
          .prepare(
            `INSERT INTO backup_schedules
              (name, server_id, engine, db_host, db_port, db_user, db_password_enc, databases, remote_dir,
               frequency, interval_hours, run_time, day_of_week, retention_days, compress, enabled, next_run_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            name,
            serverId,
            engine,
            String(body.db_host || '').trim() || '127.0.0.1',
            toInt(body.db_port, DEFAULT_PORTS[engine], 1, 65535),
            dbUser,
            passwordEnc,
            JSON.stringify(databases),
            String(body.remote_dir || '').trim() || DEFAULT_REMOTE_DIR,
            frequency,
            intervalHours,
            runTime,
            dayOfWeek,
            retentionDays,
            compress,
            enabled,
            nextRunAt,
            ts,
            ts
          );
        const all = getAllBackupSchedules();
        emitEvent('backup_schedules_changed', { schedules: all });
        sendJson(res, 201, { ok: true, schedule: all.find((s) => s.id === Number(info.lastInsertRowid)) });
        return true;
      }

      const bksToggleMatch = matchRoute(pathname, '/api/backup-schedules/:id/toggle');
      if (bksToggleMatch && method === 'POST') {
        const id = Number.parseInt(bksToggleMatch.id, 10);
        const existing = db.prepare('SELECT * FROM backup_schedules WHERE id = ?').get(id);
        if (!existing) {
          sendError(res, 404, 'Tarea programada no encontrada.');
          return true;
        }
        const nextEnabled = existing.enabled ? 0 : 1;
        const nextRunAt = nextEnabled ? computeNextRunAt(existing) : null;
        db.prepare('UPDATE backup_schedules SET enabled = ?, next_run_at = ?, updated_at = ? WHERE id = ?').run(
          nextEnabled,
          nextRunAt,
          nowIso(),
          id
        );
        const all = getAllBackupSchedules();
        emitEvent('backup_schedules_changed', { schedules: all });
        sendJson(res, 200, { ok: true, schedule: all.find((s) => s.id === id) });
        return true;
      }

      const bksRunMatch = matchRoute(pathname, '/api/backup-schedules/:id/run');
      if (bksRunMatch && method === 'POST') {
        const id = Number.parseInt(bksRunMatch.id, 10);
        const existing = db.prepare('SELECT id FROM backup_schedules WHERE id = ?').get(id);
        if (!existing) {
          sendError(res, 404, 'Tarea programada no encontrada.');
          return true;
        }
        if (!backupScheduler) {
          sendError(res, 500, 'El programador de backups no está disponible.');
          return true;
        }
        try {
          const result = await backupScheduler.triggerSchedule(id, { type: 'manual' });
          sendJson(res, 202, { ok: true, backups: result.backups });
        } catch (err) {
          sendError(res, 409, err.message);
        }
        return true;
      }

      const bksMatch = matchRoute(pathname, '/api/backup-schedules/:id');
      if (bksMatch) {
        const id = Number.parseInt(bksMatch.id, 10);
        const existing = db.prepare('SELECT * FROM backup_schedules WHERE id = ?').get(id);
        if (!existing) {
          sendError(res, 404, 'Tarea programada no encontrada.');
          return true;
        }
        if (method === 'PUT') {
          const body = await readJsonBody(req);
          const name = body.name !== undefined ? String(body.name || '').trim() : existing.name;
          const serverId = body.server_id !== undefined ? toInt(body.server_id, null) : existing.server_id;
          const engine = body.engine !== undefined ? String(body.engine || '').toLowerCase() : existing.engine;
          const dbUser = body.db_user !== undefined ? String(body.db_user || '').trim() : existing.db_user;
          const frequency = body.frequency !== undefined ? String(body.frequency || '').toLowerCase() : existing.frequency;
          const databases =
            body.databases !== undefined
              ? (Array.isArray(body.databases) ? body.databases : String(body.databases || '').split(/[\n,]/))
                  .map((d) => String(d || '').trim())
                  .filter(Boolean)
              : parseJsonSafe(existing.databases, []);

          if (!name) {
            sendError(res, 400, 'El nombre de la tarea programada es obligatorio.');
            return true;
          }
          if (!serverId || !db.prepare('SELECT id FROM servers WHERE id = ?').get(serverId)) {
            sendError(res, 400, 'El servidor seleccionado no existe.');
            return true;
          }
          if (!ENGINES.has(engine)) {
            sendError(res, 400, `Motor de base de datos no válido: ${engine}`);
            return true;
          }
          if (!dbUser) {
            sendError(res, 400, 'El usuario de la base de datos es obligatorio.');
            return true;
          }
          if (!Array.isArray(databases) || databases.length === 0) {
            sendError(res, 400, 'Indica al menos una base de datos para respaldar.');
            return true;
          }
          if (!FREQUENCIES.has(frequency)) {
            sendError(res, 400, `Frecuencia no válida: ${frequency}`);
            return true;
          }

          let passwordEnc = existing.db_password_enc;
          if (body.clear_password) {
            passwordEnc = '';
          } else if (body.db_password !== undefined && String(body.db_password) !== '') {
            const secret = getBackupSecret(
              (k, fb) => {
                const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(k);
                return r ? r.value : fb;
              },
              setSetting
            );
            passwordEnc = encryptSecret(body.db_password, secret);
          }

          const runTime =
            body.run_time !== undefined && /^\d{1,2}:\d{2}$/.test(String(body.run_time).trim())
              ? String(body.run_time).trim()
              : existing.run_time || '02:00';
          const intervalHours =
            body.interval_hours !== undefined ? toInt(body.interval_hours, 24, 1, 720) : existing.interval_hours || 24;
          const dayOfWeek = body.day_of_week !== undefined ? toInt(body.day_of_week, 1, 0, 6) : existing.day_of_week ?? 1;
          const retentionDays =
            body.retention_days !== undefined ? toInt(body.retention_days, 14, 0, 3650) : existing.retention_days ?? 14;
          const compress = body.compress !== undefined ? (body.compress ? 1 : 0) : existing.compress ?? 1;
          const enabled = body.enabled !== undefined ? (body.enabled ? 1 : 0) : existing.enabled;
          const nextRunAt = enabled
            ? computeNextRunAt({ frequency, run_time: runTime, interval_hours: intervalHours, day_of_week: dayOfWeek })
            : null;

          db.prepare(
            `UPDATE backup_schedules SET
               name = ?, server_id = ?, engine = ?, db_host = ?, db_port = ?, db_user = ?, db_password_enc = ?,
               databases = ?, remote_dir = ?, frequency = ?, interval_hours = ?, run_time = ?, day_of_week = ?,
               retention_days = ?, compress = ?, enabled = ?, next_run_at = ?, updated_at = ?
             WHERE id = ?`
          ).run(
            name,
            serverId,
            engine,
            body.db_host !== undefined ? String(body.db_host || '').trim() || '127.0.0.1' : existing.db_host,
            body.db_port !== undefined ? toInt(body.db_port, DEFAULT_PORTS[engine], 1, 65535) : existing.db_port,
            dbUser,
            passwordEnc,
            JSON.stringify(databases),
            body.remote_dir !== undefined ? String(body.remote_dir || '').trim() || DEFAULT_REMOTE_DIR : existing.remote_dir,
            frequency,
            intervalHours,
            runTime,
            dayOfWeek,
            retentionDays,
            compress,
            enabled,
            nextRunAt,
            nowIso(),
            id
          );
          const all = getAllBackupSchedules();
          emitEvent('backup_schedules_changed', { schedules: all });
          sendJson(res, 200, { ok: true, schedule: all.find((s) => s.id === id) });
          return true;
        }
        if (method === 'DELETE') {
          db.prepare('DELETE FROM backup_schedules WHERE id = ?').run(id);
          emitEvent('backup_schedules_changed', { schedules: getAllBackupSchedules() });
          sendJson(res, 200, { ok: true });
          return true;
        }
      }

      const backupMatch = matchRoute(pathname, '/api/backups/:id');
      if (backupMatch && method === 'DELETE') {
        const id = Number.parseInt(backupMatch.id, 10);
        const existing = db.prepare('SELECT id FROM backups WHERE id = ?').get(id);
        if (!existing) {
          sendError(res, 404, 'Registro de backup no encontrado.');
          return true;
        }
        db.prepare('DELETE FROM backups WHERE id = ?').run(id);
        sendJson(res, 200, { ok: true });
        return true;
      }

      // --- MANTENIMIENTOS ---
      if (method === 'GET' && pathname === '/api/maintenances') {
        sendJson(res, 200, { ok: true, maintenances: getAllMaintenances() });
        return true;
      }

      if (method === 'POST' && pathname === '/api/maintenances') {
        const body = await readJsonBody(req);
        const title = String(body.title || '').trim();
        if (!title) {
          sendError(res, 400, 'El título del mantenimiento es obligatorio.');
          return true;
        }
        const ts = nowIso();
        const strategy = body.strategy === 'scheduled' ? 'scheduled' : 'manual';
        const info = db
          .prepare(
            `INSERT INTO maintenances
              (title, description, strategy, active, manual_enabled, start_time, end_time, created_at, updated_at)
             VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)`
          )
          .run(
            title,
            String(body.description || ''),
            strategy,
            body.manual_enabled ? 1 : 0,
            body.start_time || null,
            body.end_time || null,
            ts,
            ts
          );
        const id = Number(info.lastInsertRowid);
        const ins = db.prepare('INSERT OR IGNORE INTO maintenance_monitors (maintenance_id, monitor_id) VALUES (?, ?)');
        for (const mid of Array.isArray(body.monitorIds) ? body.monitorIds : []) {
          ins.run(id, Number(mid));
        }
        const all = getAllMaintenances();
        emitEvent('maintenances_changed', { maintenances: all });
        sendJson(res, 201, { ok: true, maintenance: all.find((m) => m.id === id) });
        return true;
      }

      const maintToggleMatch = matchRoute(pathname, '/api/maintenances/:id/toggle');
      if (maintToggleMatch && method === 'POST') {
        const id = Number.parseInt(maintToggleMatch.id, 10);
        const m = db.prepare('SELECT * FROM maintenances WHERE id = ?').get(id);
        if (!m) {
          sendError(res, 404, 'Ventana de mantenimiento no encontrada.');
          return true;
        }
        const nextManual = m.manual_enabled ? 0 : 1;
        db.prepare('UPDATE maintenances SET manual_enabled = ?, updated_at = ? WHERE id = ?').run(nextManual, nowIso(), id);
        const monIds = db
          .prepare('SELECT monitor_id FROM maintenance_monitors WHERE maintenance_id = ?')
          .all(id)
          .map((r) => r.monitor_id);
        for (const mid of monIds) {
          monitorEngine.runCheck(mid, { manual: true }).catch(() => {});
        }
        const all = getAllMaintenances();
        emitEvent('maintenances_changed', { maintenances: all });
        sendJson(res, 200, { ok: true, maintenance: all.find((item) => item.id === id) });
        return true;
      }

      const maintMatch = matchRoute(pathname, '/api/maintenances/:id');
      if (maintMatch) {
        const id = Number.parseInt(maintMatch.id, 10);
        const existing = db.prepare('SELECT * FROM maintenances WHERE id = ?').get(id);
        if (!existing) {
          sendError(res, 404, 'Mantenimiento no encontrado.');
          return true;
        }
        if (method === 'PUT') {
          const body = await readJsonBody(req);
          db.prepare(
            `UPDATE maintenances SET
               title = ?, description = ?, strategy = ?, active = ?, manual_enabled = ?,
               start_time = ?, end_time = ?, updated_at = ?
             WHERE id = ?`
          ).run(
            String(body.title || existing.title).trim(),
            body.description !== undefined ? String(body.description) : existing.description,
            body.strategy === 'scheduled' ? 'scheduled' : existing.strategy,
            body.active !== undefined ? (body.active ? 1 : 0) : existing.active,
            body.manual_enabled !== undefined ? (body.manual_enabled ? 1 : 0) : existing.manual_enabled,
            body.start_time !== undefined ? body.start_time || null : existing.start_time,
            body.end_time !== undefined ? body.end_time || null : existing.end_time,
            nowIso(),
            id
          );
          if (Array.isArray(body.monitorIds)) {
            db.prepare('DELETE FROM maintenance_monitors WHERE maintenance_id = ?').run(id);
            const ins = db.prepare('INSERT OR IGNORE INTO maintenance_monitors (maintenance_id, monitor_id) VALUES (?, ?)');
            for (const mid of body.monitorIds) ins.run(id, Number(mid));
          }
          const all = getAllMaintenances();
          emitEvent('maintenances_changed', { maintenances: all });
          sendJson(res, 200, { ok: true, maintenance: all.find((m) => m.id === id) });
          return true;
        }
        if (method === 'DELETE') {
          db.prepare('DELETE FROM maintenances WHERE id = ?').run(id);
          emitEvent('maintenances_changed', { maintenances: getAllMaintenances() });
          sendJson(res, 200, { ok: true });
          return true;
        }
      }

      // --- PÁGINAS DE ESTADO ---
      if (method === 'GET' && pathname === '/api/status-pages') {
        sendJson(res, 200, { ok: true, statusPages: getAllStatusPages() });
        return true;
      }

      if (method === 'POST' && pathname === '/api/status-pages') {
        const body = await readJsonBody(req);
        const title = String(body.title || '').trim();
        const slug = slugify(body.slug || title);
        if (!title) {
          sendError(res, 400, 'El título es obligatorio.');
          return true;
        }
        const ts = nowIso();
        const info = db
          .prepare(
            `INSERT INTO status_pages
              (slug, title, description, published, show_powered_by, theme, incident_title, incident_content, incident_style, incident_active, footer_text, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            slug,
            title,
            String(body.description || ''),
            body.published === false ? 0 : 1,
            body.show_powered_by === false ? 0 : 1,
            String(body.theme || 'auto'),
            String(body.incident_title || ''),
            String(body.incident_content || ''),
            String(body.incident_style || 'info'),
            body.incident_active ? 1 : 0,
            String(body.footer_text || ''),
            ts,
            ts
          );
        const id = Number(info.lastInsertRowid);
        if (Array.isArray(body.monitors)) {
          const ins = db.prepare(
            'INSERT INTO status_page_monitors (status_page_id, monitor_id, group_name, sort_order) VALUES (?, ?, ?, ?)'
          );
          body.monitors.forEach((m, idx) => {
            ins.run(id, Number(m.monitor_id || m.id), String(m.group_name || 'Servicios'), idx);
          });
        }
        syncPageDomains(id, body.domains);
        const all = getAllStatusPages();
        emitEvent('status_pages_changed', { statusPages: all });
        sendJson(res, 201, { ok: true, statusPage: all.find((p) => p.id === id) });
        return true;
      }

      const spMatch = matchRoute(pathname, '/api/status-pages/:id');
      if (spMatch) {
        const id = Number.parseInt(spMatch.id, 10);
        const existing = db.prepare('SELECT * FROM status_pages WHERE id = ?').get(id);
        if (!existing) {
          sendError(res, 404, 'Página de estado no encontrada.');
          return true;
        }
        if (method === 'PUT') {
          const body = await readJsonBody(req);
          const slug = body.slug !== undefined ? slugify(body.slug) : existing.slug;
          db.prepare(
            `UPDATE status_pages SET
               slug = ?, title = ?, description = ?, published = ?, show_powered_by = ?, theme = ?,
               incident_title = ?, incident_content = ?, incident_style = ?, incident_active = ?,
               footer_text = ?, updated_at = ?
             WHERE id = ?`
          ).run(
            slug,
            String(body.title || existing.title).trim(),
            body.description !== undefined ? String(body.description) : existing.description,
            body.published !== undefined ? (body.published ? 1 : 0) : existing.published,
            body.show_powered_by !== undefined ? (body.show_powered_by ? 1 : 0) : existing.show_powered_by,
            String(body.theme || existing.theme),
            body.incident_title !== undefined ? String(body.incident_title) : existing.incident_title,
            body.incident_content !== undefined ? String(body.incident_content) : existing.incident_content,
            String(body.incident_style || existing.incident_style),
            body.incident_active !== undefined ? (body.incident_active ? 1 : 0) : existing.incident_active,
            body.footer_text !== undefined ? String(body.footer_text) : existing.footer_text,
            nowIso(),
            id
          );
          if (Array.isArray(body.monitors)) {
            db.prepare('DELETE FROM status_page_monitors WHERE status_page_id = ?').run(id);
            const ins = db.prepare(
              'INSERT INTO status_page_monitors (status_page_id, monitor_id, group_name, sort_order) VALUES (?, ?, ?, ?)'
            );
            body.monitors.forEach((m, idx) => {
              ins.run(id, Number(m.monitor_id || m.id), String(m.group_name || 'Servicios'), idx);
            });
          }
          syncPageDomains(id, body.domains);
          const all = getAllStatusPages();
          emitEvent('status_pages_changed', { statusPages: all });
          sendJson(res, 200, { ok: true, statusPage: all.find((p) => p.id === id) });
          return true;
        }
        if (method === 'DELETE') {
          db.prepare('DELETE FROM status_pages WHERE id = ?').run(id);
          emitEvent('status_pages_changed', { statusPages: getAllStatusPages() });
          sendJson(res, 200, { ok: true });
          return true;
        }
      }

      // --- CONFIGURACIÓN ---
      if (method === 'GET' && pathname === '/api/settings') {
        sendJson(res, 200, { ok: true, settings: getAllSettings() });
        return true;
      }

      if (method === 'PUT' && pathname === '/api/settings') {
        const body = await readJsonBody(req);
        const allowed = ['app_name', 'keep_data_days', 'default_theme', 'primary_base_url', 'auth_enabled'];
        for (const key of allowed) {
          if (body[key] !== undefined) {
            setSetting(key, key === 'auth_enabled' ? (body[key] ? '1' : '0') : String(body[key]));
          }
        }
        sendJson(res, 200, { ok: true, settings: getAllSettings() });
        return true;
      }

      if (method === 'POST' && pathname === '/api/settings/password') {
        if (!sessionUser) {
          sendError(res, 400, 'No hay una sesión de usuario activa para cambiar la contraseña.');
          return true;
        }
        const body = await readJsonBody(req);
        updateUserPassword(sessionUser.id, body.currentPassword, body.newPassword);
        sendJson(res, 200, { ok: true });
        return true;
      }

      if (method === 'POST' && pathname === '/api/settings/prune') {
        const body = await readJsonBody(req).catch(() => ({}));
        const keepDays = toInt(body.days, toInt(getAllSettings().keep_data_days, 30, 1, 3650), 1, 3650);
        const deleted = pruneOldHeartbeats(keepDays);
        sendJson(res, 200, { ok: true, deleted });
        return true;
      }

      if (method === 'POST' && pathname === '/api/settings/seed') {
        const result = seedSampleData(monitorEngine);
        emitEvent('bootstrap_refresh', {});
        sendJson(res, 200, { ok: true, ...result });
        return true;
      }

      // --- RESPALDO / IMPORTACIÓN ---
      if (method === 'GET' && pathname === '/api/backup/export') {
        const backup = {
          version: '1.0',
          exportedAt: nowIso(),
          settings: getAllSettings(),
          tags: db.prepare('SELECT * FROM tags').all(),
          servers: db
            .prepare('SELECT * FROM servers')
            .all()
            .map(({ ssh_password_enc, ...rest }) => rest),
          monitors: db.prepare('SELECT * FROM monitors').all(),
          monitorTags: db.prepare('SELECT * FROM monitor_tags').all(),
          notifications: db.prepare('SELECT * FROM notifications').all(),
          monitorNotifications: db.prepare('SELECT * FROM monitor_notifications').all(),
          maintenances: db.prepare('SELECT * FROM maintenances').all(),
          maintenanceMonitors: db.prepare('SELECT * FROM maintenance_monitors').all(),
          statusPages: db.prepare('SELECT * FROM status_pages').all(),
          statusPageMonitors: db.prepare('SELECT * FROM status_page_monitors').all(),
          statusPageDomains: db.prepare('SELECT * FROM status_page_domains').all(),
        };
        sendJson(res, 200, backup, {
          'Content-Disposition': `attachment; filename="kumapanel-backup-${new Date().toISOString().slice(0, 10)}.json"`,
        });
        return true;
      }

      if (method === 'POST' && pathname === '/api/backup/import') {
        const body = await readJsonBody(req, 10 * 1024 * 1024);
        if (!body || !Array.isArray(body.monitors)) {
          sendError(res, 400, 'Archivo de respaldo inválido.');
          return true;
        }
        const ts = nowIso();
        let importedMonitors = 0;
        for (const m of body.monitors) {
          if (!m.name || !MONITOR_TYPES.has(m.type)) continue;
          db.prepare(
            `INSERT INTO monitors
              (name, type, url, hostname, port, method, expected_status, keyword, json_path, json_operator, json_expected,
               dns_record_type, docker_container, headers, body, ignore_tls, check_tls, tls_warn_days, interval_sec,
               timeout_sec, max_retries, retry_interval_sec, active, push_token, description, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            String(m.name),
            m.type,
            m.url || '',
            m.hostname || '',
            m.port ?? null,
            m.method || 'GET',
            m.expected_status || '200-299',
            m.keyword || '',
            m.json_path || '',
            m.json_operator || '==',
            m.json_expected || '',
            m.dns_record_type || 'A',
            m.docker_container || '',
            sanitizeJsonString(m.headers, '{}'),
            m.body || '',
            m.ignore_tls ? 1 : 0,
            m.check_tls === 0 || m.check_tls === false ? 0 : 1,
            toInt(m.tls_warn_days, 14, 1, 365),
            toInt(m.interval_sec, 60, 10, 86400),
            toInt(m.timeout_sec, 15, 2, 120),
            toInt(m.max_retries, 2, 0, 10),
            toInt(m.retry_interval_sec, 15, 5, 300),
            0, // Pausados por seguridad al importar
            m.type === 'push' ? generatePushToken() : null,
            m.description || '',
            ts,
            ts
          );
          importedMonitors += 1;
        }
        emitEvent('bootstrap_refresh', {});
        sendJson(res, 200, { ok: true, importedMonitors });
        return true;
      }

      return false;
    } catch (err) {
      if (err?.message === 'INVALID_JSON') {
        sendError(res, 400, 'El cuerpo de la petición no es un JSON válido.');
        return true;
      }
      if (err?.message === 'PAYLOAD_TOO_LARGE') {
        sendError(res, 413, 'El contenido enviado excede el límite permitido.');
        return true;
      }
      if (String(err?.message || '').includes('UNIQUE constraint failed')) {
        sendError(res, 409, 'Ya existe un registro con ese identificador o nombre único.');
        return true;
      }
      console.error(`[API ${method} ${pathname}]`, err);
      sendError(res, 500, 'Error interno del servidor.');
      return true;
    }
  };
}

module.exports = {
  createApiHandler,
  getPublicStatusPage,
  getStatusPageSlugByHost,
  normalizeHost,
};
