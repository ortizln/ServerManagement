'use strict';

const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
const { DB_PATH } = require('./config');
const { nowIso } = require('./utils');

let dbInstance = null;

function createSchema(db) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS auth_challenges (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS servers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      hostname TEXT NOT NULL,
      role TEXT DEFAULT 'Servidor',
      os TEXT DEFAULT 'Linux',
      ssh_user TEXT DEFAULT 'root',
      ssh_port INTEGER DEFAULT 22,
      provider TEXT DEFAULT '',
      location TEXT DEFAULT '',
      specs TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      is_local INTEGER DEFAULT 0,
      tags TEXT DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS monitors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      url TEXT DEFAULT '',
      hostname TEXT DEFAULT '',
      port INTEGER DEFAULT NULL,
      method TEXT DEFAULT 'GET',
      expected_status TEXT DEFAULT '200-299',
      keyword TEXT DEFAULT '',
      dns_record_type TEXT DEFAULT 'A',
      docker_container TEXT DEFAULT '',
      headers TEXT DEFAULT '{}',
      body TEXT DEFAULT '',
      ignore_tls INTEGER DEFAULT 0,
      check_tls INTEGER DEFAULT 1,
      interval_sec INTEGER DEFAULT 60,
      timeout_sec INTEGER DEFAULT 15,
      max_retries INTEGER DEFAULT 2,
      retry_interval_sec INTEGER DEFAULT 15,
      active INTEGER DEFAULT 1,
      parent_id INTEGER DEFAULT NULL,
      server_id INTEGER DEFAULT NULL,
      push_token TEXT UNIQUE DEFAULT NULL,
      service_name TEXT DEFAULT '',
      description TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (parent_id) REFERENCES monitors(id) ON DELETE SET NULL,
      FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS heartbeats (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      monitor_id INTEGER NOT NULL,
      status INTEGER NOT NULL,
      ping_ms REAL DEFAULT NULL,
      msg TEXT DEFAULT '',
      status_code INTEGER DEFAULT NULL,
      tls_days_left INTEGER DEFAULT NULL,
      tls_expires_at TEXT DEFAULT NULL,
      tls_issuer TEXT DEFAULT NULL,
      important INTEGER DEFAULT 0,
      time TEXT NOT NULL,
      FOREIGN KEY (monitor_id) REFERENCES monitors(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_heartbeats_monitor_time ON heartbeats(monitor_id, time DESC);
    CREATE INDEX IF NOT EXISTS idx_heartbeats_important ON heartbeats(monitor_id, important, time DESC);

    CREATE TABLE IF NOT EXISTS tags (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      color TEXT NOT NULL DEFAULT '#5cdd8b',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS monitor_tags (
      monitor_id INTEGER NOT NULL,
      tag_id INTEGER NOT NULL,
      PRIMARY KEY (monitor_id, tag_id),
      FOREIGN KEY (monitor_id) REFERENCES monitors(id) ON DELETE CASCADE,
      FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      config TEXT NOT NULL DEFAULT '{}',
      is_default INTEGER DEFAULT 0,
      active INTEGER DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS monitor_notifications (
      monitor_id INTEGER NOT NULL,
      notification_id INTEGER NOT NULL,
      PRIMARY KEY (monitor_id, notification_id),
      FOREIGN KEY (monitor_id) REFERENCES monitors(id) ON DELETE CASCADE,
      FOREIGN KEY (notification_id) REFERENCES notifications(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS notification_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      notification_id INTEGER DEFAULT NULL,
      notification_name TEXT DEFAULT '',
      monitor_id INTEGER DEFAULT NULL,
      monitor_name TEXT DEFAULT '',
      status TEXT NOT NULL,
      event_type TEXT NOT NULL,
      message TEXT NOT NULL,
      ok INTEGER NOT NULL DEFAULT 1,
      response_text TEXT DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS maintenances (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      description TEXT DEFAULT '',
      strategy TEXT NOT NULL DEFAULT 'manual',
      active INTEGER DEFAULT 1,
      manual_enabled INTEGER DEFAULT 0,
      start_time TEXT DEFAULT NULL,
      end_time TEXT DEFAULT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS maintenance_monitors (
      maintenance_id INTEGER NOT NULL,
      monitor_id INTEGER NOT NULL,
      PRIMARY KEY (maintenance_id, monitor_id),
      FOREIGN KEY (maintenance_id) REFERENCES maintenances(id) ON DELETE CASCADE,
      FOREIGN KEY (monitor_id) REFERENCES monitors(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS status_pages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      description TEXT DEFAULT '',
      published INTEGER DEFAULT 1,
      show_powered_by INTEGER DEFAULT 1,
      theme TEXT DEFAULT 'auto',
      incident_title TEXT DEFAULT '',
      incident_content TEXT DEFAULT '',
      incident_style TEXT DEFAULT 'info',
      incident_active INTEGER DEFAULT 0,
      footer_text TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS server_metrics (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      server_id INTEGER NOT NULL,
      cpu_percent REAL DEFAULT NULL,
      mem_percent REAL DEFAULT NULL,
      mem_used_bytes INTEGER DEFAULT NULL,
      mem_total_bytes INTEGER DEFAULT NULL,
      disk_percent REAL DEFAULT NULL,
      disk_used_bytes INTEGER DEFAULT NULL,
      disk_total_bytes INTEGER DEFAULT NULL,
      load_1m REAL DEFAULT NULL,
      uptime_sec INTEGER DEFAULT NULL,
      containers_running INTEGER DEFAULT NULL,
      raw_json TEXT DEFAULT '{}',
      time TEXT NOT NULL,
      FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_server_metrics_server_time ON server_metrics(server_id, time DESC);

    CREATE TABLE IF NOT EXISTS status_page_monitors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      status_page_id INTEGER NOT NULL,
      monitor_id INTEGER NOT NULL,
      group_name TEXT DEFAULT 'Servicios',
      sort_order INTEGER DEFAULT 0,
      FOREIGN KEY (status_page_id) REFERENCES status_pages(id) ON DELETE CASCADE,
      FOREIGN KEY (monitor_id) REFERENCES monitors(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS status_page_domains (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      status_page_id INTEGER NOT NULL,
      domain TEXT NOT NULL UNIQUE,
      FOREIGN KEY (status_page_id) REFERENCES status_pages(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_status_page_domains_domain ON status_page_domains(domain);

    CREATE TABLE IF NOT EXISTS backups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      server_id INTEGER DEFAULT NULL,
      server_name TEXT DEFAULT '',
      database_name TEXT DEFAULT '',
      engine TEXT DEFAULT '',
      type TEXT NOT NULL DEFAULT 'manual',
      status TEXT NOT NULL DEFAULT 'pending',
      started_at TEXT DEFAULT NULL,
      finished_at TEXT DEFAULT NULL,
      duration_ms INTEGER DEFAULT NULL,
      file_path TEXT DEFAULT '',
      file_size_bytes INTEGER DEFAULT NULL,
      message TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_backups_created_at ON backups(created_at DESC);

    CREATE TABLE IF NOT EXISTS backup_schedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      server_id INTEGER NOT NULL,
      engine TEXT NOT NULL DEFAULT 'postgres',
      db_host TEXT DEFAULT '127.0.0.1',
      db_port INTEGER DEFAULT NULL,
      db_user TEXT NOT NULL,
      db_password_enc TEXT DEFAULT '',
      databases TEXT NOT NULL DEFAULT '[]',
      remote_dir TEXT DEFAULT '/var/backups/kumapanel',
      frequency TEXT NOT NULL DEFAULT 'daily',
      interval_hours INTEGER DEFAULT 24,
      run_time TEXT DEFAULT '02:00',
      day_of_week INTEGER DEFAULT 1,
      retention_days INTEGER DEFAULT 14,
      enabled INTEGER DEFAULT 1,
      last_run_at TEXT DEFAULT NULL,
      last_status TEXT DEFAULT NULL,
      next_run_at TEXT DEFAULT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_backup_schedules_next_run ON backup_schedules(enabled, next_run_at);
  `);

  // Migraciones seguras para bases de datos existentes
  function ensureColumn(table, column, definition) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!cols.some((c) => c.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  ensureColumn('servers', 'agent_token', 'TEXT DEFAULT NULL');
  ensureColumn('servers', 'last_metrics', "TEXT DEFAULT NULL");
  ensureColumn('servers', 'last_metrics_at', 'TEXT DEFAULT NULL');
  ensureColumn('servers', 'ssh_password_enc', "TEXT DEFAULT ''");

  ensureColumn('users', 'totp_secret', 'TEXT DEFAULT NULL');
  ensureColumn('users', 'totp_enabled', 'INTEGER DEFAULT 0');
  ensureColumn('users', 'totp_recovery_codes', "TEXT DEFAULT '[]'");

  ensureColumn('monitors', 'json_path', "TEXT DEFAULT ''");
  ensureColumn('monitors', 'json_operator', "TEXT DEFAULT '=='");
  ensureColumn('monitors', 'json_expected', "TEXT DEFAULT ''");
  ensureColumn('monitors', 'tls_warn_days', 'INTEGER DEFAULT 14');
  ensureColumn('monitors', 'service_name', "TEXT DEFAULT ''");

  ensureColumn('backups', 'engine', "TEXT DEFAULT ''");
  ensureColumn('backups', 'schedule_id', 'INTEGER DEFAULT NULL');
  ensureColumn('backup_schedules', 'compress', 'INTEGER DEFAULT 1');

  // Asegurar índice único parcial en agent_token y rellenar tokens faltantes
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_servers_agent_token ON servers(agent_token) WHERE agent_token IS NOT NULL');
  const serversWithoutToken = db.prepare('SELECT id FROM servers WHERE agent_token IS NULL').all();
  for (const s of serversWithoutToken) {
    db.prepare('UPDATE servers SET agent_token = ? WHERE id = ?').run(generateAgentToken(), s.id);
  }

  const defaults = [
    ['app_name', 'KumaPanel'],
    ['auth_enabled', '1'],
    ['keep_data_days', '30'],
    ['default_theme', 'dark'],
    ['primary_base_url', ''],
  ];

  const insertSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [key, value] of defaults) {
    insertSetting.run(key, value);
  }

  // Canal de registro local integrado para que siempre haya un canal usable
  const existingLocal = db.prepare("SELECT id FROM notifications WHERE type = 'local' LIMIT 1").get();
  if (!existingLocal) {
    const ts = nowIso();
    db.prepare(
      'INSERT INTO notifications (name, type, config, is_default, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run('Registro interno de alertas', 'local', '{}', 1, 1, ts, ts);
  }

  // Página de estado default si no existe ninguna
  const existingPage = db.prepare('SELECT id FROM status_pages LIMIT 1').get();
  if (!existingPage) {
    const ts = nowIso();
    db.prepare(
      'INSERT INTO status_pages (slug, title, description, published, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('default', 'Estado de mis Servidores', 'Monitoreo en tiempo real de servicios e infraestructura personal.', 1, ts, ts);
  }
}

function getDb(customPath) {
  if (dbInstance) return dbInstance;
  const target = customPath || DB_PATH;
  dbInstance = new DatabaseSync(target);
  createSchema(dbInstance);
  return dbInstance;
}

function closeDb() {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}

function getSetting(key, fallback = null) {
  const db = getDb();
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

function setSetting(key, value) {
  const db = getDb();
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    key,
    String(value)
  );
}

function getAllSettings() {
  const db = getDb();
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const obj = {};
  for (const row of rows) {
    obj[row.key] = row.value;
  }
  return obj;
}

function generatePushToken() {
  return crypto.randomBytes(12).toString('base64url');
}

function generateAgentToken() {
  return crypto.randomBytes(16).toString('base64url');
}

function pruneOldHeartbeats(days) {
  const keepDays = Math.max(1, Number.parseInt(days, 10) || 30);
  const cutoff = new Date(Date.now() - keepDays * 24 * 60 * 60 * 1000).toISOString();
  const db = getDb();
  const info = db.prepare('DELETE FROM heartbeats WHERE time < ?').run(cutoff);
  db.prepare('DELETE FROM notification_logs WHERE created_at < ?').run(cutoff);
  db.prepare('DELETE FROM server_metrics WHERE time < ?').run(cutoff);
  return Number(info.changes || 0);
}

module.exports = {
  getDb,
  closeDb,
  getSetting,
  setSetting,
  getAllSettings,
  generatePushToken,
  generateAgentToken,
  pruneOldHeartbeats,
};
