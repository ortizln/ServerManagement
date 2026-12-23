'use strict';

const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const dgram = require('node:dgram');
const dns = require('node:dns').promises;
const { execFile } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { getDb, getSetting, pruneOldHeartbeats } = require('./db');
const { MONITOR_STATUS } = require('./config');
const { dispatchMonitorNotification } = require('./notifications');
const {
  isStatusCodeAccepted,
  isSafeHostname,
  isSafeContainerName,
  parseJsonSafe,
  nowIso,
} = require('./utils');

function isMonitorInMaintenance(monitorId, now = new Date()) {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT m.*
       FROM maintenances m
       JOIN maintenance_monitors mm ON mm.maintenance_id = m.id
       WHERE mm.monitor_id = ? AND m.active = 1`
    )
    .all(monitorId);

  const nowMs = now.getTime();
  for (const m of rows) {
    if (m.strategy === 'manual' && Number(m.manual_enabled) === 1) {
      return { active: true, maintenance: m };
    }
    if (m.strategy === 'scheduled' && m.start_time && m.end_time) {
      const start = Date.parse(m.start_time);
      const end = Date.parse(m.end_time);
      if (Number.isFinite(start) && Number.isFinite(end) && nowMs >= start && nowMs <= end) {
        return { active: true, maintenance: m };
      }
    }
  }
  return { active: false, maintenance: null };
}

function resolveJsonPath(obj, expr) {
  const pathStr = String(expr || '').trim();
  if (!pathStr) return { found: true, value: obj };
  const tokens = pathStr
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .map((t) => t.trim())
    .filter(Boolean);

  let current = obj;
  for (const token of tokens) {
    if (current === null || current === undefined || typeof current !== 'object') {
      return { found: false, value: undefined };
    }
    if (!Object.prototype.hasOwnProperty.call(current, token)) {
      return { found: false, value: undefined };
    }
    current = current[token];
  }
  return { found: true, value: current };
}

function evaluateJsonAssertion(found, actual, operator = '==', expectedRaw = '') {
  const op = String(operator || '==').trim();
  if (op === 'exists') return found && actual !== null && actual !== undefined;

  if (!found) return false;

  const actualStr = typeof actual === 'object' ? JSON.stringify(actual) : String(actual);
  const expectedStr = String(expectedRaw ?? '');

  switch (op) {
    case '==':
      return actualStr === expectedStr;
    case '!=':
      return actualStr !== expectedStr;
    case 'contains':
      return actualStr.toLowerCase().includes(expectedStr.toLowerCase());
    case '>': {
      const a = Number(actual);
      const b = Number(expectedRaw);
      return Number.isFinite(a) && Number.isFinite(b) && a > b;
    }
    case '<': {
      const a = Number(actual);
      const b = Number(expectedRaw);
      return Number.isFinite(a) && Number.isFinite(b) && a < b;
    }
    default:
      return actualStr === expectedStr;
  }
}

function checkHttpOnce(targetUrl, monitor, timeoutMs, redirectsLeft = 5, { returnBody = false } = {}) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch {
      resolve({
        ok: false,
        pingMs: null,
        statusCode: null,
        msg: 'URL inválida',
        tls: null,
      });
      return;
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      resolve({
        ok: false,
        pingMs: null,
        statusCode: null,
        msg: `Protocolo no soportado: ${parsed.protocol}`,
        tls: null,
      });
      return;
    }

    const start = performance.now();
    const isHttps = parsed.protocol === 'https:';
    const client = isHttps ? https : http;
    const rawHeaders = parseJsonSafe(monitor.headers, {});
    const headers = {
      'User-Agent': 'KumaPanel/1.0 (+server-monitor)',
      Accept: '*/*',
      ...(typeof rawHeaders === 'object' && rawHeaders ? rawHeaders : {}),
    };

    const method = String(monitor.method || 'GET').toUpperCase();
    const bodyText = monitor.body ? String(monitor.body) : '';
    if (bodyText && ['POST', 'PUT', 'PATCH'].includes(method) && !headers['Content-Length']) {
      headers['Content-Length'] = Buffer.byteLength(bodyText);
    }

    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const req = client.request(
      parsed,
      {
        method,
        headers,
        timeout: timeoutMs,
        rejectUnauthorized: !monitor.ignore_tls,
      },
      (res) => {
        const statusCode = res.statusCode || 0;
        let tls = null;

        if (isHttps && monitor.check_tls && res.socket && typeof res.socket.getPeerCertificate === 'function') {
          try {
            const cert = res.socket.getPeerCertificate(false);
            if (cert && cert.valid_to) {
              const expDate = new Date(cert.valid_to);
              if (!Number.isNaN(expDate.getTime())) {
                const daysLeft = Math.floor((expDate.getTime() - Date.now()) / (1000 * 60 * 60 * 24));
                const issuer =
                  cert.issuer?.O || cert.issuer?.CN || (typeof cert.issuer === 'string' ? cert.issuer : 'Desconocido');
                tls = {
                  daysLeft,
                  expiresAt: expDate.toISOString(),
                  issuer: String(issuer).slice(0, 120),
                };
              }
            }
          } catch {
            // No bloquear si el certificado no puede leerse
          }
        }

        // Manejar redirecciones 3xx
        if ([301, 302, 303, 307, 308].includes(statusCode) && res.headers.location && redirectsLeft > 0) {
          res.resume();
          try {
            const nextUrl = new URL(res.headers.location, targetUrl).toString();
            done(checkHttpOnce(nextUrl, monitor, timeoutMs, redirectsLeft - 1, { returnBody }));
            return;
          } catch {
            // Continuar con evaluación normal
          }
        }

        const chunks = [];
        let bytes = 0;
        const maxBody = 512 * 1024;
        res.on('data', (chunk) => {
          if (bytes < maxBody) {
            chunks.push(chunk);
            bytes += chunk.length;
          }
        });

        res.on('end', () => {
          const pingMs = Math.round((performance.now() - start) * 10) / 10;
          const bodyStr = Buffer.concat(chunks).toString('utf8');
          const statusOk = isStatusCodeAccepted(statusCode, monitor.expected_status);
          if (!statusOk) {
            done({
              ok: false,
              pingMs,
              statusCode,
              msg: `HTTP ${statusCode} (esperado: ${monitor.expected_status || '200-299'})`,
              tls,
              bodyText: returnBody ? bodyStr : undefined,
            });
            return;
          }

          const keyword = String(monitor.keyword || '').trim();
          if (keyword && monitor.type !== 'json-query') {
            if (!bodyStr.toLowerCase().includes(keyword.toLowerCase())) {
              done({
                ok: false,
                pingMs,
                statusCode,
                msg: `HTTP ${statusCode} · Palabra clave no encontrada: "${keyword}"`,
                tls,
                bodyText: returnBody ? bodyStr : undefined,
              });
              return;
            }
          }

          const warnDays = Number(monitor.tls_warn_days);
          let okMsg = `HTTP ${statusCode} OK`;
          if (tls && Number.isFinite(warnDays) && warnDays > 0 && tls.daysLeft <= warnDays) {
            okMsg += ` · ⚠ SSL vence en ${tls.daysLeft}d`;
          }

          done({
            ok: true,
            pingMs,
            statusCode,
            msg: okMsg,
            tls,
            bodyText: returnBody ? bodyStr : undefined,
          });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error(`Tiempo de espera agotado (${Math.round(timeoutMs / 1000)}s)`));
    });

    req.on('error', (err) => {
      const pingMs = Math.round((performance.now() - start) * 10) / 10;
      done({
        ok: false,
        pingMs,
        statusCode: null,
        msg: err?.message || 'Error de conexión HTTP',
        tls: null,
      });
    });

    if (bodyText && ['POST', 'PUT', 'PATCH'].includes(method)) {
      req.write(bodyText);
    }
    req.end();
  });
}

function checkTcp(monitor, timeoutMs) {
  return new Promise((resolve) => {
    const host = String(monitor.hostname || '').trim();
    const port = Number.parseInt(monitor.port, 10);
    if (!host || !Number.isFinite(port) || port < 1 || port > 65535) {
      resolve({ ok: false, pingMs: null, msg: 'Host o puerto TCP inválido' });
      return;
    }

    const start = performance.now();
    const socket = net.createConnection({ host, port });
    let settled = false;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };

    socket.setTimeout(timeoutMs);

    socket.on('connect', () => {
      const pingMs = Math.round((performance.now() - start) * 10) / 10;
      finish({ ok: true, pingMs, msg: `TCP ${host}:${port} abierto` });
    });

    socket.on('timeout', () => {
      finish({ ok: false, pingMs: null, msg: `Timeout TCP hacia ${host}:${port}` });
    });

    socket.on('error', (err) => {
      finish({ ok: false, pingMs: null, msg: err?.message || `No se pudo conectar a ${host}:${port}` });
    });
  });
}

function checkPing(monitor, timeoutMs) {
  return new Promise((resolve) => {
    const host = String(monitor.hostname || '').trim();
    if (!isSafeHostname(host)) {
      resolve({ ok: false, pingMs: null, msg: 'Hostname o IP inválida para Ping' });
      return;
    }

    const isWin = process.platform === 'win32';
    const args = isWin
      ? ['-n', '1', '-w', String(Math.max(1000, timeoutMs)), host]
      : ['-c', '1', '-W', String(Math.max(1, Math.ceil(timeoutMs / 1000))), host];

    const start = performance.now();
    execFile('ping', args, { timeout: timeoutMs + 2000, windowsHide: true }, (err, stdout, stderr) => {
      const wallMs = Math.round((performance.now() - start) * 10) / 10;
      const out = `${stdout || ''}\n${stderr || ''}`;
      if (err) {
        resolve({ ok: false, pingMs: null, msg: `Sin respuesta ICMP de ${host}` });
        return;
      }

      // Soporta inglés y español: time=14ms, time<1ms, tiempo=14ms, tiempo<1ms
      const match = out.match(/(?:time|tiempo)\s*[=<]\s*([\d.]+)\s*ms/i);
      const pingMs = match ? Number.parseFloat(match[1]) : wallMs;
      resolve({ ok: true, pingMs: Math.round(pingMs * 10) / 10, msg: `Ping OK (${Math.round(pingMs)} ms)` });
    });
  });
}

async function checkDns(monitor, timeoutMs) {
  const host = String(monitor.hostname || '').trim();
  const recordType = String(monitor.dns_record_type || 'A').toUpperCase();
  if (!isSafeHostname(host)) {
    return { ok: false, pingMs: null, msg: 'Hostname inválido para DNS' };
  }

  const start = performance.now();
  let timer;
  try {
    const records = await Promise.race([
      dns.resolve(host, recordType),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Tiempo de espera DNS agotado')), timeoutMs);
      }),
    ]);
    const pingMs = Math.round((performance.now() - start) * 10) / 10;
    const preview = Array.isArray(records)
      ? records
          .slice(0, 3)
          .map((r) => (typeof r === 'string' ? r : r.exchange || JSON.stringify(r)))
          .join(', ')
      : String(records);
    return { ok: true, pingMs, msg: `DNS ${recordType}: ${preview || 'resuelto'}` };
  } catch (err) {
    return { ok: false, pingMs: null, msg: err?.message || `Error DNS ${recordType}` };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function checkDocker(monitor, timeoutMs) {
  return new Promise((resolve) => {
    const container = String(monitor.docker_container || monitor.hostname || '').trim();
    if (!isSafeContainerName(container)) {
      resolve({ ok: false, pingMs: null, msg: 'Nombre de contenedor Docker inválido' });
      return;
    }
    const start = performance.now();
    execFile(
      'docker',
      ['inspect', '-f', '{{.State.Status}}', container],
      { timeout: Math.min(timeoutMs, 10000), windowsHide: true },
      (err, stdout, stderr) => {
        const pingMs = Math.round((performance.now() - start) * 10) / 10;
        if (err) {
          const text = String(stderr || err.message || '').trim();
          if (err.code === 'ENOENT') {
            resolve({ ok: false, pingMs: null, msg: 'Docker CLI no está instalado en este host' });
          } else {
            resolve({ ok: false, pingMs: null, msg: text.slice(0, 140) || `Contenedor "${container}" no encontrado` });
          }
          return;
        }
        const status = String(stdout || '').trim().toLowerCase();
        if (status === 'running') {
          resolve({ ok: true, pingMs, msg: `Contenedor "${container}" en ejecución` });
        } else {
          resolve({ ok: false, pingMs, msg: `Contenedor "${container}" en estado: ${status || 'desconocido'}` });
        }
      }
    );
  });
}

function normalizeWebSocketUrl(raw) {
  let value = String(raw || '').trim();
  if (/^https:\/\//i.test(value)) value = value.replace(/^https:/i, 'wss:');
  else if (/^http:\/\//i.test(value)) value = value.replace(/^http:/i, 'ws:');
  return value;
}

function checkWebSocket(monitor, timeoutMs) {
  return new Promise((resolve) => {
    if (typeof WebSocket === 'undefined') {
      resolve({ ok: false, pingMs: null, msg: 'WebSocket no disponible en esta versión de Node.js' });
      return;
    }
    const url = normalizeWebSocketUrl(monitor.url);
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      resolve({ ok: false, pingMs: null, msg: 'URL WebSocket inválida' });
      return;
    }
    if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
      resolve({ ok: false, pingMs: null, msg: `Protocolo no soportado: ${parsed.protocol} (usa ws:// o wss://)` });
      return;
    }

    const keyword = String(monitor.keyword || '').trim().toLowerCase();
    const start = performance.now();
    let ws = null;
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws?.close();
      } catch {
        // ignore
      }
      resolve(result);
    };
    const timer = setTimeout(() => {
      finish({ ok: false, pingMs: null, msg: `Timeout WebSocket (${Math.round(timeoutMs / 1000)}s)` });
    }, timeoutMs);

    try {
      ws = new WebSocket(url);
    } catch (err) {
      clearTimeout(timer);
      resolve({ ok: false, pingMs: null, msg: err?.message || 'No se pudo crear la conexión WebSocket' });
      return;
    }

    ws.onopen = () => {
      const pingMs = Math.round((performance.now() - start) * 10) / 10;
      if (monitor.body) {
        try {
          ws.send(String(monitor.body));
        } catch {
          // El mensaje de prueba es opcional
        }
      }
      if (!keyword) {
        finish({ ok: true, pingMs, msg: `WebSocket ${parsed.host} conectado` });
      }
    };

    ws.onmessage = (event) => {
      if (!keyword) return;
      const text = typeof event.data === 'string' ? event.data : String(event.data || '');
      const pingMs = Math.round((performance.now() - start) * 10) / 10;
      if (text.toLowerCase().includes(keyword)) {
        finish({ ok: true, pingMs, msg: `WebSocket OK: recibido "${keyword}"` });
      } else {
        finish({ ok: false, pingMs, msg: `Mensaje recibido sin la palabra clave "${keyword}"` });
      }
    };

    ws.onerror = () => {
      finish({ ok: false, pingMs: null, msg: `Error de conexión WebSocket con ${parsed.host}` });
    };

    ws.onclose = () => {
      finish({ ok: false, pingMs: null, msg: `WebSocket cerrado por ${parsed.host} antes de la verificación` });
    };
  });
}

