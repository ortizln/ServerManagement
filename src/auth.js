'use strict';

const crypto = require('node:crypto');
const { getDb, getSetting } = require('./db');
const { SESSION_COOKIE_NAME, SESSION_TTL_MS } = require('./config');
const { parseCookies, nowIso, parseJsonSafe } = require('./utils');
const {
  generateSecret,
  verifyTotp,
  generateOtpAuthUri,
  generateRecoveryCodes,
  hashRecoveryCode,
  normalizeRecoveryCode,
} = require('./totp');

const LOGIN_CHALLENGE_TTL_MS = 5 * 60 * 1000;
const MAX_CHALLENGE_ATTEMPTS = 8;
const challengeAttempts = new Map();

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, storedHash) {
  if (typeof storedHash !== 'string' || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(keyHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function hasAnyUser() {
  const db = getDb();
  const row = db.prepare('SELECT COUNT(*) AS count FROM users').get();
  return Number(row.count) > 0;
}

function isAuthEnabled() {
  return getSetting('auth_enabled', '1') === '1';
}

function createUser(username, password) {
  const cleanUser = String(username || '').trim();
  if (cleanUser.length < 2 || cleanUser.length > 48) {
    throw new Error('El usuario debe tener entre 2 y 48 caracteres.');
  }
  if (String(password || '').length < 6) {
    throw new Error('La contraseña debe tener al menos 6 caracteres.');
  }
  const db = getDb();
  const passwordHash = hashPassword(password);
  const info = db
    .prepare('INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)')
    .run(cleanUser, passwordHash, nowIso());
  return { id: Number(info.lastInsertRowid), username: cleanUser };
}

function createSession(userId) {
  const db = getDb();
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashToken(rawToken);
  const expiresAt = Date.now() + SESSION_TTL_MS;
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)').run(
    tokenHash,
    userId,
    expiresAt,
    nowIso()
  );
  return { rawToken, expiresAt };
}

function destroySession(rawToken) {
  if (!rawToken) return;
  const db = getDb();
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(rawToken));
}

function getSessionUser(req) {
  const cookies = parseCookies(req.headers.cookie);
  let rawToken = cookies[SESSION_COOKIE_NAME] || '';
  if (!rawToken && req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
    rawToken = req.headers.authorization.slice(7).trim();
  }
  if (!rawToken) return null;

  const db = getDb();
  const row = db
    .prepare(
      `SELECT u.id, u.username, s.expires_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`
    )
    .get(hashToken(rawToken));

  if (!row) return null;
  if (Number(row.expires_at) < Date.now()) {
    destroySession(rawToken);
    return null;
  }
  return { id: row.id, username: row.username, token: rawToken };
}

function buildSessionCookie(rawToken, expiresAt) {
  const maxAge = Math.max(0, Math.floor((expiresAt - Date.now()) / 1000));
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
}

function buildClearCookie() {
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

function updateUserPassword(userId, currentPassword, newPassword) {
  if (String(newPassword || '').length < 6) {
    throw new Error('La nueva contraseña debe tener al menos 6 caracteres.');
  }
  const db = getDb();
  const user = db.prepare('SELECT id, password_hash FROM users WHERE id = ?').get(userId);
  if (!user) throw new Error('Usuario no encontrado.');
  if (!verifyPassword(currentPassword, user.password_hash)) {
    throw new Error('La contraseña actual es incorrecta.');
  }
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(newPassword), userId);
}

// --- VERIFICACIÓN EN DOS PASOS (TOTP) ---

function getUserById(userId) {
  const db = getDb();
  return db.prepare('SELECT id, username, totp_secret, totp_enabled, totp_recovery_codes FROM users WHERE id = ?').get(userId);
}

function getTwoFactorStatus(userId) {
  const user = getUserById(userId);
  if (!user) return { enabled: false, pending: false, recoveryCodesLeft: 0 };
  const codes = parseJsonSafe(user.totp_recovery_codes, []);
  return {
    enabled: Boolean(user.totp_enabled),
    pending: Boolean(user.totp_secret && !user.totp_enabled),
    recoveryCodesLeft: Array.isArray(codes) ? codes.length : 0,
  };
}

function beginTwoFactorSetup(userId) {
  const db = getDb();
  const user = getUserById(userId);
  if (!user) throw new Error('Usuario no encontrado.');
  const secret = generateSecret();
  const recoveryCodes = generateRecoveryCodes(8);
  db.prepare('UPDATE users SET totp_secret = ?, totp_enabled = 0, totp_recovery_codes = ? WHERE id = ?').run(
    secret,
    JSON.stringify(recoveryCodes.map(hashRecoveryCode)),
    userId
  );
  return {
    secret,
    otpAuthUri: generateOtpAuthUri({ secret, label: user.username, issuer: 'KumaPanel' }),
    recoveryCodes,
  };
}

function confirmTwoFactorSetup(userId, code) {
  const db = getDb();
  const user = getUserById(userId);
  if (!user || !user.totp_secret) throw new Error('No hay una configuración 2FA pendiente.');
  if (user.totp_enabled) throw new Error('La verificación en dos pasos ya está activada.');
  if (!verifyTotp(user.totp_secret, code)) throw new Error('El código TOTP no es correcto.');
  db.prepare('UPDATE users SET totp_enabled = 1 WHERE id = ?').run(userId);
  return true;
}

