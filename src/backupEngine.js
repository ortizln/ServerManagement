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

const execFileAsync = promisify(execFile);

const DEFAULT_REMOTE_DIR = '/var/backups/kumapanel';
const ENGINES = new Set(['postgres', 'mysql']);
const DEFAULT_PORTS = { postgres: 5432, mysql: 3306 };
const SSH_TIMEOUT_MS = 15 * 60 * 1000; // 15 minutos por base de datos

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
function buildBackupCommand({ engine, databaseName, dbHost, dbPort, dbUser, dbPassword, filePath }) {
  const host = shq(dbHost || '127.0.0.1');
  const port = Number(dbPort) || DEFAULT_PORTS[engine] || 5432;
  const user = shq(dbUser || (engine === 'mysql' ? 'root' : 'postgres'));
  const db = shq(databaseName);
  const file = shq(filePath);
  const pwd = dbPassword ? (engine === 'mysql' ? `MYSQL_PWD=${shq(dbPassword)} ` : `PGPASSWORD=${shq(dbPassword)} `) : '';

  if (engine === 'mysql') {
    return (
      `${pwd}mysqldump -h ${host} --port=${port} -u ${user} ` +
      `--single-transaction --routines --triggers --events ${db} > ${file}`
    );
  }
  return `${pwd}pg_dump -h ${host} -p ${port} -U ${user} -Fc -f ${file} ${db}`;
}

/** Argumentos SSH comunes: clave, sin interacción y con aviso de host nuevo aceptado. */
function buildSshArgs(server, remoteCmd) {
  const port = Number(server.ssh_port) || 22;
  const user = String(server.ssh_user || 'root');
  const target = `${user}@${server.hostname}`;
  return [
    '-p',
    String(port),
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=10',
    '-o',
    'StrictHostKeyChecking=accept-new',
    '-o',
    'LogLevel=ERROR',
    target,
    remoteCmd,
  ];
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
  timeoutMs = SSH_TIMEOUT_MS,
}) {
  const base = String(remoteDir || DEFAULT_REMOTE_DIR).replace(/\/+$/, '');
  const dir = `${base}/${sanitizeName(server.name)}`;
  const ext = engine === 'mysql' ? 'sql' : 'dump';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filePath = `${dir}/${sanitizeName(databaseName)}_${stamp}.${ext}`;

  const remoteCmd = [
    `mkdir -p ${shq(dir)}`,
    buildBackupCommand({ engine, databaseName, dbHost, dbPort, dbUser, dbPassword, filePath }),
    `stat -c %s ${shq(filePath)}`,
  ].join(' && ');

  try {
    const { stdout } = await execFileAsync('ssh', buildSshArgs(server, remoteCmd), {
      timeout: timeoutMs,
      maxBuffer: 10 * 1024 * 1024,
      windowsHide: true,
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
        message = 'No se encontró el binario `ssh` en el servidor donde corre KumaPanel.';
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
    const error = new Error(message.slice(0, 600));
    error.filePath = filePath;
    throw error;
  }
}

module.exports = {
  DEFAULT_REMOTE_DIR,
  DEFAULT_PORTS,
  ENGINES,
  SSH_TIMEOUT_MS,
  shq,
  sanitizeName,
  buildBackupCommand,
  buildSshArgs,
  executeRemoteBackup,
};
