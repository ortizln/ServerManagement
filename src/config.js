'use strict';

const path = require('node:path');
const fs = require('node:fs');

const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT_DIR, 'data'));

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.resolve(process.env.DB_PATH || path.join(DATA_DIR, 'kuma.db'));
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const PORT = Number.parseInt(process.env.PORT || '3001', 10);
const HOST = process.env.HOST || '0.0.0.0';
const SESSION_COOKIE_NAME = 'kuma_session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 14; // 14 días

const MONITOR_TYPES = new Set([
  'http',
  'json-query',
  'websocket',
  'steam',
  'tcp',
  'ping',
  'dns',
  'push',
  'docker',
  'group',
]);
const MONITOR_STATUS = {
  DOWN: 0,
  UP: 1,
  PENDING: 2,
  MAINTENANCE: 3,
};

const NOTIFICATION_TYPES = new Set([
  'webhook',
  'discord',
  'telegram',
  'slack',
  'gotify',
  'pushover',
  'smtp',
  'local',
]);

module.exports = {
  ROOT_DIR,
  DATA_DIR,
  DB_PATH,
  PUBLIC_DIR,
  PORT,
  HOST,
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
  MONITOR_TYPES,
  MONITOR_STATUS,
  NOTIFICATION_TYPES,
};
