'use strict';

const os = require('node:os');
const fs = require('node:fs');
const { nowIso } = require('./utils');

let prevCpuInfo = null;
const history = [];
const MAX_HISTORY = 60;

function sampleCpuTimes() {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    const times = cpu.times;
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.idle + times.irq;
  }
  return { idle, total, cores: cpus.length, model: cpus[0]?.model || 'Desconocido', speed: cpus[0]?.speed || 0 };
}

function getCpuUsage() {
  const current = sampleCpuTimes();
  let usagePct = 0;

  if (prevCpuInfo) {
    const totalDiff = current.total - prevCpuInfo.total;
    const idleDiff = current.idle - prevCpuInfo.idle;
    if (totalDiff > 0) {
      usagePct = Math.round(((totalDiff - idleDiff) / totalDiff) * 1000) / 10;
    }
  }
  prevCpuInfo = current;
  return {
    percent: Math.max(0, Math.min(100, usagePct)),
    cores: current.cores,
    model: current.model.trim(),
    speedMhz: current.speed,
  };
}

function getDiskStats() {
  const mounts = [];
  const candidates =
    process.platform === 'win32'
      ? ['C:\\', 'D:\\', 'E:\\', 'F:\\']
      : ['/', '/home', '/var', '/data'];

  const seen = new Set();
  for (const target of candidates) {
    try {
      if (!fs.existsSync(target)) continue;
      if (typeof fs.statfsSync !== 'function') continue;
      const stat = fs.statfsSync(target);
      const total = Number(stat.blocks) * Number(stat.bsize);
      if (!total || total <= 0) continue;
      const free = Number(stat.bavail ?? stat.bfree) * Number(stat.bsize);
      const used = Math.max(0, total - free);
      const sig = `${total}-${stat.bsize}`;
      if (process.platform !== 'win32' && target !== '/' && seen.has(sig)) continue;
      seen.add(sig);

      mounts.push({
        mount: target,
        totalBytes: total,
        usedBytes: used,
        freeBytes: free,
        percent: Math.round((used / total) * 1000) / 10,
      });
    } catch {
      // Ignorar unidades inaccesibles
    }
  }
  return mounts;
}

function getNetworkInterfaces() {
  const raw = os.networkInterfaces();
  const list = [];
  for (const [name, addrs] of Object.entries(raw)) {
    if (!Array.isArray(addrs)) continue;
    for (const addr of addrs) {
      if (addr.internal) continue;
      if (addr.family === 'IPv4' || addr.family === 4) {
        list.push({
          name,
          address: addr.address,
          mac: addr.mac,
          netmask: addr.netmask,
        });
      }
    }
  }
  return list;
}

function collectSystemStats() {
  const cpu = getCpuUsage();
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = Math.max(0, totalMem - freeMem);
  const memPercent = totalMem > 0 ? Math.round((usedMem / totalMem) * 1000) / 10 : 0;
  const load = os.loadavg().map((v) => Math.round(v * 100) / 100);
  const time = nowIso();

  const point = {
    time,
    cpuPercent: cpu.percent,
    memPercent,
  };
  history.push(point);
  if (history.length > MAX_HISTORY) {
    history.shift();
  }

  return {
    time,
    hostname: os.hostname(),
    platform: os.platform(),
    arch: os.arch(),
    release: os.release(),
    nodeVersion: process.version,
    uptimeSec: Math.round(os.uptime()),
    processUptimeSec: Math.round(process.uptime()),
    processMemoryBytes: process.memoryUsage().rss,
    loadAvg: load,
    cpu,
    memory: {
      totalBytes: totalMem,
      usedBytes: usedMem,
      freeBytes: freeMem,
      percent: memPercent,
    },
    disks: getDiskStats(),
    network: getNetworkInterfaces(),
    history: history.slice(),
  };
}

// Inicializar muestra base de CPU
sampleCpuTimes();
prevCpuInfo = sampleCpuTimes();

module.exports = {
  collectSystemStats,
};
