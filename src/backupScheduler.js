'use strict';

/**
 * Programador automático de backups (PostgreSQL y MySQL vía SSH).
 * Sin dependencias externas: usa setInterval y cálculos locales de fecha.
 */

const { getDb, getSetting, setSetting } = require('./db');
const {
  ENGINES,
  DEFAULT_REMOTE_DIR,
  DEFAULT_PORTS,
  getBackupSecret,
  decryptSecret,
  executeRemoteBackup,
} = require('./backupEngine');
const { dispatchBackupNotification } = require('./notifications');
const { nowIso, parseJsonSafe } = require('./utils');

const FREQUENCIES = new Set(['hourly', 'daily', 'weekly', 'interval']);
const TICK_INTERVAL_MS = 30 * 1000;

function parseRunTime(value) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || '02:00').trim());
  if (!match) return { hour: 2, minute: 0 };
  const hour = Math.min(23, Math.max(0, Number.parseInt(match[1], 10)));
  const minute = Math.min(59, Math.max(0, Number.parseInt(match[2], 10)));
  return { hour, minute };
}

/**
 * Calcula la próxima fecha de ejecución en ISO UTC a partir de `fromDate`.
 */
function computeNextRunAt(schedule, fromDate = new Date()) {
  const base = fromDate instanceof Date ? fromDate : new Date(fromDate);
  const frequency = String(schedule.frequency || 'daily').toLowerCase();
  const { hour, minute } = parseRunTime(schedule.run_time);

  if (frequency === 'interval') {
    const hours = Math.max(1, Math.min(720, Number.parseInt(schedule.interval_hours, 10) || 24));
    return new Date(base.getTime() + hours * 3600 * 1000).toISOString();
  }

  if (frequency === 'hourly') {
    const next = new Date(base.getTime());
    next.setSeconds(0, 0);
    next.setMinutes(minute);
    if (next.getTime() <= base.getTime()) {
      next.setHours(next.getHours() + 1);
    }
    return next.toISOString();
  }

  if (frequency === 'weekly') {
    const targetDay = Math.max(0, Math.min(6, Number.parseInt(schedule.day_of_week, 10) || 0));
    const next = new Date(base.getTime());
    next.setSeconds(0, 0);
    next.setHours(hour, minute, 0, 0);
    let diff = (targetDay - next.getDay() + 7) % 7;
    if (diff === 0 && next.getTime() <= base.getTime()) diff = 7;
    next.setDate(next.getDate() + diff);
    return next.toISOString();
  }

  // daily (por defecto)
  const next = new Date(base.getTime());
  next.setSeconds(0, 0);
  next.setHours(hour, minute, 0, 0);
  if (next.getTime() <= base.getTime()) {
    next.setDate(next.getDate() + 1);
  }
  return next.toISOString();
}

/**
 * Ejecuta en segundo plano la cola de backups de una petición o tarea programada
 * y actualiza la bitácora (running -> completed/failed) emitiendo eventos SSE.
 * Devuelve 'completed', 'partial' o 'failed'.
 */