const A2S_INFO_REQUEST = Buffer.concat([
  Buffer.from([0xff, 0xff, 0xff, 0xff, 0x54]),
  Buffer.from('Source Engine Query\0', 'utf8'),
]);

function readNullTerminated(buffer, from) {
  const end = buffer.indexOf(0, from);
  return { value: buffer.slice(from, end === -1 ? buffer.length : end).toString('utf8'), next: end + 1 };
}

function checkSteam(monitor, timeoutMs) {
  return new Promise((resolve) => {
    const host = String(monitor.hostname || '').trim();
    const port = Number.parseInt(monitor.port, 10) || 27015;
    if (!isSafeHostname(host) || port < 1 || port > 65535) {
      resolve({ ok: false, pingMs: null, msg: 'Hostname o puerto Steam inválidos' });
      return;
    }

    const start = performance.now();
    const socket = dgram.createSocket('udp4');
    let settled = false;
    let challenge = null;
    let timer = null;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        socket.close();
      } catch {
        // ignore
      }
      resolve(result);
    };
    const arm = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        finish({ ok: false, pingMs: null, msg: `Timeout Steam (${Math.round(timeoutMs / 1000)}s) hacia ${host}:${port}` });
      }, timeoutMs);
    };

    const send = (payload) => {
      try {
        socket.send(payload, port, host);
      } catch (err) {
        finish({ ok: false, pingMs: null, msg: err?.message || 'No se pudo enviar la consulta Steam' });
      }
    };

    socket.on('message', (data) => {
      if (data.length < 6) return;
      const type = data[4];

      // Algunos servidores exigen challenge antes de responder A2S_INFO
      if (type === 0x41 && data.length >= 9 && !challenge) {
        challenge = data.subarray(5, 9);
        arm();
        send(Buffer.concat([A2S_INFO_REQUEST, challenge]));
        return;
      }

      if (type !== 0x49 && type !== 0x6d) return;
      let cursor = 6; // header (4) + tipo (1) + versión (1)
      const name = readNullTerminated(data, cursor);
      if (name.next <= 0) return;
      cursor = name.next;
      const mapInfo = readNullTerminated(data, cursor);
      cursor = mapInfo.next;
      const folder = readNullTerminated(data, cursor);
      cursor = folder.next;
      const game = readNullTerminated(data, cursor);
      cursor = game.next + 2; // AppID (short)
      const players = data[cursor];
      const maxPlayers = data[cursor + 1];
      const pingMs = Math.round((performance.now() - start) * 10) / 10;
      const detail = Number.isFinite(players) && Number.isFinite(maxPlayers) ? ` · ${players}/${maxPlayers} jugadores` : '';
      const gameLabel = game.value && game.value !== name.value ? ` · ${game.value}` : '';
      finish({
        ok: true,
        pingMs,
        msg: `Steam OK: ${name.value || 'servidor'}${gameLabel}${detail}`,
      });
    });

    socket.on('error', (err) => {
      finish({ ok: false, pingMs: null, msg: err?.message || `Error UDP hacia ${host}:${port}` });
    });

    arm();
    send(A2S_INFO_REQUEST);
  });
}

