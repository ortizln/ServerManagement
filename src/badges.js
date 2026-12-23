'use strict';

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function estimateTextWidth(text) {
  return Math.max(24, Math.round(String(text || '').length * 6.8 + 14));
}

function buildSvgBadge({ label, value, color = '#5cdd8b', labelColor = '#21262d' }) {
  const cleanLabel = String(label || 'KumaPanel');
  const cleanValue = String(value || '—');
  const labelW = estimateTextWidth(cleanLabel);
  const valueW = estimateTextWidth(cleanValue);
  const totalW = labelW + valueW;
  const labelX = Math.round(labelW / 2);
  const valueX = Math.round(labelW + valueW / 2);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="22" role="img" aria-label="${escapeXml(
    cleanLabel
  )}: ${escapeXml(cleanValue)}">
  <title>${escapeXml(cleanLabel)}: ${escapeXml(cleanValue)}</title>
  <linearGradient id="s" x2="0" y2="100%">
    <stop offset="0" stop-color="#fff" stop-opacity=".12"/>
    <stop offset="1" stop-opacity=".12"/>
  </linearGradient>
  <clipPath id="r"><rect width="${totalW}" height="22" rx="4" fill="#fff"/></clipPath>
  <g clip-path="url(#r)">
    <rect width="${labelW}" height="22" fill="${escapeXml(labelColor)}"/>
    <rect x="${labelW}" width="${valueW}" height="22" fill="${escapeXml(color)}"/>
    <rect width="${totalW}" height="22" fill="url(#s)"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11" font-weight="600">
    <text x="${labelX}" y="15">${escapeXml(cleanLabel)}</text>
    <text x="${valueX}" y="15">${escapeXml(cleanValue)}</text>
  </g>
</svg>`;
}

function buildMonitorStatusBadge(monitor, stats) {
  let value = 'Sin datos';
  let color = '#6b7280';

  if (!monitor.active) {
    value = 'Pausado';
    color = '#6b7280';
  } else if (stats?.currentStatus === 1) {
    value = 'Activo';
    color = '#16a34a';
  } else if (stats?.currentStatus === 0) {
    value = 'Caído';
    color = '#dc2626';
  } else if (stats?.currentStatus === 3) {
    value = 'Mantenimiento';
    color = '#0284c7';
  } else if (stats?.currentStatus === 2) {
    value = 'Verificando';
    color = '#d97706';
  }

  return buildSvgBadge({ label: monitor.name, value, color });
}

function buildMonitorUptimeBadge(monitor, stats, period = '24h') {
  const pct = period === '30d' ? stats?.uptime30d : stats?.uptime24h;
  const value = pct !== null && pct !== undefined ? `${pct.toFixed(2)}%` : 'N/A';
  let color = '#6b7280';
  if (pct !== null && pct !== undefined) {
    if (pct >= 99.5) color = '#16a34a';
    else if (pct >= 95) color = '#d97706';
    else color = '#dc2626';
  }
  return buildSvgBadge({ label: `${monitor.name} (${period})`, value, color });
}

module.exports = {
  buildSvgBadge,
  buildMonitorStatusBadge,
  buildMonitorUptimeBadge,
};