async function processBackupQueue(rows, options, emitEvent) {
  const {
    server,
    engine,
    dbHost,
    dbPort,
    dbUser,
    dbPassword,
    remoteDir,
    retentionDays = 0,
    compress = true,
    scheduleName = '',
    type,
  } = options;
  const db = getDb();
  let okCount = 0;
  let failCount = 0;
  const failures = [];

  for (const row of rows) {
    const startedMs = Date.now();
    try {
      const result = await executeRemoteBackup({
        server,
        engine,
        databaseName: row.database_name,
        dbHost,
        dbPort,
        dbUser,
        dbPassword,
        remoteDir,
        retentionDays,
        compress,
      });
      const finishedAt = nowIso();
      db.prepare(
        `UPDATE backups SET status = 'completed', finished_at = ?, duration_ms = ?,
           file_path = ?, file_size_bytes = ?, message = ? WHERE id = ?`
      ).run(
        finishedAt,
        Date.now() - startedMs,
        result.filePath,
        result.sizeBytes,
        retentionDays > 0
          ? `Backup completado correctamente (retención: ${retentionDays}d).`
          : 'Backup completado correctamente.',
        row.id
      );
      okCount += 1;
    } catch (err) {
      const finishedAt = nowIso();
      const errMsg = String(err.message || 'Error desconocido durante el backup.');
      db.prepare(
        `UPDATE backups SET status = 'failed', finished_at = ?, duration_ms = ?,
           file_path = ?, message = ? WHERE id = ?`
      ).run(finishedAt, Date.now() - startedMs, err.filePath || '', errMsg, row.id);
      failCount += 1;
      failures.push(`${row.database_name}: ${errMsg.slice(0, 180)}`);
    }
    const updated = db.prepare('SELECT * FROM backups WHERE id = ?').get(row.id);
    try {
      emitEvent('backup_updated', { backup: updated, type: type || row.type });
    } catch {
      // ignore
    }
  }

  if (failCount > 0) {
    const engineLabel = engine === 'mysql' ? 'MySQL' : 'PostgreSQL';
    const label = scheduleName ? `Tarea "${scheduleName}"` : `Backup ${type || 'manual'}`;
    const summary = `${label} (${engineLabel} en ${server.name}): fallaron ${failCount} de ${rows.length} base(s).\n${failures.join('\n')}`;
    dispatchBackupNotification(
      {
        title: `[Backup fallido] ${server.name} (${engineLabel})`,
        message: summary.slice(0, 1000),
        serverName: server.name,
        engine: engineLabel,
        status: 'down',
      },
      (log) => {
        try {
          emitEvent('notification_log', log);
        } catch {
          // ignore
        }
      }
    ).catch(() => {});
  }

  if (failCount === 0) return 'completed';
  if (okCount === 0) return 'failed';
  return 'partial';
}

