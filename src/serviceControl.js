'use strict';

/**
 * Control de servicios asociados a un monitor: iniciar, parar, reiniciar
 * y ver últimos logs (journalctl para systemd / docker logs para contenedores).
 *
 * Sin dependencias externas: child_process + el binario ssh del sistema.
 * Si el monitor tiene servidor asociado la acción viaja por SSH; si no,
 * se ejecuta en el host donde corre KumaPanel.
 */

const { execFile } = require('child_process');
const { promisify } = require('util');
const { shq, buildSshCommand, getServerSshPassword } = require('./backupEngine');
const { isSafeContainerName } = require('./utils');

const execFileAsync = promisify(execFile);

const ACTIONS = new Set(['start', 'stop', 'restart']);
// Nombres de unidades systemd: letras, dígitos, @ _ . : - (p. ej. nginx.service, app@1.timer)
const SERVICE_NAME_RE = /^[A-Za-z0-9@_.:-]{1,128}$/;
const DEFAULT_TIMEOUT_MS = 30000;
const DEFAULT_LOG_LINES = 100;

function isSafeServiceName(name) {
  return SERVICE_NAME_RE.test(String(name || ''));
}

/**
 * Determina qué se va a controlar a partir del monitor:
 * - monitor Docker → el contenedor (docker start/stop/restart)
 * - cualquier otro tipo → el servicio systemd indicado en service_name
 */
function resolveServiceTarget(monitor) {
  if (!monitor) return null;
  if (monitor.type === 'docker') {
    const container = String(monitor.docker_container || monitor.hostname || '').trim();
    if (!container || !isSafeContainerName(container)) return null;
    return { kind: 'docker', target: container };
  }
  const service = String(monitor.service_name || '').trim();
  if (!service || !isSafeServiceName(service)) return null;
  return { kind: 'systemd', target: service };
}

function buildArgv({ kind, action, target }) {
  return kind === 'docker' ? ['docker', [action, target]] : ['systemctl', [action, target]];
}

function buildLogsArgv({ kind, target, lines }) {
  const n = Math.min(500, Math.max(10, Number(lines) || DEFAULT_LOG_LINES));
  return kind === 'docker'
    ? ['docker', ['logs', '--tail', String(n), '--timestamps', target]]
    : ['journalctl', ['-u', target, '-n', String(n), '--no-pager', '-o', 'short-iso']];
}

/**
 * Mensaje de error legible y seguro: nunca se incluye la línea de comando
 * completa (consistencia con backupEngine y ausencia de secretos).
 */
function describeFailure(err, bin, timeoutMs) {
  const stderr = String(err.stderr || '').trim();
  const stdout = String(err.stdout || '').trim();
  if (stderr) return stderr.slice(0, 600);
  if (stdout) return stdout.slice(0, 600);
  if (err.code === 'ENOENT') {
    return `No se encontró el binario \`${bin}\` en el host donde se ejecuta la acción.`;
  }
  if (err.killed || err.signal === 'SIGTERM') {
    return `La operación superó el tiempo límite de ${Math.round(timeoutMs / 1000)} segundos.`;
  }
  if (typeof err.code === 'number') {
    return `El comando falló con código ${err.code}. Revisa permisos (¿sudo?) y que el servicio exista.`;
  }
  return 'No se pudo ejecutar la operación.';
}

async function execAction({ server, bin, args, timeoutMs }) {
  if (server) {
    const remoteCmd = [bin, ...args].map(shq).join(' ');
    const sshExec = buildSshCommand(server, remoteCmd, getServerSshPassword(server));
    return execFileAsync(sshExec.bin, sshExec.args, {
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      env: sshExec.env,
    });
  }
  return execFileAsync(bin, args, {
    timeout: timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
  });
}

/** Ejecuta start/stop/restart sobre el destino resuelto del monitor. */
async function runServiceAction({ server, kind, action, target, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  if (!ACTIONS.has(action)) {
    throw new Error(`Acción no válida: ${action}. Usa start, stop o restart.`);
  }
  const [bin, args] = buildArgv({ kind, action, target });
  try {
    const { stdout, stderr } = await execAction({ server, bin, args, timeoutMs });
    return {
      ok: true,
      action,
      kind,
      target,
      host: server ? `${server.ssh_user || 'root'}@${server.hostname}` : 'local',
      output: String(stdout || stderr || '').trim().slice(0, 2000),
    };
  } catch (err) {
    throw new Error(describeFailure(err, bin, timeoutMs));
  }
}

/** Devuelve las últimas líneas de log del servicio (journalctl o docker logs). */
async function fetchServiceLogs({ server, kind, target, lines, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const [bin, args] = buildLogsArgv({ kind, target, lines });
  try {
    const { stdout, stderr } = await execAction({ server, bin, args, timeoutMs });
    const text = String(stdout || stderr || '').trim();
    return {
      ok: true,
      kind,
      target,
      host: server ? `${server.ssh_user || 'root'}@${server.hostname}` : 'local',
      truncated: text.length > 60000,
      logs: text.slice(-60000),
    };
  } catch (err) {
    throw new Error(describeFailure(err, bin, timeoutMs));
  }
}

module.exports = {
  ACTIONS,
  DEFAULT_LOG_LINES,
  DEFAULT_TIMEOUT_MS,
  isSafeServiceName,
  resolveServiceTarget,
  buildArgv,
  buildLogsArgv,
  runServiceAction,
  fetchServiceLogs,
};
