'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const before = require('node:test').before;
const after = require('node:test').after;
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const dgram = require('node:dgram');
const crypto = require('node:crypto');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kumapanel-monitors-'));
process.env.DB_PATH = path.join(tmpDir, 'monitors.db');
process.env.DATA_DIR = tmpDir;

const { createApp } = require('../server');
const { closeDb } = require('../src/db');

let app;
let baseUrl;
let port;
let cookie = '';

async function req(method, urlPath, body) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0];
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

function getWithHost(hostHeader, urlPath) {
  return new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path: urlPath, headers: { Host: hostHeader } }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => resolve({ status: res.statusCode, body }));
      })
      .on('error', reject);
  });
}

before(async () => {
  app = createApp();
  const addr = await app.start(0, '127.0.0.1');
  port = addr.port;
  baseUrl = `http://127.0.0.1:${port}`;
  const setup = await req('POST', '/api/auth/setup', {
    username: 'admin',
    password: 'password123',
    loadSampleData: false,
  });
  assert.equal(setup.status, 201);
});

after(async () => {
  if (app) await app.stop();
  closeDb();
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // ignore on Windows locked cleanup
  }
});

test('monitor WebSocket: conexión real, palabra clave y fallo controlado', async () => {
  const server = http.createServer();
  const upgradedSockets = new Set();
  server.on('upgrade', (request, socket) => {
    upgradedSockets.add(socket);
    socket.on('close', () => upgradedSockets.delete(socket));
    const key = request.headers['sec-websocket-key'] || '';
    const accept = crypto
      .createHash('sha1')
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );
    const payload = Buffer.from('servidor listo');
    socket.write(Buffer.concat([Buffer.from([0x81, payload.length]), payload]));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const wsPort = server.address().port;

  try {
    const ok = await req('POST', '/api/monitors', {
      name: 'WS Local',
      type: 'websocket',
      url: `ws://127.0.0.1:${wsPort}/ws`,
      keyword: 'listo',
      interval_sec: 60,
    });
    assert.equal(ok.status, 201);
    const checkOk = await req('POST', `/api/monitors/${ok.json.monitor.id}/check`);
    assert.equal(checkOk.json.heartbeat.status, 1);
    assert.match(checkOk.json.heartbeat.msg, /listo/);
    assert.ok(checkOk.json.heartbeat.ping_ms >= 0);

    const bad = await req('POST', '/api/monitors', {
      name: 'WS Keyword wrong',
      type: 'websocket',
      url: `http://127.0.0.1:${wsPort}/ws`, // http:// se convierte a ws://
      keyword: 'no-existe',
      interval_sec: 60,
    });
    assert.equal(bad.status, 201);
    const checkBad = await req('POST', `/api/monitors/${bad.json.monitor.id}/check`);
    assert.equal(checkBad.json.heartbeat.status, 0);
    assert.match(checkBad.json.heartbeat.msg, /sin la palabra clave/);

    const invalid = await req('POST', '/api/monitors', {
      name: 'WS inválido',
      type: 'websocket',
      url: 'ftp://ejemplo.local',
    });
    assert.equal(invalid.status, 400);
  } finally {
    for (const socket of upgradedSockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('monitor Steam: consulta A2S_INFO UDP real contra servidor falso', async () => {
  const udp = dgram.createSocket('udp4');
  let queries = 0;
  let lastQuery = null;
  udp.on('message', (message, rinfo) => {
    queries += 1;
    lastQuery = Buffer.from(message);
    const fields = [
      Buffer.from('Servidor de prueba\0', 'utf8'),
      Buffer.from('de_dust2\0', 'utf8'),
      Buffer.from('cstrike\0', 'utf8'),
      Buffer.from('Counter-Strike\0', 'utf8'),
    ];
    const payload = Buffer.concat([
      Buffer.from([0x49, 0x02]),
      ...fields,
      Buffer.from([0x00, 0x00, 5, 12, 0, 0x64, 0x6c, 0, 0]),
    ]);
    const response = Buffer.concat([Buffer.from([0xff, 0xff, 0xff, 0xff]), payload]);
    udp.send(response, rinfo.port, rinfo.address);
  });
  await new Promise((resolve) => udp.bind(0, '127.0.0.1', resolve));
  const steamPort = udp.address().port;

  try {
    const created = await req('POST', '/api/monitors', {
      name: 'Servidor CS',
      type: 'steam',
      hostname: '127.0.0.1',
      port: steamPort,
      interval_sec: 60,
      max_retries: 0,
    });
    assert.equal(created.status, 201);
    const checked = await req('POST', `/api/monitors/${created.json.monitor.id}/check`);
    assert.equal(checked.json.heartbeat.status, 1);
    assert.match(checked.json.heartbeat.msg, /Servidor de prueba/);
    assert.match(checked.json.heartbeat.msg, /5\/12 jugadores/);
    assert.ok(queries >= 1);
    assert.equal(lastQuery.subarray(0, 5).toString('hex'), 'ffffffff54');
    assert.match(lastQuery.toString('utf8'), /Source Engine Query/);

    const invalid = await req('POST', '/api/monitors', { name: 'Steam sin host', type: 'steam' });
    assert.equal(invalid.status, 400);
  } finally {
    await new Promise((resolve) => udp.close(resolve));
  }
});

test('páginas de estado: dominios personalizados, resolución y reasignación', async () => {
  const pagesRes = await req('GET', '/api/status-pages');
  const defaultPage = pagesRes.json.statusPages.find((p) => p.slug === 'default');
  assert.ok(defaultPage);

  const updated = await req('PUT', `/api/status-pages/${defaultPage.id}`, {
    domains: ['Estado.MiDominio.com:3001', '  STATUS.OTRO.NET  '],
  });
  assert.equal(updated.status, 200);
  assert.deepEqual(updated.json.statusPage.domains, ['estado.midominio.com', 'status.otro.net']);

  const resolved = await req('GET', '/api/status-pages/public/resolve?host=ESTADO.MIDOMINIO.COM:8080');
  assert.equal(resolved.status, 200);
  assert.equal(resolved.json.slug, 'default');

  const mapped = await getWithHost('estado.midominio.com', '/');
  assert.equal(mapped.status, 200);
  assert.match(mapped.body, /window\.KUMA_STATUS_SLUG="default"/);
  assert.match(mapped.body, /status-root/);

  const normal = await getWithHost('127.0.0.1:3001', '/');
  assert.equal(normal.status, 200);
  assert.match(normal.body, /id="app"/);
  assert.doesNotMatch(normal.body, /KUMA_STATUS_SLUG/);

  // La misma página se sirve también bajo /status/:slug con dominio mapeado
  const viaPath = await getWithHost('estado.midominio.com', '/status/default');
  assert.match(viaPath.body, /window\.KUMA_STATUS_SLUG="default"/);

  // Reasignar el dominio a otra página lo mueve automáticamente
  const newPage = await req('POST', '/api/status-pages', {
    title: 'Otra página',
    slug: 'otra',
    domains: ['estado.midominio.com'],
  });
  assert.equal(newPage.status, 201);
  const all = (await req('GET', '/api/status-pages')).json.statusPages;
  assert.deepEqual(all.find((p) => p.id === defaultPage.id).domains, ['status.otro.net']);
  assert.deepEqual(all.find((p) => p.slug === 'otra').domains, ['estado.midominio.com']);
  assert.equal((await req('GET', '/api/status-pages/public/resolve?host=estado.midominio.com')).json.slug, 'otra');
});