function serializeScheduleRow(row) {
  return {
    id: row.id,
    name: row.name,
    server_id: row.server_id,
    server_name: row.server_name || '',
    engine: row.engine,
    db_host: row.db_host || '127.0.0.1',
    db_port: row.db_port || DEFAULT_PORTS[row.engine] || 5432,
    db_user: row.db_user,
    has_password: Boolean(row.db_password_enc),
    databases: parseJsonSafe(row.databases, []),
    remote_dir: row.remote_dir || DEFAULT_REMOTE_DIR,
    frequency: row.frequency || 'daily',
    interval_hours: row.interval_hours || 24,
    run_time: row.run_time || '02:00',
    day_of_week: row.day_of_week ?? 1,
    retention_days: row.retention_days ?? 14,
    compress: row.compress === undefined || row.compress === null ? true : Boolean(row.compress),
    enabled: Boolean(row.enabled),
    last_run_at: row.last_run_at || null,
    last_status: row.last_status || null,
    next_run_at: row.next_run_at || null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function getAllBackupSchedules() {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT bs.*, s.name AS server_name
       FROM backup_schedules bs
       LEFT JOIN servers s ON s.id = bs.server_id
       ORDER BY bs.enabled DESC, bs.name ASC, bs.id ASC`
    )
    .all();
  return rows.map(serializeScheduleRow);
}

class BackupScheduler {
  constructor({ emitEvent }) {
    this.emitEvent = emitEvent || (() => {});
    this.timer = null;
    this.running = new Set();
  }

  start() {
    this.stop();
    // Asegurar que todas las tareas activas tengan next_run_at válido
    const db = getDb();
    const active = db.prepare("SELECT * FROM backup_schedules WHERE enabled = 1 AND (next_run_at IS NULL OR next_run_at = '')").all();
    for (const s of active) {
      db.prepare('UPDATE backup_schedules SET next_run_at = ? WHERE id = ?').run(computeNextRunAt(s), s.id);
    }

    this.timer = setInterval(() => {
      this.tick().catch((err) => console.error('[backup-scheduler]', err));
    }, TICK_INTERVAL_MS);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async tick(now = new Date()) {
    const db = getDb();
    const due = db
      .prepare('SELECT * FROM backup_schedules WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?')
      .all(now.toISOString());

    for (const schedule of due) {
      if (this.running.has(schedule.id)) continue;
      this.triggerSchedule(schedule.id, { type: 'automatico', now }).catch((err) =>
        console.error(`[backup-schedule ${schedule.id}]`, err)
      );
    }
  }

  async triggerSchedule(scheduleId, { type = 'automatico', now = new Date() } = {}) {
    const id = Number(scheduleId);
    if (this.running.has(id)) {
      throw new Error('Esta tarea programada ya está en ejecución.');
    }

    const db = getDb();
    const schedule = db.prepare('SELECT * FROM backup_schedules WHERE id = ?').get(id);
    if (!schedule) throw new Error('Tarea programada no encontrada.');

    const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(schedule.server_id);
    if (!server) throw new Error('El servidor asociado a esta tarea no existe.');

    const databases = parseJsonSafe(schedule.databases, []);
    if (!Array.isArray(databases) || databases.length === 0) {
      throw new Error('La tarea no tiene bases de datos configuradas.');
    }

    const engine = ENGINES.has(schedule.engine) ? schedule.engine : 'postgres';
    const ts = now.toISOString();
    const nextRunAt = type === 'automatico' && schedule.enabled ? computeNextRunAt(schedule, now) : schedule.next_run_at;

    db.prepare('UPDATE backup_schedules SET last_run_at = ?, last_status = ?, next_run_at = ?, updated_at = ? WHERE id = ?').run(
      ts,
      'running',
      nextRunAt,
      ts,
      id
    );

    const insert = db.prepare(
      `INSERT INTO backups (server_id, server_name, database_name, engine, type, status, started_at, message, schedule_id, created_at)
       VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?, ?)`
    );
    const created = [];
    for (const dbName of databases) {
      const info = insert.run(
        server.id,
        server.name,
        String(dbName),
        engine,
        type,
        ts,
        type === 'automatico' ? `Backup programado (${schedule.name}) en curso...` : 'Backup en curso...',
        id,
        ts
      );
      created.push(db.prepare('SELECT * FROM backups WHERE id = ?').get(Number(info.lastInsertRowid)));
    }

    this.running.add(id);
    this.emitEvent('backup_schedules_changed', { schedules: getAllBackupSchedules() });

    const secret = getBackupSecret(getSetting, setSetting);
    const dbPassword = decryptSecret(schedule.db_password_enc, secret);

    // Ejecutar la cola en segundo plano para responder rápido si se disparó vía API
    processBackupQueue(
      created,
      {
        server,
        engine,
        dbHost: schedule.db_host || '127.0.0.1',
        dbPort: schedule.db_port || DEFAULT_PORTS[engine],
        dbUser: schedule.db_user,
        dbPassword,
        remoteDir: schedule.remote_dir || DEFAULT_REMOTE_DIR,
        retentionDays: Number(schedule.retention_days) || 0,
        compress: schedule.compress === undefined || schedule.compress === null ? true : Boolean(schedule.compress),
        scheduleName: schedule.name,
        type,
      },
      this.emitEvent
    )
      .then((finalStatus) => {
        db.prepare('UPDATE backup_schedules SET last_status = ?, updated_at = ? WHERE id = ?').run(finalStatus, nowIso(), id);
      })
      .catch(() => {
        db.prepare('UPDATE backup_schedules SET last_status = ?, updated_at = ? WHERE id = ?').run('failed', nowIso(), id);
      })
      .finally(() => {
        this.running.delete(id);
        this.emitEvent('backup_schedules_changed', { schedules: getAllBackupSchedules() });
      });

    return { backups: created, nextRunAt };
  }
}

module.exports = {
  FREQUENCIES,
  parseRunTime,
  computeNextRunAt,
  processBackupQueue,
  serializeScheduleRow,
  getAllBackupSchedules,
  BackupScheduler,
};