function computeGroupStatus(groupId) {
  const db = getDb();
  const children = db
    .prepare('SELECT id, active FROM monitors WHERE parent_id = ?')
    .all(groupId)
    .filter((c) => c.active === 1);

  if (children.length === 0) {
    return { status: MONITOR_STATUS.UP, msg: 'Grupo sin monitores activos' };
  }

  let downCount = 0;
  let maintCount = 0;
  let pendingCount = 0;

  for (const child of children) {
    const last = db
      .prepare('SELECT status FROM heartbeats WHERE monitor_id = ? ORDER BY time DESC, id DESC LIMIT 1')
      .get(child.id);
    if (!last) {
      pendingCount += 1;
    } else if (last.status === MONITOR_STATUS.DOWN) {
      downCount += 1;
    } else if (last.status === MONITOR_STATUS.MAINTENANCE) {
      maintCount += 1;
    } else if (last.status === MONITOR_STATUS.PENDING) {
      pendingCount += 1;
    }
  }

  if (downCount > 0) {
    return {
      status: MONITOR_STATUS.DOWN,
      msg: `${downCount} de ${children.length} monitores caídos`,
    };
  }
  if (maintCount === children.length) {
    return { status: MONITOR_STATUS.MAINTENANCE, msg: 'Todos los servicios en mantenimiento' };
  }
  if (pendingCount > 0) {
    return { status: MONITOR_STATUS.PENDING, msg: `${pendingCount} de ${children.length} verificando` };
  }
  return { status: MONITOR_STATUS.UP, msg: `${children.length}/${children.length} operativos` };
}

