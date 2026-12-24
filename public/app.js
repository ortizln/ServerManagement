/* KumaPanel SPA — Control y Administrador de Servidores Personal */
(function () {
  const appEl = document.getElementById('app');
  const modalRoot = document.getElementById('modal-root');
  const tooltipEl = document.getElementById('tooltip');
  const toastsEl = document.getElementById('toasts');

  const state = {
    auth: { loading: true, needsSetup: false, authEnabled: true, authenticated: false, user: null, appName: 'KumaPanel' },
    view: 'dashboard', // dashboard | servers | maintenance | status_pages | notifications | settings
    theme: localStorage.getItem('kuma_theme') || 'dark',
    sseConnected: false,
    sse: null,
    settings: {},
    monitors: [],
    tags: [],
    notifications: [],
    notificationLogs: [],
    servers: [],
    maintenances: [],
    statusPages: [],
    incidents: [],
    incidentFilter: 'all',
    backups: [],
    backupSchedules: [],
    backupsLoaded: false,
    backupFilters: { serverId: '', type: 'all', search: '' },
    dockerInfo: { loaded: false, available: false, error: null, containers: [] },
    systemStats: null,
    selectedMonitorId: null,
    selectedRange: '24h',
    monitorHistory: { heartbeats: [], events: [], stats: null },
    filters: { search: '', status: 'all', tagId: '', serverId: '' },
    soundEnabled: localStorage.getItem('kuma_sound') === '1',
    twoFactor: { enabled: false, pending: false, recoveryCodesLeft: 0 },
  };

  function playAlertSound(isDown = true) {
    if (!state.soundEnabled) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = isDown ? 'sawtooth' : 'sine';
      osc.frequency.setValueAtTime(isDown ? 420 : 660, ctx.currentTime);
      if (isDown) osc.frequency.exponentialRampToValueAtTime(220, ctx.currentTime + 0.25);
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.3);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.32);
    } catch {
      // ignore autoplay restriction
    }
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function toast(message, type = 'success') {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = window.I18n.t(message);
    toastsEl.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.25s';
      setTimeout(() => el.remove(), 260);
    }, 3400);
  }

  function applyTheme(theme) {
    state.theme = theme === 'light' ? 'light' : 'dark';
    localStorage.setItem('kuma_theme', state.theme);
    document.documentElement.setAttribute('data-theme', state.theme);
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
    return `${(n / 1024 ** i).toFixed(i >= 2 ? 1 : 0)} ${units[i]}`;
  }

  function formatUptime(sec) {
    const s = Math.max(0, Number(sec) || 0);
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (d > 0) return `${d}d ${h}h ${m}m`;
    if (h > 0) return `${h}h ${m}m`;
    return `${m}m ${Math.floor(s % 60)}s`;
  }

  function formatTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'medium' });
  }

  function monitorStatusCode(m) {
    if (!m.active) return 'paused';
    if (m.inMaintenance) return 'maint';
    const st = m.stats?.currentStatus;
    if (st === 1) return 'up';
    if (st === 0) return 'down';
    if (st === 3) return 'maint';
    if (st === 2) return 'pending';
    return 'pending';
  }

  function statusLabel(code) {
    return (
      {
        up: 'Activo',
        down: 'Caído',
        pending: 'Verificando',
        maint: 'Mantenimiento',
        paused: 'Pausado',
        1: 'Activo',
        0: 'Caído',
        2: 'Verificando',
        3: 'Mantenimiento',
      }[code] || 'Sin datos'
    );
  }

  function beatClass(status) {
    if (status === 1) return 'up';
    if (status === 0) return 'down';
    if (status === 3) return 'maint';
    if (status === 2) return 'pending';
    return '';
  }

  function copyText(text, label = 'Copiado al portapapeles') {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => toast(label)).catch(() => fallbackCopy(text, label));
    } else {
      fallbackCopy(text, label);
    }
  }

  function fallbackCopy(text, label) {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      toast(label);
    } catch {
      toast('No se pudo copiar automáticamente', 'error');
    }
    ta.remove();
  }

  function computeSummary() {
    let up = 0;
    let down = 0;
    let maint = 0;
    let paused = 0;
    let pending = 0;
    for (const m of state.monitors) {
      const s = monitorStatusCode(m);
      if (s === 'up') up += 1;
      else if (s === 'down') down += 1;
      else if (s === 'maint') maint += 1;
      else if (s === 'paused') paused += 1;
      else pending += 1;
    }
    return { total: state.monitors.length, up, down, maint, paused, pending };
  }

  function monitorTargetText(m) {
    if (m.type === 'http') return m.url;
    if (m.type === 'json-query') return `${m.url} [${m.json_path || '$'} ${m.json_operator || '=='} ${m.json_expected || ''}]`;
    if (m.type === 'websocket') return m.url;
    if (m.type === 'steam') return `steam://${m.hostname}:${m.port || 27015}`;
    if (m.type === 'tcp') return `${m.hostname}:${m.port}`;
    if (m.type === 'ping') return m.hostname;
    if (m.type === 'dns') return `${m.hostname} (${m.dns_record_type || 'A'})`;
    if (m.type === 'docker') return `docker://${m.docker_container || m.hostname}`;
    if (m.type === 'push') return `/api/push/${m.push_token || ''}`;
    if (m.type === 'group') return 'Grupo de monitores';
    return '';
  }

  function filteredMonitors() {
    const q = state.filters.search.trim().toLowerCase();
    const stFilter = state.filters.status;
    const tagId = state.filters.tagId ? Number(state.filters.tagId) : null;
    const serverId = state.filters.serverId ? Number(state.filters.serverId) : null;

    return state.monitors.filter((m) => {
      if (q) {
        const hay = `${m.name} ${m.type} ${monitorTargetText(m)} ${m.description || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (stFilter !== 'all' && monitorStatusCode(m) !== stFilter) return false;
      if (tagId && !(m.tags || []).some((t) => t.id === tagId)) return false;
      if (serverId && Number(m.server_id) !== serverId) return false;
      return true;
    });
  }

  function bindTooltips() {
    document.querySelectorAll('[data-tip]').forEach((el) => {
      el.addEventListener('mouseenter', () => {
        tooltipEl.textContent = el.getAttribute('data-tip');
        tooltipEl.style.display = 'block';
      });
      el.addEventListener('mousemove', (e) => {
        const x = Math.min(window.innerWidth - 290, e.clientX + 14);
        const y = Math.max(10, e.clientY - 42);
        tooltipEl.style.left = `${x}px`;
        tooltipEl.style.top = `${y}px`;
      });
      el.addEventListener('mouseleave', () => {
        tooltipEl.style.display = 'none';
      });
    });
  }

  // --- SSE EN TIEMPO REAL ---
  function connectSse() {
    if (state.sse) {
      state.sse.close();
      state.sse = null;
    }
    const es = new EventSource('/api/events');
    state.sse = es;

    es.addEventListener('connected', () => {
      state.sseConnected = true;
      updateLivePill();
    });
    es.onerror = () => {
      state.sseConnected = false;
      updateLivePill();
    };

    es.addEventListener('heartbeat', (ev) => {
      try {
        const { monitorId, heartbeat, stats } = JSON.parse(ev.data);
        const mon = state.monitors.find((m) => m.id === monitorId);
        if (mon) {
          const prevStatus = mon.stats?.currentStatus;
          mon.stats = stats;
          mon.recentBeats = [...(mon.recentBeats || []), heartbeat].slice(-30);
          if (heartbeat.important) {
            state.incidents = [
              {
                id: heartbeat.id,
                monitor_id: monitorId,
                monitor_name: mon.name,
                monitor_type: mon.type,
                status: heartbeat.status,
                ping_ms: heartbeat.ping_ms,
                msg: heartbeat.msg,
                status_code: heartbeat.status_code,
                time: heartbeat.time,
              },
              ...(state.incidents || []),
            ].slice(0, 80);
            if (prevStatus !== 0 && heartbeat.status === 0) {
              playAlertSound(true);
              toast(`¡Alerta! "${mon.name}" está CAÍDO: ${heartbeat.msg || ''}`, 'error');
            } else if (prevStatus === 0 && heartbeat.status === 1) {
              playAlertSound(false);
              toast(`Recuperado: "${mon.name}" vuelve a estar activo.`);
            }
          }
          if (state.selectedMonitorId === monitorId) {
            state.monitorHistory.heartbeats = [...(state.monitorHistory.heartbeats || []), heartbeat].slice(-500);
            state.monitorHistory.stats = stats;
            if (heartbeat.important) {
              state.monitorHistory.events = [heartbeat, ...(state.monitorHistory.events || [])].slice(0, 50);
            }
          }
          const activeId = document.activeElement?.id;
          const typingInFilter = activeId === 'filter-search' || activeId === 'filter-status' || activeId === 'filter-tag' || activeId === 'filter-server';
          if ((state.view === 'dashboard' && !typingInFilter) || (state.view === 'incidents' && heartbeat.important)) {
            const listEl = document.querySelector('.monitor-list');
            const scrollTop = listEl ? listEl.scrollTop : 0;
            render();
            const newListEl = document.querySelector('.monitor-list');
            if (newListEl) newListEl.scrollTop = scrollTop;
          }
        } else {
          loadBootstrap(false);
        }
      } catch {
        // ignore
      }
    });

    es.addEventListener('system_stats', (ev) => {
      try {
        state.systemStats = JSON.parse(ev.data);
        if (state.view === 'servers') {
          render();
        }
      } catch {
        // ignore
      }
    });

    ['monitors_changed', 'servers_changed', 'tags_changed', 'notifications_changed', 'maintenances_changed', 'status_pages_changed', 'bootstrap_refresh'].forEach(
      (evt) => {
        es.addEventListener(evt, () => {
          loadBootstrap(false);
        });
      }
    );

    es.addEventListener('notification_log', async () => {
      try {
        const res = await window.Api.get('/api/notification-logs');
        state.notificationLogs = res.logs || [];
        if (state.view === 'notifications') render();
      } catch {
        // ignore
      }
    });

    es.addEventListener('backup_updated', async () => {
      try {
        if (state.view === 'backups') await loadBackups(true);
      } catch {
        // ignore
      }
    });

    es.addEventListener('backup_schedules_changed', (e) => {
      try {
        const data = JSON.parse(e.data);
        if (Array.isArray(data.schedules)) {
          state.backupSchedules = data.schedules;
          if (state.view === 'backups') render();
        }
      } catch {
        // ignore
      }
    });
  }

  function updateLivePill() {
    const pill = document.querySelector('.live-pill');
    if (!pill) return;
    pill.classList.toggle('connected', state.sseConnected);
    const txt = pill.querySelector('.live-text');
    if (txt) txt.textContent = state.sseConnected ? 'En vivo' : 'Reconectando';
  }

  // --- CARGA DE DATOS ---
  async function checkAuth() {
    try {
      const res = await window.Api.get('/api/auth/status');
      state.auth = { ...state.auth, ...res, loading: false };
      if (state.auth.authenticated) {
        await loadBootstrap(true);
        connectSse();
      } else {
        render();
      }
    } catch (err) {
      state.auth.loading = false;
      render();
      toast(`Error al conectar con el servidor: ${err.message}`, 'error');
    }
  }

  async function loadBootstrap(selectFirst = false) {
    try {
      const { data } = await window.Api.get('/api/bootstrap');
      state.settings = data.settings || {};
      state.monitors = data.monitors || [];
      state.tags = data.tags || [];
      state.notifications = data.notifications || [];
      state.notificationLogs = data.notificationLogs || [];
      state.servers = data.servers || [];
      state.maintenances = data.maintenances || [];
      state.statusPages = data.statusPages || [];
      state.incidents = data.incidents || [];
      state.systemStats = data.systemStats || null;
      state.twoFactor = data.twoFactor || state.twoFactor;

      if (selectFirst && !state.selectedMonitorId && state.monitors.length > 0) {
        const firstNonGroup = state.monitors.find((m) => m.type !== 'group') || state.monitors[0];
        state.selectedMonitorId = firstNonGroup.id;
      }
      if (state.selectedMonitorId && !state.monitors.some((m) => m.id === state.selectedMonitorId)) {
        state.selectedMonitorId = state.monitors[0]?.id || null;
      }
      if (state.selectedMonitorId) {
        await loadMonitorHistory(state.selectedMonitorId, state.selectedRange, false);
      }
      render();
    } catch (err) {
      if (err.status === 401) {
        state.auth.authenticated = false;
        render();
      } else {
        toast(`Error cargando datos: ${err.message}`, 'error');
      }
    }
  }

  async function loadMonitorHistory(id, range = '24h', rerender = true) {
    try {
      const res = await window.Api.get(`/api/monitors/${id}/heartbeats?range=${encodeURIComponent(range)}`);
      state.monitorHistory = {
        heartbeats: res.heartbeats || [],
        events: res.events || [],
        stats: res.stats || null,
      };
      if (rerender) render();
    } catch {
      // ignore
    }
  }

  async function loadBackups(rerender = true) {
    try {
      const [res, schRes] = await Promise.all([
        window.Api.get('/api/backups?limit=500'),
        window.Api.get('/api/backup-schedules'),
      ]);
      state.backups = res.backups || [];
      state.backupSchedules = schRes.schedules || [];
      state.backupsLoaded = true;
      if (rerender && state.view === 'backups') render();
    } catch (err) {
      toast(`Error cargando la bitácora de backups: ${err.message}`, 'error');
    }
  }

  // --- MODALES ---
  function openModal(html, onBind) {
    modalRoot.innerHTML = `<div class="modal-backdrop" id="modal-backdrop">${html}</div>`;
    window.I18n.translateDOM(modalRoot);
    const backdrop = document.getElementById('modal-backdrop');
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal();
    });
    backdrop.querySelectorAll('[data-close-modal]').forEach((btn) => btn.addEventListener('click', closeModal));
    if (onBind) onBind(backdrop);
  }

  function closeModal() {
    modalRoot.innerHTML = '';
  }

  async function loadDockerContainers(silent = false) {
    try {
      const res = await window.Api.get('/api/docker/containers');
      state.dockerInfo = {
        loaded: true,
        available: Boolean(res.available),
        error: res.error || null,
        containers: res.containers || [],
      };
      if (state.view === 'servers') render();
    } catch (err) {
      state.dockerInfo = { loaded: true, available: false, error: err.message, containers: [] };
      if (!silent) toast(`Error leyendo Docker: ${err.message}`, 'error');
    }
  }

  function openServerAgentModal(server) {
    const origin = window.location.origin;
    const url = `${origin}/api/servers/${server.id}/metrics`;
    const linuxCmd = `# Ejecútalo en tu VPS Linux (o añádelo a crontab -e con "* * * * *")\nCPU=$(top -bn1 | awk '/Cpu\\(s\\)/{print 100-$8}')\nMEM=$(free | awk '/Mem:/{printf "%.1f", $3/$2*100}')\nDISK=$(df / | awk 'NR==2{gsub("%","",$5); print $5}')\nLOAD=$(cut -d' ' -f1 /proc/loadavg)\nUP=$(cut -d'.' -f1 /proc/uptime)\ncurl -fsS -X POST "${url}" \\\n  -H "Content-Type: application/json" \\\n  -H "X-Agent-Token: ${server.agent_token}" \\\n  -d "{\\"cpu_percent\\":$CPU,\\"mem_percent\\":$MEM,\\"disk_percent\\":$DISK,\\"load_1m\\":$LOAD,\\"uptime_sec\\":$UP}"`;

    const winCmd = `# PowerShell (Windows Server / PC)\n$cpu = (Get-Counter '\\Processor(_Total)\\% Processor Time').CounterSamples.CookedValue\n$os = Get-CimInstance Win32_OperatingSystem\n$mem = [math]::Round((($os.TotalVisibleMemorySize - $os.FreePhysicalMemory) / $os.TotalVisibleMemorySize) * 100, 1)\n$drv = Get-PSDrive C\n$disk = [math]::Round(($drv.Used / ($drv.Used + $drv.Free)) * 100, 1)\n$body = @{ cpu_percent = [math]::Round($cpu,1); mem_percent = $mem; disk_percent = $disk } | ConvertTo-Json\nInvoke-RestMethod -Method Post -Uri "${url}" -Headers @{ "X-Agent-Token" = "${server.agent_token}" } -ContentType "application/json" -Body $body`;

    openModal(
      `
      <div class="modal" style="max-width:740px;">
        <div class="modal-header">
          <h3>Agente de métricas · ${esc(server.name)}</h3>
          <button class="btn btn-icon" data-close-modal>${window.icon('x')}</button>
        </div>
        <div class="modal-body">
          <p style="margin:0;color:var(--text-muted);font-size:13px;">
            Envía CPU, RAM, Disco, Load Average y Uptime desde este servidor remoto hacia KumaPanel sin instalar agentes pesados.
          </p>
          <div class="form-group">
            <label>Endpoint de telemetría</label>
            <div class="code-copy"><code>POST ${esc(url)}</code><button class="btn btn-sm" data-modal-copy="${esc(url)}">${window.icon('copy')}</button></div>
          </div>
          <div class="form-group">
            <label>Token del agente</label>
            <div class="code-copy">
              <code id="agent-token-val">${esc(server.agent_token || '')}</code>
              <button class="btn btn-sm" data-modal-copy="${esc(server.agent_token || '')}">${window.icon('copy')}</button>
              <button class="btn btn-sm btn-danger" id="btn-rotate-agent">Rotar</button>
            </div>
          </div>
          <div class="form-group">
            <label>Linux / Raspberry Pi / VPS (Bash + Cron)</label>
            <pre class="code-block">${esc(linuxCmd)}</pre>
            <button class="btn btn-sm" style="align-self:flex-start;" data-modal-copy="${esc(linuxCmd)}">${window.icon('copy')} Copiar script Linux</button>
          </div>
          <div class="form-group">
            <label>Windows (PowerShell)</label>
            <pre class="code-block">${esc(winCmd)}</pre>
            <button class="btn btn-sm" style="align-self:flex-start;" data-modal-copy="${esc(winCmd)}">${window.icon('copy')} Copiar script Windows</button>
          </div>
          ${
            (server.recentMetrics || []).length > 1
              ? `<div class="form-group"><label>Histórico reciente de CPU / RAM (%)</label><div id="agent-modal-chart" class="chart-container" style="height:170px;"></div></div>`
              : ''
          }
        </div>
        <div class="modal-footer">
          <button class="btn btn-primary" data-close-modal>Cerrar</button>
        </div>
      </div>
      `,
      (root) => {
        root.querySelectorAll('[data-modal-copy]').forEach((btn) => {
          btn.addEventListener('click', () => copyText(btn.getAttribute('data-modal-copy')));
        });
        const rotBtn = root.querySelector('#btn-rotate-agent');
        if (rotBtn) {
          rotBtn.addEventListener('click', async () => {
            if (!window.confirm('¿Regenerar el token? Los scripts anteriores dejarán de funcionar hasta actualizarlos.')) return;
            try {
              const r = await window.Api.post(`/api/servers/${server.id}/rotate-token`);
              toast('Token del agente regenerado');
              await loadBootstrap(false);
              openServerAgentModal(r.server);
            } catch (err) {
              toast(err.message, 'error');
            }
          });
        }
        const chartEl = root.querySelector('#agent-modal-chart');
        if (chartEl && (server.recentMetrics || []).length > 1) {
          const pts = server.recentMetrics;
          window.Charts.renderLineChart(
            chartEl,
            [
              { label: 'CPU', color: '#5cdd8b', points: pts.map((p) => ({ time: p.time, value: p.cpu_percent })) },
              { label: 'RAM', color: '#2ea8e6', points: pts.map((p) => ({ time: p.time, value: p.mem_percent })) },
            ],
            { unit: '%', fixedMax: 100, height: 170 }
          );
        }
      }
    );
  }

  function openMonitorModal(existing = null) {
    const isEdit = Boolean(existing);
    const m = existing || {
      name: '',
      type: 'http',
      url: 'https://',
      hostname: '',
      port: 22,
      method: 'GET',
      expected_status: '200-299',
      keyword: '',
      json_path: 'status',
      json_operator: '==',
      json_expected: 'ok',
      dns_record_type: 'A',
      docker_container: '',
      headers: {},
      body: '',
      ignore_tls: false,
      check_tls: true,
      tls_warn_days: 14,
      interval_sec: 60,
      timeout_sec: 15,
      max_retries: 2,
      retry_interval_sec: 15,
      active: true,
      parent_id: '',
      server_id: '',
      service_name: '',
      description: '',
      tags: [],
      notificationIds: state.notifications.filter((n) => n.is_default).map((n) => n.id),
    };

    const groups = state.monitors.filter((item) => item.type === 'group' && item.id !== m.id);
    const selectedTagIds = new Set((m.tags || []).map((t) => t.id));
    const selectedNotifIds = new Set(m.notificationIds || []);

    const modalHtml = `
      <div class="modal">
        <div class="modal-header">
          <h3>${isEdit ? 'Editar monitor' : 'Agregar nuevo monitor'}</h3>
          <button class="btn btn-icon" data-close-modal>${window.icon('x')}</button>
        </div>
        <form id="monitor-form" class="modal-body">
          <div class="form-grid">
            <div class="form-group">
              <label>Tipo de monitor</label>
              <select class="form-control" name="type" id="mon-type">
                <option value="http" ${m.type === 'http' ? 'selected' : ''}>HTTP(s) — Web / API</option>
                <option value="json-query" ${m.type === 'json-query' ? 'selected' : ''}>HTTP(s) JSON Query — Validar campo</option>
                <option value="websocket" ${m.type === 'websocket' ? 'selected' : ''}>WebSocket — ws:// / wss://</option>
                <option value="steam" ${m.type === 'steam' ? 'selected' : ''}>Steam Game Server (A2S)</option>
                <option value="tcp" ${m.type === 'tcp' ? 'selected' : ''}>TCP Port — SSH / DB / Servicio</option>
                <option value="ping" ${m.type === 'ping' ? 'selected' : ''}>Ping (ICMP)</option>
                <option value="dns" ${m.type === 'dns' ? 'selected' : ''}>DNS Record</option>
                <option value="push" ${m.type === 'push' ? 'selected' : ''}>Push (Heartbeat pasivo / Cron)</option>
                <option value="docker" ${m.type === 'docker' ? 'selected' : ''}>Docker Container</option>
                <option value="group" ${m.type === 'group' ? 'selected' : ''}>Grupo de monitores</option>
              </select>
            </div>
            <div class="form-group">
              <label>Nombre descriptivo</label>
              <input class="form-control" name="name" required placeholder="Ej. Mi API Principal" value="${esc(m.name)}" />
            </div>

            <div class="form-group full" data-for="http json-query websocket">
              <label>URL (http(s):// o ws(s)://)</label>
              <input class="form-control" name="url" placeholder="https://midominio.com/health o wss://midominio.com/ws" value="${esc(m.url)}" />
            </div>

            <div class="form-group" data-for="http json-query">
              <label>Método HTTP</label>
              <select class="form-control" name="method">
                ${['GET', 'HEAD', 'POST', 'PUT', 'PATCH'].map((meth) => `<option value="${meth}" ${m.method === meth ? 'selected' : ''}>${meth}</option>`).join('')}
              </select>
            </div>
            <div class="form-group" data-for="http json-query">
              <label>Códigos de estado aceptados</label>
              <input class="form-control" name="expected_status" placeholder="200-299, 301" value="${esc(m.expected_status || '200-299')}" />
            </div>
            <div class="form-group full" data-for="http websocket">
              <label>Palabra clave en la respuesta (opcional)</label>
              <input class="form-control" name="keyword" placeholder="Ej. ok o healthy" value="${esc(m.keyword || '')}" />
            </div>
            <div class="form-group full" data-for="websocket">
              <label>Mensaje a enviar al conectar (opcional)</label>
              <input class="form-control" name="body" placeholder='Ej. {"type":"ping"}' value="${esc(m.body || '')}" />
            </div>
            <div class="form-group" data-for="json-query">
              <label>Ruta JSON (ej. status, data.ok, items[0].state)</label>
              <input class="form-control" name="json_path" placeholder="ok" value="${esc(m.json_path || '')}" />
            </div>
            <div class="form-group" data-for="json-query">
              <label>Operador</label>
              <select class="form-control" name="json_operator">
                ${[
                  ['==', 'Igual a (==)'],
                  ['!=', 'Distinto de (!=)'],
                  ['contains', 'Contiene'],
                  ['>', 'Mayor que (>)'],
                  ['<', 'Menor que (<)'],
                  ['exists', 'Existe (no nulo)'],
                ]
                  .map(([v, lbl]) => `<option value="${v}" ${(m.json_operator || '==') === v ? 'selected' : ''}>${lbl}</option>`)
                  .join('')}
              </select>
            </div>
            <div class="form-group full" data-for="json-query">
              <label>Valor esperado</label>
              <input class="form-control" name="json_expected" placeholder="true / ok / healthy / 1" value="${esc(m.json_expected ?? '')}" />
            </div>
            <div class="form-group" data-for="http json-query">
              <div style="display:flex;gap:14px;flex-wrap:wrap;padding-top:20px;">
                <label class="checkbox-label"><input type="checkbox" name="ignore_tls" ${m.ignore_tls ? 'checked' : ''} /> Ignorar SSL</label>
                <label class="checkbox-label"><input type="checkbox" name="check_tls" ${m.check_tls !== false ? 'checked' : ''} /> Revisar SSL</label>
              </div>
            </div>
            <div class="form-group" data-for="http json-query">
              <label>Avisar vencimiento SSL (días antes)</label>
              <input class="form-control" name="tls_warn_days" type="number" min="1" max="365" value="${esc(m.tls_warn_days || 14)}" />
            </div>

            <div class="form-group" data-for="tcp ping dns steam">
              <label>Hostname o IP</label>
              <input class="form-control" name="hostname" placeholder="192.168.1.10 o example.com" value="${esc(m.hostname || '')}" />
            </div>
            <div class="form-group" data-for="tcp steam">
              <label>Puerto (TCP / Steam)</label>
              <input class="form-control" name="port" type="number" min="1" max="65535" placeholder="22, 5432 o 27015 para Steam" value="${esc(m.port ?? '')}" />
            </div>
            <div class="form-group" data-for="dns">
              <label>Tipo de registro DNS</label>
              <select class="form-control" name="dns_record_type">
                ${['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'NS'].map((rt) => `<option value="${rt}" ${m.dns_record_type === rt ? 'selected' : ''}>${rt}</option>`).join('')}
              </select>
            </div>
            <div class="form-group full" data-for="docker">
              <label>Nombre o ID del contenedor Docker</label>
              <input class="form-control" name="docker_container" placeholder="nginx, postgres-db..." value="${esc(m.docker_container || '')}" />
            </div>

            <div class="form-group">
              <label>Intervalo (segundos)</label>
              <input class="form-control" name="interval_sec" type="number" min="10" max="86400" value="${esc(m.interval_sec || 60)}" />
            </div>
            <div class="form-group">
              <label>Timeout (segundos)</label>
              <input class="form-control" name="timeout_sec" type="number" min="2" max="120" value="${esc(m.timeout_sec || 15)}" />
            </div>
            <div class="form-group">
              <label>Reintentos antes de marcar Caído</label>
              <input class="form-control" name="max_retries" type="number" min="0" max="10" value="${esc(m.max_retries ?? 2)}" />
            </div>
            <div class="form-group">
              <label>Intervalo de reintento (seg)</label>
              <input class="form-control" name="retry_interval_sec" type="number" min="5" max="300" value="${esc(m.retry_interval_sec ?? 15)}" />
            </div>

            <div class="form-group">
              <label>Grupo padre (opcional)</label>
              <select class="form-control" name="parent_id">
                <option value="">Ninguno</option>
                ${groups.map((g) => `<option value="${g.id}" ${Number(m.parent_id) === g.id ? 'selected' : ''}>${esc(g.name)}</option>`).join('')}
              </select>
            </div>
            <div class="form-group">
              <label>Servidor asociado (opcional)</label>
              <select class="form-control" name="server_id">
                <option value="">Ninguno</option>
                ${state.servers.map((s) => `<option value="${s.id}" ${Number(m.server_id) === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
              </select>
            </div>

            <div class="form-group full">
              <label>Servicio asociado para controlarlo (opcional)</label>
              <input class="form-control" name="service_name" placeholder="nginx.service, postgresql.service, mi-app.timer..." value="${esc(m.service_name || '')}" />
              <span class="form-hint">Unidad systemd que se usará para Iniciar / Parar / Reiniciar y ver los logs (journalctl -u). En monitores Docker se controla directamente el contenedor.</span>
            </div>

            <div class="form-group full">
              <label>Etiquetas</label>
              <div class="checkbox-grid">
                ${
                  state.tags.length === 0
                    ? `<span class="form-hint">Puedes crear etiquetas desde Configuración.</span>`
                    : state.tags
                        .map(
                          (t) =>
                            `<label class="checkbox-pill"><input type="checkbox" name="tagIds" value="${t.id}" ${selectedTagIds.has(t.id) ? 'checked' : ''} /><span style="width:8px;height:8px;border-radius:50%;background:${esc(t.color)};"></span>${esc(t.name)}</label>`
                        )
                        .join('')
                }
              </div>
            </div>

            <div class="form-group full">
              <label>Canales de notificación</label>
              <div class="checkbox-grid">
                ${state.notifications
                  .map(
                    (n) =>
                      `<label class="checkbox-pill"><input type="checkbox" name="notificationIds" value="${n.id}" ${selectedNotifIds.has(n.id) ? 'checked' : ''} />${esc(n.name)}</label>`
                  )
                  .join('')}
              </div>
            </div>

            <div class="form-group full">
              <label>Descripción / Notas</label>
              <textarea class="form-control" name="description" placeholder="Notas útiles, propósito o instrucciones de recuperación...">${esc(m.description || '')}</textarea>
            </div>
          </div>
          <div class="modal-footer" style="padding:12px 0 0;margin-top:4px;">
            <button type="button" class="btn" data-close-modal>Cancelar</button>
            <button type="submit" class="btn btn-primary">${isEdit ? 'Guardar cambios' : 'Crear monitor'}</button>
          </div>
        </form>
      </div>
    `;

    openModal(modalHtml, (root) => {
      const form = root.querySelector('#monitor-form');
      const typeSel = root.querySelector('#mon-type');
      const toggleFields = () => {
        const val = typeSel.value;
        root.querySelectorAll('[data-for]').forEach((el) => {
          const allowed = el.getAttribute('data-for').split(/\s+/);
          el.style.display = allowed.includes(val) ? '' : 'none';
        });
      };
      typeSel.addEventListener('change', toggleFields);
      toggleFields();

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(form);
        const payload = {
          name: fd.get('name'),
          type: fd.get('type'),
          url: fd.get('url') || '',
          hostname: fd.get('hostname') || '',
          port: fd.get('port') ? Number(fd.get('port')) : null,
          method: fd.get('method') || 'GET',
          expected_status: fd.get('expected_status') || '200-299',
          keyword: fd.get('keyword') || '',
          body: fd.get('body') || '',
          json_path: fd.get('json_path') || '',
          json_operator: fd.get('json_operator') || '==',
          json_expected: fd.get('json_expected') ?? '',
          dns_record_type: fd.get('dns_record_type') || 'A',
          docker_container: fd.get('docker_container') || '',
          ignore_tls: form.querySelector('[name="ignore_tls"]').checked,
          check_tls: form.querySelector('[name="check_tls"]').checked,
          tls_warn_days: Number(fd.get('tls_warn_days') || 14),
          interval_sec: Number(fd.get('interval_sec') || 60),
          timeout_sec: Number(fd.get('timeout_sec') || 15),
          max_retries: Number(fd.get('max_retries') || 2),
          retry_interval_sec: Number(fd.get('retry_interval_sec') || 15),
          parent_id: fd.get('parent_id') ? Number(fd.get('parent_id')) : null,
          server_id: fd.get('server_id') ? Number(fd.get('server_id')) : null,
          service_name: fd.get('service_name') || '',
          description: fd.get('description') || '',
          tagIds: Array.from(form.querySelectorAll('[name="tagIds"]:checked')).map((el) => Number(el.value)),
          notificationIds: Array.from(form.querySelectorAll('[name="notificationIds"]:checked')).map((el) => Number(el.value)),
        };

        try {
          if (isEdit) {
            await window.Api.put(`/api/monitors/${m.id}`, payload);
            toast('Monitor actualizado');
          } else {
            const res = await window.Api.post('/api/monitors', payload);
            state.selectedMonitorId = res.monitor.id;
            toast('Monitor creado y programado');
          }
          closeModal();
          await loadBootstrap(false);
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });
  }

  function openServerModal(existing = null) {
    const isEdit = Boolean(existing);
    const s = existing || {
      name: '',
      hostname: '',
      role: 'VPS / Nodo',
      os: 'Ubuntu 24.04 LTS',
      ssh_user: 'root',
      ssh_port: 22,
      provider: '',
      location: '',
      specs: '',
      notes: '',
      is_local: false,
      tags: [],
    };
    openModal(
      `
      <div class="modal">
        <div class="modal-header">
          <h3>${isEdit ? 'Editar servidor' : 'Registrar servidor'}</h3>
          <button class="btn btn-icon" data-close-modal>${window.icon('x')}</button>
        </div>
        <form id="server-form" class="modal-body">
          <div class="form-grid">
            <div class="form-group">
              <label>Nombre</label>
              <input class="form-control" name="name" required placeholder="Ej. VPS Producción 01" value="${esc(s.name)}" />
            </div>
            <div class="form-group">
              <label>IP o Hostname</label>
              <input class="form-control" name="hostname" required placeholder="192.168.1.50 o vps.miweb.com" value="${esc(s.hostname)}" />
            </div>
            <div class="form-group">
              <label>Rol</label>
              <input class="form-control" name="role" placeholder="Docker Host / BD / Proxy / NAS" value="${esc(s.role || '')}" />
            </div>
            <div class="form-group">
              <label>Sistema operativo</label>
              <input class="form-control" name="os" placeholder="Debian 12 / Ubuntu 24.04 / Windows Server" value="${esc(s.os || '')}" />
            </div>
            <div class="form-group">
              <label>Usuario SSH</label>
              <input class="form-control" name="ssh_user" value="${esc(s.ssh_user || 'root')}" />
            </div>
            <div class="form-group">
              <label>Puerto SSH</label>
              <input class="form-control" name="ssh_port" type="number" min="1" max="65535" value="${esc(s.ssh_port || 22)}" />
            </div>
            <div class="form-group full">
              <label>Contraseña SSH ${s.has_ssh_password ? '(guardada cifrada)' : '(opcional — si usas llave SSH déjalo vacío)'}</label>
              <input class="form-control" name="ssh_password" type="password" placeholder="${s.has_ssh_password ? 'Dejar vacío para mantener la actual' : 'Requiere sshpass en Debian/Docker'}" autocomplete="new-password" />
              ${
                s.has_ssh_password
                  ? `<label class="checkbox-label" style="margin-top:6px;"><input type="checkbox" name="clear_ssh_password" /> Eliminar contraseña SSH guardada (usar llave SSH)</label>`
                  : `<span class="form-hint">Se guarda cifrada (AES-256-GCM). En producción Debian instala: <code>sudo apt install -y sshpass</code></span>`
              }
            </div>
            <div class="form-group">
              <label>Proveedor</label>
              <input class="form-control" name="provider" placeholder="Hetzner / HomeLab / AWS / Proxmox" value="${esc(s.provider || '')}" />
            </div>
            <div class="form-group">
              <label>Ubicación</label>
              <input class="form-control" name="location" placeholder="Oficina / Madrid / Frankfurt" value="${esc(s.location || '')}" />
            </div>
            <div class="form-group full">
              <label>Especificaciones (CPU / RAM / Disco)</label>
              <input class="form-control" name="specs" placeholder="4 vCPU · 8 GB RAM · 160 GB NVMe" value="${esc(s.specs || '')}" />
            </div>
            <div class="form-group full">
              <label>Etiquetas (separadas por coma)</label>
              <input class="form-control" name="tags" placeholder="prod, docker, proxmox" value="${esc((s.tags || []).join(', '))}" />
            </div>
            <div class="form-group full">
              <label>Notas</label>
              <textarea class="form-control" name="notes" placeholder="Servicios instalados, rutas importantes, respaldos...">${esc(s.notes || '')}</textarea>
            </div>
          </div>
          <div class="modal-footer" style="padding:12px 0 0;">
            <button type="button" class="btn" data-close-modal>Cancelar</button>
            <button type="submit" class="btn btn-primary">${isEdit ? 'Guardar' : 'Registrar servidor'}</button>
          </div>
        </form>
      </div>
      `,
      (root) => {
        root.querySelector('#server-form').addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(e.target);
          const payload = {
            name: fd.get('name'),
            hostname: fd.get('hostname'),
            role: fd.get('role'),
            os: fd.get('os'),
            ssh_user: fd.get('ssh_user'),
            ssh_port: Number(fd.get('ssh_port') || 22),
            ...(fd.get('clear_ssh_password') === 'on'
              ? { clear_ssh_password: true }
              : fd.get('ssh_password')
                ? { ssh_password: fd.get('ssh_password') }
                : {}),
            provider: fd.get('provider'),
            location: fd.get('location'),
            specs: fd.get('specs'),
            notes: fd.get('notes'),
            tags: String(fd.get('tags') || '')
              .split(',')
              .map((t) => t.trim())
              .filter(Boolean),
          };
          try {
            if (isEdit) await window.Api.put(`/api/servers/${s.id}`, payload);
            else await window.Api.post('/api/servers', payload);
            toast(isEdit ? 'Servidor actualizado' : 'Servidor registrado');
            closeModal();
            await loadBootstrap(false);
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      }
    );
  }

  function openMaintenanceModal(existing = null) {
    const isEdit = Boolean(existing);
    const m = existing || {
      title: '',
      description: '',
      strategy: 'manual',
      manual_enabled: false,
      start_time: '',
      end_time: '',
      monitorIds: [],
    };
    const selected = new Set(m.monitorIds || []);
    const toLocalInput = (iso) => {
      if (!iso) return '';
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return '';
      return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    };

    openModal(
      `
      <div class="modal">
        <div class="modal-header">
          <h3>${isEdit ? 'Editar mantenimiento' : 'Nueva ventana de mantenimiento'}</h3>
          <button class="btn btn-icon" data-close-modal>${window.icon('x')}</button>
        </div>
        <form id="maint-form" class="modal-body">
          <div class="form-grid">
            <div class="form-group full">
              <label>Título</label>
              <input class="form-control" name="title" required placeholder="Ej. Actualización de kernel y reinicio" value="${esc(m.title)}" />
            </div>
            <div class="form-group full">
              <label>Estrategia</label>
              <select class="form-control" name="strategy" id="maint-strategy">
                <option value="manual" ${m.strategy === 'manual' ? 'selected' : ''}>Manual (activar/desactivar cuando quieras)</option>
                <option value="scheduled" ${m.strategy === 'scheduled' ? 'selected' : ''}>Programado (rango de fechas)</option>
              </select>
            </div>
            <div class="form-group" data-sched>
              <label>Inicio</label>
              <input class="form-control" type="datetime-local" name="start_time" value="${esc(toLocalInput(m.start_time))}" />
            </div>
            <div class="form-group" data-sched>
              <label>Fin</label>
              <input class="form-control" type="datetime-local" name="end_time" value="${esc(toLocalInput(m.end_time))}" />
            </div>
            <div class="form-group full">
              <label>Descripción</label>
              <textarea class="form-control" name="description" placeholder="Detalles del mantenimiento...">${esc(m.description || '')}</textarea>
            </div>
            <div class="form-group full">
              <label>Monitores afectados</label>
              <div class="checkbox-grid">
                ${state.monitors
                  .map(
                    (mon) =>
                      `<label class="checkbox-pill"><input type="checkbox" name="monitorIds" value="${mon.id}" ${selected.has(mon.id) ? 'checked' : ''} />${esc(mon.name)}</label>`
                  )
                  .join('')}
              </div>
            </div>
          </div>
          <div class="modal-footer" style="padding:12px 0 0;">
            <button type="button" class="btn" data-close-modal>Cancelar</button>
            <button type="submit" class="btn btn-primary">${isEdit ? 'Guardar' : 'Crear ventana'}</button>
          </div>
        </form>
      </div>
      `,
      (root) => {
        const strat = root.querySelector('#maint-strategy');
        const sync = () => {
          root.querySelectorAll('[data-sched]').forEach((el) => {
            el.style.display = strat.value === 'scheduled' ? '' : 'none';
          });
        };
        strat.addEventListener('change', sync);
        sync();
        root.querySelector('#maint-form').addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(e.target);
          const sTime = fd.get('start_time');
          const eTime = fd.get('end_time');
          const payload = {
            title: fd.get('title'),
            description: fd.get('description'),
            strategy: fd.get('strategy'),
            start_time: sTime ? new Date(sTime).toISOString() : null,
            end_time: eTime ? new Date(eTime).toISOString() : null,
            monitorIds: Array.from(root.querySelectorAll('[name="monitorIds"]:checked')).map((el) => Number(el.value)),
          };
          try {
            if (isEdit) await window.Api.put(`/api/maintenances/${m.id}`, payload);
            else await window.Api.post('/api/maintenances', payload);
            toast(isEdit ? 'Mantenimiento actualizado' : 'Ventana creada');
            closeModal();
            await loadBootstrap(false);
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      }
    );
  }

  function openTwoFactorSetupModal() {
    openModal(
      `
      <div class="modal">
        <div class="modal-header">
          <h3>Activar verificación en dos pasos</h3>
          <button class="btn btn-icon" data-close-modal>${window.icon('x')}</button>
        </div>
        <div class="modal-body" id="twofa-setup-body">
          <p style="margin:0 0 14px;font-size:13px;color:var(--text-muted);line-height:1.6;">
            Necesitas una app de autenticación (Google Authenticator, Authy, Aegis, Bitwarden...).
            Generaremos un secreto, escaníbalo o cópialo manualmente y confirma con un código de 6 dígitos.
            También obtendrás 8 códigos de recuperación de un solo uso; guárdalos en un lugar seguro.
          </p>
          <div class="btn-group">
            <button type="button" class="btn btn-primary" id="twofa-generate">Generar secreto y códigos</button>
            <button type="button" class="btn" data-close-modal>Cancelar</button>
          </div>
        </div>
      </div>
      `,
      (root) => {
        const body = root.querySelector('#twofa-setup-body');
        root.querySelector('#twofa-generate').addEventListener('click', async () => {
          try {
            const res = await window.Api.post('/api/auth/2fa/setup', {});
            body.innerHTML = `
              <div class="form-group">
                <label>Secreto TOTP (cópialo en tu app, campo "Clave secreta")</label>
                <div style="display:flex;gap:8px;">
                  <input class="form-control" id="twofa-secret" readonly value="${esc(res.secret)}" style="font-family:var(--mono);letter-spacing:1px;" />
                  <button type="button" class="btn" id="twofa-copy-secret">Copiar</button>
                </div>
              </div>
              <div class="form-group">
                <label>URI otpauth (opcional, para apps que la admiten)</label>
                <div style="display:flex;gap:8px;">
                  <input class="form-control" id="twofa-uri" readonly value="${esc(res.otpAuthUri)}" style="font-family:var(--mono);font-size:11px;" />
                  <button type="button" class="btn" id="twofa-copy-uri">Copiar</button>
                </div>
              </div>
              <div class="form-group">
                <label>Códigos de recuperación (se muestran una sola vez)</label>
                <div style="background:var(--bg-alt,#0f172a);border:1px solid var(--border);border-radius:8px;padding:10px;font-family:var(--mono);font-size:12px;line-height:1.8;">
                  ${res.recoveryCodes.map((c) => esc(c)).join('<br />')}
                </div>
                <button type="button" class="btn btn-sm" id="twofa-copy-codes" style="margin-top:8px;">Copiar códigos</button>
              </div>
              <form id="twofa-enable-form" style="display:flex;flex-direction:column;gap:12px;margin-top:6px;">
                <div class="form-group">
                  <label>Código de 6 dígitos de tu app</label>
                  <input class="form-control" name="code" required inputmode="numeric" autocomplete="one-time-code" placeholder="000000" />
                </div>
                <label class="checkbox-label"><input type="checkbox" name="saved" required /> Ya guardé el secreto y los códigos de recuperación</label>
                <div class="btn-group">
                  <button type="submit" class="btn btn-primary">Confirmar y activar 2FA</button>
                  <button type="button" class="btn" id="twofa-cancel-setup">Cancelar</button>
                </div>
              </form>
            `;
            body.querySelector('#twofa-copy-secret').addEventListener('click', () => copyText(res.secret));
            body.querySelector('#twofa-copy-uri').addEventListener('click', () => copyText(res.otpAuthUri));
            body.querySelector('#twofa-copy-codes').addEventListener('click', () => copyText(res.recoveryCodes.join('\n')));
            body.querySelector('#twofa-cancel-setup').addEventListener('click', async () => {
              try {
                await window.Api.post('/api/auth/2fa/cancel', {});
              } catch {
                // ignore
              }
              closeModal();
              await loadBootstrap(false);
            });
            body.querySelector('#twofa-enable-form').addEventListener('submit', async (e) => {
              e.preventDefault();
              const code = new FormData(e.target).get('code');
              try {
                await window.Api.post('/api/auth/2fa/enable', { code });
                toast('Verificación en dos pasos activada');
                closeModal();
                await loadBootstrap(false);
              } catch (err) {
                toast(err.message, 'error');
              }
            });
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      }
    );
  }

  function openTwoFactorCredentialModal(mode) {
    const isRecovery = mode === 'recovery';
    openModal(
      `
      <div class="modal">
        <div class="modal-header">
          <h3>${isRecovery ? 'Nuevos códigos de recuperación' : 'Desactivar verificación en dos pasos'}</h3>
          <button class="btn btn-icon" data-close-modal>${window.icon('x')}</button>
        </div>
        <div class="modal-body" id="twofa-cred-body">
          <p style="margin:0 0 14px;font-size:13px;color:var(--text-muted);">
            ${isRecovery ? 'Se generarán 8 códigos nuevos y los anteriores dejarán de ser válidos.' : 'Confirma tu contraseña y un código TOTP (o de recuperación) para desactivar 2FA.'}
          </p>
          <form id="twofa-cred-form" style="display:flex;flex-direction:column;gap:12px;">
            <div class="form-group">
              <label>Contraseña actual</label>
              <input class="form-control" type="password" name="password" required autocomplete="current-password" />
            </div>
            <div class="form-group">
              <label>Código TOTP o de recuperación</label>
              <input class="form-control" name="code" required autocomplete="one-time-code" placeholder="000000" />
            </div>
            <div class="btn-group">
              <button type="submit" class="btn ${isRecovery ? 'btn-primary' : 'btn-danger'}">${isRecovery ? 'Generar códigos' : 'Desactivar 2FA'}</button>
              <button type="button" class="btn" data-close-modal>Cancelar</button>
            </div>
          </form>
        </div>
      </div>
      `,
      (root) => {
        root.querySelector('#twofa-cred-form').addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(e.target);
          const payload = { password: fd.get('password'), code: fd.get('code') };
          try {
            if (isRecovery) {
              const res = await window.Api.post('/api/auth/2fa/recovery-codes', payload);
              root.querySelector('#twofa-cred-body').innerHTML = `
                <p style="margin:0 0 10px;font-size:13px;color:var(--text-muted);">Guarda estos códigos en un lugar seguro. Se muestran una sola vez.</p>
                <div style="background:var(--bg-alt,#0f172a);border:1px solid var(--border);border-radius:8px;padding:10px;font-family:var(--mono);font-size:12px;line-height:1.8;">
                  ${res.recoveryCodes.map((c) => esc(c)).join('<br />')}
                </div>
                <div class="btn-group" style="margin-top:12px;">
                  <button type="button" class="btn btn-primary" id="twofa-copy-new">Copiar códigos</button>
                  <button type="button" class="btn" id="twofa-cred-close">Cerrar</button>
                </div>
              `;
              root.querySelector('#twofa-copy-new').addEventListener('click', () => copyText(res.recoveryCodes.join('\n')));
              root.querySelector('#twofa-cred-close').addEventListener('click', closeModal);
            } else {
              await window.Api.post('/api/auth/2fa/disable', payload);
              toast('Verificación en dos pasos desactivada');
              closeModal();
            }
            await loadBootstrap(false);
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      }
    );
  }

  function openNotificationModal(existing = null) {
    const isEdit = Boolean(existing);
    const n = existing || { name: '', type: 'discord', config: {}, is_default: false, active: true };
    const cfg = n.config || {};
    openModal(
      `
      <div class="modal">
        <div class="modal-header">
          <h3>${isEdit ? 'Editar canal de alerta' : 'Nuevo canal de notificación'}</h3>
          <button class="btn btn-icon" data-close-modal>${window.icon('x')}</button>
        </div>
        <form id="notif-form" class="modal-body">
          <div class="form-grid">
            <div class="form-group">
              <label>Nombre</label>
              <input class="form-control" name="name" required placeholder="Ej. Discord Alertas" value="${esc(n.name)}" />
            </div>
            <div class="form-group">
              <label>Tipo</label>
              <select class="form-control" name="type" id="notif-type">
                <option value="discord" ${n.type === 'discord' ? 'selected' : ''}>Discord Webhook</option>
                <option value="telegram" ${n.type === 'telegram' ? 'selected' : ''}>Telegram Bot</option>
                <option value="slack" ${n.type === 'slack' ? 'selected' : ''}>Slack Webhook</option>
                <option value="webhook" ${n.type === 'webhook' ? 'selected' : ''}>Webhook JSON genérico</option>
                <option value="gotify" ${n.type === 'gotify' ? 'selected' : ''}>Gotify</option>
                <option value="pushover" ${n.type === 'pushover' ? 'selected' : ''}>Pushover</option>
                <option value="smtp" ${n.type === 'smtp' ? 'selected' : ''}>Correo SMTP (Email)</option>
                <option value="local" ${n.type === 'local' ? 'selected' : ''}>Registro interno</option>
              </select>
            </div>

            <div class="form-group full" data-ntype="discord slack">
              <label>Webhook URL</label>
              <input class="form-control" name="webhookUrl" placeholder="https://discord.com/api/webhooks/..." value="${esc(cfg.webhookUrl || '')}" />
            </div>
            <div class="form-group" data-ntype="telegram">
              <label>Bot Token</label>
              <input class="form-control" name="botToken" placeholder="123456:ABC-DEF..." value="${esc(cfg.botToken || '')}" />
            </div>
            <div class="form-group" data-ntype="telegram">
              <label>Chat ID</label>
              <input class="form-control" name="chatId" placeholder="-1001234567890" value="${esc(cfg.chatId || '')}" />
            </div>
            <div class="form-group full" data-ntype="webhook">
              <label>URL destino</label>
              <input class="form-control" name="url" placeholder="https://mi-endpoint.com/alertas" value="${esc(cfg.url || '')}" />
            </div>

            <div class="form-group full" data-ntype="gotify">
              <label>URL del servidor Gotify</label>
              <input class="form-control" name="gotifyUrl" placeholder="https://gotify.midominio.com" value="${esc(cfg.serverUrl || '')}" />
            </div>
            <div class="form-group" data-ntype="gotify">
              <label>Token de aplicación (app token)</label>
              <input class="form-control" name="gotifyToken" placeholder="Token de Gotify" value="${esc(cfg.token || '')}" />
            </div>
            <div class="form-group" data-ntype="gotify">
              <label>Prioridad (1-10)</label>
              <input class="form-control" type="number" name="gotifyPriority" min="0" max="10" value="${esc(cfg.priority ?? 5)}" />
            </div>

            <div class="form-group" data-ntype="pushover">
              <label>User Key</label>
              <input class="form-control" name="pushoverUser" placeholder="u...o" value="${esc(cfg.userKey || '')}" />
            </div>
            <div class="form-group" data-ntype="pushover">
              <label>API Token</label>
              <input class="form-control" name="pushoverToken" placeholder="a..." value="${esc(cfg.apiToken || '')}" />
            </div>
            <div class="form-group" data-ntype="pushover">
              <label>Prioridad</label>
              <select class="form-control" name="pushoverPriority">
                <option value="-1" ${String(cfg.priority) === '-1' ? 'selected' : ''}>-1 (sin sonido)</option>
                <option value="0" ${cfg.priority === undefined || String(cfg.priority) === '0' ? 'selected' : ''}>0 (normal)</option>
                <option value="1" ${String(cfg.priority) === '1' ? 'selected' : ''}>1 (alta)</option>
                <option value="2" ${String(cfg.priority) === '2' ? 'selected' : ''}>2 (emergencia)</option>
              </select>
            </div>
            <div class="form-group" data-ntype="pushover">
              <label>Sonido (opcional)</label>
              <input class="form-control" name="pushoverSound" placeholder="siren" value="${esc(cfg.sound || '')}" />
            </div>

            <div class="form-group" data-ntype="smtp">
              <label>Servidor SMTP</label>
              <input class="form-control" name="smtpHost" placeholder="smtp.gmail.com" value="${esc(cfg.host || '')}" />
            </div>
            <div class="form-group" data-ntype="smtp">
              <label>Puerto</label>
              <input class="form-control" type="number" name="smtpPort" min="1" max="65535" value="${esc(cfg.port || 587)}" />
            </div>
            <div class="form-group full" data-ntype="smtp">
              <label class="checkbox-label">
                <input type="checkbox" name="smtpSecure" ${cfg.secure ? 'checked' : ''} />
                Usar SSL/TLS implícito (puerto 465). Sin marcar usa STARTTLS si el servidor lo soporta.
              </label>
            </div>
            <div class="form-group" data-ntype="smtp">
              <label>Usuario</label>
              <input class="form-control" name="smtpUser" placeholder="alertas@midominio.com" value="${esc(cfg.user || '')}" />
            </div>
            <div class="form-group" data-ntype="smtp">
              <label>Contraseña</label>
              <input class="form-control" type="password" name="smtpPassword" value="${esc(cfg.password || '')}" />
            </div>
            <div class="form-group" data-ntype="smtp">
              <label>Remitente (From)</label>
              <input class="form-control" name="smtpFrom" placeholder="KumaPanel <alertas@midominio.com>" value="${esc(cfg.from || '')}" />
            </div>
            <div class="form-group" data-ntype="smtp">
              <label>Destinatarios (separados por coma)</label>
              <input class="form-control" name="smtpTo" placeholder="yo@midominio.com, otro@midominio.com" value="${esc(cfg.to || '')}" />
            </div>

            <div class="form-group full">
              <div style="display:flex;gap:18px;flex-wrap:wrap;">
                <label class="checkbox-label"><input type="checkbox" name="is_default" ${n.is_default ? 'checked' : ''} /> Activar por defecto en todos los monitores</label>
                <label class="checkbox-label"><input type="checkbox" name="active" ${n.active !== false ? 'checked' : ''} /> Canal habilitado</label>
              </div>
            </div>
          </div>
          <div class="modal-footer" style="padding:12px 0 0;">
            <button type="button" class="btn" data-close-modal>Cancelar</button>
            <button type="submit" class="btn btn-primary">${isEdit ? 'Guardar' : 'Crear canal'}</button>
          </div>
        </form>
      </div>
      `,
      (root) => {
        const tSel = root.querySelector('#notif-type');
        const sync = () => {
          root.querySelectorAll('[data-ntype]').forEach((el) => {
            el.style.display = el.getAttribute('data-ntype').split(/\s+/).includes(tSel.value) ? '' : 'none';
          });
        };
        tSel.addEventListener('change', sync);
        sync();
        root.querySelector('#notif-form').addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(e.target);
          const type = fd.get('type');
          let config = {};
          if (type === 'discord' || type === 'slack') config = { webhookUrl: fd.get('webhookUrl') };
          if (type === 'telegram') config = { botToken: fd.get('botToken'), chatId: fd.get('chatId') };
          if (type === 'webhook') config = { url: fd.get('url') };
          if (type === 'gotify') {
            config = {
              serverUrl: fd.get('gotifyUrl'),
              token: fd.get('gotifyToken'),
              priority: Number(fd.get('gotifyPriority')) || 5,
            };
          }
          if (type === 'pushover') {
            config = {
              userKey: fd.get('pushoverUser'),
              apiToken: fd.get('pushoverToken'),
              priority: Number(fd.get('pushoverPriority')),
              sound: fd.get('pushoverSound'),
            };
          }
          if (type === 'smtp') {
            config = {
              host: fd.get('smtpHost'),
              port: Number(fd.get('smtpPort')) || 587,
              secure: root.querySelector('[name="smtpSecure"]').checked,
              user: fd.get('smtpUser'),
              password: fd.get('smtpPassword') || cfg.password || '',
              from: fd.get('smtpFrom'),
              to: fd.get('smtpTo'),
            };
          }

          const payload = {
            name: fd.get('name'),
            type,
            config,
            is_default: root.querySelector('[name="is_default"]').checked,
            active: root.querySelector('[name="active"]').checked,
          };
          try {
            if (isEdit) await window.Api.put(`/api/notifications/${n.id}`, payload);
            else await window.Api.post('/api/notifications', payload);
            toast(isEdit ? 'Canal actualizado' : 'Canal creado');
            closeModal();
            await loadBootstrap(false);
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      }
    );
  }

  function openStatusPageModal(existing = null) {
    const isEdit = Boolean(existing);
    const p = existing || {
      slug: '',
      title: '',
      description: '',
      published: true,
      theme: 'auto',
      incident_active: false,
      incident_title: '',
      incident_content: '',
      incident_style: 'info',
      footer_text: '',
      domains: [],
      monitors: [],
    };
    const assignedMap = new Map((p.monitors || []).map((m) => [m.monitor_id, m.group_name || 'Servicios']));

    openModal(
      `
      <div class="modal">
        <div class="modal-header">
          <h3>${isEdit ? 'Editar página de estado' : 'Nueva página de estado'}</h3>
          <button class="btn btn-icon" data-close-modal>${window.icon('x')}</button>
        </div>
        <form id="sp-form" class="modal-body">
          <div class="form-grid">
            <div class="form-group">
              <label>Título público</label>
              <input class="form-control" name="title" required placeholder="Estado de mis Servicios" value="${esc(p.title)}" />
            </div>
            <div class="form-group">
              <label>Slug URL (/status/slug)</label>
              <input class="form-control" name="slug" placeholder="default" value="${esc(p.slug)}" />
            </div>
            <div class="form-group full">
              <label>Descripción</label>
              <input class="form-control" name="description" value="${esc(p.description || '')}" />
            </div>
            <div class="form-group full">
              <label>Dominios personalizados (uno por línea, sin http://)</label>
              <textarea class="form-control" name="domains" rows="3" placeholder="estado.midominio.com&#10;status.otrodominio.net">${esc((p.domains || []).join('\n'))}</textarea>
              <span class="form-hint">Al abrir cualquiera de estos dominios se mostrará esta página de estado en la raíz. Configura el DNS/Proxy inverso apuntando a KumaPanel.</span>
            </div>
            <div class="form-group">
              <label>Tema</label>
              <select class="form-control" name="theme">
                <option value="auto" ${p.theme === 'auto' ? 'selected' : ''}>Automático</option>
                <option value="dark" ${p.theme === 'dark' ? 'selected' : ''}>Oscuro</option>
                <option value="light" ${p.theme === 'light' ? 'selected' : ''}>Claro</option>
              </select>
            </div>
            <div class="form-group" style="justify-content:center;">
              <label class="checkbox-label" style="margin-top:18px;"><input type="checkbox" name="published" ${p.published !== false ? 'checked' : ''} /> Publicada y accesible</label>
            </div>

            <div class="form-group full" style="border-top:1px solid var(--border);padding-top:12px;">
              <label class="checkbox-label"><input type="checkbox" name="incident_active" ${p.incident_active ? 'checked' : ''} /> Mostrar banner de aviso / incidente</label>
            </div>
            <div class="form-group">
              <label>Título del aviso</label>
              <input class="form-control" name="incident_title" placeholder="Mantenimiento programado" value="${esc(p.incident_title || '')}" />
            </div>
            <div class="form-group">
              <label>Estilo del aviso</label>
              <select class="form-control" name="incident_style">
                <option value="info" ${p.incident_style === 'info' ? 'selected' : ''}>Información (azul)</option>
                <option value="warning" ${p.incident_style === 'warning' ? 'selected' : ''}>Advertencia (ámbar)</option>
                <option value="danger" ${p.incident_style === 'danger' ? 'selected' : ''}>Crítico (rojo)</option>
                <option value="ok" ${p.incident_style === 'ok' ? 'selected' : ''}>Resuelto (verde)</option>
              </select>
            </div>
            <div class="form-group full">
              <label>Mensaje del aviso</label>
              <textarea class="form-control" name="incident_content">${esc(p.incident_content || '')}</textarea>
            </div>

            <div class="form-group full" style="border-top:1px solid var(--border);padding-top:12px;">
              <label>Monitores incluidos y nombre de grupo</label>
              <div style="display:flex;flex-direction:column;gap:8px;max-height:190px;overflow-y:auto;">
                ${state.monitors
                  .map(
                    (mon) => `
                      <div style="display:flex;align-items:center;gap:10px;">
                        <label class="checkbox-label" style="flex:1;min-width:0;">
                          <input type="checkbox" data-sp-mon="${mon.id}" ${assignedMap.has(mon.id) ? 'checked' : ''} />
                          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(mon.name)}</span>
                        </label>
                        <input class="form-control" style="max-width:190px;padding:5px 8px;font-size:12px;" data-sp-group="${mon.id}" placeholder="Grupo" value="${esc(assignedMap.get(mon.id) || 'Servicios')}" />
                      </div>
                    `
                  )
                  .join('')}
              </div>
            </div>
            <div class="form-group full">
              <label>Texto de pie de página (opcional)</label>
              <input class="form-control" name="footer_text" value="${esc(p.footer_text || '')}" />
            </div>
          </div>
          <div class="modal-footer" style="padding:12px 0 0;">
            <button type="button" class="btn" data-close-modal>Cancelar</button>
            <button type="submit" class="btn btn-primary">${isEdit ? 'Guardar' : 'Crear página'}</button>
          </div>
        </form>
      </div>
      `,
      (root) => {
        root.querySelector('#sp-form').addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(e.target);
          const monitors = [];
          root.querySelectorAll('[data-sp-mon]:checked').forEach((chk) => {
            const id = Number(chk.getAttribute('data-sp-mon'));
            const grp = root.querySelector(`[data-sp-group="${id}"]`).value.trim() || 'Servicios';
            monitors.push({ monitor_id: id, group_name: grp });
          });
          const payload = {
            title: fd.get('title'),
            slug: fd.get('slug') || fd.get('title'),
            description: fd.get('description'),
            theme: fd.get('theme'),
            published: root.querySelector('[name="published"]').checked,
            incident_active: root.querySelector('[name="incident_active"]').checked,
            incident_title: fd.get('incident_title'),
            incident_style: fd.get('incident_style'),
            incident_content: fd.get('incident_content'),
            footer_text: fd.get('footer_text'),
            domains: String(fd.get('domains') || '')
              .split(/[\n,]/)
              .map((d) => d.trim())
              .filter(Boolean),
            monitors,
          };
          try {
            if (isEdit) await window.Api.put(`/api/status-pages/${p.id}`, payload);
            else await window.Api.post('/api/status-pages', payload);
            toast(isEdit ? 'Página actualizada' : 'Página creada');
            closeModal();
            await loadBootstrap(false);
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      }
    );
  }

  function formatScheduleFrequency(s) {
    const days = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
    if (s.frequency === 'hourly') {
      const min = String((s.run_time || '00:00').split(':')[1] || '00').padStart(2, '0');
      return `Cada hora (:${min})`;
    }
    if (s.frequency === 'interval') {
      return `Cada ${s.interval_hours || 24} h`;
    }
    if (s.frequency === 'weekly') {
      return `Semanal (${days[Number(s.day_of_week) || 0]} ${s.run_time || '02:00'})`;
    }
    return `Diario (${s.run_time || '02:00'})`;
  }

  function bindDiscoverDatabasesButton(root, { engineSel, portInput, serverSel, hostInput, userInput, passInput, dbsTextarea }) {
    const discoverBtn = root.querySelector('[data-discover-dbs]');
    if (!discoverBtn) return;
    let statusEl = root.querySelector('[data-discover-status]');
    if (!statusEl) {
      statusEl = document.createElement('div');
      statusEl.setAttribute('data-discover-status', '');
      statusEl.style.cssText = 'display:none;font-size:12px;margin-top:6px;padding:8px 10px;border-radius:6px;word-break:break-word;';
      dbsTextarea.insertAdjacentElement('afterend', statusEl);
    }
    const showStatus = (msg, kind = 'error') => {
      statusEl.style.display = msg ? 'block' : 'none';
      statusEl.textContent = msg || '';
      statusEl.style.background = kind === 'ok' ? 'rgba(92,221,139,0.12)' : 'rgba(220,53,69,0.12)';
      statusEl.style.color = kind === 'ok' ? 'var(--up, #5cdd8b)' : 'var(--down, #f87171)';
      statusEl.style.border = kind === 'ok' ? '1px solid rgba(92,221,139,0.35)' : '1px solid rgba(220,53,69,0.35)';
    };
    discoverBtn.addEventListener('click', async () => {
      const serverId = Number(serverSel.value);
      const dbUser = userInput.value.trim();
      if (!serverId) {
        toast('Selecciona primero un servidor.', 'error');
        return;
      }
      if (!dbUser) {
        toast('Indica el usuario de la BD para detectarlas.', 'error');
        return;
      }
      showStatus('');
      const prevText = discoverBtn.textContent;
      discoverBtn.disabled = true;
      discoverBtn.textContent = 'Buscando...';
      try {
        const res = await window.Api.post('/api/backups/discover', {
          server_id: serverId,
          engine: engineSel.value,
          db_host: hostInput.value.trim() || '127.0.0.1',
          db_port: Number(portInput.value) || null,
          db_user: dbUser,
          db_password: passInput.value || '',
        });
        const list = res.databases || [];
        if (list.length === 0) {
          showStatus('No se encontraron bases de datos accesibles con esas credenciales.', 'error');
          toast('No se encontraron bases de datos accesibles.', 'warning');
        } else {
          dbsTextarea.value = list.join('\n');
          showStatus(`Se detectaron ${list.length} base(s) de datos.`, 'ok');
          toast(`Se detectaron ${list.length} base(s) de datos.`);
        }
      } catch (err) {
        showStatus(err.message || 'No se pudo conectar para detectar las bases de datos.', 'error');
        toast(err.message, 'error');
      } finally {
        discoverBtn.disabled = false;
        discoverBtn.textContent = prevText;
      }
    });
  }

  function openManualBackupModal() {
    openModal(
      `
      <div class="modal">
        <div class="modal-header">
          <h3>Nuevo backup manual</h3>
          <button class="btn btn-icon" data-close-modal>${window.icon('x')}</button>
        </div>
        <form id="backup-form" class="modal-body">
          <div class="form-grid">
            <div class="form-group full">
              <label>Servidor con bases de datos</label>
              <select class="form-control" name="server_id" id="backup-server" required>
                <option value="">Selecciona un servidor...</option>
                ${state.servers
                  .map((s) => `<option value="${s.id}">${esc(s.name)} (${esc(s.hostname)})</option>`)
                  .join('')}
              </select>
            </div>
            <div class="form-group">
              <label>Motor de base de datos</label>
              <select class="form-control" name="engine" id="backup-engine">
                <option value="postgres">PostgreSQL (pg_dump)</option>
                <option value="mysql">MySQL / MariaDB (mysqldump)</option>
              </select>
            </div>
            <div class="form-group">
              <label>Host de la BD</label>
              <input class="form-control" name="db_host" id="backup-db-host" value="127.0.0.1" placeholder="127.0.0.1" />
            </div>
            <div class="form-group">
              <label>Puerto de la BD</label>
              <input class="form-control" name="db_port" id="backup-db-port" type="number" min="1" max="65535" value="5432" />
            </div>
            <div class="form-group">
              <label>Retención remota (días)</label>
              <input class="form-control" name="retention_days" type="number" min="0" max="3650" value="0" />
            </div>
            <div class="form-group">
              <label>Usuario de la BD</label>
              <input class="form-control" name="db_user" id="backup-db-user" required placeholder="postgres / root / app_user" />
            </div>
            <div class="form-group">
              <label>Contraseña de la BD (opcional)</label>
              <input class="form-control" name="db_password" id="backup-db-pass" type="password" placeholder="Vacío si usas autenticación local" />
            </div>
            <div class="form-group full">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
                <label style="margin:0;">Bases de datos a respaldar (una por línea)</label>
                <button type="button" class="btn btn-sm" data-discover-dbs>Detectar BDs</button>
              </div>
              <textarea class="form-control" name="databases" id="backup-databases" rows="4" required placeholder="mi_base_de_datos&#10;otra_base_de_datos"></textarea>
              <span class="form-hint">Se conectará por SSH al servidor y generará un archivo por cada base de datos. Retención 0 = no borrar archivos antiguos.</span>
            </div>
            <div class="form-group full">
              <label>Directorio remoto donde guardar los archivos (opcional)</label>
              <input class="form-control" name="remote_dir" placeholder="/var/backups/kumapanel" />
              <span class="form-hint">Por defecto /var/backups/kumapanel/&lt;servidor&gt;. Los archivos permanecen en el servidor de origen.</span>
            </div>
            <div class="form-group full">
              <label class="checkbox-label">
                <input type="checkbox" name="compress" checked />
                Comprimir dumps de MySQL con gzip (.sql.gz) — PostgreSQL (-Fc) ya comprime automáticamente
              </label>
            </div>
          </div>
          <div class="modal-footer" style="padding:12px 0 0;">
            <button type="button" class="btn" data-close-modal>Cancelar</button>
            <button type="submit" class="btn btn-primary">Ejecutar backup</button>
          </div>
        </form>
      </div>
      `,
      (root) => {
        const engineSel = root.querySelector('#backup-engine');
        const portInput = root.querySelector('#backup-db-port');
        engineSel.addEventListener('change', () => {
          portInput.value = engineSel.value === 'mysql' ? 3306 : 5432;
        });

        bindDiscoverDatabasesButton(root, {
          engineSel,
          portInput,
          serverSel: root.querySelector('#backup-server'),
          hostInput: root.querySelector('#backup-db-host'),
          userInput: root.querySelector('#backup-db-user'),
          passInput: root.querySelector('#backup-db-pass'),
          dbsTextarea: root.querySelector('#backup-databases'),
        });

        root.querySelector('#backup-form').addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(e.target);
          const serverId = Number(fd.get('server_id'));
          const dbs = String(fd.get('databases') || '')
            .split(/[\n,]/)
            .map((s) => s.trim())
            .filter(Boolean);
          if (!serverId || dbs.length === 0) {
            toast('Selecciona un servidor y al menos una base de datos.', 'error');
            return;
          }
          try {
            const res = await window.Api.post('/api/backups/run', {
              server_id: serverId,
              engine: fd.get('engine'),
              db_host: fd.get('db_host') || '127.0.0.1',
              db_port: Number(fd.get('db_port')) || null,
              db_user: fd.get('db_user'),
              db_password: fd.get('db_password') || '',
              remote_dir: fd.get('remote_dir') || '',
              retention_days: Number(fd.get('retention_days')) || 0,
              compress: fd.get('compress') === 'on',
              databases: dbs,
              type: 'manual',
            });
            toast(`Backup en curso para ${dbs.length} base(s) de datos`);
            closeModal();
            state.backups = [...(res.backups || []), ...(state.backups || [])];
            state.backupsLoaded = true;
            render();
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      }
    );
  }

  function openBackupScheduleModal(existing = null) {
    const isEdit = Boolean(existing);
    const engine = existing?.engine || 'postgres';
    const frequency = existing?.frequency || 'daily';
    const dbsText = Array.isArray(existing?.databases) ? existing.databases.join('\n') : '';

    openModal(
      `
      <div class="modal">
        <div class="modal-header">
          <h3>${isEdit ? 'Editar tarea programada' : 'Programar backup automático'}</h3>
          <button class="btn btn-icon" data-close-modal>${window.icon('x')}</button>
        </div>
        <form id="backup-schedule-form" class="modal-body">
          <div class="form-grid">
            <div class="form-group full">
              <label>Nombre de la tarea</label>
              <input class="form-control" name="name" required value="${esc(existing?.name || '')}" placeholder="Ej. Postgres producción diario" />
            </div>
            <div class="form-group full">
              <label>Servidor con bases de datos</label>
              <select class="form-control" name="server_id" id="bks-server" required>
                <option value="">Selecciona un servidor...</option>
                ${state.servers
                  .map(
                    (s) =>
                      `<option value="${s.id}" ${Number(existing?.server_id) === Number(s.id) ? 'selected' : ''}>${esc(s.name)} (${esc(s.hostname)})</option>`
                  )
                  .join('')}
              </select>
            </div>
            <div class="form-group">
              <label>Motor de base de datos</label>
              <select class="form-control" name="engine" id="bks-engine">
                <option value="postgres" ${engine === 'postgres' ? 'selected' : ''}>PostgreSQL (pg_dump)</option>
                <option value="mysql" ${engine === 'mysql' ? 'selected' : ''}>MySQL / MariaDB (mysqldump)</option>
              </select>
            </div>
            <div class="form-group">
              <label>Host de la BD</label>
              <input class="form-control" name="db_host" id="bks-db-host" value="${esc(existing?.db_host || '127.0.0.1')}" />
            </div>
            <div class="form-group">
              <label>Puerto de la BD</label>
              <input class="form-control" name="db_port" id="bks-db-port" type="number" min="1" max="65535" value="${esc(existing?.db_port || (engine === 'mysql' ? 3306 : 5432))}" />
            </div>
            <div class="form-group">
              <label>Retención remota (días)</label>
              <input class="form-control" name="retention_days" type="number" min="0" max="3650" value="${esc(existing?.retention_days ?? 14)}" />
            </div>
            <div class="form-group">
              <label>Usuario de la BD</label>
              <input class="form-control" name="db_user" id="bks-db-user" required value="${esc(existing?.db_user || '')}" placeholder="postgres / root / backup_user" />
            </div>
            <div class="form-group">
              <label>Contraseña de la BD ${existing?.has_password ? '(guardada)' : '(opcional)'}</label>
              <input class="form-control" name="db_password" id="bks-db-pass" type="password" placeholder="${existing?.has_password ? 'Dejar vacío para mantener la actual' : 'Vacío si usas autenticación local'}" />
            </div>
            <div class="form-group full">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
                <label style="margin:0;">Bases de datos a respaldar (una por línea)</label>
                <button type="button" class="btn btn-sm" data-discover-dbs>Detectar BDs</button>
              </div>
              <textarea class="form-control" name="databases" id="bks-databases" rows="4" required placeholder="app_prod&#10;analytics">${esc(dbsText)}</textarea>
            </div>
            <div class="form-group">
              <label>Frecuencia</label>
              <select class="form-control" name="frequency" id="bks-frequency">
                <option value="hourly" ${frequency === 'hourly' ? 'selected' : ''}>Cada hora</option>
                <option value="daily" ${frequency === 'daily' ? 'selected' : ''}>Diario</option>
                <option value="weekly" ${frequency === 'weekly' ? 'selected' : ''}>Semanal</option>
                <option value="interval" ${frequency === 'interval' ? 'selected' : ''}>Cada N horas</option>
              </select>
            </div>
            <div class="form-group" id="bks-time-group">
              <label>Hora de ejecución (HH:MM)</label>
              <input class="form-control" name="run_time" type="time" value="${esc(existing?.run_time || '02:00')}" />
            </div>
            <div class="form-group" id="bks-day-group">
              <label>Día de la semana</label>
              <select class="form-control" name="day_of_week">
                ${[
                  [1, 'Lunes'],
                  [2, 'Martes'],
                  [3, 'Miércoles'],
                  [4, 'Jueves'],
                  [5, 'Viernes'],
                  [6, 'Sábado'],
                  [0, 'Domingo'],
                ]
                  .map(
                    ([val, label]) =>
                      `<option value="${val}" ${Number(existing?.day_of_week ?? 1) === val ? 'selected' : ''}>${label}</option>`
                  )
                  .join('')}
              </select>
            </div>
            <div class="form-group" id="bks-interval-group">
              <label>Intervalo (horas)</label>
              <input class="form-control" name="interval_hours" type="number" min="1" max="720" value="${esc(existing?.interval_hours || 6)}" />
            </div>
            <div class="form-group full">
              <label>Directorio remoto (opcional)</label>
              <input class="form-control" name="remote_dir" value="${esc(existing?.remote_dir || '')}" placeholder="/var/backups/kumapanel" />
              <span class="form-hint">La contraseña se guarda cifrada (AES-256-GCM). Con retención &gt; 0 se borran dumps antiguos tras cada copia exitosa.</span>
            </div>
            <div class="form-group full">
              <label class="checkbox-label">
                <input type="checkbox" name="compress" ${existing ? (existing.compress !== false ? 'checked' : '') : 'checked'} />
                Comprimir dumps de MySQL con gzip (.sql.gz)
              </label>
            </div>
            <div class="form-group full">
              <label class="checkbox-label">
                <input type="checkbox" name="enabled" ${existing ? (existing.enabled ? 'checked' : '') : 'checked'} />
                Tarea activa
              </label>
            </div>
          </div>
          <div class="modal-footer" style="padding:12px 0 0;">
            <button type="button" class="btn" data-close-modal>Cancelar</button>
            <button type="submit" class="btn btn-primary">${isEdit ? 'Guardar cambios' : 'Crear programación'}</button>
          </div>
        </form>
      </div>
      `,
      (root) => {
        const engineSel = root.querySelector('#bks-engine');
        const portInput = root.querySelector('#bks-db-port');
        engineSel.addEventListener('change', () => {
          portInput.value = engineSel.value === 'mysql' ? 3306 : 5432;
        });

        const freqSel = root.querySelector('#bks-frequency');
        const timeGroup = root.querySelector('#bks-time-group');
        const dayGroup = root.querySelector('#bks-day-group');
        const intervalGroup = root.querySelector('#bks-interval-group');
        const syncFreqFields = () => {
          const f = freqSel.value;
          timeGroup.style.display = f === 'interval' ? 'none' : '';
          dayGroup.style.display = f === 'weekly' ? '' : 'none';
          intervalGroup.style.display = f === 'interval' ? '' : 'none';
        };
        freqSel.addEventListener('change', syncFreqFields);
        syncFreqFields();

        bindDiscoverDatabasesButton(root, {
          engineSel,
          portInput,
          serverSel: root.querySelector('#bks-server'),
          hostInput: root.querySelector('#bks-db-host'),
          userInput: root.querySelector('#bks-db-user'),
          passInput: root.querySelector('#bks-db-pass'),
          dbsTextarea: root.querySelector('#bks-databases'),
        });

        root.querySelector('#backup-schedule-form').addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(e.target);
          const dbs = String(fd.get('databases') || '')
            .split(/[\n,]/)
            .map((s) => s.trim())
            .filter(Boolean);
          const payload = {
            name: fd.get('name'),
            server_id: Number(fd.get('server_id')),
            engine: fd.get('engine'),
            db_host: fd.get('db_host') || '127.0.0.1',
            db_port: Number(fd.get('db_port')) || null,
            db_user: fd.get('db_user'),
            databases: dbs,
            remote_dir: fd.get('remote_dir') || '',
            frequency: fd.get('frequency'),
            run_time: fd.get('run_time') || '02:00',
            day_of_week: Number(fd.get('day_of_week')) || 0,
            interval_hours: Number(fd.get('interval_hours')) || 24,
            retention_days: Number(fd.get('retention_days')) || 0,
            compress: fd.get('compress') === 'on',
            enabled: fd.get('enabled') === 'on',
          };
          const pwd = String(fd.get('db_password') || '');
          if (pwd) payload.db_password = pwd;
          try {
            if (isEdit) {
              await window.Api.put(`/api/backup-schedules/${existing.id}`, payload);
              toast('Tarea programada actualizada');
            } else {
              await window.Api.post('/api/backup-schedules', payload);
              toast('Tarea programada creada');
            }
            closeModal();
            await loadBackups(true);
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      }
    );
  }

  function openServerDockerModal(server) {
    if (!server) return;
    let containers = [];
    let filterText = '';
    let activeLogsContainer = null;

    openModal(
      `
      <div class="modal" style="max-width:960px;">
        <div class="modal-header">
          <h3>${window.icon('box')} Contenedores Docker · ${esc(server.name)}</h3>
          <button class="btn btn-icon" data-close-modal>${window.icon('x')}</button>
        </div>
        <div class="modal-body">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px;">
            <div class="search-box" style="flex:1;min-width:200px;">
              ${window.icon('search')}
              <input id="srv-docker-search" placeholder="Filtrar contenedor o imagen..." />
            </div>
            <span id="srv-docker-summary" style="font-size:12.5px;color:var(--text-muted);">Cargando...</span>
            <button type="button" class="btn btn-sm" id="srv-docker-refresh">${window.icon('refresh')} Actualizar</button>
          </div>
          <div id="srv-docker-body" style="color:var(--text-muted);font-size:13px;">Consultando contenedores en ${esc(server.hostname)}...</div>
          <div id="srv-docker-logs-wrap" style="display:none;margin-top:14px;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
              <strong id="srv-docker-logs-title" style="font-size:13px;">Logs</strong>
              <div class="btn-group">
                <button type="button" class="btn btn-sm" id="srv-docker-logs-refresh">${window.icon('refresh')} Actualizar</button>
                <button type="button" class="btn btn-sm" id="srv-docker-logs-close">Cerrar logs</button>
              </div>
            </div>
            <pre id="srv-docker-logs-pre" style="margin:0;max-height:280px;overflow:auto;background:var(--surface-2);border:1px solid var(--border);border-radius:8px;padding:10px;font-family:var(--mono);font-size:11.5px;white-space:pre-wrap;word-break:break-word;"></pre>
          </div>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn" data-close-modal>Cerrar</button>
        </div>
      </div>
      `,
      (root) => {
        const bodyEl = root.querySelector('#srv-docker-body');
        const summaryEl = root.querySelector('#srv-docker-summary');
        const searchEl = root.querySelector('#srv-docker-search');
        const refreshBtn = root.querySelector('#srv-docker-refresh');
        const logsWrap = root.querySelector('#srv-docker-logs-wrap');
        const logsTitle = root.querySelector('#srv-docker-logs-title');
        const logsPre = root.querySelector('#srv-docker-logs-pre');
        const logsRefreshBtn = root.querySelector('#srv-docker-logs-refresh');
        const logsCloseBtn = root.querySelector('#srv-docker-logs-close');

        async function loadLogs(containerName) {
          activeLogsContainer = containerName;
          logsWrap.style.display = 'block';
          logsTitle.textContent = `Logs · ${containerName}`;
          logsPre.textContent = 'Cargando logs...';
          try {
            const res = await window.Api.get(
              `/api/servers/${server.id}/docker/logs?container=${encodeURIComponent(containerName)}&lines=150`
            );
            logsPre.textContent = res.logs || '(Sin salida de logs)';
            logsPre.scrollTop = logsPre.scrollHeight;
          } catch (err) {
            logsPre.textContent = `Error: ${err.message}`;
          }
        }

        function renderTable() {
          const q = filterText.trim().toLowerCase();
          const runningCount = containers.filter((c) => c.state === 'running').length;
          summaryEl.textContent = `${runningCount} activos / ${containers.length} totales`;
          const filtered = q
            ? containers.filter(
                (c) =>
                  `${c.name || ''} ${c.image || ''} ${c.ports || ''} ${c.status || ''}`.toLowerCase().includes(q)
              )
            : containers;

          if (filtered.length === 0) {
            bodyEl.innerHTML = `<div style="padding:14px 0;color:var(--text-muted);">${containers.length === 0 ? 'No se encontraron contenedores Docker en este servidor.' : 'Ningún contenedor coincide con el filtro.'}</div>`;
            return;
          }

          bodyEl.innerHTML = `
            <div class="table-wrap" style="max-height:420px;overflow:auto;">
              <table>
                <thead>
                  <tr>
                    <th>Contenedor</th>
                    <th>Imagen</th>
                    <th>Estado</th>
                    <th>Puertos</th>
                    <th style="text-align:right;">Acciones</th>
                  </tr>
                </thead>
                <tbody>
                  ${filtered
                    .map((c) => {
                      const running = c.state === 'running';
                      return `
                        <tr>
                          <td><strong>${esc(c.name)}</strong></td>
                          <td style="font-family:var(--mono);font-size:11.5px;color:var(--text-muted);">${esc(c.image)}</td>
                          <td><span class="uptime-pill ${running ? 'up' : 'down'}">${esc(c.status || c.state)}</span></td>
                          <td style="font-family:var(--mono);font-size:11px;color:var(--text-dim);max-width:200px;overflow:hidden;text-overflow:ellipsis;" title="${esc(c.ports || '')}">${esc(c.ports || '—')}</td>
                          <td style="white-space:nowrap;text-align:right;">
                            ${
                              running
                                ? `<button type="button" class="btn btn-sm" data-dc-act="restart" data-dc-name="${esc(c.name)}" title="Reiniciar">${window.icon('refresh')}</button>
                                   <button type="button" class="btn btn-sm btn-danger" data-dc-act="stop" data-dc-name="${esc(c.name)}" title="Detener">${window.icon('pause')}</button>`
                                : `<button type="button" class="btn btn-sm btn-primary" data-dc-act="start" data-dc-name="${esc(c.name)}" title="Iniciar">${window.icon('play')}</button>`
                            }
                            <button type="button" class="btn btn-sm" data-dc-logs="${esc(c.name)}" title="Ver logs">${window.icon('terminal')}</button>
                          </td>
                        </tr>
                      `;
                    })
                    .join('')}
                </tbody>
              </table>
            </div>
          `;

          bodyEl.querySelectorAll('[data-dc-act]').forEach((btn) => {
            btn.addEventListener('click', async () => {
              const name = btn.getAttribute('data-dc-name');
              const action = btn.getAttribute('data-dc-act');
              if (action === 'stop' && !window.confirm(`¿Detener el contenedor "${name}" en ${server.name}?`)) return;
              btn.disabled = true;
              try {
                await window.Api.post(`/api/servers/${server.id}/docker/action`, { container: name, action });
                toast(`Acción "${action}" ejecutada en ${name}`);
                await loadContainers();
              } catch (err) {
                toast(err.message, 'error');
                btn.disabled = false;
              }
            });
          });

          bodyEl.querySelectorAll('[data-dc-logs]').forEach((btn) => {
            btn.addEventListener('click', () => loadLogs(btn.getAttribute('data-dc-logs')));
          });
        }

        async function loadContainers() {
          refreshBtn.disabled = true;
          summaryEl.textContent = 'Consultando...';
          try {
            const res = await window.Api.get(`/api/servers/${server.id}/docker/containers`);
            if (!res.available || res.error) {
              containers = [];
              summaryEl.textContent = 'Sin acceso';
              bodyEl.innerHTML = `<div style="padding:12px;border-radius:8px;background:rgba(220,53,69,0.1);border:1px solid rgba(220,53,69,0.3);color:var(--down,#f87171);font-size:12.5px;white-space:pre-wrap;word-break:break-word;">${esc(res.error || 'Docker no disponible en este servidor.')}</div>`;
              return;
            }
            containers = res.containers || [];
            renderTable();
          } catch (err) {
            summaryEl.textContent = 'Error';
            bodyEl.innerHTML = `<div style="padding:12px;border-radius:8px;background:rgba(220,53,69,0.1);border:1px solid rgba(220,53,69,0.3);color:var(--down,#f87171);font-size:12.5px;">${esc(err.message)}</div>`;
          } finally {
            refreshBtn.disabled = false;
          }
        }

        searchEl.addEventListener('input', (e) => {
          filterText = e.target.value;
          renderTable();
        });
        refreshBtn.addEventListener('click', loadContainers);
        logsRefreshBtn.addEventListener('click', () => {
          if (activeLogsContainer) loadLogs(activeLogsContainer);
        });
        logsCloseBtn.addEventListener('click', () => {
          activeLogsContainer = null;
          logsWrap.style.display = 'none';
        });

        loadContainers();
      }
    );
  }

  function openServiceLogsModal(monitor) {
    openModal(
      `
      <div class="modal" style="max-width:920px;">
        <div class="modal-header">
          <h3>Logs del servicio · ${esc(monitor.name)}</h3>
          <button class="btn btn-icon" data-close-modal>${window.icon('x')}</button>
        </div>
        <div class="modal-body">
          <div id="svc-logs-body" style="font-family:var(--mono);font-size:12.5px;color:var(--text-muted);">Cargando últimos registros...</div>
        </div>
        <div class="modal-footer">
          <button class="btn" id="svc-logs-refresh">${window.icon('refresh')} Actualizar</button>
          <button class="btn btn-primary" data-close-modal>Cerrar</button>
        </div>
      </div>
      `,
      (root) => {
        const body = root.querySelector('#svc-logs-body');
        const load = async () => {
          body.textContent = 'Cargando últimos registros...';
          try {
            const r = await window.Api.get(`/api/monitors/${monitor.id}/service/logs?lines=150`);
            body.innerHTML = `
              <div style="margin-bottom:8px;font-size:12px;color:var(--text-muted);">
                ${esc(r.host)} · ${r.kind === 'docker' ? 'docker logs' : 'journalctl -u'} · <strong>${esc(r.target)}</strong>
                ${r.truncated ? ' · (salida truncada)' : ''}
              </div>
              <pre class="code-block" style="max-height:52vh;overflow:auto;margin:0;white-space:pre-wrap;">${esc(r.logs || '(sin salida)')}</pre>
            `;
          } catch (err) {
            body.innerHTML = `<div style="color:var(--pending);">${esc(err.message)}</div>`;
          }
        };
        load();
        root.querySelector('#svc-logs-refresh').addEventListener('click', load);
      }
    );
  }

  // --- VISTAS ---
  function renderAuthScreen() {
    const isSetup = state.auth.needsSetup;
    appEl.innerHTML = `
      <div class="auth-screen">
        <div class="auth-card">
          <div class="auth-logo">
            <div class="brand-mark">${window.icon('pulse')}</div>
            <span>${esc(state.auth.appName || 'KumaPanel')}</span>
          </div>
          <div style="text-align:center;">
            <h2 style="margin:0 0 6px;font-size:19px;">${isSetup ? 'Configuración inicial' : 'Iniciar sesión'}</h2>
            <p style="margin:0;color:var(--text-muted);font-size:13px;">
              ${isSetup ? 'Crea tu cuenta administradora para controlar y monitorear tus servidores.' : 'Accede al panel de control de tus servidores.'}
            </p>
          </div>
          <form id="auth-form" style="display:flex;flex-direction:column;gap:12px;">
            <div class="form-group">
              <label>Usuario</label>
              <input class="form-control" name="username" required autocomplete="username" placeholder="admin" autofocus />
            </div>
            <div class="form-group">
              <label>Contraseña</label>
              <input class="form-control" name="password" type="password" required autocomplete="${isSetup ? 'new-password' : 'current-password'}" placeholder="${isSetup ? 'Mínimo 6 caracteres' : '••••••••'}" />
            </div>
            ${
              isSetup
                ? `<label class="checkbox-label"><input type="checkbox" name="loadSampleData" checked /> Cargar datos de ejemplo y auto-detectar servidor local</label>`
                : ''
            }
            <button type="submit" class="btn btn-primary" style="width:100%;margin-top:6px;">
              ${isSetup ? 'Crear cuenta y entrar' : 'Entrar al panel'}
            </button>
          </form>
        </div>
      </div>
    `;

    window.I18n.translateDOM(appEl);
    document.getElementById('auth-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const payload = {
        username: fd.get('username'),
        password: fd.get('password'),
      };
      try {
        if (isSetup) {
          payload.loadSampleData = e.target.querySelector('[name="loadSampleData"]').checked;
          const res = await window.Api.post('/api/auth/setup', payload);
          state.auth = { ...state.auth, needsSetup: false, authenticated: true, user: res.user };
          toast('¡Cuenta creada! Bienvenido a KumaPanel.');
        } else {
          const res = await window.Api.post('/api/auth/login', payload);
          if (res.twoFactorRequired) {
            showTwoFactorStep(res.challengeToken);
            return;
          }
          state.auth = { ...state.auth, authenticated: true, user: res.user };
        }
        await loadBootstrap(true);
        connectSse();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  }

  function showTwoFactorStep(challengeToken) {
    const card = document.querySelector('.auth-card');
    if (!card) return;
    card.innerHTML = `
      <div class="auth-logo">
        <div class="brand-mark">${window.icon('shield')}</div>
        <span>${esc(state.auth.appName || 'KumaPanel')}</span>
      </div>
      <div style="text-align:center;">
        <h2 style="margin:0 0 6px;font-size:19px;">Verificación en dos pasos</h2>
        <p style="margin:0;color:var(--text-muted);font-size:13px;">
          Introduce el código de 6 dígitos de tu app de autenticación o uno de los códigos de recuperación.
        </p>
      </div>
      <form id="twofa-form" style="display:flex;flex-direction:column;gap:12px;">
        <div class="form-group">
          <label>Código TOTP</label>
          <input class="form-control" name="code" required autocomplete="one-time-code" inputmode="numeric" placeholder="000000" autofocus />
        </div>
        <button type="submit" class="btn btn-primary" style="width:100%;margin-top:6px;">Verificar y entrar</button>
        <button type="button" class="btn" id="twofa-back" style="width:100%;">Volver</button>
      </form>
    `;
    document.getElementById('twofa-back').addEventListener('click', () => renderAuthScreen());
    document.getElementById('twofa-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const code = new FormData(e.target).get('code');
      try {
        const res = await window.Api.post('/api/auth/login/2fa', { challengeToken, code });
        state.auth = { ...state.auth, authenticated: true, user: res.user };
        await loadBootstrap(true);
        connectSse();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  }

  function renderTopbar() {
    const navItems = [
      ['dashboard', 'dashboard', 'Monitores'],
      ['servers', 'server', 'Servidores'],
      ['incidents', 'alertTriangle', 'Incidentes'],
      ['maintenance', 'wrench', 'Mantenimiento'],
      ['status_pages', 'globe', 'Estado'],
      ['notifications', 'bell', 'Alertas'],
      ['backups', 'download', 'Backups'],
      ['settings', 'settings', 'Ajustes'],
    ];
    return `
      <header class="topbar">
        <div class="brand" data-nav="dashboard">
          <div class="brand-mark">${window.icon('pulse')}</div>
          <span>${esc(state.settings.app_name || 'KumaPanel')}</span>
          <span class="brand-sub">Server Admin</span>
        </div>
        <nav class="top-nav">
          ${navItems
            .map(
              ([id, ic, label]) => `
                <button class="nav-btn ${state.view === id ? 'active' : ''}" data-nav="${id}">
                  ${window.icon(ic)} <span>${label}</span>
                </button>
              `
            )
            .join('')}
        </nav>
        <div class="top-actions">
          <div class="live-pill ${state.sseConnected ? 'connected' : ''}">
            <span class="live-dot"></span>
            <span class="live-text">${state.sseConnected ? 'En vivo' : 'Reconectando'}</span>
          </div>
          <a class="btn btn-sm" href="/status/default" target="_blank" title="Abrir página de estado pública">
            ${window.icon('external')} <span class="live-text">Estado</span>
          </a>
          <button class="btn btn-icon" id="toggle-sound" title="${state.soundEnabled ? 'Silenciar alertas sonoras' : 'Activar alertas sonoras'}">
            ${window.icon(state.soundEnabled ? 'volume' : 'volumeOff')}
          </button>
          <button class="btn btn-icon" id="toggle-lang" title="Cambiar idioma / Switch language" style="font-size:12px;font-weight:700;">
            ${window.I18n.getLang() === 'es' ? 'EN' : 'ES'}
          </button>
          <button class="btn btn-icon" id="toggle-theme" title="Cambiar tema">
            ${window.icon(state.theme === 'dark' ? 'sun' : 'moon')}
          </button>
          ${
            state.auth.user
              ? `<button class="btn btn-icon" id="btn-logout" title="Cerrar sesión (${esc(state.auth.user.username)})">${window.icon('logout')}</button>`
              : ''
          }
        </div>
      </header>
    `;
  }

  function renderDashboardView() {
    const summary = computeSummary();
    const list = filteredMonitors();
    const selected = state.monitors.find((m) => m.id === state.selectedMonitorId) || null;

    // Organizar grupos e hijos en orden limpio
    const groupIds = new Set(list.filter((m) => m.type === 'group').map((m) => m.id));
    const ordered = [];
    for (const m of list) {
      if (m.parent_id && groupIds.has(m.parent_id)) continue;
      ordered.push({ m, isChild: false });
      if (m.type === 'group') {
        for (const ch of list) {
          if (ch.parent_id === m.id) ordered.push({ m: ch, isChild: true });
        }
      }
    }

    const sidebarHtml = `
      <aside class="monitor-sidebar">
        <div class="sidebar-header">
          <button class="btn btn-primary" id="btn-add-monitor" style="width:100%;">
            ${window.icon('plus')} Agregar Monitor
          </button>
          <div class="search-box">
            ${window.icon('search')}
            <input id="filter-search" placeholder="Buscar monitor, host o URL..." value="${esc(state.filters.search)}" />
          </div>
          <div class="filter-row">
            <select id="filter-status">
              <option value="all" ${state.filters.status === 'all' ? 'selected' : ''}>Todos (${summary.total})</option>
              <option value="up" ${state.filters.status === 'up' ? 'selected' : ''}>Activos (${summary.up})</option>
              <option value="down" ${state.filters.status === 'down' ? 'selected' : ''}>Caídos (${summary.down})</option>
              <option value="pending" ${state.filters.status === 'pending' ? 'selected' : ''}>Verificando (${summary.pending})</option>
              <option value="maint" ${state.filters.status === 'maint' ? 'selected' : ''}>Mantenimiento (${summary.maint})</option>
              <option value="paused" ${state.filters.status === 'paused' ? 'selected' : ''}>Pausados (${summary.paused})</option>
            </select>
            <select id="filter-tag">
              <option value="">Etiqueta</option>
              ${state.tags.map((t) => `<option value="${t.id}" ${Number(state.filters.tagId) === t.id ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}
            </select>
          </div>
          ${
            state.servers.length > 0
              ? `
                <div class="filter-row">
                  <select id="filter-server">
                    <option value="">Servidor: Todos</option>
                    ${state.servers.map((s) => `<option value="${s.id}" ${Number(state.filters.serverId) === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
                  </select>
                </div>
              `
              : ''
          }
          ${
            state.monitors.length > 0
              ? `
                <div class="bulk-bar">
                  <button class="btn" id="btn-bulk-check" title="Comprobar todos los activos">Comprobar</button>
                  <button class="btn" id="btn-bulk-pause" title="Pausar todos">Pausar</button>
                  <button class="btn" id="btn-bulk-resume" title="Reanudar todos">Reanudar</button>
                </div>
              `
              : ''
          }
        </div>
        <div class="monitor-list">
          ${
            ordered.length === 0
              ? `<div class="empty-state" style="padding:32px 14px;"><span>Sin monitores que coincidan</span></div>`
              : ordered
                  .map(({ m, isChild }) => {
                    const st = monitorStatusCode(m);
                    const up24 = m.stats?.uptime24h;
                    const upTxt = up24 !== null && up24 !== undefined ? `${up24.toFixed(up24 >= 99.9 ? 1 : 0)}%` : '—';
                    const beats = (m.recentBeats || []).slice(-18);
                    const pad = Math.max(0, 18 - beats.length);
                    return `
                      <button class="monitor-item ${m.id === state.selectedMonitorId ? 'selected' : ''} ${isChild ? 'child' : ''} ${m.type === 'group' ? 'group' : ''} ${!m.active ? 'paused' : ''}" data-select-mon="${m.id}">
                        <div class="monitor-item-top">
                          <div class="monitor-item-left">
                            ${m.type === 'group' ? window.icon('folder') : ''}
                            <span class="monitor-item-name">${esc(m.name)}</span>
                          </div>
                          <div class="monitor-item-meta">
                            <span class="type-badge">${esc(m.type)}</span>
                            <span class="uptime-pill ${st}">${esc(upTxt)}</span>
                          </div>
                        </div>
                        <div class="mini-beats">
                          ${Array.from({ length: pad }).map(() => `<span class="mini-beat"></span>`).join('')}
                          ${beats.map((b) => `<span class="mini-beat ${beatClass(b.status)}"></span>`).join('')}
                        </div>
                        ${
                          (m.tags || []).length > 0
                            ? `<div class="tag-row">${m.tags.map((t) => `<span class="tag-chip" style="background:${esc(t.color)}">${esc(t.name)}</span>`).join('')}</div>`
                            : ''
                        }
                      </button>
                    `;
                  })
                  .join('')
          }
        </div>
      </aside>
    `;

    const kpiHtml = `
      <div class="stats-grid">
        <div class="stat-card">
          <div class="stat-label">Activos (Up)</div>
          <div class="stat-value up">${summary.up}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Caídos (Down)</div>
          <div class="stat-value down">${summary.down}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Mantenimiento</div>
          <div class="stat-value maint">${summary.maint}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Verificando</div>
          <div class="stat-value pending">${summary.pending}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Pausados</div>
          <div class="stat-value">${summary.paused}</div>
        </div>
      </div>
    `;

    let detailHtml = '';
    if (!selected) {
      detailHtml = `
        ${kpiHtml}
        <div class="card empty-state">
          <div class="brand-mark" style="width:48px;height:48px;">${window.icon('pulse')}</div>
          <h3>Tu centro de control está listo</h3>
          <p style="max-width:420px;">Agrega tu primer monitor HTTP, TCP, Ping, DNS, Push o Docker, o carga los ejemplos para probar todas las funciones en tiempo real.</p>
          <div class="btn-group">
            <button class="btn btn-primary" id="btn-empty-add">${window.icon('plus')} Agregar primer monitor</button>
            <button class="btn" id="btn-empty-seed">Cargar datos de ejemplo</button>
          </div>
        </div>
      `;
    } else {
      const st = monitorStatusCode(selected);
      const lastHb = selected.stats?.lastHeartbeat;
      const beats = (selected.recentBeats || []).slice(-48);
      const padCount = Math.max(0, 48 - beats.length);
      const tls = selected.stats?.tls;
      const pushUrl = selected.type === 'push' ? `${window.location.origin}/api/push/${selected.push_token}?status=up&msg=OK&ping=` : '';
      const serverObj = state.servers.find((s) => s.id === selected.server_id);
      const events = state.monitorHistory.events || [];
      const svcTarget =
        selected.type === 'docker'
          ? String(selected.docker_container || selected.hostname || '').trim()
          : String(selected.service_name || '').trim();
      const svcHost = serverObj ? `${serverObj.ssh_user || 'root'}@${serverObj.hostname}` : 'host local del panel';

      detailHtml = `
        ${kpiHtml}
        <div class="page-header" style="margin-bottom:14px;">
          <div style="min-width:0;">
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
              <h1 class="page-title">${esc(selected.name)}</h1>
              <span class="type-badge" style="font-size:11px;padding:3px 7px;">${esc(selected.type)}</span>
              ${serverObj ? `<span class="tag-chip" style="background:var(--surface-2);color:var(--text-muted);border:1px solid var(--border);">${window.icon('server')} ${esc(serverObj.name)}</span>` : ''}
            </div>
            <p class="page-subtitle" style="font-family:var(--mono);font-size:12.5px;">${esc(monitorTargetText(selected))}</p>
            ${selected.description ? `<p class="page-subtitle">${esc(selected.description)}</p>` : ''}
          </div>
          <span class="status-badge ${st}"><span class="status-dot"></span>${esc(statusLabel(st))}</span>
        </div>

        <div class="btn-group" style="margin-bottom:18px;">
          <button class="btn btn-primary" id="btn-check-now">${window.icon('refresh')} Comprobar ahora</button>
          ${
            selected.active
              ? `<button class="btn" id="btn-pause-mon">${window.icon('pause')} Pausar</button>`
              : `<button class="btn btn-info" id="btn-resume-mon">${window.icon('play')} Reanudar</button>`
          }
          <button class="btn" id="btn-edit-mon">${window.icon('edit')} Editar</button>
          <button class="btn" id="btn-clone-mon">${window.icon('copy')} Clonar</button>
          ${serverObj ? `<button class="btn" data-open-server-docker="${serverObj.id}">${window.icon('box')} Contenedores</button>` : ''}
          <a class="btn" href="/api/monitors/${selected.id}/heartbeats/csv?range=${encodeURIComponent(state.selectedRange)}" download>${window.icon('download')} CSV</a>
          <button class="btn btn-danger" id="btn-delete-mon">${window.icon('trash')} Eliminar</button>
        </div>

        <div class="card" style="margin-bottom:16px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
            <div style="min-width:0;">
              <h3 class="card-title" style="margin:0;">${window.icon('terminal')} Control de servicio</h3>
              <div style="font-size:12.5px;color:var(--text-muted);margin-top:4px;">
                ${
                  svcTarget
                    ? `Destino: <code style="font-family:var(--mono);">${selected.type === 'docker' ? 'docker' : 'systemctl'} ${esc(svcTarget)}</code> · Host: <strong>${esc(svcHost)}</strong>`
                    : 'Sin servicio asociado: edita el monitor e indica el nombre del servicio systemd (o usa un monitor Docker) para controlarlo desde aquí.'
                }
              </div>
            </div>
            ${
              svcTarget
                ? `
                  <div class="btn-group">
                    <button class="btn btn-sm btn-primary" id="btn-svc-start">${window.icon('play')} Iniciar</button>
                    <button class="btn btn-sm btn-danger" id="btn-svc-stop">${window.icon('pause')} Parar</button>
                    <button class="btn btn-sm" id="btn-svc-restart">${window.icon('refresh')} Reiniciar</button>
                    <button class="btn btn-sm" id="btn-svc-logs">${window.icon('terminal')} Logs</button>
                  </div>
                `
                : ''
            }
          </div>
        </div>

        ${
          selected.type === 'push'
            ? `
              <div class="card" style="margin-bottom:16px;">
                <h3 class="card-title">URL de Heartbeat Push</h3>
                <p style="margin:0 0 8px;color:var(--text-muted);font-size:12.5px;">
                  Llama a este endpoint desde tu cronjob o script de respaldo cada ${esc(selected.interval_sec)} segundos.
                </p>
                <div class="code-copy">
                  <code>curl -fsS "${esc(pushUrl)}"</code>
                  <button class="btn btn-sm" id="btn-copy-push">${window.icon('copy')} Copiar</button>
                </div>
              </div>
            `
            : ''
        }

        <div class="card" style="margin-bottom:16px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:6px;">
            <strong>Historial de heartbeats</strong>
            <span style="font-size:12px;color:var(--text-muted);">
              ${lastHb ? `Última respuesta: ${esc(lastHb.msg || statusLabel(lastHb.status))} · ${esc(formatTime(lastHb.time))}` : 'Esperando primera comprobación...'}
            </span>
          </div>
          <div class="heartbeat-bar-wrap">
            <div class="heartbeat-bar">
              ${Array.from({ length: padCount }).map(() => `<div class="beat-bar" style="opacity:0.25"></div>`).join('')}
              ${beats
                .map((b) => {
                  const tip = `${statusLabel(b.status)} · ${formatTime(b.time)}${b.ping_ms !== null ? ` · ${Math.round(b.ping_ms)} ms` : ''}${b.msg ? ` · ${b.msg}` : ''}`;
                  return `<div class="beat-bar ${beatClass(b.status)}" data-tip="${esc(tip)}"></div>`;
                })
                .join('')}
            </div>
            <div class="heartbeat-footer">
              <span>Cada ${esc(selected.interval_sec)}s</span>
              <span>Ahora</span>
            </div>
          </div>
        </div>

        <div class="stats-grid" style="grid-template-columns:repeat(auto-fit, minmax(150px, 1fr));">
          <div class="stat-card">
            <div class="stat-label">Latencia actual</div>
            <div class="stat-value" style="font-size:22px;">${lastHb?.ping_ms !== null && lastHb?.ping_ms !== undefined ? `${Math.round(lastHb.ping_ms)} ms` : '—'}</div>
          </div>
          <div class="stat-card">
            <div class="stat-label">Latencia promedio (24h)</div>
            <div class="stat-value" style="font-size:22px;">${selected.stats?.avgPing24h !== null && selected.stats?.avgPing24h !== undefined ? `${Math.round(selected.stats.avgPing24h)} ms` : '—'}</div>
          </div>
          <div class="stat-card">
            <div class="stat-label">Uptime (24h)</div>
            <div class="stat-value up" style="font-size:22px;">${selected.stats?.uptime24h !== null && selected.stats?.uptime24h !== undefined ? `${selected.stats.uptime24h.toFixed(2)}%` : '—'}</div>
          </div>
          <div class="stat-card">
            <div class="stat-label">Uptime (30d)</div>
            <div class="stat-value" style="font-size:22px;">${selected.stats?.uptime30d !== null && selected.stats?.uptime30d !== undefined ? `${selected.stats.uptime30d.toFixed(2)}%` : '—'}</div>
          </div>
          ${
            tls
              ? `
                <div class="stat-card">
                  <div class="stat-label">${window.icon('shield')} Certificado SSL</div>
                  <div class="stat-value ${tls.daysLeft < 14 ? 'down' : tls.daysLeft < 30 ? 'pending' : 'up'}" style="font-size:22px;">${tls.daysLeft}d</div>
                  <div class="stat-sub">${esc(tls.issuer || '')}</div>
                </div>
              `
              : ''
          }
        </div>

        <div class="card" style="margin-bottom:16px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;gap:10px;flex-wrap:wrap;">
            <h3 class="card-title" style="margin:0;">Gráfica de latencia</h3>
            <div class="range-pills">
              ${['1h', '6h', '24h', '7d', '30d']
                .map((r) => `<button class="range-pill ${state.selectedRange === r ? 'active' : ''}" data-range="${r}">${r}</button>`)
                .join('')}
            </div>
          </div>
          <div id="latency-chart" class="chart-container"></div>
        </div>

        <div class="card" style="margin-bottom:16px;">
          <h3 class="card-title">${window.icon('award')} Badges SVG para README / Dashboards</h3>
          <div class="badge-preview-row">
            <img src="/api/monitors/${selected.id}/badge/status?t=${Date.now()}" alt="Badge estado" />
            <img src="/api/monitors/${selected.id}/badge/uptime?period=24h&t=${Date.now()}" alt="Badge uptime 24h" />
            <img src="/api/monitors/${selected.id}/badge/uptime?period=30d&t=${Date.now()}" alt="Badge uptime 30d" />
          </div>
          <div class="code-copy">
            <code>![Estado](${esc(window.location.origin)}/api/monitors/${selected.id}/badge/status)</code>
            <button class="btn btn-sm" data-copy="![Estado](${esc(window.location.origin)}/api/monitors/${selected.id}/badge/status)">${window.icon('copy')} MD</button>
          </div>
        </div>

        <div class="card">
          <h3 class="card-title">Eventos e incidentes recientes</h3>
          ${
            events.length === 0
              ? `<div style="color:var(--text-muted);font-size:13px;">Sin cambios de estado ni caídas registradas todavía.</div>`
              : `
                <div class="table-wrap">
                  <table>
                    <thead><tr><th>Estado</th><th>Fecha / Hora</th><th>Mensaje</th><th>Latencia</th></tr></thead>
                    <tbody>
                      ${events
                        .slice(0, 20)
                        .map(
                          (ev) => `
                            <tr>
                              <td><span class="uptime-pill ${beatClass(ev.status)}">${esc(statusLabel(ev.status))}</span></td>
                              <td style="white-space:nowrap;font-family:var(--mono);font-size:12px;">${esc(formatTime(ev.time))}</td>
                              <td>${esc(ev.msg || '—')}</td>
                              <td>${ev.ping_ms !== null && ev.ping_ms !== undefined ? `${Math.round(ev.ping_ms)} ms` : '—'}</td>
                            </tr>
                          `
                        )
                        .join('')}
                    </tbody>
                  </table>
                </div>
              `
          }
        </div>
      `;
    }

    return `<div class="dashboard-layout">${sidebarHtml}<main class="content-pane">${detailHtml}</main></div>`;
  }

  function renderServersView() {
    const sys = state.systemStats;
    const meterCls = (pct) => (pct >= 85 ? 'danger' : pct >= 65 ? 'warn' : '');

    return `
      <main class="content-pane" style="width:100%;">
        <div class="page-header">
          <div>
            <h1 class="page-title">Control de Servidores</h1>
            <p class="page-subtitle">Recursos del servidor anfitrión en tiempo real e inventario de tus nodos personales.</p>
          </div>
          <button class="btn btn-primary" id="btn-add-server">${window.icon('plus')} Registrar servidor</button>
        </div>

        ${
          sys
            ? `
              <div class="card" style="margin-bottom:20px;">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px;">
                  <div style="display:flex;align-items:center;gap:10px;">
                    <div class="brand-mark" style="width:36px;height:36px;">${window.icon('cpu')}</div>
                    <div>
                      <h3 style="margin:0;font-size:16px;">Host Local · ${esc(sys.hostname)}</h3>
                      <span style="font-size:12px;color:var(--text-muted);">${esc(sys.platform)} ${esc(sys.release)} (${esc(sys.arch)}) · Node ${esc(sys.nodeVersion)} · Uptime: ${esc(formatUptime(sys.uptimeSec))}</span>
                    </div>
                  </div>
                  <span class="status-badge up"><span class="status-dot"></span>En línea</span>
                </div>

                <div class="stats-grid">
                  <div class="stat-card">
                    <div class="stat-label">Uso de CPU</div>
                    <div class="stat-value ${sys.cpu.percent >= 85 ? 'down' : sys.cpu.percent >= 65 ? 'pending' : 'up'}" style="font-size:24px;">${sys.cpu.percent.toFixed(1)}%</div>
                    <div class="meter"><div class="meter-fill ${meterCls(sys.cpu.percent)}" style="width:${sys.cpu.percent}%"></div></div>
                    <div class="stat-sub">${sys.cpu.cores} núcleos · ${esc(sys.cpu.model.slice(0, 32))}</div>
                  </div>
                  <div class="stat-card">
                    <div class="stat-label">Memoria RAM</div>
                    <div class="stat-value ${sys.memory.percent >= 85 ? 'down' : sys.memory.percent >= 65 ? 'pending' : ''}" style="font-size:24px;">${sys.memory.percent.toFixed(1)}%</div>
                    <div class="meter"><div class="meter-fill ${meterCls(sys.memory.percent)}" style="width:${sys.memory.percent}%"></div></div>
                    <div class="stat-sub">${formatBytes(sys.memory.usedBytes)} / ${formatBytes(sys.memory.totalBytes)}</div>
                  </div>
                  <div class="stat-card">
                    <div class="stat-label">Load Average</div>
                    <div class="stat-value" style="font-size:22px;">${sys.loadAvg.map((v) => v.toFixed(2)).join(' / ')}</div>
                    <div class="stat-sub">1m · 5m · 15m</div>
                  </div>
                  <div class="stat-card">
                    <div class="stat-label">Memoria de KumaPanel</div>
                    <div class="stat-value" style="font-size:22px;">${formatBytes(sys.processMemoryBytes)}</div>
                    <div class="stat-sub">Uptime proceso: ${formatUptime(sys.processUptimeSec)}</div>
                  </div>
                </div>

                <div class="grid-2" style="margin-top:8px;">
                  <div>
                    <h4 style="margin:0 0 8px;font-size:13px;color:var(--text-muted);">Histórico en tiempo real (CPU y RAM %)</h4>
                    <div id="sys-chart" class="chart-container" style="height:190px;"></div>
                  </div>
                  <div>
                    <h4 style="margin:0 0 8px;font-size:13px;color:var(--text-muted);">Almacenamiento y Red</h4>
                    <div style="display:flex;flex-direction:column;gap:10px;">
                      ${(sys.disks || [])
                        .map(
                          (d) => `
                            <div>
                              <div style="display:flex;justify-content:space-between;font-size:12.5px;">
                                <strong>${esc(d.mount)}</strong>
                                <span style="color:var(--text-muted);">${formatBytes(d.usedBytes)} / ${formatBytes(d.totalBytes)} (${d.percent}%)</span>
                              </div>
                              <div class="meter"><div class="meter-fill ${meterCls(d.percent)}" style="width:${d.percent}%"></div></div>
                            </div>
                          `
                        )
                        .join('')}
                      ${
                        (sys.network || []).length > 0
                          ? `
                            <div style="margin-top:6px;padding-top:10px;border-top:1px solid var(--border);">
                              <div style="font-size:12px;color:var(--text-dim);margin-bottom:6px;">Interfaces IPv4</div>
                              ${sys.network
                                .slice(0, 4)
                                .map((n) => `<div style="font-size:12px;font-family:var(--mono);color:var(--text-muted);">${esc(n.name)}: ${esc(n.address)}</div>`)
                                .join('')}
                            </div>
                          `
                          : ''
                      }
                    </div>
                  </div>
                </div>
              </div>
            `
            : ''
        }

        <h2 style="font-size:17px;margin:8px 0 12px;">Inventario de Servidores (${state.servers.length})</h2>
        ${
          state.servers.length === 0
            ? `<div class="card empty-state"><h3>Sin servidores registrados</h3><p>Registra tus VPS, servidores domésticos o nodos Proxmox para organizarlos y vincular sus monitores.</p></div>`
            : `
              <div class="grid-3">
                ${state.servers
                  .map((s) => {
                    const sum = s.monitorSummary || { total: 0, up: 0, down: 0 };
                    const overall = sum.down > 0 ? 'down' : sum.up > 0 ? 'up' : 'pending';
                    const sshCmd = `ssh -p ${s.ssh_port || 22} ${s.ssh_user || 'root'}@${s.hostname}`;
                    const lm = s.lastMetrics;
                    return `
                      <div class="card server-card">
                        <div class="server-head">
                          <div style="min-width:0;">
                            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                              <strong>${esc(s.name)}</strong>
                              ${s.is_local ? `<span class="type-badge">LOCAL</span>` : ''}
                              ${
                                lm
                                  ? `<span class="uptime-pill ${s.agentOnline ? 'up' : 'pending'}" style="font-size:10px;">${s.agentOnline ? 'Agente en línea' : 'Agente inactivo'}</span>`
                                  : ''
                              }
                            </div>
                            <div style="font-family:var(--mono);font-size:12px;color:var(--text-muted);margin-top:2px;">${esc(s.hostname)}</div>
                          </div>
                          <span class="uptime-pill ${overall}">${sum.up}/${sum.total} UP</span>
                        </div>
                        <div class="server-meta">
                          ${s.role ? `<span>${esc(s.role)}</span>` : ''}
                          ${s.os ? `<span>· ${esc(s.os)}</span>` : ''}
                          ${s.provider ? `<span>· ${esc(s.provider)}</span>` : ''}
                          ${s.location ? `<span>· ${esc(s.location)}</span>` : ''}
                        </div>
                        ${
                          lm
                            ? `
                              <div class="metric-mini-grid">
                                <div class="metric-mini"><span>CPU</span><strong>${lm.cpu_percent !== null && lm.cpu_percent !== undefined ? `${lm.cpu_percent}%` : '—'}</strong></div>
                                <div class="metric-mini"><span>RAM</span><strong>${lm.mem_percent !== null && lm.mem_percent !== undefined ? `${lm.mem_percent}%` : '—'}</strong></div>
                                <div class="metric-mini"><span>Disco</span><strong>${lm.disk_percent !== null && lm.disk_percent !== undefined ? `${lm.disk_percent}%` : '—'}</strong></div>
                              </div>
                            `
                            : ''
                        }
                        ${s.specs ? `<div style="font-size:12.5px;color:var(--text);">${esc(s.specs)}</div>` : ''}
                        ${s.notes ? `<div style="font-size:12px;color:var(--text-muted);">${esc(s.notes)}</div>` : ''}
                        <div class="code-copy" style="padding:5px 8px;font-size:11.5px;">
                          <code>${esc(sshCmd)}</code>
                          <button class="btn btn-sm" data-copy="${esc(sshCmd)}">${window.icon('copy')}</button>
                        </div>
                        <div class="btn-group" style="justify-content:flex-end;">
                          <button class="btn btn-sm" data-open-server-docker="${s.id}">${window.icon('box')} Contenedores</button>
                          <button class="btn btn-sm btn-info" data-agent-server="${s.id}">${window.icon('terminal')} Agente</button>
                          <button class="btn btn-sm" data-edit-server="${s.id}">${window.icon('edit')} Editar</button>
                          <button class="btn btn-sm btn-danger" data-del-server="${s.id}">${window.icon('trash')}</button>
                        </div>
                      </div>
                    `;
                  })
                  .join('')}
              </div>
            `
        }

        <div class="card" style="margin-top:24px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px;">
            <h3 class="card-title" style="margin:0;">${window.icon('box')} Contenedores Docker locales</h3>
            <button class="btn btn-sm" id="btn-refresh-docker">${window.icon('refresh')} Detectar contenedores</button>
          </div>
          ${
            !state.dockerInfo.loaded
              ? `<div style="color:var(--text-muted);font-size:13px;">Pulsa "Detectar contenedores" para descubrir contenedores Docker del host y monitorearlos en 1 clic.</div>`
              : !state.dockerInfo.available || state.dockerInfo.error
                ? `<div style="color:var(--text-muted);font-size:13px;">${esc(state.dockerInfo.error || 'Docker no disponible en este servidor.')}</div>`
                : state.dockerInfo.containers.length === 0
                  ? `<div style="color:var(--text-muted);font-size:13px;">No se encontraron contenedores en este host.</div>`
                  : `
                    <div class="table-wrap">
                      <table>
                        <thead><tr><th>Contenedor</th><th>Imagen</th><th>Estado</th><th>Puertos</th><th>Acción</th></tr></thead>
                        <tbody>
                          ${state.dockerInfo.containers
                            .map((c) => {
                              const exists = state.monitors.some((m) => m.type === 'docker' && m.docker_container === c.name);
                              const running = c.state === 'running';
                              return `
                                <tr>
                                  <td><strong>${esc(c.name)}</strong></td>
                                  <td style="font-family:var(--mono);font-size:12px;color:var(--text-muted);">${esc(c.image)}</td>
                                  <td><span class="uptime-pill ${running ? 'up' : 'down'}">${esc(c.status || c.state)}</span></td>
                                  <td style="font-family:var(--mono);font-size:11.5px;color:var(--text-dim);">${esc(c.ports || '—')}</td>
                                  <td>
                                    ${
                                      exists
                                        ? `<span class="uptime-pill up">Monitoreado</span>`
                                        : `<button class="btn btn-sm btn-primary" data-add-docker="${esc(c.name)}">${window.icon('plus')} Monitor</button>`
                                    }
                                  </td>
                                </tr>
                              `;
                            })
                            .join('')}
                        </tbody>
                      </table>
                    </div>
                  `
          }
        </div>
      </main>
    `;
  }

  function renderIncidentsView() {
    const f = state.incidentFilter;
    const list = (state.incidents || []).filter((ev) => {
      if (f === 'all') return true;
      return String(ev.status) === f;
    });
    return `
      <main class="content-pane" style="width:100%;">
        <div class="page-header">
          <div>
            <h1 class="page-title">Registro Global de Incidentes</h1>
            <p class="page-subtitle">Historial consolidado de caídas, recuperaciones y mantenimientos de todos tus servidores.</p>
          </div>
          <div class="range-pills">
            ${[
              ['all', 'Todos'],
              ['0', 'Caídos'],
              ['1', 'Recuperados'],
              ['3', 'Mantenimiento'],
              ['2', 'Pendientes'],
            ]
              .map(([val, lbl]) => `<button class="range-pill ${f === val ? 'active' : ''}" data-inc-filter="${val}">${lbl}</button>`)
              .join('')}
          </div>
        </div>
        <div class="card">
          ${
            list.length === 0
              ? `<div class="empty-state"><h3>Sin incidentes registrados</h3><p>No hay cambios de estado que coincidan con este filtro.</p></div>`
              : `
                <div class="table-wrap">
                  <table>
                    <thead><tr><th>Estado</th><th>Monitor</th><th>Tipo</th><th>Fecha / Hora</th><th>Detalle</th><th>Latencia</th></tr></thead>
                    <tbody>
                      ${list
                        .map(
                          (ev) => `
                            <tr style="cursor:pointer;" data-goto-mon="${ev.monitor_id}">
                              <td><span class="uptime-pill ${beatClass(ev.status)}">${esc(statusLabel(ev.status))}</span></td>
                              <td><strong>${esc(ev.monitor_name || `#${ev.monitor_id}`)}</strong></td>
                              <td><span class="type-badge">${esc(ev.monitor_type || '')}</span></td>
                              <td style="white-space:nowrap;font-family:var(--mono);font-size:12px;">${esc(formatTime(ev.time))}</td>
                              <td>${esc(ev.msg || '—')}</td>
                              <td>${ev.ping_ms !== null && ev.ping_ms !== undefined ? `${Math.round(ev.ping_ms)} ms` : '—'}</td>
                            </tr>
                          `
                        )
                        .join('')}
                    </tbody>
                  </table>
                </div>
              `
          }
        </div>
      </main>
    `;
  }

  function renderMaintenanceView() {
    return `
      <main class="content-pane" style="width:100%;">
        <div class="page-header">
          <div>
            <h1 class="page-title">Ventanas de Mantenimiento</h1>
            <p class="page-subtitle">Silencia alertas y muestra estado de mantenimiento en tus páginas públicas durante trabajos programados.</p>
          </div>
          <button class="btn btn-primary" id="btn-add-maint">${window.icon('plus')} Nueva ventana</button>
        </div>
        ${
          state.maintenances.length === 0
            ? `<div class="card empty-state"><h3>Sin ventanas de mantenimiento</h3><p>Crea una ventana manual o programada para evitar falsas alertas al actualizar tus servidores.</p></div>`
            : `
              <div class="grid-2">
                ${state.maintenances
                  .map((m) => {
                    const names = m.monitorIds
                      .map((id) => state.monitors.find((mon) => mon.id === id)?.name)
                      .filter(Boolean);
                    return `
                      <div class="card" style="display:flex;flex-direction:column;gap:10px;">
                        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;">
                          <div>
                            <h3 style="margin:0;font-size:15.5px;">${esc(m.title)}</h3>
                            <div style="font-size:12px;color:var(--text-muted);margin-top:3px;">
                              ${m.strategy === 'manual' ? 'Estrategia manual' : `${formatTime(m.start_time)} → ${formatTime(m.end_time)}`}
                            </div>
                          </div>
                          <span class="status-badge ${m.isCurrentlyActive ? 'maint' : 'paused'}" style="font-size:11.5px;padding:4px 10px;">
                            <span class="status-dot"></span>${m.isCurrentlyActive ? 'Activa ahora' : 'Inactiva'}
                          </span>
                        </div>
                        ${m.description ? `<p style="margin:0;font-size:13px;color:var(--text-muted);">${esc(m.description)}</p>` : ''}
                        <div class="tag-row">
                          ${names.length > 0 ? names.map((nm) => `<span class="type-badge" style="font-size:11px;text-transform:none;">${esc(nm)}</span>`).join('') : `<span class="form-hint">Sin monitores asociados</span>`}
                        </div>
                        <div class="btn-group" style="justify-content:flex-end;margin-top:4px;">
                          ${
                            m.strategy === 'manual'
                              ? `<button class="btn btn-sm ${m.manual_enabled ? '' : 'btn-info'}" data-toggle-maint="${m.id}">${m.manual_enabled ? 'Finalizar' : 'Activar ahora'}</button>`
                              : ''
                          }
                          <button class="btn btn-sm" data-edit-maint="${m.id}">${window.icon('edit')} Editar</button>
                          <button class="btn btn-sm btn-danger" data-del-maint="${m.id}">${window.icon('trash')}</button>
                        </div>
                      </div>
                    `;
                  })
                  .join('')}
              </div>
            `
        }
      </main>
    `;
  }

  function renderStatusPagesView() {
    return `
      <main class="content-pane" style="width:100%;">
        <div class="page-header">
          <div>
            <h1 class="page-title">Páginas de Estado Públicas</h1>
            <p class="page-subtitle">Comparte el estado de salud de tus servicios en tiempo real con un enlace limpio.</p>
          </div>
          <button class="btn btn-primary" id="btn-add-sp">${window.icon('plus')} Nueva página</button>
        </div>
        <div class="grid-2">
          ${state.statusPages
            .map(
              (p) => `
                <div class="card" style="display:flex;flex-direction:column;gap:12px;">
                  <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;">
                    <div>
                      <h3 style="margin:0;font-size:16px;">${esc(p.title)}</h3>
                      <div style="font-family:var(--mono);font-size:12px;color:var(--accent);margin-top:2px;">/status/${esc(p.slug)}</div>
                    </div>
                    <span class="status-badge ${p.published ? 'up' : 'paused'}" style="font-size:11.5px;padding:3px 10px;">
                      <span class="status-dot"></span>${p.published ? 'Publicada' : 'Borrador'}
                    </span>
                  </div>
                  ${p.description ? `<p style="margin:0;font-size:13px;color:var(--text-muted);">${esc(p.description)}</p>` : ''}
                  ${
                    (p.domains || []).length > 0
                      ? `<div style="display:flex;gap:6px;flex-wrap:wrap;">${p.domains.map((d) => `<span class="type-badge">${esc(d)}</span>`).join('')}</div>`
                      : ''
                  }
                  <div style="font-size:12.5px;color:var(--text-muted);">
                    ${p.monitors.length} monitor(es) incluidos
                    ${p.incident_active ? ` · <strong style="color:var(--pending);">Aviso activo: ${esc(p.incident_title)}</strong>` : ''}
                  </div>
                  <div class="btn-group" style="justify-content:flex-end;">
                    <a class="btn btn-sm btn-primary" href="/status/${esc(p.slug)}" target="_blank">${window.icon('external')} Abrir página</a>
                    <button class="btn btn-sm" data-edit-sp="${p.id}">${window.icon('edit')} Editar</button>
                    <button class="btn btn-sm btn-danger" data-del-sp="${p.id}">${window.icon('trash')}</button>
                  </div>
                </div>
              `
            )
            .join('')}
        </div>
      </main>
    `;
  }

  function renderNotificationsView() {
    return `
      <main class="content-pane" style="width:100%;">
        <div class="page-header">
          <div>
            <h1 class="page-title">Notificaciones y Alertas</h1>
            <p class="page-subtitle">Recibe avisos cuando un servicio caiga o se recupere: Discord, Telegram, Slack, Gotify, Pushover, Email SMTP o Webhook.</p>
          </div>
          <button class="btn btn-primary" id="btn-add-notif">${window.icon('plus')} Agregar canal</button>
        </div>

        <div class="grid-3" style="margin-bottom:22px;">
          ${state.notifications
            .map(
              (n) => `
                <div class="card" style="display:flex;flex-direction:column;gap:10px;">
                  <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
                    <div>
                      <strong>${esc(n.name)}</strong>
                      <div style="margin-top:4px;display:flex;gap:6px;flex-wrap:wrap;">
                        <span class="type-badge">${esc(n.type)}</span>
                        ${n.is_default ? `<span class="uptime-pill up">Por defecto</span>` : ''}
                        ${!n.active ? `<span class="uptime-pill paused">Desactivado</span>` : ''}
                      </div>
                    </div>
                  </div>
                  <div class="btn-group" style="justify-content:flex-end;margin-top:auto;">
                    <button class="btn btn-sm btn-info" data-test-notif="${n.id}">Probar</button>
                    <button class="btn btn-sm" data-edit-notif="${n.id}">${window.icon('edit')}</button>
                    ${n.type !== 'local' ? `<button class="btn btn-sm btn-danger" data-del-notif="${n.id}">${window.icon('trash')}</button>` : ''}
                  </div>
                </div>
              `
            )
            .join('')}
        </div>

        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
            <h3 class="card-title" style="margin:0;">Historial de alertas enviadas</h3>
            ${state.notificationLogs.length > 0 ? `<button class="btn btn-sm btn-danger" id="btn-clear-logs">Limpiar historial</button>` : ''}
          </div>
          ${
            state.notificationLogs.length === 0
              ? `<div style="color:var(--text-muted);font-size:13px;">Aún no se han enviado alertas.</div>`
              : `
                <div class="table-wrap">
                  <table>
                    <thead><tr><th>Fecha</th><th>Canal</th><th>Monitor</th><th>Evento</th><th>Mensaje</th><th>Estado</th></tr></thead>
                    <tbody>
                      ${state.notificationLogs
                        .slice(0, 60)
                        .map(
                          (l) => `
                            <tr>
                              <td style="white-space:nowrap;font-family:var(--mono);font-size:12px;">${esc(formatTime(l.created_at))}</td>
                              <td>${esc(l.notification_name || '—')}</td>
                              <td>${esc(l.monitor_name || 'Sistema')}</td>
                              <td><span class="type-badge">${esc(l.status)}</span></td>
                              <td>${esc(l.message)}</td>
                              <td><span class="uptime-pill ${l.ok ? 'up' : 'down'}">${l.ok ? 'OK' : 'Error'}</span></td>
                            </tr>
                          `
                        )
                        .join('')}
                    </tbody>
                  </table>
                </div>
              `
          }
        </div>
      </main>
    `;
  }

  function backupStatusPill(status) {
    const cls = status === 'completed' ? 'up' : status === 'running' ? 'pending' : status === 'failed' ? 'down' : 'paused';
    const label =
      { completed: 'Completado', running: 'En curso', failed: 'Fallido', pending: 'Pendiente' }[status] || status || '—';
    return `<span class="uptime-pill ${cls}">${esc(label)}</span>`;
  }

  function backupDuration(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n) || n <= 0) return '—';
    if (n < 1000) return `${n} ms`;
    const s = n / 1000;
    if (s < 60) return `${s.toFixed(1)} s`;
    const m = Math.floor(s / 60);
    return `${m}m ${Math.round(s % 60)}s`;
  }

  function renderBackupsView() {
    const f = state.backupFilters;
    const list = (state.backups || []).filter((b) => {
      if (f.serverId && Number(b.server_id) !== Number(f.serverId)) return false;
      if (f.type !== 'all' && b.type !== f.type) return false;
      if (f.search) {
        const hay = `${b.database_name || ''} ${b.server_name || ''} ${b.message || ''}`.toLowerCase();
        if (!hay.includes(f.search.trim().toLowerCase())) return false;
      }
      return true;
    });

    return `
      <main class="content-pane" style="width:100%;">
        <div class="page-header">
          <div>
            <h1 class="page-title">Backups de Bases de Datos</h1>
            <p class="page-subtitle">Ejecuta copias manuales o programa respaldos automáticos de PostgreSQL y MySQL en tus servidores Linux vía SSH.</p>
          </div>
          <div class="btn-group">
            <button class="btn" id="btn-refresh-backups">${window.icon('refresh')} Actualizar</button>
            <button class="btn" id="btn-new-backup-schedule">${window.icon('clock')} Programar backup</button>
            <button class="btn btn-primary" id="btn-new-backup">${window.icon('plus')} Nuevo backup manual</button>
          </div>
        </div>

        <div class="card" style="margin-bottom:16px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
            <h3 style="margin:0;font-size:15px;">Tareas programadas</h3>
            <span style="font-size:12px;color:var(--text-muted);">${(state.backupSchedules || []).filter((s) => s.enabled).length} activa(s) de ${(state.backupSchedules || []).length}</span>
          </div>
          ${
            (state.backupSchedules || []).length === 0
              ? `<div style="font-size:13px;color:var(--text-muted);padding:10px 0;">Aún no tienes backups programados. Crea uno para automatizar PostgreSQL o MySQL con retención automática.</div>`
              : `
                <div class="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Nombre</th>
                        <th>Servidor</th>
                        <th>Motor</th>
                        <th>Bases de datos</th>
                        <th>Frecuencia</th>
                        <th>Retención</th>
                        <th>Próxima ejecución</th>
                        <th>Último estado</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      ${(state.backupSchedules || [])
                        .map((s) => {
                          const dbs = Array.isArray(s.databases) ? s.databases : [];
                          return `
                            <tr style="${s.enabled ? '' : 'opacity:0.6;'}">
                              <td><strong>${esc(s.name)}</strong></td>
                              <td>${esc(s.server_name || `#${s.server_id}`)}</td>
                              <td><span class="type-badge">${s.engine === 'mysql' ? (s.compress !== false ? 'MySQL · gz' : 'MySQL') : 'Postgres'}</span></td>
                              <td title="${esc(dbs.join(', '))}" style="font-family:var(--mono);font-size:12px;">${dbs.length} BD (${esc(dbs.slice(0, 2).join(', '))}${dbs.length > 2 ? '…' : ''})</td>
                              <td style="font-size:12.5px;">${esc(formatScheduleFrequency(s))}</td>
                              <td style="font-size:12.5px;">${s.retention_days > 0 ? `${s.retention_days}d` : 'Sin límite'}</td>
                              <td style="white-space:nowrap;font-family:var(--mono);font-size:12px;">${s.enabled && s.next_run_at ? esc(formatTime(s.next_run_at)) : 'Pausada'}</td>
                              <td>${s.last_status ? backupStatusPill(s.last_status === 'partial' ? 'pending' : s.last_status) : '<span style="color:var(--text-muted);font-size:12px;">—</span>'}</td>
                              <td style="white-space:nowrap;">
                                <button class="btn btn-sm" data-run-schedule="${s.id}" title="Ejecutar ahora">${window.icon('play')}</button>
                                <button class="btn btn-sm" data-toggle-schedule="${s.id}" title="${s.enabled ? 'Pausar' : 'Activar'}">${window.icon(s.enabled ? 'pause' : 'clock')}</button>
                                <button class="btn btn-sm" data-edit-schedule="${s.id}" title="Editar">${window.icon('edit')}</button>
                                <button class="btn btn-sm btn-danger" data-del-schedule="${s.id}" title="Eliminar">${window.icon('trash')}</button>
                              </td>
                            </tr>
                          `;
                        })
                        .join('')}
                    </tbody>
                  </table>
                </div>
              `
          }
        </div>

        <div class="card">
          <h3 style="margin:0 0 12px;font-size:15px;">Bitácora de ejecución</h3>
          <div class="filter-row" style="margin-bottom:14px;gap:10px;">
            <select id="backup-filter-server">
              <option value="">Servidor: Todos</option>
              ${state.servers
                .map(
                  (s) =>
                    `<option value="${s.id}" ${String(f.serverId) === String(s.id) ? 'selected' : ''}>${esc(s.name)}</option>`
                )
                .join('')}
            </select>
            <select id="backup-filter-type">
              <option value="all" ${f.type === 'all' ? 'selected' : ''}>Tipo: Todos</option>
              <option value="manual" ${f.type === 'manual' ? 'selected' : ''}>Manual</option>
              <option value="automatico" ${f.type === 'automatico' ? 'selected' : ''}>Automático</option>
            </select>
            <div class="search-box" style="flex:1;min-width:200px;">
              ${window.icon('search')}
              <input id="backup-filter-search" placeholder="Buscar base de datos, servidor o mensaje..." value="${esc(f.search)}" />
            </div>
          </div>

          ${
            !state.backupsLoaded
              ? `<div class="empty-state" style="padding:28px;"><span>Cargando bitácora...</span></div>`
              : list.length === 0
                ? `
                  <div class="empty-state">
                    <h3>Sin registros de backup</h3>
                    <p>Cuando ejecutes un backup manual o se programe uno automático, aparecerá aquí el historial completo.</p>
                    <div class="btn-group">
                      <button class="btn btn-primary" id="btn-empty-new-backup">${window.icon('plus')} Crear primer backup</button>
                    </div>
                  </div>
                `
                : `
                  <div class="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Fecha / Hora</th>
                          <th>Servidor</th>
                          <th>Base de datos</th>
                          <th>Motor</th>
                          <th>Tipo</th>
                          <th>Estado</th>
                          <th>Duración</th>
                          <th>Tamaño</th>
                          <th>Mensaje</th>
                          <th></th>
                        </tr>
                      </thead>
                      <tbody>
                        ${list
                          .map(
                            (b) => `
                              <tr>
                                <td style="white-space:nowrap;font-family:var(--mono);font-size:12px;">${esc(formatTime(b.created_at))}</td>
                                <td>${esc(b.server_name || (b.server_id ? `#${b.server_id}` : '—'))}</td>
                                <td><strong style="font-family:var(--mono);font-size:12.5px;">${esc(b.database_name || '—')}</strong></td>
                                <td><span class="type-badge">${b.engine === 'mysql' ? 'MySQL' : b.engine === 'postgres' ? 'Postgres' : '—'}</span></td>
                                <td><span class="type-badge">${b.type === 'manual' ? 'Manual' : 'Auto'}</span></td>
                                <td>${backupStatusPill(b.status)}</td>
                                <td style="font-family:var(--mono);font-size:12px;">${esc(backupDuration(b.duration_ms))}</td>
                                <td style="font-family:var(--mono);font-size:12px;">${b.file_size_bytes ? esc(formatBytes(b.file_size_bytes)) : '—'}</td>
                                <td style="max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;${b.status === 'failed' ? 'color:var(--down,#f87171);cursor:pointer;' : ''}" title="${esc(b.message || '')}" ${b.status === 'failed' ? `data-show-backup-err="${b.id}"` : ''}>${esc(b.message || '—')}</td>
                                <td style="white-space:nowrap;">
                                  ${
                                    b.file_path && b.status === 'completed'
                                      ? `<button class="btn btn-sm" data-copy="${esc(b.file_path)}" title="Copiar ruta del archivo">${window.icon('copy')}</button>`
                                      : ''
                                  }
                                  <button class="btn btn-sm btn-danger" data-del-backup="${b.id}" title="Eliminar registro">${window.icon('trash')}</button>
                                </td>
                              </tr>
                            `
                          )
                          .join('')}
                      </tbody>
                    </table>
                  </div>
                  <div style="margin-top:10px;font-size:12px;color:var(--text-muted);">
                    Mostrando ${list.length} de ${state.backups.length} registro(s).
                  </div>
                `
          }
        </div>
      </main>
    `;
  }

  function renderSettingsView() {
    return `
      <main class="content-pane" style="width:100%;">
        <div class="page-header">
          <div>
            <h1 class="page-title">Configuración del Sistema</h1>
            <p class="page-subtitle">Personaliza KumaPanel, gestiona etiquetas, seguridad y copias de seguridad.</p>
          </div>
        </div>

        <div class="grid-2">
          <div class="card">
            <h3 class="card-title">${window.icon('settings')} General</h3>
            <form id="settings-form" style="display:flex;flex-direction:column;gap:12px;">
              <div class="form-group">
                <label>Nombre del panel</label>
                <input class="form-control" name="app_name" value="${esc(state.settings.app_name || 'KumaPanel')}" />
              </div>
              <div class="form-group">
                <label>Retención de historial (días)</label>
                <input class="form-control" type="number" name="keep_data_days" min="1" max="3650" value="${esc(state.settings.keep_data_days || '30')}" />
              </div>
              <label class="checkbox-label">
                <input type="checkbox" name="auth_enabled" ${state.settings.auth_enabled !== '0' ? 'checked' : ''} />
                Exigir inicio de sesión para entrar al panel
              </label>
              <div class="btn-group">
                <button type="submit" class="btn btn-primary">Guardar ajustes</button>
                <button type="button" class="btn" id="btn-prune-now">Purgar historial antiguo</button>
                <button type="button" class="btn" id="btn-seed-now">Cargar datos de ejemplo</button>
              </div>
            </form>
          </div>

          <div class="card">
            <h3 class="card-title">${window.icon('shield')} Seguridad y Contraseña</h3>
            <form id="password-form" style="display:flex;flex-direction:column;gap:12px;">
              <div class="form-group">
                <label>Contraseña actual</label>
                <input class="form-control" type="password" name="currentPassword" required />
              </div>
              <div class="form-group">
                <label>Nueva contraseña (mín. 6 caracteres)</label>
                <input class="form-control" type="password" name="newPassword" required />
              </div>
              <button type="submit" class="btn btn-primary" style="align-self:flex-start;">Actualizar contraseña</button>
            </form>
          </div>

          <div class="card" id="twofa-card">
            <h3 class="card-title">${window.icon('shield')} Verificación en dos pasos (2FA)</h3>
            <p style="margin:0 0 12px;font-size:13px;color:var(--text-muted);">
              Protege el acceso con un código temporal de Google Authenticator, Authy, Aegis o cualquier app compatible con TOTP.
            </p>
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px;">
              <span class="uptime-pill ${state.twoFactor.enabled ? 'up' : 'paused'}">
                ${state.twoFactor.enabled ? 'Activada' : state.twoFactor.pending ? 'Configuración pendiente' : 'Desactivada'}
              </span>
              ${
                state.twoFactor.enabled
                  ? `<span style="font-size:12px;color:var(--text-muted);">${state.twoFactor.recoveryCodesLeft} códigos de recuperación disponibles</span>`
                  : ''
              }
            </div>
            <div class="btn-group">
              ${
                !state.auth.authEnabled
                  ? `<span class="form-hint">Activa el inicio de sesión en "General" para poder usar la verificación en dos pasos.</span>`
                  : state.twoFactor.enabled
                    ? `<button type="button" class="btn btn-primary" id="btn-2fa-recovery">Códigos de recuperación</button>
                       <button type="button" class="btn btn-danger" id="btn-2fa-disable">Desactivar 2FA</button>`
                    : `<button type="button" class="btn btn-primary" id="btn-2fa-setup">${state.twoFactor.pending ? 'Continuar configuración' : 'Activar 2FA'}</button>
                       ${state.twoFactor.pending ? `<button type="button" class="btn" id="btn-2fa-cancel">Cancelar</button>` : ''}`
              }
            </div>
          </div>

          <div class="card">
            <h3 class="card-title">${window.icon('tag')} Etiquetas (Tags)</h3>
            <form id="tag-form" style="display:flex;gap:8px;margin-bottom:14px;">
              <input class="form-control" name="name" required placeholder="Nueva etiqueta (ej. Producción)" style="flex:1;" />
              <input class="form-control" name="color" type="color" value="#5cdd8b" style="width:48px;padding:3px;cursor:pointer;" />
              <button type="submit" class="btn btn-primary">Crear</button>
            </form>
            <div style="display:flex;flex-wrap:wrap;gap:8px;">
              ${
                state.tags.length === 0
                  ? `<span class="form-hint">Sin etiquetas creadas todavía.</span>`
                  : state.tags
                      .map(
                        (t) => `
                          <span class="tag-chip" style="background:${esc(t.color)};padding:5px 10px;font-size:12px;">
                            ${esc(t.name)}
                            <button style="background:none;border:0;color:#fff;cursor:pointer;padding:0 0 0 4px;font-weight:700;" data-del-tag="${t.id}" title="Eliminar">×</button>
                          </span>
                        `
                      )
                      .join('')
              }
            </div>
          </div>

          <div class="card">
            <h3 class="card-title">${window.icon('download')} Respaldo e Importación</h3>
            <p style="margin:0 0 12px;font-size:13px;color:var(--text-muted);">
              Exporta toda tu configuración (monitores, servidores, etiquetas, alertas y páginas de estado) en JSON o importa un respaldo previo.
            </p>
            <div class="btn-group">
              <a class="btn btn-primary" href="/api/backup/export" download>${window.icon('download')} Exportar JSON</a>
              <label class="btn" style="cursor:pointer;">
                ${window.icon('upload')} Importar JSON
                <input type="file" id="import-file" accept=".json,application/json" style="display:none;" />
              </label>
            </div>
          </div>
        </div>
      </main>
    `;
  }

  // --- RENDER PRINCIPAL ---
  function render() {
    applyTheme(state.theme);

    if (state.auth.loading) {
      appEl.innerHTML = `<div class="auth-screen"><div class="empty-state"><div class="brand-mark">${window.icon('pulse')}</div><span>Cargando KumaPanel...</span></div></div>`;
      window.I18n.translateDOM(appEl);
      return;
    }

    if (state.auth.authEnabled && (state.auth.needsSetup || !state.auth.authenticated)) {
      renderAuthScreen();
      return;
    }

    let bodyHtml = '';
    switch (state.view) {
      case 'servers':
        bodyHtml = renderServersView();
        break;
      case 'incidents':
        bodyHtml = renderIncidentsView();
        break;
      case 'maintenance':
        bodyHtml = renderMaintenanceView();
        break;
      case 'status_pages':
        bodyHtml = renderStatusPagesView();
        break;
      case 'notifications':
        bodyHtml = renderNotificationsView();
        break;
      case 'backups':
        bodyHtml = renderBackupsView();
        break;
      case 'settings':
        bodyHtml = renderSettingsView();
        break;
      default:
        bodyHtml = renderDashboardView();
    }

    appEl.innerHTML = `<div class="app-shell">${renderTopbar()}<div class="main-area">${bodyHtml}</div></div>`;
    window.I18n.translateDOM(appEl);
    bindEvents();
    bindTooltips();

    // Renderizar gráficas SVG después de montar DOM
    if (state.view === 'dashboard' && state.selectedMonitorId) {
      const chartEl = document.getElementById('latency-chart');
      if (chartEl) {
        const pts = (state.monitorHistory.heartbeats || [])
          .filter((b) => b.ping_ms !== null && b.ping_ms !== undefined)
          .map((b) => ({ time: b.time, value: b.ping_ms }));
        window.Charts.renderLineChart(chartEl, [{ label: 'Latencia', color: 'var(--up)', points: pts }], { unit: 'ms' });
      }
    }
    if (state.view === 'servers' && state.systemStats) {
      const sysEl = document.getElementById('sys-chart');
      if (sysEl) {
        const hist = state.systemStats.history || [];
        window.Charts.renderLineChart(
          sysEl,
          [
            { label: 'CPU', color: '#5cdd8b', points: hist.map((p) => ({ time: p.time, value: p.cpuPercent })) },
            { label: 'RAM', color: '#2ea8e6', points: hist.map((p) => ({ time: p.time, value: p.memPercent })) },
          ],
          { unit: '%', fixedMax: 100, height: 190 }
        );
      }
    }
  }

  function bindEvents() {
    // Navegación
    document.querySelectorAll('[data-nav]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.view = btn.getAttribute('data-nav');
        render();
        if (state.view === 'backups' && !state.backupsLoaded) loadBackups(true);
      });
    });

    const soundBtn = document.getElementById('toggle-sound');
    if (soundBtn) {
      soundBtn.addEventListener('click', () => {
        state.soundEnabled = !state.soundEnabled;
        localStorage.setItem('kuma_sound', state.soundEnabled ? '1' : '0');
        toast(state.soundEnabled ? 'Alertas sonoras activadas' : 'Alertas sonoras silenciadas');
        if (state.soundEnabled) playAlertSound(false);
        render();
      });
    }

    const langBtn = document.getElementById('toggle-lang');
    if (langBtn) {
      langBtn.addEventListener('click', () => {
        const next = window.I18n.toggle();
        toast(next === 'en' ? 'Language: English' : 'Idioma: Español');
        render();
      });
    }

    const themeBtn = document.getElementById('toggle-theme');
    if (themeBtn) {
      themeBtn.addEventListener('click', () => {
        applyTheme(state.theme === 'dark' ? 'light' : 'dark');
        render();
      });
    }

    const logoutBtn = document.getElementById('btn-logout');
    if (logoutBtn) {
      logoutBtn.addEventListener('click', async () => {
        await window.Api.post('/api/auth/logout');
        if (state.sse) state.sse.close();
        state.auth.authenticated = false;
        state.auth.user = null;
        render();
      });
    }

    // Copiar genérico
    document.querySelectorAll('[data-copy]').forEach((btn) => {
      btn.addEventListener('click', () => copyText(btn.getAttribute('data-copy')));
    });

    // Dashboard
    const addMonBtn = document.getElementById('btn-add-monitor');
    if (addMonBtn) addMonBtn.addEventListener('click', () => openMonitorModal());
    const emptyAdd = document.getElementById('btn-empty-add');
    if (emptyAdd) emptyAdd.addEventListener('click', () => openMonitorModal());
    const emptySeed = document.getElementById('btn-empty-seed');
    if (emptySeed) {
      emptySeed.addEventListener('click', async () => {
        try {
          const r = await window.Api.post('/api/settings/seed');
          toast(r.created ? `Se cargaron ${r.count} monitores de ejemplo` : r.message);
          await loadBootstrap(true);
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    }

    const searchInput = document.getElementById('filter-search');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        state.filters.search = e.target.value;
        const pos = e.target.selectionStart;
        render();
        const fresh = document.getElementById('filter-search');
        if (fresh) {
          fresh.focus();
          fresh.setSelectionRange(pos, pos);
        }
      });
    }
    const statusSel = document.getElementById('filter-status');
    if (statusSel) {
      statusSel.addEventListener('change', (e) => {
        state.filters.status = e.target.value;
        render();
      });
    }
    const tagSel = document.getElementById('filter-tag');
    if (tagSel) {
      tagSel.addEventListener('change', (e) => {
        state.filters.tagId = e.target.value;
        render();
      });
    }
    const srvSel = document.getElementById('filter-server');
    if (srvSel) {
      srvSel.addEventListener('change', (e) => {
        state.filters.serverId = e.target.value;
        render();
      });
    }

    const bulkCheck = document.getElementById('btn-bulk-check');
    if (bulkCheck) {
      bulkCheck.addEventListener('click', async () => {
        bulkCheck.disabled = true;
        try {
          const r = await window.Api.post('/api/monitors/bulk', { action: 'check_all' });
          toast(`Comprobación ejecutada en ${r.count} monitores`);
          await loadBootstrap(false);
        } catch (err) {
          toast(err.message, 'error');
        } finally {
          bulkCheck.disabled = false;
        }
      });
    }
    const bulkPause = document.getElementById('btn-bulk-pause');
    if (bulkPause) {
      bulkPause.addEventListener('click', async () => {
        if (!window.confirm('¿Pausar todos los monitores?')) return;
        await window.Api.post('/api/monitors/bulk', { action: 'pause_all' });
        toast('Todos los monitores pausados');
        await loadBootstrap(false);
      });
    }
    const bulkResume = document.getElementById('btn-bulk-resume');
    if (bulkResume) {
      bulkResume.addEventListener('click', async () => {
        await window.Api.post('/api/monitors/bulk', { action: 'resume_all' });
        toast('Todos los monitores reanudados');
        await loadBootstrap(false);
      });
    }

    document.querySelectorAll('[data-select-mon]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        state.selectedMonitorId = Number(btn.getAttribute('data-select-mon'));
        await loadMonitorHistory(state.selectedMonitorId, state.selectedRange, true);
      });
    });

    document.querySelectorAll('[data-range]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        state.selectedRange = btn.getAttribute('data-range');
        if (state.selectedMonitorId) {
          await loadMonitorHistory(state.selectedMonitorId, state.selectedRange, true);
        }
      });
    });

    const selected = state.monitors.find((m) => m.id === state.selectedMonitorId);
    if (selected) {
      const checkBtn = document.getElementById('btn-check-now');
      if (checkBtn) {
        checkBtn.addEventListener('click', async () => {
          checkBtn.disabled = true;
          try {
            await window.Api.post(`/api/monitors/${selected.id}/check`);
            toast('Comprobación ejecutada');
            await loadBootstrap(false);
          } catch (err) {
            toast(err.message, 'error');
          } finally {
            checkBtn.disabled = false;
          }
        });
      }
      const pauseBtn = document.getElementById('btn-pause-mon');
      if (pauseBtn) {
        pauseBtn.addEventListener('click', async () => {
          await window.Api.post(`/api/monitors/${selected.id}/pause`);
          toast('Monitor pausado');
          await loadBootstrap(false);
        });
      }
      const resumeBtn = document.getElementById('btn-resume-mon');
      if (resumeBtn) {
        resumeBtn.addEventListener('click', async () => {
          await window.Api.post(`/api/monitors/${selected.id}/resume`);
          toast('Monitor reanudado');
          await loadBootstrap(false);
        });
      }
      const editBtn = document.getElementById('btn-edit-mon');
      if (editBtn) editBtn.addEventListener('click', () => openMonitorModal(selected));
      const cloneBtn = document.getElementById('btn-clone-mon');
      if (cloneBtn) {
        cloneBtn.addEventListener('click', async () => {
          const res = await window.Api.post(`/api/monitors/${selected.id}/clone`);
          state.selectedMonitorId = res.monitor.id;
          toast('Monitor clonado (en pausa)');
          await loadBootstrap(false);
        });
      }
      const delBtn = document.getElementById('btn-delete-mon');
      if (delBtn) {
        delBtn.addEventListener('click', async () => {
          if (!window.confirm(`¿Eliminar el monitor "${selected.name}" y todo su historial?`)) return;
          await window.Api.del(`/api/monitors/${selected.id}`);
          state.selectedMonitorId = null;
          toast('Monitor eliminado');
          await loadBootstrap(true);
        });
      }
      const copyPush = document.getElementById('btn-copy-push');
      if (copyPush) {
        copyPush.addEventListener('click', () => {
          copyText(`curl -fsS "${window.location.origin}/api/push/${selected.push_token}?status=up&msg=OK"`, 'Comando curl copiado');
        });
      }

      // Control de servicio (docker / systemd)
      const svcTarget =
        selected.type === 'docker'
          ? String(selected.docker_container || selected.hostname || '').trim()
          : String(selected.service_name || '').trim();
      const svcServerObj = state.servers.find((s) => s.id === selected.server_id);
      const svcHost = svcServerObj ? `${svcServerObj.ssh_user || 'root'}@${svcServerObj.hostname}` : 'el host del panel';
      const runServiceAction = async (btn, action, confirmMsg) => {
        if (confirmMsg && !window.confirm(confirmMsg)) return;
        btn.disabled = true;
        try {
          const r = await window.Api.post(`/api/monitors/${selected.id}/service`, { action });
          const label = action === 'start' ? 'iniciado' : action === 'stop' ? 'detenido' : 'reiniciado';
          toast(`Servicio ${label} en ${r.host}: ${r.target}`);
          await loadBootstrap(false);
        } catch (err) {
          toast(err.message, 'error');
        } finally {
          btn.disabled = false;
        }
      };
      const svcStart = document.getElementById('btn-svc-start');
      if (svcStart) svcStart.addEventListener('click', () => runServiceAction(svcStart, 'start'));
      const svcStop = document.getElementById('btn-svc-stop');
      if (svcStop) {
        svcStop.addEventListener('click', () =>
          runServiceAction(svcStop, 'stop', `¿Parar el servicio "${svcTarget}" en ${svcHost}? El monitor puede marcarlo como Caído.`)
        );
      }
      const svcRestart = document.getElementById('btn-svc-restart');
      if (svcRestart) {
        svcRestart.addEventListener('click', () =>
          runServiceAction(svcRestart, 'restart', `¿Reiniciar el servicio "${svcTarget}" en ${svcHost}? Habrá una interrupción breve.`)
        );
      }
      const svcLogs = document.getElementById('btn-svc-logs');
      if (svcLogs) svcLogs.addEventListener('click', () => openServiceLogsModal(selected));
    }

    // Servidores
    const addSrv = document.getElementById('btn-add-server');
    if (addSrv) addSrv.addEventListener('click', () => openServerModal());
    document.querySelectorAll('[data-agent-server]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const s = state.servers.find((item) => item.id === Number(btn.getAttribute('data-agent-server')));
        if (s) openServerAgentModal(s);
      });
    });
    const refreshDockerBtn = document.getElementById('btn-refresh-docker');
    if (refreshDockerBtn) {
      refreshDockerBtn.addEventListener('click', async () => {
        refreshDockerBtn.disabled = true;
        await loadDockerContainers(false);
        refreshDockerBtn.disabled = false;
      });
    }
    document.querySelectorAll('[data-add-docker]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const cname = btn.getAttribute('data-add-docker');
        try {
          await window.Api.post('/api/monitors', {
            name: `Docker: ${cname}`,
            type: 'docker',
            docker_container: cname,
            interval_sec: 30,
          });
          toast(`Monitor creado para "${cname}"`);
          await loadBootstrap(false);
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });

    // Incidentes
    document.querySelectorAll('[data-inc-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.incidentFilter = btn.getAttribute('data-inc-filter');
        render();
      });
    });
    document.querySelectorAll('[data-goto-mon]').forEach((row) => {
      row.addEventListener('click', async () => {
        state.selectedMonitorId = Number(row.getAttribute('data-goto-mon'));
        state.view = 'dashboard';
        await loadMonitorHistory(state.selectedMonitorId, state.selectedRange, true);
      });
    });

    document.querySelectorAll('[data-open-server-docker]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const s = state.servers.find((item) => item.id === Number(btn.getAttribute('data-open-server-docker')));
        if (s) openServerDockerModal(s);
      });
    });
    document.querySelectorAll('[data-edit-server]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const s = state.servers.find((item) => item.id === Number(btn.getAttribute('data-edit-server')));
        if (s) openServerModal(s);
      });
    });
    document.querySelectorAll('[data-del-server]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!window.confirm('¿Eliminar este servidor del inventario?')) return;
        await window.Api.del(`/api/servers/${btn.getAttribute('data-del-server')}`);
        toast('Servidor eliminado');
        await loadBootstrap(false);
      });
    });

    // Mantenimiento
    const addMaint = document.getElementById('btn-add-maint');
    if (addMaint) addMaint.addEventListener('click', () => openMaintenanceModal());
    document.querySelectorAll('[data-toggle-maint]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await window.Api.post(`/api/maintenances/${btn.getAttribute('data-toggle-maint')}/toggle`);
        toast('Estado de mantenimiento actualizado');
        await loadBootstrap(false);
      });
    });
    document.querySelectorAll('[data-edit-maint]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const m = state.maintenances.find((item) => item.id === Number(btn.getAttribute('data-edit-maint')));
        if (m) openMaintenanceModal(m);
      });
    });
    document.querySelectorAll('[data-del-maint]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!window.confirm('¿Eliminar esta ventana de mantenimiento?')) return;
        await window.Api.del(`/api/maintenances/${btn.getAttribute('data-del-maint')}`);
        toast('Ventana eliminada');
        await loadBootstrap(false);
      });
    });

    // Status Pages
    const addSp = document.getElementById('btn-add-sp');
    if (addSp) addSp.addEventListener('click', () => openStatusPageModal());
    document.querySelectorAll('[data-edit-sp]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const p = state.statusPages.find((item) => item.id === Number(btn.getAttribute('data-edit-sp')));
        if (p) openStatusPageModal(p);
      });
    });
    document.querySelectorAll('[data-del-sp]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!window.confirm('¿Eliminar esta página de estado?')) return;
        await window.Api.del(`/api/status-pages/${btn.getAttribute('data-del-sp')}`);
        toast('Página eliminada');
        await loadBootstrap(false);
      });
    });

    // Notificaciones
    const addNotif = document.getElementById('btn-add-notif');
    if (addNotif) addNotif.addEventListener('click', () => openNotificationModal());
    document.querySelectorAll('[data-edit-notif]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const n = state.notifications.find((item) => item.id === Number(btn.getAttribute('data-edit-notif')));
        if (n) openNotificationModal(n);
      });
    });
    document.querySelectorAll('[data-del-notif]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!window.confirm('¿Eliminar este canal de notificación?')) return;
        await window.Api.del(`/api/notifications/${btn.getAttribute('data-del-notif')}`);
        toast('Canal eliminado');
        await loadBootstrap(false);
      });
    });
    document.querySelectorAll('[data-test-notif]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          const r = await window.Api.post(`/api/notifications/${btn.getAttribute('data-test-notif')}/test`);
          toast(`Prueba enviada: ${r.response || 'OK'}`);
          await loadBootstrap(false);
        } catch (err) {
          toast(`Error en prueba: ${err.message}`, 'error');
        } finally {
          btn.disabled = false;
        }
      });
    });
    const clearLogs = document.getElementById('btn-clear-logs');
    if (clearLogs) {
      clearLogs.addEventListener('click', async () => {
        await window.Api.del('/api/notification-logs');
        state.notificationLogs = [];
        toast('Historial limpiado');
        render();
      });
    }

    // Backups (manuales, programados y bitácora)
    const newBackupBtn = document.getElementById('btn-new-backup');
    if (newBackupBtn) newBackupBtn.addEventListener('click', () => openManualBackupModal());
    const newScheduleBtn = document.getElementById('btn-new-backup-schedule');
    if (newScheduleBtn) newScheduleBtn.addEventListener('click', () => openBackupScheduleModal());
    const emptyNewBackup = document.getElementById('btn-empty-new-backup');
    if (emptyNewBackup) emptyNewBackup.addEventListener('click', () => openManualBackupModal());
    const refreshBackupsBtn = document.getElementById('btn-refresh-backups');
    if (refreshBackupsBtn) {
      refreshBackupsBtn.addEventListener('click', async () => {
        await loadBackups(true);
        toast('Bitácora actualizada');
      });
    }
    document.querySelectorAll('[data-run-schedule]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await window.Api.post(`/api/backup-schedules/${btn.getAttribute('data-run-schedule')}/run`);
          toast('Backup iniciado');
          await loadBackups(true);
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });
    document.querySelectorAll('[data-toggle-schedule]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const res = await window.Api.post(`/api/backup-schedules/${btn.getAttribute('data-toggle-schedule')}/toggle`);
          toast(res.schedule?.enabled ? 'Programación activada' : 'Programación pausada');
          await loadBackups(true);
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });
    document.querySelectorAll('[data-edit-schedule]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.getAttribute('data-edit-schedule'));
        const sch = (state.backupSchedules || []).find((item) => item.id === id);
        if (sch) openBackupScheduleModal(sch);
      });
    });
    document.querySelectorAll('[data-del-schedule]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!window.confirm('¿Eliminar esta tarea programada de backup?')) return;
        try {
          await window.Api.del(`/api/backup-schedules/${btn.getAttribute('data-del-schedule')}`);
          toast('Tarea programada eliminada');
          await loadBackups(true);
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });
    const backupFilterServer = document.getElementById('backup-filter-server');
    if (backupFilterServer) {
      backupFilterServer.addEventListener('change', (e) => {
        state.backupFilters.serverId = e.target.value;
        render();
      });
    }
    const backupFilterType = document.getElementById('backup-filter-type');
    if (backupFilterType) {
      backupFilterType.addEventListener('change', (e) => {
        state.backupFilters.type = e.target.value;
        render();
      });
    }
    const backupFilterSearch = document.getElementById('backup-filter-search');
    if (backupFilterSearch) {
      backupFilterSearch.addEventListener('input', (e) => {
        state.backupFilters.search = e.target.value;
        const pos = e.target.selectionStart;
        render();
        const fresh = document.getElementById('backup-filter-search');
        if (fresh) {
          fresh.focus();
          fresh.setSelectionRange(pos, pos);
        }
      });
    }
    document.querySelectorAll('[data-show-backup-err]').forEach((cell) => {
      cell.addEventListener('click', () => {
        const id = Number(cell.getAttribute('data-show-backup-err'));
        const item = (state.backups || []).find((b) => b.id === id);
        if (!item) return;
        openModal(`
          <div class="modal" style="max-width:640px;">
            <div class="modal-header">
              <h3>Detalle del error · ${esc(item.database_name || 'Backup')}</h3>
              <button class="btn btn-icon" data-close-modal>${window.icon('x')}</button>
            </div>
            <div class="modal-body">
              <pre style="white-space:pre-wrap;word-break:break-word;font-family:var(--mono);font-size:12.5px;background:rgba(220,53,69,0.08);border:1px solid rgba(220,53,69,0.3);padding:12px;border-radius:8px;margin:0;">${esc(item.message || 'Sin detalle')}</pre>
            </div>
            <div class="modal-footer">
              <button class="btn" data-close-modal>Cerrar</button>
            </div>
          </div>
        `);
      });
    });
    document.querySelectorAll('[data-del-backup]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!window.confirm('¿Eliminar este registro de la bitácora de backups? (No borra el archivo del servidor remoto)')) return;
        try {
          await window.Api.del(`/api/backups/${btn.getAttribute('data-del-backup')}`);
          toast('Registro eliminado');
          await loadBackups(true);
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });

    // Ajustes
    const settingsForm = document.getElementById('settings-form');
    if (settingsForm) {
      settingsForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(settingsForm);
        try {
          const r = await window.Api.put('/api/settings', {
            app_name: fd.get('app_name'),
            keep_data_days: fd.get('keep_data_days'),
            auth_enabled: settingsForm.querySelector('[name="auth_enabled"]').checked,
          });
          state.settings = r.settings;
          toast('Ajustes guardados');
          render();
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    }

    const pruneBtn = document.getElementById('btn-prune-now');
    if (pruneBtn) {
      pruneBtn.addEventListener('click', async () => {
        const r = await window.Api.post('/api/settings/prune');
        toast(`Se eliminaron ${r.deleted} registros antiguos`);
      });
    }

    const seedBtn = document.getElementById('btn-seed-now');
    if (seedBtn) {
      seedBtn.addEventListener('click', async () => {
        const r = await window.Api.post('/api/settings/seed');
        toast(r.created ? `Se crearon ${r.count} monitores de ejemplo` : r.message);
        await loadBootstrap(true);
      });
    }

    const pwdForm = document.getElementById('password-form');
    if (pwdForm) {
      pwdForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(pwdForm);
        try {
          await window.Api.post('/api/settings/password', {
            currentPassword: fd.get('currentPassword'),
            newPassword: fd.get('newPassword'),
          });
          pwdForm.reset();
          toast('Contraseña actualizada correctamente');
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    }

    // Verificación en dos pasos
    const btn2faSetup = document.getElementById('btn-2fa-setup');
    if (btn2faSetup) btn2faSetup.addEventListener('click', () => openTwoFactorSetupModal());
    const btn2faDisable = document.getElementById('btn-2fa-disable');
    if (btn2faDisable) btn2faDisable.addEventListener('click', () => openTwoFactorCredentialModal('disable'));
    const btn2faRecovery = document.getElementById('btn-2fa-recovery');
    if (btn2faRecovery) btn2faRecovery.addEventListener('click', () => openTwoFactorCredentialModal('recovery'));
    const btn2faCancel = document.getElementById('btn-2fa-cancel');
    if (btn2faCancel) {
      btn2faCancel.addEventListener('click', async () => {
        try {
          await window.Api.post('/api/auth/2fa/cancel', {});
          await loadBootstrap(false);
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    }

    const tagForm = document.getElementById('tag-form');
    if (tagForm) {
      tagForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(tagForm);
        try {
          await window.Api.post('/api/tags', { name: fd.get('name'), color: fd.get('color') });
          toast('Etiqueta creada');
          await loadBootstrap(false);
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    }

    document.querySelectorAll('[data-del-tag]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await window.Api.del(`/api/tags/${btn.getAttribute('data-del-tag')}`);
        toast('Etiqueta eliminada');
        await loadBootstrap(false);
      });
    });

    const importFile = document.getElementById('import-file');
    if (importFile) {
      importFile.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          const text = await file.text();
          const parsed = JSON.parse(text);
          const r = await window.Api.post('/api/backup/import', parsed);
          toast(`Importados ${r.importedMonitors} monitores (en pausa por seguridad)`);
          await loadBootstrap(true);
        } catch (err) {
          toast(`Error importando JSON: ${err.message}`, 'error');
        }
      });
    }
  }

  // Redimensionar gráficas suavemente
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (state.view === 'dashboard' || state.view === 'servers') render();
    }, 180);
  });

  // Inicio
  checkAuth();
})();