function cancelTwoFactorSetup(userId) {
  const db = getDb();
  const user = getUserById(userId);
  if (user && !user.totp_enabled) {
    db.prepare("UPDATE users SET totp_secret = NULL, totp_recovery_codes = '[]' WHERE id = ?").run(userId);
  }
  return true;
}

function verifySecondFactor(userId, code) {
  const db = getDb();
  const user = getUserById(userId);
  if (!user || !user.totp_enabled || !user.totp_secret) {
    throw new Error('La verificación en dos pasos no está activada.');
  }
  if (verifyTotp(user.totp_secret, code)) return true;

  const hashed = normalizeRecoveryCode(code) ? hashRecoveryCode(code) : null;
  if (hashed) {
    const codes = parseJsonSafe(user.totp_recovery_codes, []);
    if (Array.isArray(codes) && codes.includes(hashed)) {
      const remaining = codes.filter((item) => item !== hashed);
      db.prepare('UPDATE users SET totp_recovery_codes = ? WHERE id = ?').run(JSON.stringify(remaining), userId);
      return true;
    }
  }
  throw new Error('Código incorrecto. Usa un código TOTP o uno de recuperación.');
}

function assertPassword(userId, password) {
  const db = getDb();
  const user = db.prepare('SELECT id, password_hash FROM users WHERE id = ?').get(userId);
  if (!user) throw new Error('Usuario no encontrado.');
  if (!verifyPassword(password, user.password_hash)) throw new Error('La contraseña actual es incorrecta.');
}

function disableTwoFactor(userId, password, code) {
  const db = getDb();
  const user = getUserById(userId);
  if (!user) throw new Error('Usuario no encontrado.');
  assertPassword(userId, password);
  if (user.totp_enabled) verifySecondFactor(userId, code);
  db.prepare("UPDATE users SET totp_secret = NULL, totp_enabled = 0, totp_recovery_codes = '[]' WHERE id = ?").run(userId);
  return true;
}

function regenerateRecoveryCodes(userId, password, code) {
  const db = getDb();
  const user = getUserById(userId);
  if (!user || !user.totp_enabled) throw new Error('La verificación en dos pasos no está activada.');
  assertPassword(userId, password);
  verifySecondFactor(userId, code);
  const recoveryCodes = generateRecoveryCodes(8);
  db.prepare('UPDATE users SET totp_recovery_codes = ? WHERE id = ?').run(
    JSON.stringify(recoveryCodes.map(hashRecoveryCode)),
    userId
  );
  return recoveryCodes;
}

function createLoginChallenge(userId) {
  const db = getDb();
  const rawToken = crypto.randomBytes(24).toString('base64url');
  const expiresAt = Date.now() + LOGIN_CHALLENGE_TTL_MS;
  db.prepare('DELETE FROM auth_challenges WHERE expires_at < ?').run(Date.now());
  db.prepare('INSERT INTO auth_challenges (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)').run(
    hashToken(rawToken),
    userId,
    expiresAt,
    nowIso()
  );
  return { token: rawToken, expiresAt };
}

function verifyLoginChallenge(token, code) {
  if (!token) return null;
  const db = getDb();
  const tokenHash = hashToken(token);
  const row = db.prepare('SELECT * FROM auth_challenges WHERE token_hash = ?').get(tokenHash);
  if (!row) return null;
  if (Number(row.expires_at) < Date.now()) {
    db.prepare('DELETE FROM auth_challenges WHERE token_hash = ?').run(tokenHash);
    challengeAttempts.delete(tokenHash);
    return null;
  }
  const attempts = (challengeAttempts.get(tokenHash) || 0) + 1;
  if (attempts > MAX_CHALLENGE_ATTEMPTS) {
    db.prepare('DELETE FROM auth_challenges WHERE token_hash = ?').run(tokenHash);
    challengeAttempts.delete(tokenHash);
    throw new Error('Demasiados intentos fallidos. Inicia sesión de nuevo.');
  }
  challengeAttempts.set(tokenHash, attempts);
  if (challengeAttempts.size > 1000) challengeAttempts.clear();
  verifySecondFactor(row.user_id, code);
  db.prepare('DELETE FROM auth_challenges WHERE token_hash = ?').run(tokenHash);
  challengeAttempts.delete(tokenHash);
  return getUserById(row.user_id);
}

module.exports = {
  hashPassword,
  verifyPassword,
  hasAnyUser,
  isAuthEnabled,
  createUser,
  createSession,
  destroySession,
  getSessionUser,
  buildSessionCookie,
  buildClearCookie,
  updateUserPassword,
  getUserById,
  getTwoFactorStatus,
  beginTwoFactorSetup,
  confirmTwoFactorSetup,
  cancelTwoFactorSetup,
  verifySecondFactor,
  disableTwoFactor,
  regenerateRecoveryCodes,
  createLoginChallenge,
  verifyLoginChallenge,
};
