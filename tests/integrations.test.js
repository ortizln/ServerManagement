'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kumapanel-integrations-'));
process.env.DB_PATH = path.join(tmpDir, 'integrations.db');
process.env.DATA_DIR = tmpDir;

const { createApp } = require('../server');
const { closeDb } = require('../src/db');
const {
  base32Decode,
  generateTotp,
  verifyTotp,
  generateOtpAuthUri,
  generateRecoveryCodes,
  hashRecoveryCode,
  normalizeRecoveryCode,
} = require('../src/totp');
const { deliverNotification, sendTestNotification } = require('../src/notifications');
const { sendMail } = require('../src/smtp');

test('TOTP: vectores RFC 6238, verificación y códigos de recuperación', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  assert.equal(Buffer.from(base32Decode(secret)).toString('ascii'), '12345678901234567890');

  const vectors = [
    [59, '287082'],
    [1111111109, '081804'],
    [1111111111, '050471'],
    [1234567890, '005924'],
    [2000000000, '279037'],
    [20000000000, '353130'],
  ];
  for (const [timeSec, expected] of vectors) {
    assert.equal(generateTotp(secret, timeSec * 1000), expected, `vector T=${timeSec}`);
    assert.equal(verifyTotp(secret, expected, { timestamp: timeSec * 1000 }), true);
  }
  assert.equal(verifyTotp(secret, '000000', { timestamp: 59000 }), false);
  assert.equal(verifyTotp(secret, 'abc123'), false);
  assert.equal(verifyTotp(secret, '287082', { timestamp: 89000 }), true); // tolerancia ±30 s

  const uri = generateOtpAuthUri({ secret, label: 'admin', issuer: 'KumaPanel' });
  assert.ok(uri.startsWith('otpauth://totp/KumaPanel%3Aadmin?'));
  assert.ok(uri.includes('secret=GEZDGNBV'));

  const codes = generateRecoveryCodes(3);
  assert.equal(codes.length, 3);
  assert.match(codes[0], /^[A-F0-9]{4}(-[A-F0-9]{4}){3}$/);
  assert.equal(hashRecoveryCode(codes[0]), hashRecoveryCode(normalizeRecoveryCode(codes[0].toLowerCase())));
});

