'use strict';

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { shq, buildSshCommand, getServerSshPassword } = require('./backupEngine');
const { isSafeContainerName } = require('./utils');

const execFileAsync = promisify(execFile);
const DOCKER_ACTIONS = new Set(['start', 'stop', 'restart']);

function parseDockerLines(stdout) {
  const containers = [];
  const lines = String(stdout || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  for (const line of lines) {
    try {
      const parsed = JSON.parse(line);
      containers.push({
        id: parsed.ID || '',
        name: parsed.Names || '',
        image: parsed.Image || '',
        state: String(parsed.State || '').toLowerCase(),
        status: parsed.Status || '',
        ports: parsed.Ports || '',
        createdAt: parsed.CreatedAt || '',
      });
    } catch {
      // ignorar línea malformada
    }
  }
  return containers;
}

function listDockerContainers(timeoutMs = 6000) {
  return new Promise((resolve) => {
    execFile(
      'docker',
      ['ps', '-a', '--format', '{{json .}}'],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const msg = String(stderr || err.message || '').trim();
          const available = err.code !== 'ENOENT';
          resolve({
            available,
            error: available ? msg.slice(0, 300) || 'No se pudo conectar al daemon de Docker.' : 'Docker CLI no está instalado en este equipo.',
            containers: [],
          });
          return;
        }
        resolve({
          available: true,
          error: null,
          containers: parseDockerLines(stdout),
        });
      }
    );
  });
}

async function execOnServer(server, bin, args, timeoutMs) {
  if (server && !server.is_local) {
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

function describeDockerError(err, sshUsingPassword = false) {
  const stderr = String(err.stderr || '').trim();
  const stdout = String(err.stdout || '').trim();
  if (stderr) return stderr.slice(0, 600);
  if (stdout) return stdout.slice(0, 600);
  if (err.code === 'ENOENT') {
    return sshUsingPassword
      ? 'Se configuró contraseña SSH, pero no se encontró `sshpass` en este sistema. En Debian instala: sudo apt install -y sshpass'
      : 'No se encontró `docker` o `ssh` en el sistema.';
  }
  if (err.killed || err.signal === 'SIGTERM') {
    return 'La consulta Docker superó el tiempo límite.';
  }
  return 'No se pudo consultar Docker en el servidor.';
}

async function listServerDockerContainers(server, timeoutMs = 15000) {
  if (!server || server.is_local) {
    return listDockerContainers(timeoutMs);
  }
  const hasPwd = Boolean(server.ssh_password_enc);
  try {
    const { stdout } = await execOnServer(server, 'docker', ['ps', '-a', '--format', '{{json .}}'], timeoutMs);
    return {
      available: true,
      error: null,
      containers: parseDockerLines(stdout),
    };
  } catch (err) {
    return {
      available: false,
      error: describeDockerError(err, hasPwd),
      containers: [],
    };
  }
}

async function runServerDockerAction(server, containerName, action, timeoutMs = 30000) {
  const name = String(containerName || '').trim();
  const act = String(action || '').toLowerCase();
  if (!isSafeContainerName(name)) {
    throw new Error('Nombre de contenedor Docker inválido.');
  }
  if (!DOCKER_ACTIONS.has(act)) {
    throw new Error('Acción Docker no válida. Usa start, stop o restart.');
  }
  const hasPwd = Boolean(server && !server.is_local && server.ssh_password_enc);
  try {
    const { stdout, stderr } = await execOnServer(server, 'docker', [act, name], timeoutMs);
    return {
      ok: true,
      container: name,
      action: act,
      output: String(stdout || stderr || '').trim().slice(0, 1000),
    };
  } catch (err) {
    throw new Error(describeDockerError(err, hasPwd));
  }
}

async function fetchServerDockerLogs(server, containerName, lines = 120, timeoutMs = 30000) {
  const name = String(containerName || '').trim();
  if (!isSafeContainerName(name)) {
    throw new Error('Nombre de contenedor Docker inválido.');
  }
  const n = Math.min(500, Math.max(10, Number(lines) || 120));
  const hasPwd = Boolean(server && !server.is_local && server.ssh_password_enc);
  try {
    const { stdout, stderr } = await execOnServer(server, 'docker', ['logs', '--tail', String(n), '--timestamps', name], timeoutMs);
    const text = String(stdout || stderr || '').trim();
    return {
      ok: true,
      container: name,
      truncated: text.length > 60000,
      logs: text.slice(-60000),
    };
  } catch (err) {
    throw new Error(describeDockerError(err, hasPwd));
  }
}

module.exports = {
  DOCKER_ACTIONS,
  parseDockerLines,
  listDockerContainers,
  listServerDockerContainers,
  runServerDockerAction,
  fetchServerDockerLogs,
};
