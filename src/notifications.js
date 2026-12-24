'use strict';

const { getDb } = require('./db');
const { nowIso, parseJsonSafe, isValidHttpUrl, safeHeaderValue } = require('./utils');
const { sendMail } = require('./smtp');

function logNotification({
  notificationId = null,
  notificationName = '',
  monitorId = null,
  monitorName = '',
  status = 'info',
  eventType = 'alert',
  message = '',
  ok = true,
  responseText = '',
}) {
  const db = getDb();
  const info = db
    .prepare(
      `INSERT INTO notification_logs
        (notification_id, notification_name, monitor_id, monitor_name, status, event_type, message, ok, response_text, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      notificationId,
      String(notificationName || ''),
      monitorId,
      String(monitorName || ''),
      String(status || 'info'),
      String(eventType || 'alert'),
      String(message || ''),
      ok ? 1 : 0,
      String(responseText || '').slice(0, 1000),
      nowIso()
    );
  return Number(info.lastInsertRowid);
}

async function sendHttpJson(url, payload, headers = {}, timeoutMs = 10000) {
  if (!isValidHttpUrl(url)) {
    throw new Error('URL de notificación inválida (debe empezar por http:// o https://)');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'KumaPanel/1.0',
        ...headers,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const text = await res.text().catch(() => '');
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
    }
    return `HTTP ${res.status}`;
  } finally {
    clearTimeout(timer);
  }
}

async function sendHttpForm(url, params, headers = {}, timeoutMs = 10000) {
  if (!isValidHttpUrl(url)) {
    throw new Error('URL de notificación inválida (debe empezar por http:// o https://)');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8',
        'User-Agent': 'KumaPanel/1.0',
        ...headers,
      },
      body: new URLSearchParams(params).toString(),
      signal: controller.signal,
    });
    const text = await res.text().catch(() => '');
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
    }
    return `HTTP ${res.status}`;
  } finally {
    clearTimeout(timer);
  }
}

async function deliverNotification(channel, payload) {
  const config = parseJsonSafe(channel.config, {});
  const { title, message, status, monitor, pingMs, time } = payload;

  const colorMap = {
    up: 0x5cdd8b,
    down: 0xdc3545,
    maintenance: 0x1c92d2,
    test: 0xf8a306,
  };
  const statusLabel = {
    up: 'ACTIVO',
    down: 'CAÍDO',
    maintenance: 'MANTENIMIENTO',
    test: 'PRUEBA',
  }[status] || String(status || 'INFO').toUpperCase();

  const plainText = [
    `${statusLabel}: ${title || monitor?.name || 'KumaPanel'}`,
    message,
    monitor ? `Monitor: ${monitor.name}${monitor.url ? ` (${monitor.url})` : ''}${monitor.hostname ? ` [${monitor.hostname}]` : ''}` : '',
    pingMs !== null && pingMs !== undefined ? `Latencia: ${Math.round(pingMs)} ms` : '',
    `Hora: ${time || nowIso()}`,
  ]
    .filter(Boolean)
    .join('\n');

  switch (channel.type) {
    case 'local':
      return 'Registrado en el panel interno';

    case 'discord': {
      const webhookUrl = String(config.webhookUrl || '').trim();
      const body = {
        username: config.username || 'KumaPanel',
        embeds: [
          {
            title: title || `[${statusLabel}] ${monitor?.name || 'Sistema'}`,
            description: message,
            color: colorMap[status] || 0x6c757d,
            fields: [
              { name: 'Estado', value: statusLabel, inline: true },
              ...(monitor ? [{ name: 'Monitor', value: monitor.name, inline: true }] : []),
              ...(pingMs !== null && pingMs !== undefined
                ? [{ name: 'Latencia', value: `${Math.round(pingMs)} ms`, inline: true }]
                : []),
            ],
            timestamp: time || nowIso(),
            footer: { text: 'KumaPanel · Control de Servidores' },
          },
        ],
      };
      return sendHttpJson(webhookUrl, body);
    }

    case 'telegram': {
      const botToken = String(config.botToken || '').trim();
      const chatId = String(config.chatId || '').trim();
      if (!botToken || !chatId) {
        throw new Error('Configuración de Telegram incompleta (botToken y chatId requeridos)');
      }
      const apiUrl = `https://api.telegram.org/bot${encodeURIComponent(botToken)}/sendMessage`;
      const text = [
        `[${statusLabel}] ${title || monitor?.name || 'KumaPanel'}`,
        message,
        pingMs !== null && pingMs !== undefined ? `Latencia: ${Math.round(pingMs)} ms` : '',
        `Hora: ${time || nowIso()}`,
      ]
        .filter(Boolean)
        .join('\n');
      return sendHttpJson(apiUrl, { chat_id: chatId, text, disable_web_page_preview: true });
    }

    case 'slack': {
      const webhookUrl = String(config.webhookUrl || '').trim();
      const text = `*[${statusLabel}] ${title || monitor?.name || 'KumaPanel'}*\n${message}${
        pingMs !== null && pingMs !== undefined ? `\nLatencia: \`${Math.round(pingMs)} ms\`` : ''
      }`;
      return sendHttpJson(webhookUrl, { text });
    }

    case 'webhook': {
      const url = String(config.url || '').trim();
      const extraHeaders = parseJsonSafe(config.headers, {});
      const body = {
        event: status,
        status: statusLabel,
        title: title || `[${statusLabel}] ${monitor?.name || 'KumaPanel'}`,
        message,
        monitor: monitor
          ? {
              id: monitor.id,
              name: monitor.name,
              type: monitor.type,
              url: monitor.url,
              hostname: monitor.hostname,
              port: monitor.port,
            }
          : null,
        pingMs: pingMs ?? null,
        time: time || nowIso(),
      };
      return sendHttpJson(url, body, typeof extraHeaders === 'object' && extraHeaders ? extraHeaders : {});
    }

    case 'gotify': {
      const baseUrl = String(config.serverUrl || '').trim().replace(/\/+$/, '');
      const token = String(config.token || '').trim();
      if (!baseUrl || !token) {
        throw new Error('Configuración de Gotify incompleta (serverUrl y token requeridos)');
      }
      const priority = Number.parseInt(config.priority, 10);
      const body = {
        title: title || `[${statusLabel}] ${monitor?.name || 'KumaPanel'}`,
        message: plainText,
        priority: Number.isFinite(priority) ? Math.max(0, Math.min(10, priority)) : 5,
        extras: { 'client::display': { contentType: 'text/plain' } },
      };
      return sendHttpJson(`${baseUrl}/message`, body, { 'X-Gotify-Key': safeHeaderValue(token) });
    }

    case 'pushover': {
      const apiToken = String(config.apiToken || '').trim();
      const userKey = String(config.userKey || '').trim();
      if (!apiToken || !userKey) {
        throw new Error('Configuración de Pushover incompleta (apiToken y userKey requeridos)');
      }
      const apiUrl = String(config.apiUrl || 'https://api.pushover.net/1/messages.json').trim();
      const priority = Number.parseInt(config.priority, 10);
      const params = {
        token: apiToken,
        user: userKey,
        title: title || `[${statusLabel}] ${monitor?.name || 'KumaPanel'}`,
        message: plainText,
        priority: Number.isFinite(priority) ? Math.max(-1, Math.min(2, priority)) : 0,
      };
      if (config.sound) params.sound = safeHeaderValue(config.sound);
      return sendHttpForm(apiUrl, params);
    }

    case 'smtp': {
      const subject = title || `[${statusLabel}] ${monitor?.name || 'KumaPanel'}`;
      const text = `${plainText}\n\n—\nEnviado por KumaPanel · Monitoreo de servidores`;
      return sendMail(config, { subject, text });
    }

    default:
      throw new Error(`Tipo de notificación no soportado: ${channel.type}`);
  }
}

async function dispatchMonitorNotification(monitor, eventStatus, message, pingMs = null, onLog = null) {
  const db = getDb();
  const channels = db
    .prepare(
      `SELECT DISTINCT n.*
       FROM notifications n
       LEFT JOIN monitor_notifications mn ON mn.notification_id = n.id
       WHERE n.active = 1
         AND (mn.monitor_id = ? OR n.is_default = 1)`
    )
    .all(monitor.id);

  const label = eventStatus === 'up' ? 'Recuperado' : eventStatus === 'down' ? 'Caído' : 'Evento';
  const payload = {
    title: `[${label}] ${monitor.name}`,
    message,
    status: eventStatus,
    monitor,
    pingMs,
    time: nowIso(),
  };

  for (const channel of channels) {
    try {
      const responseText = await deliverNotification(channel, payload);
      const id = logNotification({
        notificationId: channel.id,
        notificationName: channel.name,
        monitorId: monitor.id,
        monitorName: monitor.name,
        status: eventStatus,
        eventType: 'monitor_transition',
        message,
        ok: true,
        responseText,
      });
      if (onLog) {
        onLog({
          id,
          notification_id: channel.id,
          notification_name: channel.name,
          monitor_id: monitor.id,
          monitor_name: monitor.name,
          status: eventStatus,
          message,
          ok: 1,
          created_at: payload.time,
        });
      }
    } catch (err) {
      const errMsg = err?.message || String(err);
      const id = logNotification({
        notificationId: channel.id,
        notificationName: channel.name,
        monitorId: monitor.id,
        monitorName: monitor.name,
        status: eventStatus,
        eventType: 'monitor_transition',
        message,
        ok: false,
        responseText: errMsg,
      });
      if (onLog) {
        onLog({
          id,
          notification_id: channel.id,
          notification_name: channel.name,
          monitor_id: monitor.id,
          monitor_name: monitor.name,
          status: eventStatus,
          message,
          ok: 0,
          response_text: errMsg,
          created_at: payload.time,
        });
      }
    }
  }
}

async function sendTestNotification(channel) {
  const payload = {
    title: 'Prueba de alerta — KumaPanel',
    message: `El canal "${channel.name}" está configurado correctamente y listo para enviar alertas de tus servidores.`,
    status: 'test',
    monitor: { id: 0, name: 'Servidor de prueba', type: 'http', url: 'https://ejemplo.local' },
    pingMs: 24,
    time: nowIso(),
  };

  try {
    const responseText = await deliverNotification(channel, payload);
    logNotification({
      notificationId: channel.id,
      notificationName: channel.name,
      status: 'test',
      eventType: 'test',
      message: payload.message,
      ok: true,
      responseText,
    });
    return { ok: true, response: responseText };
  } catch (err) {
    const errMsg = err?.message || String(err);
    logNotification({
      notificationId: channel.id,
      notificationName: channel.name,
      status: 'test',
      eventType: 'test',
      message: payload.message,
      ok: false,
      responseText: errMsg,
    });
    return { ok: false, error: errMsg };
  }
}

async function dispatchBackupNotification({ title, message, serverName = '', engine = '', status = 'down' }, onLog = null) {
  const db = getDb();
  const channels = db.prepare('SELECT * FROM notifications WHERE active = 1 AND is_default = 1').all();
  const payload = {
    title: title || `[Backup fallido] ${serverName || 'Servidor'}`,
    message,
    status,
    monitor: serverName ? { id: 0, name: `Backup ${engine || 'DB'} · ${serverName}`, type: 'backup', url: '' } : null,
    pingMs: null,
    time: nowIso(),
  };

  for (const channel of channels) {
    try {
      const responseText = await deliverNotification(channel, payload);
      const id = logNotification({
        notificationId: channel.id,
        notificationName: channel.name,
        monitorName: payload.monitor?.name || 'Backup',
        status,
        eventType: 'backup_failure',
        message,
        ok: true,
        responseText,
      });
      if (onLog) {
        onLog({
          id,
          notification_id: channel.id,
          notification_name: channel.name,
          monitor_name: payload.monitor?.name || 'Backup',
          status,
          message,
          ok: 1,
          created_at: payload.time,
        });
      }
    } catch (err) {
      const errMsg = err?.message || String(err);
      const id = logNotification({
        notificationId: channel.id,
        notificationName: channel.name,
        monitorName: payload.monitor?.name || 'Backup',
        status,
        eventType: 'backup_failure',
        message,
        ok: false,
        responseText: errMsg,
      });
      if (onLog) {
        onLog({
          id,
          notification_id: channel.id,
          notification_name: channel.name,
          monitor_name: payload.monitor?.name || 'Backup',
          status,
          message,
          ok: 0,
          response_text: errMsg,
          created_at: payload.time,
        });
      }
    }
  }
}

module.exports = {
  logNotification,
  deliverNotification,
  dispatchMonitorNotification,
  dispatchBackupNotification,
  sendTestNotification,
};