class MonitorEngine {
  constructor({ emitEvent }) {
    this.emitEvent = emitEvent || (() => {});
    this.timers = new Map();
    this.retryCounts = new Map();
    this.runningChecks = new Set();
    this.pruneTimer = null;
  }

  start() {
    this.stop();
    const db = getDb();
    const monitors = db.prepare('SELECT * FROM monitors WHERE active = 1').all();
    for (const m of monitors) {
      this.scheduleMonitor(m, 500 + Math.floor(Math.random() * 1500));
    }

    // Limpieza automática cada 6 horas
    this.pruneTimer = setInterval(() => {
      try {
        const keepDays = Number.parseInt(getSetting('keep_data_days', '30'), 10) || 30;
        pruneOldHeartbeats(keepDays);
      } catch (err) {
        console.error('[prune] Error limpiando heartbeats antiguos:', err.message);
      }
    }, 6 * 60 * 60 * 1000);
    if (this.pruneTimer.unref) this.pruneTimer.unref();
  }

  stop() {
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();
    if (this.pruneTimer) {
      clearInterval(this.pruneTimer);
      this.pruneTimer = null;
    }
  }

  unscheduleMonitor(monitorId) {
    const id = Number(monitorId);
    const existing = this.timers.get(id);
    if (existing) {
      clearTimeout(existing);
      this.timers.delete(id);
    }
    this.retryCounts.delete(id);
  }

