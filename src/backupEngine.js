'use strict';

/**
 * Ejecución real de backups de bases de datos en servidores remotos vía SSH.
 * Sin dependencias externas: usa únicamente child_process (binario ssh del sistema).
 *
 * El archivo de backup se genera SIEMPRE en el servidor remoto de origen
 * (por defecto /var/backups/kumapanel/<servidor>/); el panel solo guarda
 * la ruta, el tamaño y el resultado en la bitácora.
 */

const { execFile } = require('child_process');
const { promisify } = require('util');
const crypto = require('node:crypto');

const execFileAsync = promisify(execFile);

const DEFAULT_REMOTE_DIR = '/var/backups/kumapanel';
const ENGINES = new Set(['postgres', 'mysql']);
const DEFAULT_PORTS = { postgres: 5432, mysql: 3306 };
const DEFAULT_TIMEOUT_MIN = Number.parseInt(process.env.BACKUP_TIMEOUT_MIN || '120', 10);
const SSH_TIMEOUT_MS = (Number.isFinite(DEFAULT_TIMEOUT_MIN) && DEFAULT_TIMEOUT_MIN > 0 ? DEFAULT_TIMEOUT_MIN : 120) * 60 * 1000;
const DISCOVER_TIMEOUT_MS = 20 * 1000;

function deriveEncryptionKey(secret) {
  return crypto.createHash('sha256').update(String(secret)).digest();
}

function getBackupSecret(getSetting, setSetting) {
  if (process.env.BACKUP_SECRET) {
    return process.env.BACKUP_SECRET;
  }
  let stored = getSetting('backup_encryption_key', '');
  if (!stored) {
    stored = crypto.randomBytes(32).toString('hex');
    setSetting('backup_encryption_key', stored);
  }
  return stored;
}

