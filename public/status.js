(function () {
  const root = document.getElementById('status-root');
  const tooltip = document.getElementById('tooltip');

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function getSlug() {
    // El servidor inyecta este valor cuando el Host está mapeado a una página
    if (window.KUMA_STATUS_SLUG) return window.KUMA_STATUS_SLUG;
    const parts = window.location.pathname.split('/').filter(Boolean);
    if (parts[0] === 'status' && parts[1]) return decodeURIComponent(parts[1]);
    return 'default';
  }

  function statusClass(s) {
    if (s === 1) return 'up';
    if (s === 0) return 'down';
    if (s === 3) return 'maint';
    if (s === 2) return 'pending';
    return 'paused';
  }

  function statusLabel(s) {
    if (s === 1) return 'Operativo';
    if (s === 0) return 'Caído';
    if (s === 3) return 'Mantenimiento';
    if (s === 2) return 'Verificando';
    return 'Sin datos';
  }

  function overallMeta(overall) {
    if (overall === 'major_outage') return { text: 'Interrupción mayor de servicios', cls: 'major_outage' };
    if (overall === 'partial_outage') return { text: 'Degradación o caída parcial', cls: 'partial_outage' };
    if (overall === 'maintenance') return { text: 'Servicios en mantenimiento', cls: 'maintenance' };
    return { text: 'Todos los sistemas operativos', cls: '' };
  }

  function formatTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'medium' });
  }

  function bindTooltips() {
    document.querySelectorAll('[data-tip]').forEach((el) => {
      el.addEventListener('mouseenter', () => {
        tooltip.textContent = el.getAttribute('data-tip');
        tooltip.style.display = 'block';
      });
      el.addEventListener('mousemove', (e) => {
        tooltip.style.left = `${Math.min(window.innerWidth - 260, e.clientX + 14)}px`;
        tooltip.style.top = `${Math.max(12, e.clientY - 40)}px`;
      });
      el.addEventListener('mouseleave', () => {
        tooltip.style.display = 'none';
      });
    });
  }

  function applyTheme(theme) {
    if (theme === 'light') document.documentElement.setAttribute('data-theme', 'light');
    else if (theme === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
    else {
      const prefersLight = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches;
      document.documentElement.setAttribute('data-theme', prefersLight ? 'light' : 'dark');
    }
  }

  async function loadPage() {
    const slug = getSlug();
    try {
      const res = await fetch(`/api/status-pages/public/${encodeURIComponent(slug)}`);
      const data = await res.json();
      if (!res.ok || !data.ok) {
        root.innerHTML = `
          <div class="public-container">
            <div class="card empty-state">
              <h3>Página de estado no encontrada</h3>
              <p>No existe una página pública publicada con el identificador <code>${esc(slug)}</code>.</p>
              <a class="btn btn-primary" href="/">Ir al panel</a>
            </div>
          </div>
        `;
        window.I18n.translateDOM(root);
        return;
      }

      const page = data.page;
      applyTheme(page.theme);
      document.title = `${page.title} — ${window.I18n.t('Estado')}`;

      const overall = overallMeta(page.overallStatus);
      const incidentHtml = page.incident
        ? `
          <div class="incident-banner ${esc(page.incident.style || 'info')}">
            <strong>${esc(page.incident.title || 'Aviso')}</strong>
            ${page.incident.content ? `<p style="margin:6px 0 0;color:var(--text-muted);">${esc(page.incident.content)}</p>` : ''}
          </div>
        `
        : '';

      const groupsHtml =
        page.groups.length === 0
          ? `<div class="card empty-state"><h3>Sin servicios publicados</h3><p>Añade monitores a esta página de estado desde el panel de administración.</p></div>`
          : page.groups
              .map(
                (g) => `
                  <div class="card">
                    <h2 class="card-title">${esc(g.name)}</h2>
                    ${g.monitors
                      .map((m) => {
                        const cls = statusClass(m.status);
                        const uptimeTxt = m.uptime24h !== null && m.uptime24h !== undefined ? `${m.uptime24h.toFixed(2)}%` : '—';
                        const barsCount = 36;
                        const pad = Math.max(0, barsCount - m.beats.length);
                        const barsHtml =
                          Array.from({ length: pad })
                            .map(() => `<div class="beat-bar" style="opacity:0.25"></div>`)
                            .join('') +
                          m.beats
                            .map((b) => {
                              const tip = `${statusLabel(b.status)} · ${formatTime(b.time)}${b.ping_ms !== null ? ` · ${Math.round(b.ping_ms)} ms` : ''}${b.msg ? ` · ${b.msg}` : ''}`;
                              return `<div class="beat-bar ${statusClass(b.status)}" data-tip="${esc(tip)}"></div>`;
                            })
                            .join('');
                        return `
                          <div class="public-monitor-row">
                            <div class="public-monitor-head">
                              <div style="display:flex;align-items:center;gap:10px;min-width:0;">
                                <span class="uptime-pill ${cls}">${esc(uptimeTxt)}</span>
                                <strong style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(m.name)}</strong>
                              </div>
                              <div style="display:flex;align-items:center;gap:10px;flex-shrink:0;">
                                ${m.avgPing24h !== null ? `<span style="font-size:12px;color:var(--text-dim);">${Math.round(m.avgPing24h)} ms prom.</span>` : ''}
                                <span class="status-badge ${cls}" style="padding:3px 10px;font-size:12px;"><span class="status-dot"></span>${esc(statusLabel(m.status))}</span>
                              </div>
                            </div>
                            <div class="heartbeat-bar" style="height:26px;margin:2px 0;">${barsHtml}</div>
                            <div class="heartbeat-footer">
                              <span>Hace 36 comprobaciones</span>
                              <span>Ahora</span>
                            </div>
                          </div>
                        `;
                      })
                      .join('')}
                  </div>
                `
              )
              .join('');

      root.innerHTML = `
        <div class="public-container">
          <header style="display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;">
            <div style="display:flex;align-items:center;gap:12px;">
              <div class="brand-mark">${window.icon('pulse')}</div>
              <div>
                <h1 style="margin:0;font-size:24px;">${esc(page.title)}</h1>
                ${page.description ? `<p style="margin:2px 0 0;color:var(--text-muted);">${esc(page.description)}</p>` : ''}
              </div>
            </div>
            <div class="live-pill connected">
              <span class="live-dot"></span>
              <span class="live-text">En vivo</span>
            </div>
          </header>

          <div class="overall-banner ${overall.cls}">
            <span style="display:flex;align-items:center;gap:10px;">
              <span class="status-dot"></span>
              ${esc(overall.text)}
            </span>
            <span style="font-size:12px;font-weight:500;opacity:0.85;">Actualizado: ${esc(formatTime(page.updatedAt))}</span>
          </div>

          ${incidentHtml}
          ${groupsHtml}

          <footer style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;color:var(--text-dim);font-size:12.5px;padding-top:8px;">
            <span>${esc(page.footer_text || '')}</span>
            <div style="display:flex;align-items:center;gap:14px;">
              ${page.show_powered_by ? `<span>Monitorizado con <strong>KumaPanel</strong></span>` : ''}
              <a href="/">Panel Admin</a>
            </div>
          </footer>
        </div>
      `;
      window.I18n.translateDOM(root);
      bindTooltips();
    } catch {
      root.innerHTML = `<div class="public-container"><div class="card empty-state"><h3>Error al cargar la página</h3><p>No se pudo conectar con el servidor.</p></div></div>`;
      window.I18n.translateDOM(root);
    }
  }

  window.I18n.translateDOM(document.documentElement);
  loadPage();

  try {
    const es = new EventSource('/api/events/public');
    let timer = null;
    const debounced = () => {
      clearTimeout(timer);
      timer = setTimeout(loadPage, 400);
    };
    es.addEventListener('heartbeat', debounced);
    es.addEventListener('monitors_changed', debounced);
    es.addEventListener('status_pages_changed', debounced);
    es.addEventListener('maintenances_changed', debounced);
  } catch {
    setInterval(loadPage, 30000);
  }
})();
