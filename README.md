# KumaPanel — Control y Administrador de Servidores Personal

Réplica moderna y ligera inspirada en [Uptime Kuma](https://github.com/louislam/uptime-kuma), diseñada como centro de control y monitoreo de servidores personal en español.

Funciona con **Node.js puro + SQLite nativo (`node:sqlite`)**, sin dependencias externas pesadas y con actualizaciones en tiempo real mediante **Server-Sent Events (SSE)**.

## Características principales

- **Monitoreo real multiprotocolo**
  - **HTTP(s)**: método configurable, códigos esperados (`200-299`), validación de palabra clave y lectura automática de **certificado SSL** (emisor y días restantes).
  - **TCP**: verificación de puertos (`22`, `5432`, `6379`, `443`, etc.).
  - **Ping (ICMP)**: compatible con Windows y Linux/macOS.
  - **DNS**: resolución de registros `A`, `AAAA`, `CNAME`, `MX`, `TXT`, `NS`.
  - **WebSocket**: conexión `ws://`/`wss://`, mensaje opcional al abrir y validación de palabra clave en el primer mensaje.
  - **Steam Game Server (A2S)**: consulta UDP `A2S_INFO` con soporte de challenge, nombre del servidor y jugadores (puerto por defecto `27015`).
  - **Push (Heartbeat pasivo)**: URL única `/api/push/:token` con comando `curl` listo para copiar en cronjobs y scripts de respaldo.
  - **Docker**: comprobación de estado de contenedores si Docker CLI está disponible.
  - **Grupos**: agrupación lógica con estado agregado automático.
- **Control y administración de servidores**
  - Panel en vivo del **host local**: CPU %, Memoria RAM, Load Average, unidades de disco, interfaces IPv4 y gráfica en tiempo real.
  - **Inventario de servidores personales** (VPS, HomeLab, Proxmox, NAS) con resumen de salud de monitores vinculados y comando SSH rápido.
- **Ventanas de mantenimiento** (manuales o programadas) que silencian alertas y marcan los monitores en azul.
- **Páginas de estado públicas** (`/status/:slug`) en tiempo real con barras de heartbeat, banners de incidente y tema automático/oscuro/claro. Permiten **mapear dominios propios** (por cabecera `Host`) para servir la página en `https://estado.tudominio.com/`.
- **Notificaciones y alertas**: Discord, Telegram, Slack, **Gotify**, **Pushover**, **Email SMTP**, Webhook JSON genérico y registro interno, todos con prueba en 1 clic.
- **Seguridad**: autenticación con `scrypt` + sesiones en SQLite, **2FA TOTP** (Google Authenticator / Authy / Aegis) con códigos de recuperación de un solo uso, límite de intentos y challenges de login de 5 minutos.
- **Etiquetas (Tags)**, **reintentos antes de marcar caída**, **clonación**, **respaldo/importación JSON**, **tema oscuro/claro** y **interfaz en español/inglés** (botón `EN`/`ES` en la barra superior, preferencia guardada en el navegador).

## Inicio rápido

Requiere **Node.js >= 22.5** (probado en Node 24).

```bash
npm start
```

Luego abre `http://localhost:3001`:
1. En el primer arranque crearás tu usuario administrador (puedes marcar la casilla **Cargar datos de ejemplo** para empezar con monitores de prueba y el servidor local auto-detectado).
2. La página de estado pública queda disponible en `http://localhost:3001/status/default`.

## Docker

```bash
docker compose up -d --build
```

Los datos se persisten en `./data/kuma.db`.

## Pruebas

```bash
npm test
```

## Verificación en dos pasos (2FA)

En **Ajustes → Verificación en dos pasos**:

1. Pulsa **Activar 2FA**. Se generan un secreto base32, una URI `otpauth://` y 8 códigos de recuperación.
2. Añade el secreto a tu app de autenticación (o pega la URI si la app la admite).
3. Guarda los códigos de recuperación y confirma con un código de 6 dígitos.

A partir de ahí el login pide la contraseña y, en un segundo paso, el TOTP o un código de recuperación. Cada código de recuperación se consume una sola vez. Puedes regenerarlos o desactivar 2FA desde el mismo panel (ambas acciones requieren contraseña y código vigente).

Endpoints relacionados (todos bajo sesión, salvo el segundo paso del login):

| Método | Ruta | Descripción |
| :--- | :--- | :--- |
| `POST` | `/api/auth/login` | Sin `totpCode` devuelve `twoFactorRequired` + `challengeToken` |
| `POST` | `/api/auth/login/2fa` | `{ challengeToken, code }` → crea la sesión |
| `GET` | `/api/auth/2fa/status` | Estado de la configuración |
| `POST` | `/api/auth/2fa/setup` | Genera secreto, URI y códigos de recuperación |
| `POST` | `/api/auth/2fa/enable` | Confirma con `{ code }` |
| `POST` | `/api/auth/2fa/cancel` | Cancela una configuración pendiente |
| `POST` | `/api/auth/2fa/disable` | `{ password, code }` |
| `POST` | `/api/auth/2fa/recovery-codes` | `{ password, code }` → nuevos códigos |

> Si desactivas "Exigir inicio de sesión", la gestión de 2FA queda deshabilitada hasta volver a activarlo.

## Idioma

La interfaz está disponible en **español** (por defecto) e **inglés**. Pulsa el botón `EN`/`ES` de la barra superior; la preferencia se guarda en `localStorage` (`kuma_lang`) y también afecta a las páginas de estado públicas. Los nombres que introduces tú (monitores, servidores, notas) no se traducen.

## Dominios propios para páginas de estado

En **Estado → Editar página → Dominios personalizados** añade uno o varios dominios (uno por línea, sin `http://`). Apunta esos dominios a KumaPanel (DNS o proxy inverso) y configura el `Host` correspondiente. El panel sirve la página de estado directamente en `/` para ese dominio; `/status/:slug` sigue funcionando igual.

Un dominio solo puede estar asignado a una página: si lo reasignas, se mueve automáticamente. El endpoint público `GET /api/status-pages/public/resolve?host=...` devuelve el `slug` asociado a un dominio publicado.

## Canales de alerta adicionales

| Canal | Campos de configuración |
| :--- | :--- |
| Gotify | `serverUrl`, `token` (app token), `priority` (0-10) |
| Pushover | `userKey`, `apiToken`, `priority` (-1 a 2), `sound` (opcional). Opcionalmente `apiUrl` para un proxy. |
| Email SMTP | `host`, `port`, `secure` (true para SSL/465; si no, usa STARTTLS), `user`, `password`, `from`, `to` (varios separados por coma) |

El cliente SMTP es propio, sin dependencias (`node:net` / `node:tls`), con AUTH PLAIN/LOGIN y MIME UTF-8.

## Variables de entorno

| Variable | Por defecto | Descripción |
| :--- | :--- | :--- |
| `PORT` | `3001` | Puerto HTTP del servidor |
| `HOST` | `0.0.0.0` | Interfaz de escucha |
| `DATA_DIR` | `./data` | Carpeta donde se guarda `kuma.db` |
| `DB_PATH` | `<DATA_DIR>/kuma.db` | Ruta explícita del archivo SQLite |