  scheduleMonitor(monitor, delayMs = null) {
    this.unscheduleMonitor(monitor.id);
    if (!monitor.active) return;

    const intervalMs = Math.max(10, Number(monitor.interval_sec) || 60) * 1000;
    const nextDelay = delayMs !== null ? delayMs : intervalMs;

    const timer = setTimeout(async () => {
      try {
        await this.runCheck(monitor.id);
      } catch (err) {
        console.error(`[monitor ${monitor.id}] error inesperado:`, err.message);
      }
    }, nextDelay);
    if (timer.unref) timer.unref();
    this.timers.set(Number(monitor.id), timer);
  }

  recordHeartbeat(monitor, { status, pingMs = null, msg = '', statusCode = null, tls = null, forceImportant = false }) {
    const db = getDb();
    const prev = db
      .prepare('SELECT status FROM heartbeats WHERE monitor_id = ? ORDER BY time DESC, id DESC LIMIT 1')
      .get(monitor.id);

    const isTransition = !prev ? status === MONITOR_STATUS.DOWN : prev.status !== status;
    const important = forceImportant || isTransition ? 1 : 0;
    const time = nowIso();

    const info = db
      .prepare(
        `INSERT INTO heartbeats
          (monitor_id, status, ping_ms, msg, status_code, tls_days_left, tls_expires_at, tls_issuer, important, time)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        monitor.id,
        status,
        pingMs !== null && Number.isFinite(pingMs) ? Math.round(pingMs * 10) / 10 : null,
        String(msg || '').slice(0, 300),
        statusCode ?? null,
        tls?.daysLeft ?? null,
        tls?.expiresAt ?? null,
        tls?.issuer ?? null,
        important,
        time
      );

    const heartbeat = {
      id: Number(info.lastInsertRowid),
      monitor_id: monitor.id,
      status,
      ping_ms: pingMs !== null && Number.isFinite(pingMs) ? Math.round(pingMs * 10) / 10 : null,
      msg: String(msg || '').slice(0, 300),
      status_code: statusCode ?? null,
      tls_days_left: tls?.daysLeft ?? null,
      tls_expires_at: tls?.expiresAt ?? null,
      tls_issuer: tls?.issuer ?? null,
      important,
      time,
    };

    const stats = this.getMonitorStats(monitor.id);
    this.emitEvent('heartbeat', {
      monitorId: monitor.id,
      heartbeat,
      stats,
    });

    // Disparar alertas solo en transiciones reales UP <-> DOWN (no PENDING ni MAINTENANCE)
    if (prev && prev.status !== status) {
      if (status === MONITOR_STATUS.DOWN) {
        dispatchMonitorNotification(monitor, 'down', heartbeat.msg || 'El servicio no responde', heartbeat.ping_ms, (log) =>
          this.emitEvent('notification_log', log)
        ).catch(() => {});
      } else if (prev.status === MONITOR_STATUS.DOWN && status === MONITOR_STATUS.UP) {
        dispatchMonitorNotification(monitor, 'up', `Servicio recuperado: ${heartbeat.msg}`, heartbeat.ping_ms, (log) =>
          this.emitEvent('notification_log', log)
        ).catch(() => {});
      }
    } else if (!prev && status === MONITOR_STATUS.DOWN) {
      dispatchMonitorNotification(monitor, 'down', heartbeat.msg || 'El servicio no responde', heartbeat.ping_ms, (log) =>
        this.emitEvent('notification_log', log)
      ).catch(() => {});
    }

    // Recalcular grupo padre si existe
    if (monitor.parent_id) {
      this.refreshGroup(monitor.parent_id);
    }

    return heartbeat;
  }

  refreshGroup(groupId) {
    const db = getDb();
    const group = db.prepare('SELECT * FROM monitors WHERE id = ? AND type = ?').get(groupId, 'group');
    if (!group || !group.active) return;

    const maint = isMonitorInMaintenance(group.id);
    if (maint.active) {
      this.recordHeartbeat(group, {
        status: MONITOR_STATUS.MAINTENANCE,
        msg: `En mantenimiento: ${maint.maintenance.title}`,
      });
      return;
    }

    const result = computeGroupStatus(group.id);
    this.recordHeartbeat(group, { status: result.status, msg: result.msg });
  }

  async runCheck(monitorId, { manual = false } = {}) {
    const id = Number(monitorId);
    if (this.runningChecks.has(id)) return null;
    const db = getDb();
    const monitor = db.prepare('SELECT * FROM monitors WHERE id = ?').get(id);
    if (!monitor) {
      this.unscheduleMonitor(id);
      return null;
    }
    if (!monitor.active && !manual) {
      this.unscheduleMonitor(id);
      return null;
    }

    this.runningChecks.add(id);
    let nextDelayMs = Math.max(10, Number(monitor.interval_sec) || 60) * 1000;

    try {
      const maint = isMonitorInMaintenance(id);
      if (maint.active) {
        const hb = this.recordHeartbeat(monitor, {
          status: MONITOR_STATUS.MAINTENANCE,
          msg: `Mantenimiento: ${maint.maintenance.title}`,
        });
        return hb;
      }

      if (monitor.type === 'group') {
        const result = computeGroupStatus(id);
        return this.recordHeartbeat(monitor, { status: result.status, msg: result.msg });
      }

      if (monitor.type === 'push') {
        const last = db
          .prepare('SELECT time, status FROM heartbeats WHERE monitor_id = ? ORDER BY time DESC, id DESC LIMIT 1')
          .get(id);
        const graceMs = Math.max((Number(monitor.interval_sec) || 60) * 1500, (Number(monitor.interval_sec) || 60) * 1000 + 15000);
        if (!last) {
          return this.recordHeartbeat(monitor, {
            status: MONITOR_STATUS.PENDING,
            msg: 'Esperando primer heartbeat push',
          });
        }
        const elapsed = Date.now() - Date.parse(last.time);
        if (elapsed > graceMs) {
          return this.recordHeartbeat(monitor, {
            status: MONITOR_STATUS.DOWN,
            msg: `Sin señal push en ${Math.round(elapsed / 1000)}s`,
          });
        }
        return last;
      }

      const timeoutMs = Math.max(2, Number(monitor.timeout_sec) || 15) * 1000;
      let result;

      switch (monitor.type) {
        case 'http':
          result = await checkHttpOnce(monitor.url, monitor, timeoutMs);
          break;
        case 'json-query': {
          const httpRes = await checkHttpOnce(monitor.url, monitor, timeoutMs, 5, { returnBody: true });
          if (!httpRes.ok) {
            result = httpRes;
            break;
          }
          let parsedJson;
          try {
            parsedJson = JSON.parse(httpRes.bodyText || '');
          } catch {
            result = {
              ok: false,
              pingMs: httpRes.pingMs,
              statusCode: httpRes.statusCode,
              tls: httpRes.tls,
              msg: 'La respuesta no es un JSON válido',
            };
            break;
          }
          const { found, value } = resolveJsonPath(parsedJson, monitor.json_path);
          const op = monitor.json_operator || '==';
          const expected = monitor.json_expected ?? '';
          const passed = evaluateJsonAssertion(found, value, op, expected);
          const actualPreview = !found
            ? 'no encontrado'
            : typeof value === 'object'
              ? JSON.stringify(value).slice(0, 60)
              : String(value).slice(0, 60);
          result = {
            ok: passed,
            pingMs: httpRes.pingMs,
            statusCode: httpRes.statusCode,
            tls: httpRes.tls,
            msg: passed
              ? `JSON OK: ${monitor.json_path || '$'} = ${actualPreview}`
              : `JSON fallo: ${monitor.json_path || '$'} (${actualPreview}) ${op} ${expected}`,
          };
          break;
        }
        case 'websocket':
          result = await checkWebSocket(monitor, timeoutMs);
          break;
        case 'steam':
          result = await checkSteam(monitor, timeoutMs);
          break;
        case 'tcp':
          result = await checkTcp(monitor, timeoutMs);
          break;
        case 'ping':
          result = await checkPing(monitor, timeoutMs);
          break;
        case 'dns':
          result = await checkDns(monitor, timeoutMs);
          break;
        case 'docker':
          result = await checkDocker(monitor, timeoutMs);
          break;
        default:
          result = { ok: false, pingMs: null, msg: `Tipo desconocido: ${monitor.type}` };
      }

      if (result.ok) {
        this.retryCounts.delete(id);
        return this.recordHeartbeat(monitor, {
          status: MONITOR_STATUS.UP,
          pingMs: result.pingMs,
          msg: result.msg,
          statusCode: result.statusCode ?? null,
          tls: result.tls ?? null,
        });
      }

      const prevHb = db
        .prepare('SELECT status FROM heartbeats WHERE monitor_id = ? ORDER BY time DESC, id DESC LIMIT 1')
        .get(id);
      const maxRetries = Math.max(0, Number(monitor.max_retries) || 0);
      const currentRetries = this.retryCounts.get(id) || 0;

      if (!manual && maxRetries > 0 && currentRetries < maxRetries && prevHb && prevHb.status !== MONITOR_STATUS.DOWN) {
        this.retryCounts.set(id, currentRetries + 1);
        nextDelayMs = Math.max(5, Number(monitor.retry_interval_sec) || 15) * 1000;
        return this.recordHeartbeat(monitor, {
          status: MONITOR_STATUS.PENDING,
          pingMs: result.pingMs,
          msg: `Reintento ${currentRetries + 1}/${maxRetries}: ${result.msg}`,
          statusCode: result.statusCode ?? null,
          tls: result.tls ?? null,
        });
      }

      this.retryCounts.delete(id);
      return this.recordHeartbeat(monitor, {
        status: MONITOR_STATUS.DOWN,
        pingMs: result.pingMs,
        msg: result.msg,
        statusCode: result.statusCode ?? null,
        tls: result.tls ?? null,
      });
    } finally {
      this.runningChecks.delete(id);
      const fresh = db.prepare('SELECT * FROM monitors WHERE id = ?').get(id);
      if (fresh && fresh.active) {
        this.scheduleMonitor(fresh, nextDelayMs);
      }
    }
  }

  handlePush(token, { status = 'up', msg = 'OK', pingMs = null }) {
    const db = getDb();
    const monitor = db.prepare("SELECT * FROM monitors WHERE push_token = ? AND type = 'push'").get(token);
    if (!monitor) return null;

    const maint = isMonitorInMaintenance(monitor.id);
    if (maint.active) {
      return this.recordHeartbeat(monitor, {
        status: MONITOR_STATUS.MAINTENANCE,
        pingMs,
        msg: `Push recibido en mantenimiento: ${msg}`,
      });
    }

    const mappedStatus =
      String(status).toLowerCase() === 'down' || status === '0' ? MONITOR_STATUS.DOWN : MONITOR_STATUS.UP;
    const hb = this.recordHeartbeat(monitor, {
      status: mappedStatus,
      pingMs,
      msg: msg || (mappedStatus === MONITOR_STATUS.UP ? 'Push OK' : 'Push reportó fallo'),
    });
    if (monitor.active) {
      this.scheduleMonitor(monitor, Math.max(10, Number(monitor.interval_sec) || 60) * 1000 + 20000);
    }
    return { monitor, heartbeat: hb };
  }

  getMonitorStats(monitorId) {
    const db = getDb();
    const now = Date.now();
    const cut24h = new Date(now - 24 * 60 * 60 * 1000).toISOString();
    const cut30d = new Date(now - 30 * 24 * 60 * 60 * 1000).toISOString();

    const row24 = db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN status IN (1, 3) THEN 1 ELSE 0 END) AS up_count,
           AVG(CASE WHEN ping_ms IS NOT NULL AND status = 1 THEN ping_ms END) AS avg_ping
         FROM heartbeats
         WHERE monitor_id = ? AND time >= ?`
      )
      .get(monitorId, cut24h);

    const row30 = db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN status IN (1, 3) THEN 1 ELSE 0 END) AS up_count
         FROM heartbeats
         WHERE monitor_id = ? AND time >= ?`
      )
      .get(monitorId, cut30d);

    const latest = db
      .prepare('SELECT * FROM heartbeats WHERE monitor_id = ? ORDER BY time DESC, id DESC LIMIT 1')
      .get(monitorId);

    const latestTls = db
      .prepare(
        'SELECT tls_days_left, tls_expires_at, tls_issuer FROM heartbeats WHERE monitor_id = ? AND tls_expires_at IS NOT NULL ORDER BY time DESC, id DESC LIMIT 1'
      )
      .get(monitorId);

    const total24 = Number(row24?.total || 0);
    const total30 = Number(row30?.total || 0);

    return {
      currentStatus: latest ? latest.status : null,
      lastHeartbeat: latest || null,
      uptime24h: total24 > 0 ? Math.round((Number(row24.up_count || 0) / total24) * 10000) / 100 : null,
      uptime30d: total30 > 0 ? Math.round((Number(row30.up_count || 0) / total30) * 10000) / 100 : null,
      avgPing24h: row24?.avg_ping !== null && row24?.avg_ping !== undefined ? Math.round(Number(row24.avg_ping) * 10) / 10 : null,
      totalChecks24h: total24,
      tls: latestTls
        ? {
            daysLeft: latestTls.tls_days_left,
            expiresAt: latestTls.tls_expires_at,
            issuer: latestTls.tls_issuer,
          }
        : null,
    };
  }
}

module.exports = {
  MonitorEngine,
  isMonitorInMaintenance,
};
