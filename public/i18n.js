/* Internacionalización ligera: el código fuente está en español y se traduce al renderizar. */
window.I18n = (function () {
  const LANG_KEY = 'kuma_lang';
  let lang = 'es';
  try {
    lang = localStorage.getItem(LANG_KEY) === 'en' ? 'en' : 'es';
  } catch {
    lang = 'es';
  }

  const EN = {
    // Navegación y acciones
    Monitores: 'Monitors', Servidores: 'Servers', Incidentes: 'Incidents', Mantenimiento: 'Maintenance',
    Estado: 'Status', Alertas: 'Alerts', Ajustes: 'Settings', Iniciar: 'Sign in', 'Iniciar sesión': 'Sign in',
    'Cargando KumaPanel...': 'Loading KumaPanel...', Volver: 'Back', Cancelar: 'Cancel', Crear: 'Create',
    Guardar: 'Save', 'Guardar cambios': 'Save changes', 'Guardar ajustes': 'Save settings', Copiar: 'Copy',
    'Copiar códigos': 'Copy codes', Cerrar: 'Close', Eliminar: 'Delete', Probar: 'Test', Rotar: 'Rotate',
    'Comprobar': 'Check', Pausar: 'Pause', Reanudar: 'Resume', 'Reanudar todos': 'Resume all',
    'Pausar todos': 'Pause all', 'Comprobar todos los activos': 'Check all active',
    'Página actualizada': 'Page updated', 'Página creada': 'Page created', 'Página eliminada': 'Page deleted',
    'Canal actualizado': 'Channel updated', 'Canal creado': 'Channel created', 'Canal eliminado': 'Channel deleted',
    'Monitor actualizado': 'Monitor updated', 'Monitor creado y programado': 'Monitor created and scheduled',
    'Comprobación ejecutada': 'Check completed', 'Ventana eliminada': 'Window deleted',
    'Servidor eliminado': 'Server deleted', 'Etiqueta creada': 'Tag created',
    'Contraseña actualizada correctamente': 'Password updated successfully',
    'Verificación en dos pasos activada': 'Two-factor authentication enabled',
    'Verificación en dos pasos desactivada': 'Two-factor authentication disabled',
    '¡Cuenta creada! Bienvenido a KumaPanel.': 'Account created! Welcome to KumaPanel.',
    'Idioma: Español': 'Language: Spanish', 'Idioma: English': 'Language: English',
    'Cambiar idioma / Switch language': 'Switch language / Cambiar idioma',
    'Estado del Sistema — KumaPanel': 'System Status — KumaPanel',
    'KumaPanel — Control y Monitoreo de Servidores': 'KumaPanel — Server Control & Monitoring',
    'Cambiar tema': 'Toggle theme', 'Activar alertas sonoras': 'Enable alert sounds',
    'Silenciar alertas sonoras': 'Mute alert sounds', 'Cerrar sesión': 'Sign out',
    'Abrir página de estado pública': 'Open public status page', 'Abrir página de estado': 'Open status page',
    'Ir al panel': 'Go to panel', 'Panel Admin': 'Admin panel', 'Server Admin': 'Server Admin',

    // Estados y resúmenes
    'Activos (Up)': 'Up', 'Caídos (Down)': 'Down', Caídos: 'Down', 'Caído': 'Down',
    Mantenimiento: 'Maintenance', Verificando: 'Pending', Pausados: 'Paused', 'Sin datos': 'No data',
    Operativo: 'Operational', 'Todos los sistemas operativos': 'All systems operational',
    'Interrupción mayor de servicios': 'Major service outage',
    'Degradación o caída parcial': 'Partial outage or degradation',
    'Servicios en mantenimiento': 'Services under maintenance', 'En vivo': 'Live',
    Reconectando: 'Reconnecting', 'En línea': 'Online', 'Agente en línea': 'Agent online',
    'Por defecto': 'Default', Desactivado: 'Disabled', Publicada: 'Published', Borrador: 'Draft',
    'Publicada y accesible': 'Published and accessible', LOCAL: 'LOCAL', Grupo: 'Group',
    'Grupo de monitores': 'Monitor group', 'Ahora': 'Now', 'Ninguno': 'None',

    // Formularios de monitor
    'Tipo de monitor': 'Monitor type', 'Nombre descriptivo': 'Descriptive name',
    'HTTP(s) — Web / API': 'HTTP(s) — Web / API',
    'HTTP(s) JSON Query — Validar campo': 'HTTP(s) JSON Query — Validate field',
    'WebSocket — ws:// / wss://': 'WebSocket — ws:// / wss://',
    'Steam Game Server (A2S)': 'Steam Game Server (A2S)',
    'TCP Port — SSH / DB / Servicio': 'TCP Port — SSH / DB / Service',
    'Ping (ICMP)': 'Ping (ICMP)', 'DNS Record': 'DNS Record',
    'Push (Heartbeat pasivo / Cron)': 'Push (Passive heartbeat / Cron)',
    'Docker Container': 'Docker Container', 'URL (http(s):// o ws(s)://)': 'URL (http(s):// or ws(s)://)',
    'Método HTTP': 'HTTP method', 'Códigos de estado aceptados': 'Accepted status codes',
    'Palabra clave en la respuesta (opcional)': 'Keyword in response (optional)',
    'Mensaje a enviar al conectar (opcional)': 'Message to send on connect (optional)',
    'Ruta JSON (ej. status, data.ok, items[0].state)': 'JSON path (e.g. status, data.ok, items[0].state)',
    Operador: 'Operator', 'Valor esperado': 'Expected value', 'Ignorar SSL': 'Ignore SSL',
    'Revisar SSL': 'Check SSL', 'Avisar vencimiento SSL (días antes)': 'Warn before SSL expiry (days)',
    'Hostname o IP': 'Hostname or IP', 'Puerto (TCP / Steam)': 'Port (TCP / Steam)',
    'Tipo de registro DNS': 'DNS record type', 'Nombre o ID del contenedor Docker': 'Docker container name or ID',
    'Intervalo (segundos)': 'Interval (seconds)', 'Timeout (segundos)': 'Timeout (seconds)',
    'Reintentos antes de marcar Caído': 'Retries before marking as Down',
    'Intervalo de reintento (seg)': 'Retry interval (sec)', 'Grupo padre (opcional)': 'Parent group (optional)',
    'Servidor asociado (opcional)': 'Linked server (optional)', 'Etiquetas': 'Tags',
    'Puedes crear etiquetas desde Configuración.': 'You can create tags in Settings.',
    'Canales de notificación': 'Notification channels', 'Descripción / Notas': 'Description / Notes',
    'Notas útiles, propósito o instrucciones de recuperación...': 'Useful notes, purpose or recovery instructions...',
    'Ej. Mi API Principal': 'E.g. My Main API',
    'https://midominio.com/health o wss://midominio.com/ws': 'https://mydomain.com/health or wss://mydomain.com/ws',
    'Ej. ok o healthy': 'E.g. ok or healthy', '192.168.1.10 o example.com': '192.168.1.10 or example.com',
    '22, 5432 o 27015 para Steam': '22, 5432 or 27015 for Steam',

    // Servidores
    Nombre: 'Name', 'IP o Hostname': 'IP or Hostname', Rol: 'Role', 'Sistema operativo': 'Operating system',
    'Usuario SSH': 'SSH user', 'Puerto SSH': 'SSH port', Proveedor: 'Provider', Ubicación: 'Location',
    'Especificaciones (CPU / RAM / Disco)': 'Specs (CPU / RAM / Disk)',
    'Etiquetas (separadas por coma)': 'Tags (comma separated)', Notas: 'Notes',
    'Ej. VPS Producción 01': 'E.g. VPS Production 01', '192.168.1.50 o vps.miweb.com': '192.168.1.50 or vps.mysite.com',
    'Docker Host / BD / Proxy / NAS': 'Docker Host / DB / Proxy / NAS',
    'Oficina / Madrid / Frankfurt': 'Office / Madrid / Frankfurt',
    'Servicios instalados, rutas importantes, respaldos...': 'Installed services, important paths, backups...',
    'Registra tus VPS, servidores domésticos o nodos Proxmox para organizarlos y vincular sus monitores.':
      'Register your VPS, home servers or Proxmox nodes to organize them and link their monitors.',
    'Sin servidores registrados': 'No servers registered',
    'Rotar token': 'Rotate token', 'Endpoint de telemetría': 'Telemetry endpoint', 'Token del agente': 'Agent token',
    'Envía CPU, RAM, Disco, Load Average y Uptime desde este servidor remoto hacia KumaPanel sin instalar agentes pesados.':
      'Send CPU, RAM, disk, load average and uptime from this remote server to KumaPanel without heavy agents.',
    '¿Regenerar el token? Los scripts anteriores dejarán de funcionar hasta actualizarlos.':
      'Regenerate the token? Previous scripts will stop working until updated.',

    // Dashboard y sistema
    'Tu centro de control está listo': 'Your control center is ready',
    'Agrega tu primer monitor HTTP, TCP, Ping, DNS, Push o Docker, o carga los ejemplos para probar todas las funciones en tiempo real.':
      'Add your first HTTP, TCP, Ping, DNS, Push or Docker monitor, or load samples to try all real-time features.',
    'Cargar datos de ejemplo': 'Load sample data',
    'Cargar datos de ejemplo y auto-detectar servidor local': 'Load sample data and auto-detect local server',
    'Sin monitores que coincidan': 'No matching monitors',
    'URL de Heartbeat Push': 'Push heartbeat URL', 'Historial de heartbeats': 'Heartbeat history',
    'Latencia actual': 'Current latency', 'Latencia promedio (24h)': 'Average latency (24h)',
    'Gráfica de latencia': 'Latency chart', 'Eventos e incidentes recientes': 'Recent events and incidents',
    'Sin cambios de estado ni caídas registradas todavía.': 'No status changes or outages recorded yet.',
    'Fecha / Hora': 'Date / Time', Mensaje: 'Message', Latencia: 'Latency', Detalle: 'Detail',
    'Control de Servidores': 'Server Control',
    'Recursos del servidor anfitrión en tiempo real e inventario de tus nodos personales.':
      'Real-time host resources and inventory of your personal nodes.',
    'Uso de CPU': 'CPU usage', 'Memoria RAM': 'RAM memory', 'Load Average': 'Load Average',
    'Memoria de KumaPanel': 'KumaPanel memory', 'Histórico en tiempo real (CPU y RAM %)': 'Real-time history (CPU and RAM %)',
    'Histórico reciente de CPU / RAM (%)': 'Recent CPU / RAM history (%)',
    'Almacenamiento y Red': 'Storage and Network', 'Interfaces IPv4': 'IPv4 interfaces',
    CPU: 'CPU', RAM: 'RAM', Disco: 'Disk',
    'Pulsa "Detectar contenedores" para descubrir contenedores Docker del host y monitorearlos en 1 clic.':
      'Click "Detect containers" to discover Docker containers on the host and monitor them in one click.',
    'No se encontraron contenedores en este host.': 'No containers found on this host.',
    Contenedor: 'Container', Imagen: 'Image', Puertos: 'Ports', Acción: 'Action', Monitoreado: 'Monitored',

    // Incidentes y mantenimiento
    'Registro Global de Incidentes': 'Global Incident Log',
    'Historial consolidado de caídas, recuperaciones y mantenimientos de todos tus servidores.':
      'Consolidated history of outages, recoveries and maintenance across all your servers.',
    'Sin incidentes registrados': 'No incidents recorded',
    'No hay cambios de estado que coincidan con este filtro.': 'No status changes match this filter.',
    Monitor: 'Monitor', 'Ventanas de Mantenimiento': 'Maintenance Windows',
    'Silencia alertas y muestra estado de mantenimiento en tus páginas públicas durante trabajos programados.':
      'Silence alerts and show maintenance status on public pages during scheduled work.',
    'Sin ventanas de mantenimiento': 'No maintenance windows',
    'Crea una ventana manual o programada para evitar falsas alertas al actualizar tus servidores.':
      'Create a manual or scheduled window to avoid false alerts while updating your servers.',
    'Sin monitores asociados': 'No linked monitors',
    Título: 'Title', Estrategia: 'Strategy',
    'Manual (activar/desactivar cuando quieras)': 'Manual (toggle anytime)',
    'Programado (rango de fechas)': 'Scheduled (date range)', Inicio: 'Start', Fin: 'End',
    Descripción: 'Description', 'Monitores afectados': 'Affected monitors',
    'Ej. Actualización de kernel y reinicio': 'E.g. Kernel update and reboot',
    'Detalles del mantenimiento...': 'Maintenance details...', 'Mantenimiento programado': 'Scheduled maintenance',

    // 2FA
    'Activar verificación en dos pasos': 'Enable two-factor authentication',
    'Verificación en dos pasos': 'Two-factor authentication',
    'Configuración pendiente': 'Setup pending', 'Continuar configuración': 'Continue setup',
    'Desactivar 2FA': 'Disable 2FA', 'Desactivar verificación en dos pasos': 'Disable two-factor authentication',
    'Códigos de recuperación': 'Recovery codes', 'Nuevos códigos de recuperación': 'New recovery codes',
    'Generar secreto y códigos': 'Generate secret and codes', 'Generar códigos': 'Generate codes',
    'Secreto TOTP (cópialo en tu app, campo "Clave secreta")': 'TOTP secret (copy into your app, "Secret key" field)',
    'URI otpauth (opcional, para apps que la admiten)': 'otpauth URI (optional, for supported apps)',
    'Códigos de recuperación (se muestran una sola vez)': 'Recovery codes (shown only once)',
    'Código de 6 dígitos de tu app': '6-digit code from your app',
    'Ya guardé el secreto y los códigos de recuperación': 'I have saved the secret and recovery codes',
    'Confirmar y activar 2FA': 'Confirm and enable 2FA',
    'Contraseña actual': 'Current password', 'Código TOTP o de recuperación': 'TOTP or recovery code',
    'Introduce el código de 6 dígitos de tu app de autenticación o uno de los códigos de recuperación.':
      'Enter the 6-digit code from your authenticator app or one of your recovery codes.',
    'Código TOTP': 'TOTP code', 'Verificar y entrar': 'Verify and sign in',
    'Guarda estos códigos en un lugar seguro. Se muestran una sola vez.': 'Store these codes safely. They are shown only once.',
    'Se generarán 8 códigos nuevos y los anteriores dejarán de ser válidos.':
      '8 new codes will be generated and the previous ones will no longer be valid.',
    'Confirma tu contraseña y un código TOTP (o de recuperación) para desactivar 2FA.':
      'Confirm your password and a TOTP (or recovery) code to disable 2FA.',
    'Protege el acceso con un código temporal de Google Authenticator, Authy, Aegis o cualquier app compatible con TOTP.':
      'Protect access with a code from Google Authenticator, Authy, Aegis or any TOTP-compatible app.',
    'Activa el inicio de sesión en "General" para poder usar la verificación en dos pasos.':
      'Enable login in "General" to use two-factor authentication.',

    // Notificaciones
    'Nuevo canal de notificación': 'New notification channel', 'Editar canal de alerta': 'Edit alert channel',
    Tipo: 'Type', 'Discord Webhook': 'Discord Webhook', 'Telegram Bot': 'Telegram Bot',
    'Slack Webhook': 'Slack Webhook', 'Webhook JSON genérico': 'Generic JSON webhook',
    Gotify: 'Gotify', Pushover: 'Pushover', 'Correo SMTP (Email)': 'Email (SMTP)',
    'Registro interno': 'Internal log', 'Webhook URL': 'Webhook URL', 'Bot Token': 'Bot Token',
    'Chat ID': 'Chat ID', 'URL destino': 'Target URL', 'URL del servidor Gotify': 'Gotify server URL',
    'Token de aplicación (app token)': 'Application token (app token)', 'Prioridad (1-10)': 'Priority (1-10)',
    'User Key': 'User Key', 'API Token': 'API Token', Prioridad: 'Priority',
    '-1 (sin sonido)': '-1 (silent)', '1 (alta)': '1 (high)', '2 (emergencia)': '2 (emergency)',
    'Sonido (opcional)': 'Sound (optional)', 'Servidor SMTP': 'SMTP server', Puerto: 'Port',
    'Usar SSL/TLS implícito (puerto 465). Sin marcar usa STARTTLS si el servidor lo soporta.':
      'Use implicit SSL/TLS (port 465). Unchecked uses STARTTLS if supported.',
    Usuario: 'User', Contraseña: 'Password', 'Remitente (From)': 'Sender (From)',
    'Destinatarios (separados por coma)': 'Recipients (comma separated)',
    'Activar por defecto en todos los monitores': 'Enable by default for all monitors',
    'Canal habilitado': 'Channel enabled', 'Ej. Discord Alertas': 'E.g. Discord Alerts',
    'https://mi-endpoint.com/alertas': 'https://my-endpoint.com/alerts',
    'https://gotify.midominio.com': 'https://gotify.mydomain.com', 'Token de Gotify': 'Gotify token',
    'smtp.gmail.com': 'smtp.gmail.com', 'alertas@midominio.com': 'alerts@mydomain.com',
    'KumaPanel <alertas@midominio.com>': 'KumaPanel <alerts@mydomain.com>',
    'yo@midominio.com, otro@midominio.com': 'me@mydomain.com, other@mydomain.com',
    'Notificaciones y Alertas': 'Notifications & Alerts',
    'Recibe avisos cuando un servicio caiga o se recupere: Discord, Telegram, Slack, Gotify, Pushover, Email SMTP o Webhook.':
      'Get alerts when a service goes down or recovers: Discord, Telegram, Slack, Gotify, Pushover, Email (SMTP) or Webhook.',
    'Historial de alertas enviadas': 'Sent alert history', 'Limpiar historial': 'Clear history',
    'Aún no se han enviado alertas.': 'No alerts sent yet.', Fecha: 'Date', Canal: 'Channel', Evento: 'Event',

    // Páginas de estado
    'Páginas de Estado Públicas': 'Public Status Pages',
    'Comparte el estado de salud de tus servicios en tiempo real con un enlace limpio.':
      'Share the real-time health of your services with a clean link.',
    'Nueva página de estado': 'New status page', 'Editar página de estado': 'Edit status page',
    'Crear página': 'Create page', 'Título público': 'Public title', 'Slug URL (/status/slug)': 'Slug URL (/status/slug)',
    'Dominios personalizados (uno por línea, sin http://)': 'Custom domains (one per line, no http://)',
    'Al abrir cualquiera de estos dominios se mostrará esta página de estado en la raíz. Configura el DNS/Proxy inverso apuntando a KumaPanel.':
      'Opening any of these domains shows this status page at the root. Point DNS / reverse proxy to KumaPanel.',
    'estado.midominio.com&#10;status.otrodominio.net': 'status.mydomain.com&#10;status.otherdomain.net',
    'Estado de mis Servicios': 'My Servers Status', Tema: 'Theme', Automático: 'Automatic',
    Oscuro: 'Dark', Claro: 'Light', 'Mostrar banner de aviso / incidente': 'Show incident banner',
    'Título del aviso': 'Incident title', 'Estilo del aviso': 'Incident style',
    'Información (azul)': 'Information (blue)', 'Advertencia (ámbar)': 'Warning (amber)',
    'Crítico (rojo)': 'Critical (red)', 'Resuelto (verde)': 'Resolved (green)',
    'Mensaje del aviso': 'Incident message', 'Monitores incluidos y nombre de grupo': 'Included monitors and group name',
    'Texto de pie de página (opcional)': 'Footer text (optional)',
    'Página de estado no encontrada': 'Status page not found',
    'No existe una página pública publicada con el identificador': 'No published public status page with identifier',
    'Sin servicios publicados': 'No published services',
    'Añade monitores a esta página de estado desde el panel de administración.':
      'Add monitors to this status page from the admin panel.',
    'Error al cargar la página': 'Error loading page',
    'No se pudo conectar con el servidor.': 'Could not connect to the server.',
    'Hace 36 comprobaciones': 'Last 36 checks', 'ms prom.': 'ms avg.', 'Actualizado:': 'Updated:',
    Aviso: 'Notice', 'Monitorizado con': 'Powered by',
    'Buscar monitor, host o URL...': 'Search monitor, host or URL...',

    // Configuración
    'Configuración del Sistema': 'System Settings',
    'Personaliza KumaPanel, gestiona etiquetas, seguridad y copias de seguridad.':
      'Customize KumaPanel, manage tags, security and backups.',
    'Nombre del panel': 'Panel name', 'Retención de historial (días)': 'History retention (days)',
    'Exigir inicio de sesión para entrar al panel': 'Require login to access the panel',
    'Purgar historial antiguo': 'Prune old history', 'Nueva contraseña (mín. 6 caracteres)': 'New password (min. 6 characters)',
    'Actualizar contraseña': 'Update password', 'Nueva etiqueta (ej.Producción)': 'New tag (e.g. Production)',
    'Nueva etiqueta (ej. Producción)': 'New tag (e.g. Production)',
    'Sin etiquetas creadas todavía.': 'No tags created yet.',
    'Exporta toda tu configuración (monitores, servidores, etiquetas, alertas y páginas de estado) en JSON o importa un respaldo previo.':
      'Export all your configuration (monitors, servers, tags, alerts and status pages) as JSON or import a previous backup.',
    'Configuración inicial': 'Initial setup', 'Mínimo 6 caracteres': 'Minimum 6 characters',

    // Confirmaciones y mensajes
    '¿Pausar todos los monitores?': 'Pause all monitors?',
    '¿Eliminar este servidor del inventario?': 'Delete this server from the inventory?',
    '¿Eliminar esta ventana de mantenimiento?': 'Delete this maintenance window?',
    '¿Eliminar esta página de estado?': 'Delete this status page?',
    '¿Eliminar este canal de notificación?': 'Delete this notification channel?',
    '¿Eliminar el monitor ': 'Delete monitor ',
    'No se pudo copiar automáticamente': 'Could not copy automatically',
    '¡Alerta! ': 'Alert! ',
    'Esperando primera comprobación...': 'Waiting for first check...',
    'Linux / Raspberry Pi / VPS (Bash + Cron)': 'Linux / Raspberry Pi / VPS (Bash + Cron)',
    'Windows (PowerShell)': 'Windows (PowerShell)',
    'Error interno del servidor.': 'Internal server error.',
    'El nombre del monitor es obligatorio.': 'The monitor name is required.',
    'Sesión no iniciada.': 'Not signed in.',
    'Usuario o contraseña incorrectos.': 'Incorrect username or password.',

    // Textos restantes detectados en las vistas
    'Activo': 'Active', 'Pausado': 'Paused', 'Pendientes': 'Pending',
    'Etiqueta': 'Tag', 'Servidor: Todos': 'Server: All',
    'Badges SVG para README / Dashboards': 'SVG badges for README / Dashboards',
    'Comprobar ahora': 'Check now', Editar: 'Edit', Clonar: 'Clone',
    'Activa ahora': 'Activate now', Inactiva: 'Deactivate',
    'Registrar servidor': 'Register server', 'Editar servidor': 'Edit server',
    'Editar monitor': 'Edit monitor', 'Agregar nuevo monitor': 'Add new monitor',
    'Nueva ventana de mantenimiento': 'New maintenance window',
    'Conectividad ICMP hacia Internet.': 'ICMP connectivity to the Internet.',
    'Operativo': 'Operational', 'Aviso': 'Notice', 'Todos': 'All',
    'Recuperado:': 'Recovered:', 'vuelve a estar activo.': 'is active again.',
    '¡Alerta!': 'Alert!',
    'Token del agente regenerado': 'Agent token regenerated',
    'Monitor pausado': 'Monitor paused', 'Monitor reanudado': 'Monitor resumed',
    'Todos los monitores pausados': 'All monitors paused',
    'Todos los monitores reanudados': 'All monitors resumed',
    'Estado de mantenimiento actualizado': 'Maintenance status updated',
    'Etiqueta eliminada': 'Tag deleted',
    'Ajustes guardados': 'Settings saved', 'Historial limpiado': 'History cleared',
    'Monitor eliminado': 'Monitor deleted', 'Servidor actualizado': 'Server updated',
    'Ventana creada': 'Window created', 'Mantenimiento actualizado': 'Maintenance updated',
    'Clave secreto': 'Secret key',
    'Crear cuenta y entrar': 'Create account and sign in',
    'Entrar al panel': 'Sign in to the panel',
    'Crea una cuenta administradora para controlar y monitorear tus servidores.':
      'Create an administrator account to control and monitor your servers.',
    'Accede al panel de control de tus servidores.': 'Access the server control panel.',
    'Uptime (24h)': 'Uptime (24h)',
    'Uptime (30d)': 'Uptime (30d)',
    'Monitor creado para': 'Monitor created for',
    'y todo su historial?': 'and all its history?',
    'Ubicación': 'Location', 'Título': 'Title', 'Descripción': 'Description',
    'Contraseña': 'Password', 'Automático': 'Automatic', 'Acción': 'Action',
    'Caídos': 'Down', 'Distinto de (!=)': 'Different from (!=)',
    '¿Eliminar el monitor?': 'Delete this monitor?',
    'Sin datos suficientes todavía': 'Not enough data yet',
    'Verificando': 'Verifying',
    'Mantenimiento': 'Maintenance',
    'Copiado al portapapeles': 'Copied to clipboard',
    'Reconectando': 'Reconnecting',
    'Contiene': 'Contains',
    'Mayor que (>)': 'Greater than (>)',
    'Menor que (<)': 'Less than (<)',
    'Existe (no nulo)': 'Exists (not null)',
    'Crear monitor': 'Create monitor',
    'VPS / Nodo': 'VPS / Node',
    'Hetzner / HomeLab / AWS / Proxmox': 'Hetzner / HomeLab / AWS / Proxmox',
    '4 vCPU · 8 GB RAM · 160 GB NVMe': '4 vCPU · 8 GB RAM · 160 GB NVMe',
    'Guardar': 'Save',
    'Servidor registrado': 'Server registered',
    'Editar mantenimiento': 'Edit maintenance',
    'Crear ventana': 'Create window',
    'Clave secreta': 'Secret key',
    'Crear canal': 'Create channel',
    'Servicios': 'Services',
    'Grupo': 'Group',
    'Crea tu cuenta administradora para controlar y monitorear tus servidores.': 'Create an administrator account to control and monitor your servers.',
    'Monitores': 'Monitors',
    'Servidores': 'Servers',
    'Incidentes': 'Incidents',
    'Estado': 'Status',
    'Alertas': 'Alerts',
    'Ajustes': 'Settings',
    'Agente inactivo': 'Agent inactive',
    'para descubrir contenedores Docker del host y monitorearlos en 1 clic.': 'to discover Docker containers on the host and monitor them in one click.',
    'Recuperados': 'Recovered',
    'Crea una ventana manual o programada para evitar falsas alertas al actualizar tus servores.': 'Create a manual or scheduled window to avoid false alerts while updating your servers.',
    'Estrategia manual': 'Manual (toggle anytime)',
    'Inactiva': 'Inactive',
    'Activar ahora': 'Activate now',
    'Publicada': 'Published',
    'Borrador': 'Draft',
    'Limpiar historial': 'Clear history',
    'Sistema': 'System',
    'Error': 'Error',
    'Activada': 'Active',
    'Desactivada': 'Inactive',
    'Activa el inicio de sesión en': 'Enable login in',
    'para poder usar la verificación en dos pasos.': 'to be able to use two-step verification.',
    'Activar 2FA': 'Enable 2FA',
    'Eliminar': 'Delete',
    'Latencia': 'Latency',
    'Alertas sonoras activadas': 'Alert sounds enabled',
    'Alertas sonoras silenciadas': 'Alert sounds muted',
    'Monitor clonado (en pausa)': 'Monitor cloned (paused)',
    'Comando curl copiado': 'curl command copied',
    'Pulsa': 'Press',
    'Badge estado': 'Badge status',
    'Monitors': 'Monitors',
    'Servers': 'Servers',
    'Incidents': 'Incidents',
    'Status': 'Status',
    'Alerts': 'Alerts',
    'Settings': 'Settings',
    'Sign in': 'Sign in',
    'Loading KumaPanel...': 'Loading KumaPanel...',
    'Back': 'Back',
    'Cancel': 'Cancel',
    'Create': 'Create',
    'Save': 'Save',
    'Copy': 'Copy',
    'Close': 'Close',
    'Delete': 'Delete',
    'Test': 'Test',
    'Rotate': 'Rotate',
    'Check': 'Check',
    'Pause': 'Pause',
    'Resume': 'Resume',
    'Resume all': 'Resume all',
    'Pause all': 'Pause all',
    'Check all active': 'Check all active',
    'Page updated': 'Page updated',
    'Page created': 'Page created',
    'Page deleted': 'Page deleted',
    'Channel updated': 'Channel updated',
    'Channel created': 'Channel created',
    'Channel deleted': 'Channel deleted',
    'Monitor updated': 'Monitor updated',
    'Monitor created and scheduled': 'Monitor created and scheduled',
    'Check completed': 'Check completed',
    'Window deleted': 'Window deleted',
    'Server deleted': 'Server deleted',
    'Tag created': 'Tag created',
    'Password updated successfully': 'Password updated successfully',
    'Two-factor authentication enabled': 'Two-factor authentication enabled',
    'Two-factor authentication disabled': 'Two-factor authentication disabled',
    'Account created! Welcome to KumaPanel.': 'Account created! Welcome to KumaPanel.',
    'Language: Spanish': 'Language: Spanish',
    'Switch language / Cambiar idioma': 'Switch language / Change language',
    'System Status — KumaPanel': 'System Status — KumaPanel',
    'Toggle theme': 'Toggle theme',
    'Enable alert sounds': 'Enable alert sounds',
    'Mute alert sounds': 'Mute alert sounds',
    'Sign out': 'Sign out',
    'Open public status page': 'Open public status page',
    'Open status page': 'Open status page',
    'Go to panel': 'Go to panel',
    'Admin panel': 'Admin panel',
    'Down': 'Down',
    'Pending': 'Pending',
    'Paused': 'Paused',
    'No data': 'No data',
    'Operational': 'Operational',
    'All systems operational': 'All systems operational',
    'Major service outage': 'Major service outage',
    'Partial outage or degradation': 'Partial outage or degradation',
    'Services under maintenance': 'Services under maintenance',
    'Live': 'Live',
    'Online': 'Online',
    'Agent online': 'Agent online',
    'Default': 'Default',
    'Disabled': 'Disabled',
    'Published': 'Published',
    'Draft': 'Draft',
    'Published and accessible': 'Published and accessible',
    'LOCAL': 'LOCAL',
    'Group': 'Group',
    'Monitor group': 'Monitor group',
    'None': 'None',
    'Monitor type': 'Monitor type',
    'Descriptive name': 'Descriptive name',
    'Operator': 'Operator',
    'Expected value': 'Expected value',
    'Ignore SSL': 'Ignore SSL',
    'Check SSL': 'Check SSL',
    'Warn before SSL expiry (days)': 'Warn before SSL expiry (days)',
    'Hostname or IP': 'Hostname or IP',
    'Port (TCP / Steam)': 'Port (TCP / Steam)',
    'DNS record type': 'DNS record type',
    'Docker container name or ID': 'Docker container name or ID',
    'Interval (seconds)': 'Interval (seconds)',
    'Timeout (seconds)': 'Timeout (seconds)',
    'Retries before marking as Down': 'Retries before marking as Down',
    'Retry interval (sec)': 'Retry interval (sec)',
    'Parent group (optional)': 'Parent group (optional)',
    'Linked server (optional)': 'Linked server (optional)',
    'Tags': 'Tags',
    'Notification channels': 'Notification channels',
    'Description / Notes': 'Description / Notes',
    'Useful notes, purpose or recovery instructions...': 'Useful notes, purpose or recovery instructions...',
    'E.g. My Main API': 'E.g. My Main API',
    'E.g. ok or healthy': 'E.g. ok or healthy',
    '22, 5432 or 27015 for Steam': '22, 5432 or 27015 for Steam',
    'Name': 'Name',
    'IP or Hostname': 'IP or Hostname',
    'Role': 'Role',
    'Operating system': 'Operating system',
    'SSH user': 'SSH user',
    'SSH port': 'SSH port',
    'Provider': 'Provider',
    'Specs (CPU / RAM / Disk)': 'Specs (CPU / RAM / Disk)',
    'Tags (comma separated)': 'Tags (comma separated)',
    'Notes': 'Notes',
    'E.g. VPS Production 01': 'E.g. VPS Production 01',
    'Docker Host / DB / Proxy / NAS': 'Docker Host / DB / Proxy / NAS',
    'Office / Madrid / Frankfurt': 'Office / Madrid / Frankfurt',
    'Installed services, important paths, backups...': 'Installed services, important paths, backups...',
    'Register your VPS, home servers or Proxmox nodes to organize them and link their monitors.': 'Register your VPS, home servers or Proxmox nodes to organize them and link their monitors.',
    'No servers registered': 'No servers registered',
    'Rotate token': 'Rotate token',
    'Telemetry endpoint': 'Telemetry endpoint',
    'Agent token': 'Agent token',
    'Send CPU, RAM, disk, load average and uptime from this remote server to KumaPanel without heavy agents.': 'Send CPU, RAM, disk, load average and uptime from this remote server to KumaPanel without heavy agents.',
    'Regenerate the token? Previous scripts will stop working until updated.': 'Regenerate the token? Previous scripts will stop working until updated.',
    'Your control center is ready': 'Your control center is ready',
    'Add your first HTTP, TCP, Ping, DNS, Push or Docker monitor, or load samples to try all real-time features.': 'Add your first HTTP, TCP, Ping, DNS, Push or Docker monitor, or load samples to try all real-time features.',
    'Load sample data': 'Load sample data',
    'Push heartbeat URL': 'Push heartbeat URL',
    'Heartbeat history': 'Heartbeat history',
    'Current latency': 'Current latency',
    'Average latency (24h)': 'Average latency (24h)',
    'Latency chart': 'Latency chart',
    'Recent events and incidents': 'Recent events and incidents',
    'No status changes or outages recorded yet.': 'No status changes or outages recorded yet.',
    'Date / Time': 'Date / Time',
    'Message': 'Message',
    'Detail': 'Detail',
    'Server Control': 'Server Control',
    'Real-time host resources and inventory of your personal nodes.': 'Real-time host resources and inventory of your personal nodes.',
    'CPU usage': 'CPU usage',
    'RAM memory': 'RAM memory',
    'KumaPanel memory': 'KumaPanel memory',
    'Real-time history (CPU and RAM %)': 'Real-time history (CPU and RAM %)',
    'Recent CPU / RAM history (%)': 'Recent CPU / RAM history (%)',
    'Storage and Network': 'Storage and Network',
    'IPv4 interfaces': 'IPv4 interfaces',
    ', RAM:': ', RAM:',
    ', Disco:': ', Disco:',
    'Click': 'Click',
    'No containers found on this host.': 'No containers found on this host.',
    'Container': 'Container',
    'Action': 'Action',
    'Monitored': 'Monitored',
    'Global Incident Log': 'Global Incident Log',
    'Consolidated history of outages, recoveries and maintenance across all your servers.': 'Consolidated history of outages, recoveries and maintenance across all your servers.',
    'No incidents recorded': 'No incidents recorded',
    'Monitor': 'Monitor',
    'Maintenance Windows': 'Maintenance Windows',
    'Silence alerts and show maintenance status on public pages during scheduled work.': 'Silence alerts and show maintenance status on public pages during scheduled work.',
    'Create a manual or scheduled window to avoid false alerts while updating your servers.': 'Create a manual or scheduled window to avoid false alerts while updating your servers.',
    'No linked monitors': 'No linked monitors',
    'Title': 'Title',
    'Strategy': 'Strategy',
    'Manual (toggle anytime)': 'Manual (toggle anytime)',
    'Scheduled (date range)': 'Scheduled (date range)',
    'Start': 'Start',
    'Description': 'Description',
    'Affected monitors': 'Affected monitors',
    'E.g. Kernel update and reboot': 'E.g. Kernel update and reboot',
    'Maintenance details...': 'Maintenance details...',
    'Scheduled maintenance': 'Scheduled maintenance',
    'Enable two-factor authentication': 'Enable two-factor authentication',
    'Two-factor authentication': 'Two-factor authentication',
    'Setup pending': 'Setup pending',
    'Continue setup': 'Continue setup',
    'Disable 2FA': 'Disable 2FA',
    'Disable two-factor authentication': 'Disable two-factor authentication',
    'Recovery codes': 'Recovery codes',
    'New recovery codes': 'New recovery codes',
    'Generate secret and codes': 'Generate secret and codes',
    'Generate codes': 'Generate codes',
    'otpauth URI (optional, for supported apps)': 'otpauth URI (optional, for supported apps)',
    'Recovery codes (shown only once)': 'Recovery codes (shown only once)',
    'I have saved the secret and recovery codes': 'I have saved the secret and recovery codes',
    'Confirm and enable 2FA': 'Confirm and enable 2FA',
    'Current password': 'Current password',
    'TOTP or recovery code': 'TOTP or recovery code',
    'Enter the 6-digit code from your authenticator app or one of your recovery codes.': 'Enter the 6-digit code from your authenticator app or one of your recovery codes.',
    'TOTP code': 'TOTP code',
    'Verify and sign in': 'Verify and sign in',
    'Store these codes safely. They are shown only once.': 'Store these codes safely. They are shown only once.',
    '8 new codes will be generated and the previous ones will no longer be valid.': '8 new codes will be generated and the previous ones will no longer be valid.',
    'Confirm your password and a TOTP (or recovery) code to disable 2FA.': 'Confirm your password and a TOTP (or recovery) code to disable 2FA.',
    'Protect access with a code from Google Authenticator, Authy, Aegis or any TOTP-compatible app.': 'Protect access with a code from Google Authenticator, Authy, Aegis or any TOTP-compatible app.',

  };

  const RULES = [
    [/^(\d+)\s+monitor\(es\)\s+incluidos$/, (m) => `${m[1]} monitor(s) included`],
    [/^(\d+)\s+de\s+(\d+)\s+monitores caídos$/, (m) => `${m[1]} of ${m[2]} monitors down`],
    [/^(\d+)\/(\d+)\s+operativos$/, (m) => `${m[1]}/${m[2]} operational`],
    [/^Todos \((\d+)\)$/, (m) => `All (${m[1]})`],
    [/^Última respuesta: (.*) · (.*)$/, (m) => `Last response: ${m[1]} · ${m[2]}`],
    [/^¡Alerta! ".*" está CAÍDO: (.*)$/, (m) => `Alert! "..." is down: ${m[1]}`],
    [/^Recuperado: ".*" vuelve a estar activo\.$/, () => 'Recovered: "name" is active again.'],
    [/^(\d+)\s+de\s+(\d+)\s+verificando$/, (m) => `${m[1]} of ${m[2]} pending`],
    [/^Se cargaron (\d+) monitores de ejemplo$/, (m) => `Loaded ${m[1]} sample monitors`],
    [/^Sin señal push en (\d+)s$/, (m) => `No push signal for ${m[1]}s`],
    [/^Reintento (\d+)\/(\d+): (.*)$/, (m) => `Retry ${m[1]}/${m[2]}: ${t(m[3])}`],
    [/^Tiempo de espera agotado \((\d+)s\)$/, (m) => `Timeout (${m[1]}s)`],
    [/^Mantenimiento: (.*)$/, (m) => `Maintenance: ${m[1]}`],
    [/^En mantenimiento: (.*)$/, (m) => `In maintenance: ${m[1]}`],
    [/^HTTP (\d+) OK$/, (m) => `HTTP ${m[1]} OK`],
    [/^HTTP (\d+) \(esperado: (.*)\)$/, (m) => `HTTP ${m[1]} (expected: ${m[2]})`],
    [/^⚠ SSL vence en (\d+)d$/, (m) => `⚠ SSL expires in ${m[1]}d`],
    [/^(\d+) comprobaciones$/, (m) => `${m[1]} checks`],
    [/^¿Eliminar el monitor "(.*)" y todo su historial\?$/, (m) => `Delete "${m[1]}" and all its history?`],
    [/^Cada (\d+)s$/, (m) => `Every ${m[1]}s`],
  ];

  function preserveWhitespace(original, translated) {
    const lead = /^\s*/.exec(original)?.[0] || '';
    const trail = /\s*$/.exec(original)?.[0] || '';
    return lead + translated + trail;
  }

  function t(text) {
    const value = String(text ?? '');
    const trimmed = value.trim();
    if (!trimmed || lang === 'es') return value;
    if (Object.prototype.hasOwnProperty.call(EN, trimmed)) {
      return preserveWhitespace(value, EN[trimmed]);
    }
    for (const [pattern, fn] of RULES) {
      const match = trimmed.match(pattern);
      if (match) return preserveWhitespace(value, fn(match));
    }
    return value;
  }

  function translateDOM(root) {
    if (lang !== 'en' || !root || !document.createTreeWalker) return;
    const skip = (node) => {
      const parent = node.parentElement;
      return Boolean(parent && parent.closest('script, style, noscript, [translate="no"], [data-no-i18n]'));
    };
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !node.nodeValue.trim() || skip(node)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    const textNodes = [];
    while (walker.nextNode()) textNodes.push(walker.currentNode);
    for (const node of textNodes) {
      const translated = t(node.nodeValue);
      if (translated !== node.nodeValue) node.nodeValue = translated;
    }
    root.querySelectorAll('[placeholder], [title], [aria-label], [alt]').forEach((el) => {
      if (el.closest('[data-no-i18n]')) return;
      for (const attr of ['placeholder', 'title', 'aria-label', 'alt']) {
        const value = el.getAttribute(attr);
        if (!value) continue;
        const translated = t(value);
        if (translated !== value) el.setAttribute(attr, translated);
      }
    });
  }

  function getLang() {
    return lang;
  }

  function setLang(next) {
    lang = next === 'en' ? 'en' : 'es';
    try {
      localStorage.setItem(LANG_KEY, lang);
    } catch {
      // ignore
    }
    if (document.documentElement) document.documentElement.lang = lang;
    return lang;
  }

  function toggle() {
    return setLang(lang === 'es' ? 'en' : 'es');
  }

  if (document.documentElement) document.documentElement.lang = lang;

  return { t, translateDOM, getLang, setLang, toggle };
})();
