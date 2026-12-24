'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { HOST, PORT, PUBLIC_DIR } = require('./src/config');
const { getDb, closeDb } = require('./src/db');
const { hasAnyUser, isAuthEnabled, getSessionUser } = require('./src/auth');
const { MonitorEngine } = require('./src/monitorEngine');
const { BackupScheduler } = require('./src/backupScheduler');
const { collectSystemStats } = require('./src/systemStats');
const { createApiHandler, getStatusPageSlugByHost } = require('./src/routes');
const { getMimeType, sendError } = require('./src/utils');

function createSseHub() {
  const clients = new Set();
  const publicClients = new Set();

  function addClient(res, { isPublic = false } = {}) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(`event: connected\ndata: ${JSON.stringify({ time: new Date().toISOString() })}\n\n`);
    const targetSet = isPublic ? publicClients : clients;
    targetSet.add(res);

    const cleanup = () => {
      targetSet.delete(res);
    };
    res.on('close', cleanup);
    res.on('error', cleanup);
  }

  function emit(event, data, { publicAlso = false } = {}) {
    const chunk = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of clients) {
      try {
        res.write(chunk);
      } catch {
        clients.delete(res);
      }
    }
    if (publicAlso) {
      for (const res of publicClients) {
        try {
          res.write(chunk);
        } catch {
          publicClients.delete(res);
        }
      }
    }
  }

  function heartbeat() {
    for (const set of [clients, publicClients]) {
      for (const res of set) {
        try {
          res.write(': ping\n\n');
        } catch {
          set.delete(res);
        }
      }
    }
  }

  function closeAll() {
    for (const set of [clients, publicClients]) {
      for (const res of set) {
        try {
          res.end();
        } catch {
          // ignore
        }
      }
      set.clear();
    }
  }

  return { addClient, emit, heartbeat, closeAll };
}

function serveStatic(res, relPath, injectHtml = '') {
  const cleanRel = relPath.replace(/^\/+/, '');
  const resolved = path.resolve(PUBLIC_DIR, cleanRel);
  if (!resolved.startsWith(PUBLIC_DIR + path.sep) && resolved !== PUBLIC_DIR) {
    sendError(res, 403, 'Acceso denegado');
    return;
  }
  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    sendError(res, 404, 'Archivo no encontrado');
    return;
  }
  let content = fs.readFileSync(resolved);
  if (injectHtml) {
    content = Buffer.from(content.toString('utf8').replace(/<\/head>/i, `${injectHtml}</head>`));
  }
  res.writeHead(200, {
    'Content-Type': getMimeType(resolved),
    'Cache-Control': resolved.endsWith('.html') ? 'no-store' : 'public, max-age=300',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(content);
}

function createApp() {
  getDb();
  const sseHub = createSseHub();

  const emitEvent = (event, data) => {
    const publicAlso = ['heartbeat', 'monitors_changed', 'status_pages_changed', 'maintenances_changed'].includes(event);
    sseHub.emit(event, data, { publicAlso });
  };

  const monitorEngine = new MonitorEngine({ emitEvent });
  const backupScheduler = new BackupScheduler({ emitEvent });
  const handleApi = createApiHandler({ monitorEngine, backupScheduler, emitEvent });

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname;
    const mappedStatusSlug = getStatusPageSlugByHost(req.headers.host || '');
    const statusSlugScript = (slug) => `<script>window.KUMA_STATUS_SLUG=${JSON.stringify(String(slug))};</script>`;

    // SSE privado (panel)
    if (req.method === 'GET' && pathname === '/api/events') {
      const needsSetup = !hasAnyUser();
      const authEnabled = isAuthEnabled();
      const user = getSessionUser(req);
      if (authEnabled && (needsSetup || !user)) {
        sendError(res, 401, 'No autorizado para eventos en tiempo real.');
        return;
      }
      sseHub.addClient(res, { isPublic: false });
      return;
    }

    // SSE público (status pages)
    if (req.method === 'GET' && pathname === '/api/events/public') {
      sseHub.addClient(res, { isPublic: true });
      return;
    }

    // REST API
    if (pathname.startsWith('/api/')) {
      const handled = await handleApi(req, res, urlObj);
      if (!handled) {
        sendError(res, 404, `Endpoint no encontrado: ${req.method} ${pathname}`);
      }
      return;
    }

    // Status pages públicas (/status o /status/:slug) o dominio personalizado
    if (pathname === '/status' || pathname.startsWith('/status/')) {
      const pathSlug = pathname.startsWith('/status/')
        ? decodeURIComponent(pathname.slice('/status/'.length))
        : null;
      const slug = mappedStatusSlug || pathSlug;
      serveStatic(res, 'status.html', slug ? statusSlugScript(slug) : '');
      return;
    }

    // Un dominio mapeado muestra su página de estado en la raíz
    if (mappedStatusSlug && (pathname === '/' || pathname === '/index.html')) {
      serveStatic(res, 'status.html', statusSlugScript(mappedStatusSlug));
      return;
    }

    // Archivos estáticos
    if (pathname === '/' || pathname === '/index.html') {
      serveStatic(res, 'index.html');
      return;
    }

    const staticCandidate = path.join(PUBLIC_DIR, pathname.replace(/^\/+/, ''));
    if (staticCandidate.startsWith(PUBLIC_DIR + path.sep) && fs.existsSync(staticCandidate) && fs.statSync(staticCandidate).isFile()) {
      serveStatic(res, pathname);
      return;
    }

    // SPA fallback
    serveStatic(res, 'index.html');
  });

  // Emisión periódica de métricas del servidor local y keepalive SSE
  const statsTimer = setInterval(() => {
    try {
      const stats = collectSystemStats();
      sseHub.emit('system_stats', stats, { publicAlso: false });
    } catch {
      // ignore
    }
  }, 5000);
  if (statsTimer.unref) statsTimer.unref();

  const pingTimer = setInterval(() => sseHub.heartbeat(), 20000);
  if (pingTimer.unref) pingTimer.unref();

  return {
    server,
    monitorEngine,
    backupScheduler,
    sseHub,
    start(port = PORT, host = HOST) {
      monitorEngine.start();
      backupScheduler.start();
      return new Promise((resolve) => {
        server.listen(port, host, () => {
          resolve(server.address());
        });
      });
    },
    stop() {
      monitorEngine.stop();
      backupScheduler.stop();
      clearInterval(statsTimer);
      clearInterval(pingTimer);
      sseHub.closeAll();
      return new Promise((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}

if (require.main === module) {
  const app = createApp();
  app.start(PORT, HOST).then((addr) => {
    const shownHost = addr.address === '0.0.0.0' ? 'localhost' : addr.address;
    console.log(`\n  KumaPanel activo en http://${shownHost}:${addr.port}`);
    console.log(`  Página de estado pública: http://${shownHost}:${addr.port}/status/default\n`);
  });

  const shutdown = async () => {
    console.log('\nDeteniendo KumaPanel...');
    await app.stop();
    closeDb();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { createApp };
