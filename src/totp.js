'use strict';

/**
 * TOTP (RFC 6238) y códigos de recuperación, sin dependencias externas.
 * Compatible con Google Authenticator, Authy, Aegis, Bitwarden, 1Password, etc.
 */

const crypto = require('node:crypto');

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const PERIOD = 30;
const DIGITS = 6;
const WINDOW = 1; // Acepta el paso anterior y el siguiente ( ±30 s )

function base32Encode(buffer) {
  let bits = '';
  for (const byte of buffer) {
    bits += byte.toString(2).padStart(8, '0');
  }
  let result = '';
  for (let i = 0; i < bits.length; i += 5) {
    const chunk = bits.slice(i, i + 5).padEnd(5, '0');
    result += BASE32_ALPHABET[Number.parseInt(chunk, 2)];
  }
  return result;
}

function base32Decode(value) {
  const clean = String(value || '')
    .toUpperCase()
    .replace(/=+$/, '')
    .replace(/[\s-]/g, '');
  if (!clean || !/^[A-Z2-7]+$/.test(clean)) {
    throw new Error('El secreto TOTP no es válido (base32 esperado).');
  }
  let bits = '';
  for (const char of clean) {
    const idx = BASE32_ALPHABET.indexOf(char);
    if (idx === -1) throw new Error('El secreto TOTP contiene caracteres no válidos.');
    bits += idx.toString(2).padStart(5, '0');
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(Number.parseInt(bits.slice(i, i + 8), 2));
  }
  return Buffer.from(bytes);
}

function generateSecret(byteLength = 20) {
  return base32Encode(crypto.randomBytes(byteLength));
}

function hotp(keyBuffer, counter, digits = DIGITS) {
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter));
  const digest = crypto.createHmac('sha1', keyBuffer).update(counterBuf).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const code =
    (((digest[offset] & 0x7f) << 24) |
      ((digest[offset + 1] & 0xff) << 16) |
      ((digest[offset + 2] & 0xff) << 8) |
      (digest[offset + 3] & 0xff)) >>>
    0;
  return String(code % 10 ** digits).padStart(digits, '0');
}

function generateTotp(secret, timestamp = Date.now(), { period = PERIOD, digits = DIGITS } = {}) {
  const key = Buffer.isBuffer(secret) ? secret : base32Decode(secret);
  const counter = Math.floor(timestamp / 1000 / period);
  return hotp(key, counter, digits);
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function verifyTotp(secret, token, { window = WINDOW, period = PERIOD, digits = DIGITS, timestamp = Date.now() } = {}) {
  const clean = String(token || '').replace(/[\s-]/g, '');
  if (!new RegExp(`^\\d{${digits}}$`).test(clean)) return false;
  try {
    const counter = Math.floor(timestamp / 1000 / period);
    for (let delta = -window; delta <= window; delta += 1) {
      const expected = generateTotp(secret, (counter + delta) * period * 1000, { period, digits });
      if (safeEqual(expected, clean)) return true;
    }
  } catch {
    return false;
  }
  return false;
}

function generateOtpAuthUri({ secret, label = 'KumaPanel', issuer = 'KumaPanel' }) {
  const encodedLabel = encodeURIComponent(`${issuer}:${label}`);
  const params = new URLSearchParams({
    secret: String(secret).toUpperCase(),
    issuer,
    algorithm: 'SHA1',
    digits: String(DIGITS),
    period: String(PERIOD),
  });
  return `otpauth://totp/${encodedLabel}?${params.toString()}`;
}

function generateRecoveryCodes(count = 8) {
  const codes = [];
  for (let i = 0; i < count; i += 1) {
    const hex = crypto.randomBytes(8).toString('hex').toUpperCase();
    codes.push(`${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}`);
  }
  return codes;
}

function normalizeRecoveryCode(code) {
  return String(code || '')
    .toUpperCase()
    .replace(/[^A-F0-9]/g, '');
}

function hashRecoveryCode(code) {
  const normalized = normalizeRecoveryCode(code);
  if (!normalized) throw new Error('Código de recuperación no válido.');
  return crypto.createHash('sha256').update(normalized).digest('hex');
}

module.exports = {
  PERIOD,
  DIGITS,
  WINDOW,
  base32Encode,
  base32Decode,
  generateSecret,
  generateTotp,
  verifyTotp,
  generateOtpAuthUri,
  generateRecoveryCodes,
  normalizeRecoveryCode,
  hashRecoveryCode,
};
