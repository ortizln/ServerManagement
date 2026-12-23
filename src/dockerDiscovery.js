'use strict';

const { execFile } = require('node:child_process');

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
            error: available ? msg.slice(0, 200) || 'No se pudo conectar al daemon de Docker.' : 'Docker CLI no está instalado en este equipo.',
            containers: [],
          });
          return;
        }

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

        resolve({
          available: true,
          error: null,
          containers,
        });
      }
    );
  });
}

module.exports = {
  listDockerContainers,
};
