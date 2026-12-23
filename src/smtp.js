'use strict';

/**
 * Cliente SMTP mínimo sin dependencias externas.
 * Soporta SMTPS (465), STARTTLS (587/25), AUTH PLAIN/LOGIN y correo UTF-8.
 */

const net = require('node:net');
const tls = require('node:tls');
const crypto = require('node:crypto');

function extractAddress(value) {
  const str = String(value || '').trim();
  const match = str.match(/<([^>]+)>/);
  return (match ? match[1] : str).trim();
}

function encodeHeader(text) {
  const value = String(text ?? '');
  if (/^[\x20-\x7E]*$/.test(value)) return value;
  return `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`;
}

function buildMessage({ from, to, subject, text }) {
  const recipients = Array.isArray(to) ? to : [to];
  const body = Buffer.from(String(text || ''), 'utf8').toString('base64');
  const wrapped = body.replace(/(.{76})/g, '$1\r\n').replace(/\r\n$/, '');
  const messageId = `<${Date.now()}.${crypto.randomBytes(6).toString('hex')}@kumapanel>`;
  return [
    `From: ${from}`,
    `To: ${recipients.join(', ')}`,
    `Subject: ${encodeHeader(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: ${messageId}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrapped,
    '.',
  ].join('\r\n');
}

class SmtpSession {
  constructor(socket) {
    this.socket = socket;
    this.buffer = '';
    this.pendingLines = [];
    this.waiter = null;
    this.onDataBound = (chunk) => this.onData(chunk);
    this.attach(socket);
  }

  attach(socket) {
    this.socket = socket;
    socket.setEncoding('utf8');
    socket.on('data', this.onDataBound);
  }

  onData(chunk) {
    this.buffer += chunk;
    for (;;) {
      const idx = this.buffer.indexOf('\r\n');
      if (idx === -1) break;
      const line = this.buffer.slice(0, idx);
      this.buffer = this.buffer.slice(idx + 2);
      const match = /^(\d{3})([ -])(.*)$/.exec(line);
      if (!match) continue;
      this.pendingLines.push(line);
      if (match[2] === ' ') {
        const response = this.pendingLines.slice();
        this.pendingLines = [];
        if (this.waiter) {
          const waiter = this.waiter;
          this.waiter = null;
          waiter.resolve(response);
        }
      }
    }
  }

  waitForResponse() {
    return new Promise((resolve, reject) => {
      this.waiter = { resolve, reject };
    });
  }

  async command(line) {
    const wait = this.waitForResponse();
    this.socket.write(`${line}\r\n`);
    return wait;
  }

  static codeOf(response) {
    const last = response[response.length - 1] || '';
    return last.slice(0, 3);
  }

  static expect(response, codes, label) {
    const code = SmtpSession.codeOf(response);
    if (!codes.includes(code)) {
      throw new Error(`SMTP ${label}: ${code} ${response.join(' | ')}`.slice(0, 300));
    }
    return response;
  }
}

async function sendMail(config, { subject, text }) {
  const host = String(config.host || '').trim();
  if (!host) throw new Error('Configuración SMTP incompleta: falta el servidor (host).');
  const port = Number.parseInt(config.port, 10) || (config.secure ? 465 : 587);
  const secure = config.secure === true || config.secure === 'true' || port === 465;
  const ignoreTls = config.ignoreTls === true || config.ignoreTls === 'true';
  const user = String(config.user || '').trim();
  const password = String(config.password || '');
  const from = String(config.from || '').trim() || user;
  const rawTo = String(config.to || '').trim();
  if (!from) throw new Error('Configuración SMTP incompleta: falta el remitente (from).');
  if (!rawTo) throw new Error('Configuración SMTP incompleta: falta el destinatario (to).');
  const recipients = rawTo
    .split(/[,;]/)
    .map((item) => extractAddress(item))
    .filter(Boolean);
  if (!recipients.length) throw new Error('No se encontraron destinatarios válidos.');

  const timeoutMs = 15000;
  let socket = null;

  return new Promise((resolve, reject) => {
    let settled = false;
    let session = null;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket?.destroy();
      } catch {
        // ignore
      }
      if (err) reject(err);
      else resolve(value);
    };
    const timer = setTimeout(() => finish(new Error('Tiempo de espera SMTP agotado.')), timeoutMs);

    const options = { host, port };
    const connectOptions = secure
      ? { ...options, servername: host, rejectUnauthorized: !ignoreTls }
      : options;
    socket = secure ? tls.connect(connectOptions) : net.connect(connectOptions);

    socket.once('error', (err) => finish(err));
    socket.once('close', () => {
      const err = new Error('El servidor SMTP cerró la conexión antes de completar el envío.');
      if (session?.waiter) {
        session.waiter.reject(err);
        session.waiter = null;
      }
      finish(err);
    });

    socket.once(secure ? 'secureConnect' : 'connect', async () => {
      try {
        session = new SmtpSession(socket);
        SmtpSession.expect(await session.waitForResponse(), ['220'], 'saludo');

        let ehlo = await session.command('EHLO kumapanel');
        SmtpSession.expect(ehlo, ['250'], 'EHLO');
        if (!secure) {
          const supportsStartTls = ehlo.some((line) => /STARTTLS/i.test(line));
          if (supportsStartTls) {
            SmtpSession.expect(await session.command('STARTTLS'), ['220'], 'STARTTLS');
            socket.removeListener('data', session.onDataBound);
            socket.pause();
            const secureSocket = tls.connect({
              socket,
              servername: host,
              rejectUnauthorized: !ignoreTls,
            });
            const upgraded = await new Promise((res, rej) => {
              secureSocket.once('secureConnect', () => res(secureSocket));
              secureSocket.once('error', rej);
            });
            socket = upgraded;
            session.attach(upgraded);
            ehlo = await session.command('EHLO kumapanel');
            SmtpSession.expect(ehlo, ['250'], 'EHLO tras STARTTLS');
          }
        }

        if (user && password) {
          const mechanisms = ehlo.join(' ').toUpperCase();
          if (mechanisms.includes('PLAIN')) {
            const auth = Buffer.from(`\u0000${user}\u0000${password}`).toString('base64');
            SmtpSession.expect(await session.command(`AUTH PLAIN ${auth}`), ['235'], 'AUTH PLAIN');
          } else {
            SmtpSession.expect(await session.command('AUTH LOGIN'), ['334'], 'AUTH LOGIN');
            SmtpSession.expect(
              await session.command(Buffer.from(user).toString('base64')),
              ['334'],
              'AUTH LOGIN usuario'
            );
            SmtpSession.expect(
              await session.command(Buffer.from(password).toString('base64')),
              ['235'],
              'AUTH LOGIN contraseña'
            );
          }
        }

        SmtpSession.expect(await session.command(`MAIL FROM:<${extractAddress(from)}>`), ['250'], 'MAIL FROM');
        for (const rcpt of recipients) {
          SmtpSession.expect(await session.command(`RCPT TO:<${rcpt}>`), ['250', '251'], 'RCPT TO');
        }
        SmtpSession.expect(await session.command('DATA'), ['354'], 'DATA');
        const message = buildMessage({ from, to: recipients, subject, text });
        session.socket.write(`${message}\r\n`);
        SmtpSession.expect(await session.waitForResponse(), ['250'], 'envío de datos');
        session.command('QUIT').catch(() => {});
        finish(null, `SMTP ${SmtpSession.codeOf(ehlo)} · enviado a ${recipients.length} destinatario(s)`);
      } catch (err) {
        finish(err);
      }
    });
  });
}

module.exports = { sendMail, buildMessage, extractAddress, encodeHeader };