test('flujo completo de autenticación con 2FA (TOTP, recuperación y desactivación)', async () => {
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
    if (setCookie) cookie = setCookie.split(';')[0];
    const json = await res.json().catch(() => null);
    return { status: res.status, json };
  };
  const login = async (extra = {}) => {
    cookie = '';
    return req('POST', '/api/auth/login', { username: 'admin2fa', password: 'clave-segura', ...extra });
  };

  try {
    const setup = await req('POST', '/api/auth/setup', {
      username: 'admin2fa',
      password: 'clave-segura',
      loadSampleData: false,
    });
    assert.equal(setup.status, 201);

    const status0 = await req('GET', '/api/auth/2fa/status');
    assert.equal(status0.json.twoFactor.enabled, false);

    const setup2fa = await req('POST', '/api/auth/2fa/setup', {});
    assert.equal(setup2fa.status, 200);
    const { secret, otpAuthUri, recoveryCodes } = setup2fa.json;
    assert.ok(secret && otpAuthUri && recoveryCodes.length === 8);

    const badConfirm = await req('POST', '/api/auth/2fa/enable', { code: '000000' });
    assert.equal(badConfirm.status, 400);

    const confirm = await req('POST', '/api/auth/2fa/enable', { code: generateTotp(secret) });
    assert.equal(confirm.status, 200);
    assert.equal(confirm.json.twoFactor.enabled, true);

    // Login sin código: exige segundo paso y NO crea sesión
    const step1 = await login();
    assert.equal(step1.status, 200);
    assert.equal(step1.json.twoFactorRequired, true);
    const challenge = step1.json.challengeToken;
    assert.ok(challenge);
    assert.equal(cookie, '');

    const blocked = await req('GET', '/api/monitors');
    assert.equal(blocked.status, 401);

    const badStep2 = await req('POST', '/api/auth/login/2fa', { challengeToken: challenge, code: '000000' });
    assert.equal(badStep2.status, 401);
    // El challenge sigue vivo tras un fallo
    const goodStep2 = await req('POST', '/api/auth/login/2fa', {
      challengeToken: challenge,
      code: generateTotp(secret),
    });
    assert.equal(goodStep2.status, 200);
    assert.ok(cookie.startsWith('kuma_session='));
    assert.equal((await req('GET', '/api/bootstrap')).status, 200);

    // Reutilizar el challenge ya consumido falla
    cookie = '';
    const reused = await req('POST', '/api/auth/login/2fa', {
      challengeToken: challenge,
      code: generateTotp(secret),
    });
    assert.equal(reused.status, 401);

    // Login directo enviando TOTP en la misma llamada
    const direct = await login({ totpCode: generateTotp(secret) });
    assert.equal(direct.status, 200);
    assert.equal(direct.json.twoFactorRequired, undefined);

    // Código de recuperación de un solo uso
    const step1b = await login();
    const recovery = await req('POST', '/api/auth/login/2fa', {
      challengeToken: step1b.json.challengeToken,
      code: recoveryCodes[0],
    });
    assert.equal(recovery.status, 200);
    const step1c = await login();
    const reusedRecovery = await req('POST', '/api/auth/login/2fa', {
      challengeToken: step1c.json.challengeToken,
      code: recoveryCodes[0],
    });
    assert.equal(reusedRecovery.status, 401);

    // Volver a autenticarse para gestionar la configuración 2FA
    const step1d = await login();
    const authAgain = await req('POST', '/api/auth/login/2fa', {
      challengeToken: step1d.json.challengeToken,
      code: generateTotp(secret),
    });
    assert.equal(authAgain.status, 200);

    // Desactivar 2FA requiere contraseña + código
    const badDisable = await req('POST', '/api/auth/2fa/disable', {
      password: 'incorrecta',
      code: generateTotp(secret),
    });
    assert.equal(badDisable.status, 400);
    const disable = await req('POST', '/api/auth/2fa/disable', {
      password: 'clave-segura',
      code: generateTotp(secret),
    });
    assert.equal(disable.status, 200);
    assert.equal(disable.json.twoFactor.enabled, false);

    const finalLogin = await login();
    assert.equal(finalLogin.status, 200);
    assert.equal(finalLogin.json.twoFactorRequired, undefined);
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

test('canales Gotify y Pushover entregan la alerta', async () => {
  // El test anterior limpió su directorio temporal; el singleton de DB se recupera aquí.
  fs.mkdirSync(tmpDir, { recursive: true });
  const received = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      received.push({
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const payload = {
      title: '[CAÍDO] API Local',
      message: 'El monitor no responde',
      status: 'down',
      monitor: { id: 1, name: 'API Local', type: 'http', url: 'https://ejemplo.local' },
      pingMs: 42,
      time: new Date().toISOString(),
    };

    await deliverNotification(
      { type: 'gotify', config: { serverUrl: `${baseUrl}/`, token: 'mi-token', priority: 7 } },
      payload
    );
    assert.equal(received[0].url, '/message');
    assert.equal(received[0].headers['x-gotify-key'], 'mi-token');
    const gotifyBody = JSON.parse(received[0].body);
    assert.equal(gotifyBody.title, '[CAÍDO] API Local');
    assert.equal(gotifyBody.priority, 7);
    assert.match(gotifyBody.message, /El monitor no responde/);

    await deliverNotification(
      {
        type: 'pushover',
        config: { apiUrl: `${baseUrl}/pushover`, userKey: 'user-1', apiToken: 'app-1', priority: 1, sound: 'siren' },
      },
      payload
    );
    assert.equal(received[1].url, '/pushover');
    const params = new URLSearchParams(received[1].body);
    assert.equal(params.get('token'), 'app-1');
    assert.equal(params.get('user'), 'user-1');
    assert.equal(params.get('priority'), '1');
    assert.equal(params.get('sound'), 'siren');
    assert.match(params.get('message'), /Latencia: 42 ms/);

    // Prueba en 1 clic usa el mismo pipeline
    const testResult = await sendTestNotification({ id: 99, name: 'Gotify Test', type: 'gotify', config: { serverUrl: baseUrl, token: 't' } });
    assert.equal(testResult.ok, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('SMTP: envío real contra servidor falso con AUTH y MIME UTF-8', async () => {
  const captured = [];
  const server = net.createServer((socket) => {
    socket.on('error', () => {});
    socket.write('220 fake-smtp ESMTP listo\r\n');
    let buffer = '';
    let inData = false;
    let dataLines = [];
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      for (;;) {
        const idx = buffer.indexOf('\r\n');
        if (idx === -1) break;
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        if (inData) {
          if (line === '.') {
            inData = false;
            captured.push(dataLines.join('\r\n'));
            dataLines = [];
            socket.write('250 2.0.0 mensaje encolado\r\n');
          } else {
            dataLines.push(line);
          }
          continue;
        }
        const cmd = line.split(' ')[0].toUpperCase();
        if (cmd === 'EHLO') socket.write('250-fake-smtp\r\n250 AUTH PLAIN LOGIN\r\n');
        else if (cmd === 'AUTH') socket.write('235 2.7.0 autenticado\r\n');
        else if (cmd === 'MAIL' || cmd === 'RCPT') socket.write('250 2.1.0 OK\r\n');
        else if (cmd === 'DATA') {
          inData = true;
          socket.write('354 Termina con .\r\n');
        } else if (cmd === 'QUIT') {
          socket.write('221 Adiós\r\n');
          socket.end();
        } else socket.write('250 OK\r\n');
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  try {
    const result = await sendMail(
      {
        host: '127.0.0.1',
        port,
        secure: false,
        user: 'alertas@test.local',
        password: 'secreto',
        from: 'KumaPanel <alertas@test.local>',
        to: 'yo@test.local, otro@test.local',
      },
      { subject: 'Alerta café', text: 'El servidor cayó' }
    );
    assert.match(result, /enviado a 2 destinatario/);
    assert.equal(captured.length, 1);
    const message = captured[0];
    const subjectLine = message.split('\r\n').find((l) => l.startsWith('Subject:'));
    const encoded = /=\?UTF-8\?B\?([^?]+)\?=/.exec(subjectLine);
    assert.ok(encoded);
    assert.equal(Buffer.from(encoded[1], 'base64').toString('utf8'), 'Alerta café');
    assert.match(message, /From: KumaPanel <alertas@test\.local>/);
    const lines = message.split('\r\n');
    const blankIdx = lines.indexOf('');
    assert.ok(blankIdx > 0, 'debe existir una línea vacía entre cabeceras y cuerpo');
    const bodyBase64 = lines.slice(blankIdx + 1).join('');
    assert.equal(Buffer.from(bodyBase64, 'base64').toString('utf8'), 'El servidor cayó');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('SMTP valida la configuración antes de conectar', async () => {
  await assert.rejects(() => sendMail({ host: '', to: 'a@b.c', from: 'x@y.z' }, { subject: 'x', text: 'x' }), /host/);
  await assert.rejects(
    () => sendMail({ host: '127.0.0.1', port: 1 }, { subject: 'x', text: 'x' }),
    /remitente|destinatario/
  );
});
