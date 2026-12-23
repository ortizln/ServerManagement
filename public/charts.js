/* Gráficas SVG ligeras e interactivas (sin dependencias externas) */
window.Charts = (function () {
  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatTimeShort(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
  }

  function renderLineChart(container, series, options = {}) {
    if (!container) return;
    const width = Math.max(container.clientWidth || 640, 320);
    const height = options.height || 210;
    const pad = { top: 18, right: 16, bottom: 26, left: 48 };
    const innerW = width - pad.left - pad.right;
    const innerH = height - pad.top - pad.bottom;

    const allPoints = series.flatMap((s) => s.points || []);
    if (allPoints.length === 0) {
      container.innerHTML = `<div class="empty-state" style="padding:36px 16px;"><span>Sin datos suficientes todavía</span></div>`;
      return;
    }

    const maxValRaw = Math.max(
      ...allPoints.map((p) => Number(p.value) || 0),
      options.minMax || 10
    );
    const maxVal = options.fixedMax !== undefined ? options.fixedMax : Math.ceil(maxValRaw * 1.15);
    const unit = options.unit || 'ms';
    const xCount = Math.max(...series.map((s) => (s.points || []).length));

    const getX = (idx, len) => {
      if (len <= 1) return pad.left + innerW / 2;
      return pad.left + (idx / (len - 1)) * innerW;
    };
    const getY = (val) => {
      const clamped = Math.max(0, Math.min(maxVal, Number(val) || 0));
      return pad.top + innerH - (clamped / (maxVal || 1)) * innerH;
    };

    const gridLines = 4;
    let gridSvg = '';
    for (let i = 0; i <= gridLines; i += 1) {
      const y = pad.top + (innerH / gridLines) * i;
      const val = Math.round(maxVal - (maxVal / gridLines) * i);
      gridSvg += `<line x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}" stroke="var(--border)" stroke-dasharray="3 4" />`;
      gridSvg += `<text x="${pad.left - 8}" y="${y + 4}" text-anchor="end" fill="var(--text-dim)" font-size="11">${val}${esc(unit)}</text>`;
    }

    // Etiquetas eje X
    const firstSeries = series[0].points || [];
    let xLabels = '';
    if (firstSeries.length > 0) {
      const ticks = Math.min(5, firstSeries.length);
      for (let i = 0; i < ticks; i += 1) {
        const idx = ticks === 1 ? 0 : Math.round((i / (ticks - 1)) * (firstSeries.length - 1));
        const x = getX(idx, firstSeries.length);
        xLabels += `<text x="${x}" y="${height - 6}" text-anchor="middle" fill="var(--text-dim)" font-size="11">${esc(
          formatTimeShort(firstSeries[idx].time)
        )}</text>`;
      }
    }

    let defsSvg = '';
    let pathsSvg = '';
    let dotsSvg = '';

    series.forEach((s, si) => {
      const pts = (s.points || []).filter((p) => p.value !== null && p.value !== undefined);
      if (pts.length === 0) return;
      const color = s.color || '#5cdd8b';
      const gradId = `grad-${si}-${Math.random().toString(36).slice(2, 7)}`;
      defsSvg += `
        <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${color}" stop-opacity="0.32"/>
          <stop offset="100%" stop-color="${color}" stop-opacity="0.0"/>
        </linearGradient>
      `;

      const coords = pts.map((p, idx) => ({
        x: getX(idx, pts.length),
        y: getY(p.value),
        p,
      }));
      const lineD = coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
      const areaD = `${lineD} L${coords[coords.length - 1].x.toFixed(1)},${(pad.top + innerH).toFixed(1)} L${coords[0].x.toFixed(1)},${(pad.top + innerH).toFixed(1)} Z`;

      pathsSvg += `<path d="${areaD}" fill="url(#${gradId})" />`;
      pathsSvg += `<path d="${lineD}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" />`;

      if (xCount <= 80) {
        coords.forEach((c) => {
          const tip = `${s.label ? `${s.label}: ` : ''}${Math.round(c.p.value * 10) / 10} ${unit} · ${formatTimeShort(c.p.time)}`;
          dotsSvg += `<circle class="chart-dot" cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="3.2" fill="${color}" stroke="var(--bg-elevated)" stroke-width="1.5" data-tip="${esc(tip)}" style="cursor:pointer;" />`;
        });
      }
    });

    container.innerHTML = `
      <svg class="chart-svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none">
        <defs>${defsSvg}</defs>
        ${gridSvg}
        ${xLabels}
        ${pathsSvg}
        ${dotsSvg}
      </svg>
    `;
  }

  return { renderLineChart };
})();