/** Cifra una contraseña de BD con AES-256-GCM para guardarla en SQLite. */
function encryptSecret(plain, secret) {
  const text = String(plain ?? '');
  if (!text) return '';
  const key = deriveEncryptionKey(secret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

/** Descifra una contraseña previamente cifrada con encryptSecret. */
function decryptSecret(stored, secret) {
  const value = String(stored ?? '');
  if (!value) return '';
  if (!value.startsWith('enc:v1:')) return '';
  const parts = value.split(':');
  if (parts.length !== 5) return '';
  try {
    const key = deriveEncryptionKey(secret);
    const iv = Buffer.from(parts[2], 'base64');
    const tag = Buffer.from(parts[3], 'base64');
    const encrypted = Buffer.from(parts[4], 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    return plain.toString('utf8');
  } catch {
    return '';
  }
}

/** Escapa un valor para usarlo como argumento literal en un shell remoto (POSIX). */
function shq(value) {
  return `'${String(value ?? '').replace(/'/g, `'\\''`)}'`;
}

/** Normaliza nombres de servidor/base de datos para usarlos en rutas remotas. */
function sanitizeName(value) {
  const clean = String(value || '')
    .replace(/[^\w.-]+/g, '_')
    .replace(/_{2,}/g, '_')
    .replace(/^[._]+/, '')
    .replace(/[._]+$/, '')
    .slice(0, 80);
  return clean || 'db';
}

/**
 * Construye el comando de dump que se ejecutará en el shell remoto.
 * La contraseña viaja como variable de entorno (PGPASSWORD / MYSQL_PWD)
 * para que no aparezca en la lista de procesos del servidor remoto.
 */
function buildBackupCommand({ engine, databaseName, dbHost, dbPort, dbUser, dbPassword, filePath, compress = false }) {
  const host = shq(dbHost || '127.0.0.1');
  const port = Number(dbPort) || DEFAULT_PORTS[engine] || 5432;
  const user = shq(dbUser || (engine === 'mysql' ? 'root' : 'postgres'));
  const db = shq(databaseName);
  const file = shq(filePath);
  const pwd = dbPassword ? (engine === 'mysql' ? `MYSQL_PWD=${shq(dbPassword)} ` : `PGPASSWORD=${shq(dbPassword)} `) : '';

  if (engine === 'mysql') {
    const dump =
      `${pwd}mysqldump -h ${host} --port=${port} -u ${user} ` +
      `--single-transaction --routines --triggers --events ${db}`;
    return compress ? `set -o pipefail; ${dump} | gzip -c > ${file}` : `${dump} > ${file}`;
  }
  return `${pwd}pg_dump -w -h ${host} -p ${port} -U ${user} -Fc -f ${file} ${db}`;
}

/**
 * Construye el comando para eliminar dumps antiguos según retención en días.
 * Solo actúa dentro del directorio de backup del servidor y sobre archivos .dump/.sql.
 */
function buildCleanupCommand({ dir, ext, retentionDays }) {
  const days = Number.parseInt(retentionDays, 10);
  if (!Number.isFinite(days) || days <= 0) return '';
  if (ext === 'sql' || ext === 'sql.gz') {
    return `find ${shq(dir)} -maxdepth 1 -type f \\( -name '*.sql' -o -name '*.sql.gz' \\) -mtime +${days} -delete`;
  }
  return `find ${shq(dir)} -maxdepth 1 -type f -name '*.dump' -mtime +${days} -delete`;
}

/**
 * Construye el comando para listar las bases de datos disponibles en el servidor.
 */
function buildListDatabasesCommand({ engine, dbHost, dbPort, dbUser, dbPassword }) {
  const host = shq(dbHost || '127.0.0.1');
  const port = Number(dbPort) || DEFAULT_PORTS[engine] || 5432;
  const user = shq(dbUser || (engine === 'mysql' ? 'root' : 'postgres'));
  const pwd = dbPassword ? (engine === 'mysql' ? `MYSQL_PWD=${shq(dbPassword)} ` : `PGPASSWORD=${shq(dbPassword)} `) : '';

  if (engine === 'mysql') {
    return `${pwd}mysql -h ${host} --port=${port} -u ${user} -N -e "SHOW DATABASES;"`;
  }
  return `${pwd}psql -w -h ${host} -p ${port} -U ${user} -d postgres -At -c "SELECT datname FROM pg_database WHERE NOT datistemplate AND datallowconn ORDER BY datname;"`;
}

/** Argumentos SSH comunes: clave, sin interacción y con aviso de host nuevo aceptado. */
function buildSshArgs(server, remoteCmd, { usePassword = false } = {}) {
  const port = Number(server.ssh_port) || 22;
  const user = String(server.ssh_user || 'root');
  const target = `${user}@${server.hostname}`;
  const args = ['-p', String(port)];
  if (!usePassword) {
    args.push('-o', 'BatchMode=yes');
  } else {
    args.push('-o', 'PreferredAuthentications=password,keyboard-interactive');
    args.push('-o', 'PubkeyAuthentication=no');
  }
  args.push(
    '-o',
    'ConnectTimeout=10',
    '-o',
    'ServerAliveInterval=30',
    '-o',
    'ServerAliveCountMax=6',
    '-o',
    'StrictHostKeyChecking=accept-new',
    '-o',
    'LogLevel=ERROR',
    target,
    remoteCmd
  );
  return args;
}

/**
 * Construye la invocación SSH:
 * - Si hay `sshPassword`, usa `sshpass -e ssh ...` pasando la contraseña por `SSHPASS` (env).
 * - Si no hay contraseña, usa `ssh ...` con llave pública (`BatchMode=yes`).
 */
function buildSshCommand(server, remoteCmd, sshPassword = '') {
  const pwd = String(sshPassword || '');
  if (pwd) {
    return {
      bin: 'sshpass',
      args: ['-e', 'ssh', ...buildSshArgs(server, remoteCmd, { usePassword: true })],
      env: { ...process.env, SSHPASS: pwd },
      usingPassword: true,
    };
  }
  return {
    bin: 'ssh',
    args: buildSshArgs(server, remoteCmd, { usePassword: false }),
    env: process.env,
    usingPassword: false,
  };
}

/** Obtiene y descifra la contraseña SSH guardada del servidor (si existe). */
function getServerSshPassword(server) {
  if (!server || !server.ssh_password_enc) return '';
  try {
    const { getSetting, setSetting } = require('./db');
    const secret = getBackupSecret(getSetting, setSetting);
    return decryptSecret(server.ssh_password_enc, secret);
  } catch {
    return '';
  }
}

/**
 * Ejecuta un backup remoto por SSH y devuelve la ruta y el tamaño del archivo.
 * Lanza un Error con mensaje legible si algo falla (SSH, pg_dump, permisos...).
 */
async function executeRemoteBackup({
  server,
  engine,
  databaseName,
  dbHost,
  dbPort,
  dbUser,
  dbPassword,
  remoteDir,
  retentionDays = 0,
  compress = false,
  timeoutMs = SSH_TIMEOUT_MS,
}) {
  const base = String(remoteDir || DEFAULT_REMOTE_DIR).replace(/\/+$/, '');
  const dir = `${base}/${sanitizeName(server.name)}`;
  const useGzip = engine === 'mysql' && Boolean(compress);
  const ext = engine === 'mysql' ? (useGzip ? 'sql.gz' : 'sql') : 'dump';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filePath = `${dir}/${sanitizeName(databaseName)}_${stamp}.${ext}`;

  const steps = [
    `mkdir -p ${shq(dir)}`,
    buildBackupCommand({ engine, databaseName, dbHost, dbPort, dbUser, dbPassword, filePath, compress: useGzip }),
    `stat -c %s ${shq(filePath)}`,
  ];
  const cleanupCmd = buildCleanupCommand({ dir, ext, retentionDays });
  if (cleanupCmd) steps.push(cleanupCmd);
  const remoteCmd = steps.join(' && ');

  const sshPassword = getServerSshPassword(server);
  const sshExec = buildSshCommand(server, remoteCmd, sshPassword);

  try {
    const { stdout } = await execFileAsync(sshExec.bin, sshExec.args, {
      timeout: timeoutMs,
      maxBuffer: 10 * 1024 * 1024,
      windowsHide: true,
      env: sshExec.env,
    });
    const lines = String(stdout || '').trim().split('\n').filter(Boolean);
    const sizeBytes = Number.parseInt(lines[lines.length - 1] || '', 10);
    return {
      ok: true,
      filePath,
      sizeBytes: Number.isFinite(sizeBytes) ? sizeBytes : null,
      output: String(stdout || '').trim(),
    };
  } catch (err) {
    // IMPORTANTE: nunca usar err.message, porque incluye la línea de comando
    // completa (con PGPASSWORD / MYSQL_PWD si el usuario indicó contraseña).
    let message = String(err.stderr || '').trim() || String(err.stdout || '').trim();
    if (!message) {
      if (err.code === 'ENOENT') {
        message = sshExec.usingPassword
          ? 'Se configuró contraseña SSH, pero no se encontró `sshpass` en este sistema. En Debian instala: sudo apt install -y sshpass (en Windows usa llave SSH).'
          : 'No se encontró el binario `ssh` en el servidor donde corre KumaPanel.';
      } else if (err.killed || err.signal === 'SIGTERM') {
        message = `El backup superó el tiempo límite de ${Math.round(timeoutMs / 60000)} minutos.`;
      } else if (typeof err.code === 'number') {
        message =
          `El comando remoto falló (código ${err.code}). ` +
          `Revisa la conectividad SSH, el usuario/puerto y las credenciales de la base de datos.`;
      } else {
        message = `No se pudo conectar por SSH a ${server.ssh_user || 'root'}@${server.hostname}.`;
      }
    }
    if (/permission denied/i.test(message) && /mkdir|output file|open/i.test(message)) {
      const user = server.ssh_user || 'root';
      message += ` — Solución en el servidor remoto: sudo mkdir -p ${dir} && sudo chown -R ${user}:${user} ${base}`;
    }
    const error = new Error(message.slice(0, 1200));
    error.filePath = filePath;
    throw error;
  }
}

const MYSQL_SYSTEM_DBS = new Set(['information_schema', 'performance_schema', 'mysql', 'sys']);

/** Lista las bases de datos del servidor remoto vía SSH (PostgreSQL o MySQL). */
async function listRemoteDatabases({
  server,
  engine,
  dbHost,
  dbPort,
  dbUser,
  dbPassword,
  timeoutMs = DISCOVER_TIMEOUT_MS,
}) {
  const remoteCmd = buildListDatabasesCommand({ engine, dbHost, dbPort, dbUser, dbPassword });
  const sshPassword = getServerSshPassword(server);
  const sshExec = buildSshCommand(server, remoteCmd, sshPassword);
  try {
    const { stdout } = await execFileAsync(sshExec.bin, sshExec.args, {
      timeout: timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
      env: sshExec.env,
    });
    const list = String(stdout || '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .filter((name) => (engine === 'mysql' ? !MYSQL_SYSTEM_DBS.has(name.toLowerCase()) : true));
    return { ok: true, databases: list };
  } catch (err) {
    let message = String(err.stderr || '').trim() || String(err.stdout || '').trim();
    if (!message) {
      if (err.code === 'ENOENT') {
        message = sshExec.usingPassword
          ? 'Se configuró contraseña SSH, pero no se encontró `sshpass` en este sistema. En Debian instala: sudo apt install -y sshpass (en Windows usa llave SSH).'
          : 'No se encontró el binario `ssh` en el servidor donde corre KumaPanel.';
      } else if (err.killed || err.signal === 'SIGTERM') {
        message = 'La detección de bases de datos superó el tiempo límite.';
      } else {
        message = `No se pudo listar las bases de datos en ${server.ssh_user || 'root'}@${server.hostname}:${server.ssh_port || 22}.`;
      }
    }
    const sshPort = Number(server.ssh_port) || 22;
    if (sshPort === 5432 || sshPort === 3306) {
      message += ` (Nota: el puerto SSH del servidor está en ${sshPort}, que suele ser el puerto de BD; normalmente SSH usa el puerto 22.)`;
    }
    throw new Error(message.slice(0, 1200));
  }
}

module.exports = {
  DEFAULT_REMOTE_DIR,
  DEFAULT_PORTS,
  ENGINES,
  SSH_TIMEOUT_MS,
  shq,
  sanitizeName,
  getBackupSecret,
  encryptSecret,
  decryptSecret,
  buildBackupCommand,
  buildCleanupCommand,
  buildListDatabasesCommand,
  buildSshArgs,
  buildSshCommand,
  getServerSshPassword,
  executeRemoteBackup,
  listRemoteDatabases,
};
