'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kumapanel-test-'));
process.env.DB_PATH = path.join(tmpDir, 'test.db');
process.env.DATA_DIR = tmpDir;

const { createApp } = require('../server');
const { closeDb } = require('../src/db');
const { isStatusCodeAccepted, isSafeHostname, isSafeContainerName, slugify } = require('../src/utils');
const { buildBackupCommand, buildSshArgs, shq, sanitizeName, DEFAULT_REMOTE_DIR } = require('../src/backupEngine');

test('motor de backups: comandos remotos seguros y bien escapados', () => {
  // Escapado de comillas simples para shell POSIX
  assert.equal(shq("a'b"), `'a'\\''b'`);
  assert.equal(shq('plain'), "'plain'");

  // Nombres hostiles no pueden salirse del directorio de backups
  assert.equal(sanitizeName('../../etc/passwd'), 'etc_passwd');
  assert.equal(sanitizeName('mi base de datos'), 'mi_base_de_datos');
  assert.ok(!sanitizeName('a;b && rm -rf /').includes(';'));

  const pg = buildBackupCommand({
    engine: 'postgres',
    databaseName: 'mi_db',
    dbHost: '127.0.0.1',
    dbPort: 5432,
    dbUser: 'postgres',
    dbPassword: "se'creta",
    filePath: '/var/backups/kumapanel/x/mi_db.dump',
  });
  assert.ok(pg.includes('pg_dump'));
  assert.ok(pg.startsWith('PGPASSWORD='));
  assert.ok(!pg.includes("se'creta")); // la contraseña aparece escapada, nunca literal
  assert.ok(pg.includes(`'mi_db'`));

  const my = buildBackupCommand({
    engine: 'mysql',
    databaseName: 'ventas',
    dbUser: 'root',
    dbPassword: 'topsecret',
    filePath: '/var/backups/kumapanel/x/ventas.sql',
  });
  assert.ok(my.includes('mysqldump'));
  assert.ok(my.startsWith('MYSQL_PWD='));
  assert.ok(my.includes('--single-transaction'));
  assert.ok(my.includes('> ')); // el archivo se escribe en el remoto

  // SSH sin interacción: nunca puede pedir contraseña por pantalla
  const args = buildSshArgs({ ssh_user: 'ubuntu', hostname: '192.168.0.55', ssh_port: 22 }, 'echo hola');
  assert.ok(args.includes('BatchMode=yes'));
  assert.ok(args.includes('ubuntu@192.168.0.55'));
  assert.ok(args.includes('echo hola'));
  assert.equal(args[args.indexOf('-p') + 1], '22');

  assert.equal(DEFAULT_REMOTE_DIR, '/var/backups/kumapanel');
});

test('control de servicios: resolución de destino y comandos seguros', () => {
  const { resolveServiceTarget, buildArgv, buildLogsArgv, isSafeServiceName } = require('../src/serviceControl');

  assert.equal(isSafeServiceName('nginx.service'), true);
  assert.equal(isSafeServiceName('app@1.timer'), true);
  assert.equal(isSafeServiceName('mi-servicio_2.0'), true);
  assert.equal(isSafeServiceName('nginx; rm -rf /'), false);
  assert.equal(isSafeServiceName('a && b'), false);
  assert.equal(isSafeServiceName(''), false);

  // Monitor Docker → contenedor
  assert.deepEqual(resolveServiceTarget({ type: 'docker', docker_container: 'nginx' }), { kind: 'docker', target: 'nginx' });
  assert.deepEqual(buildArgv({ kind: 'docker', action: 'restart', target: 'nginx' }), ['docker', ['restart', 'nginx']]);

  // Cualquier otro tipo → unidad systemd indicada en service_name
  assert.deepEqual(resolveServiceTarget({ type: 'http', service_name: 'mi-app.service' }), {
    kind: 'systemd',
    target: 'mi-app.service',
  });
  assert.deepEqual(buildArgv({ kind: 'systemd', action: 'stop', target: 'mi-app.service' }), [
    'systemctl',
    ['stop', 'mi-app.service'],
  ]);

  // Nombres hostiles o ausentes → no se resuelve destino (no se ejecuta nada)
  assert.equal(resolveServiceTarget({ type: 'http' }), null);
  assert.equal(resolveServiceTarget({ type: 'http', service_name: 'x; curl evil' }), null);
  assert.equal(resolveServiceTarget({ type: 'docker', docker_container: 'nginx && echo pwn' }), null);

  assert.deepEqual(buildLogsArgv({ kind: 'systemd', target: 'x.service', lines: 50 }), [
    'journalctl',
    ['-u', 'x.service', '-n', '50', '--no-pager', '-o', 'short-iso'],
  ]);
  assert.deepEqual(buildLogsArgv({ kind: 'docker', target: 'nginx', lines: 50 }), [
    'docker',
    ['logs', '--tail', '50', '--timestamps', 'nginx'],
  ]);
  // límites acotados
  assert.equal(buildLogsArgv({ kind: 'docker', target: 'n', lines: 99999 })[1][2], '500');
  assert.equal(buildLogsArgv({ kind: 'docker', target: 'n', lines: 1 })[1][2], '10');
});

test('motor de backups: un fallo SSH nunca guarda la contraseña en el mensaje', async () => {
  const { executeRemoteBackup } = require('../src/backupEngine');
  let error = null;
  try {
    await executeRemoteBackup({
      server: { name: 'Nodo', hostname: '127.0.0.1', ssh_user: 'nobody', ssh_port: 1 },
      engine: 'postgres',
      databaseName: 'db_secreta',
      dbUser: 'postgres',
      dbPassword: 'PASSWORDultra secreta 123',
      timeoutMs: 5000,
    });
  } catch (err) {
    error = err;
  }
  assert.ok(error, 'el backup debe fallar contra un puerto cerrado');
  assert.ok(!String(error.message).includes('PASSWORDultra'), 'la contraseña no puede aparecer en el mensaje');
  assert.ok(!String(error.message).includes('pg_dump'), 'la línea de comando no debe guardarse en la bitácora');
  assert.ok(String(error.message).length > 0);
});

test('utilidades de validación y parseo', () => {
  assert.equal(isStatusCodeAccepted(200, '200-299'), true);
  assert.equal(isStatusCodeAccepted(204, '200-299'), true);
  assert.equal(isStatusCodeAccepted(404, '200-299'), false);
  assert.equal(isStatusCodeAccepted(301, '200, 301-302'), true);
  assert.equal(isSafeHostname('192.168.1.10'), true);
  assert.equal(isSafeHostname('srv-01.mi-lab.local'), true);
  assert.equal(isSafeHostname('127.0.0.1; rm -rf /'), false);
  assert.equal(isSafeHostname('-n'), false);
  assert.equal(isSafeContainerName('nginx_proxy-1.0'), true);
  assert.equal(isSafeContainerName('nginx && echo hi'), false);
  assert.equal(slugify('Estado de Producción!'), 'estado-de-produccion');
});

test('flujo completo API: auth, monitores reales, push, mantenimiento, status page y respaldo', async () => {
  const app = createApp();
  const addr = await app.start(0, '127.0.0.1');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  let cookie = '';

  const req = async (method, urlPath, body) => {
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) {
      cookie = setCookie.split(';')[0];
    }
    const json = await res.json().catch(() => null);
    return { status: res.status, json, res };
  };

  try {
    // Health público
    const health = await req('GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);

    // Estado auth inicial
    const authInit = await req('GET', '/api/auth/status');
    assert.equal(authInit.status, 200);
    assert.equal(authInit.json.needsSetup, true);
    assert.equal(authInit.json.authenticated, false);

    // Ruta privada bloqueada
    const blocked = await req('GET', '/api/monitors');
    assert.equal(blocked.status, 401);

    // Setup inicial
    const setup = await req('POST', '/api/auth/setup', {
      username: 'admin',
      password: 'password123',
      loadSampleData: false,
    });
    assert.equal(setup.status, 201);
    assert.equal(setup.json.user.username, 'admin');
    assert.ok(cookie.startsWith('kuma_session='));

    // Crear servidor
    const srv = await req('POST', '/api/servers', {
      name: 'Nodo Test',
      hostname: '127.0.0.1',
      role: 'App Server',
      ssh_user: 'ubuntu',
      ssh_port: 2222,
    });
    assert.equal(srv.status, 201);
    const serverId = srv.json.server.id;

    // Crear tag
    const tag = await req('POST', '/api/tags', { name: 'Lab', color: '#1c92d2' });
    assert.equal(tag.status, 201);
    const tagId = tag.json.tag.id;

    // Crear monitor HTTP real contra /api/health
    const httpMon = await req('POST', '/api/monitors', {
      name: 'API Local',
      type: 'http',
      url: `${baseUrl}/api/health`,
      expected_status: '200',
      keyword: '"ok":true',
      interval_sec: 60,
      server_id: serverId,
      tagIds: [tagId],
    });
    assert.equal(httpMon.status, 201);
    const httpMonId = httpMon.json.monitor.id;

    // Ejecutar check manual real
    const checkRes = await req('POST', `/api/monitors/${httpMonId}/check`);
    assert.equal(checkRes.status, 200);
    assert.equal(checkRes.json.heartbeat.status, 1);
    assert.equal(checkRes.json.heartbeat.status_code, 200);

    // Crear monitor Push y enviar señal
    const pushMon = await req('POST', '/api/monitors', {
      name: 'Backup Cron',
      type: 'push',
      interval_sec: 120,
    });
    assert.equal(pushMon.status, 201);
    const token = pushMon.json.monitor.push_token;
    assert.ok(token);

    const pushHit = await fetch(`${baseUrl}/api/push/${token}?status=up&msg=Respaldo%20OK&ping=42`);
    assert.equal(pushHit.status, 200);
    const pushData = await pushHit.json();
    assert.equal(pushData.heartbeat.status, 1);
    assert.equal(pushData.heartbeat.ping_ms, 42);

    // Ventana de mantenimiento manual
    const maint = await req('POST', '/api/maintenances', {
      title: 'Actualización de prueba',
      strategy: 'manual',
      monitorIds: [httpMonId],
    });
    assert.equal(maint.status, 201);
    const maintId = maint.json.maintenance.id;
    const toggle = await req('POST', `/api/maintenances/${maintId}/toggle`);
    assert.equal(toggle.status, 200);
    assert.equal(toggle.json.maintenance.isCurrentlyActive, true);

    const checkMaint = await req('POST', `/api/monitors/${httpMonId}/check`);
    assert.equal(checkMaint.json.heartbeat.status, 3); // MAINTENANCE

    // Desactivar mantenimiento y verificar recuperación
    await req('POST', `/api/maintenances/${maintId}/toggle`);
    const checkBack = await req('POST', `/api/monitors/${httpMonId}/check`);
    assert.equal(checkBack.json.heartbeat.status, 1);

    // Configurar Status Page default con el monitor HTTP
    const pages = await req('GET', '/api/status-pages');
    const defaultPage = pages.json.statusPages.find((p) => p.slug === 'default');
    assert.ok(defaultPage);
    await req('PUT', `/api/status-pages/${defaultPage.id}`, {
      monitors: [{ monitor_id: httpMonId, group_name: 'Core' }],
      incident_active: true,
      incident_title: 'Pruebas en curso',
      incident_style: 'info',
    });

    const pub = await fetch(`${baseUrl}/api/status-pages/public/default`);
    assert.equal(pub.status, 200);
    const pubJson = await pub.json();
    assert.equal(pubJson.page.overallStatus, 'operational');
    assert.equal(pubJson.page.groups[0].monitors[0].name, 'API Local');
    assert.equal(pubJson.page.incident.title, 'Pruebas en curso');

    // Probar notificación local
    const notifs = await req('GET', '/api/notifications');
    const localNotif = notifs.json.notifications.find((n) => n.type === 'local');
    assert.ok(localNotif);
    const testNotif = await req('POST', `/api/notifications/${localNotif.id}/test`);
    assert.equal(testNotif.status, 200);
    assert.equal(testNotif.json.ok, true);

    // Métricas reales del sistema
    const sys = await req('GET', '/api/system/stats');
    assert.equal(sys.status, 200);
    assert.ok(sys.json.stats.memory.totalBytes > 0);
    assert.ok(sys.json.stats.cpu.cores >= 1);

    // Exportar respaldo
    const backup = await req('GET', '/api/backup/export');
    assert.equal(backup.status, 200);
    assert.ok(Array.isArray(backup.json.monitors));
    assert.equal(backup.json.monitors.length, 2);

    // --- BITÁCORA DE BACKUPS ---
    const bkList = await req('GET', '/api/backups');
    assert.equal(bkList.status, 200);
    assert.ok(Array.isArray(bkList.json.backups));

    const bkReg = await req('POST', '/api/backups', {
      server_id: serverId,
      database_name: 'db_prueba',
      type: 'manual',
    });
    assert.equal(bkReg.status, 201);
    assert.equal(bkReg.json.backup.database_name, 'db_prueba');
    const bkId = bkReg.json.backup.id;

    // Filtros del listado
    const bkFiltered = await req('GET', '/api/backups?database_name=db_prueba&type=manual');
    assert.equal(bkFiltered.status, 200);
    assert.ok(bkFiltered.json.backups.some((b) => b.id === bkId));

    // Validaciones de la ejecución real (no se abre conexión SSH)
    const bkNoServer = await req('POST', '/api/backups/run', {
      databases: ['db_x'],
      engine: 'postgres',
      db_user: 'postgres',
    });
    assert.equal(bkNoServer.status, 400);

    const bkNoDbs = await req('POST', '/api/backups/run', {
      server_id: serverId,
      databases: [],
      engine: 'postgres',
      db_user: 'postgres',
    });
    assert.equal(bkNoDbs.status, 400);

    const bkNoUser = await req('POST', '/api/backups/run', {
      server_id: serverId,
      databases: ['db_x'],
      engine: 'postgres',
    });
    assert.equal(bkNoUser.status, 400);

    const bkBadEngine = await req('POST', '/api/backups/run', {
      server_id: serverId,
      databases: ['db_x'],
      engine: 'oracle',
      db_user: 'u',
    });
    assert.equal(bkBadEngine.status, 400);

    const bkBadServer = await req('POST', '/api/backups/run', {
      server_id: 999999,
      databases: ['db_x'],
      engine: 'postgres',
      db_user: 'u',
    });
    assert.equal(bkBadServer.status, 404);

    // Borrar un registro de la bitácora
    const bkDel = await req('DELETE', `/api/backups/${bkId}`);
    assert.equal(bkDel.status, 200);
    const bkMissing = await req('DELETE', `/api/backups/${bkId}`);
    assert.equal(bkMissing.status, 404);

    // --- CONTROL DE SERVICIOS (docker / systemd) ---
    const svcPut = await req('PUT', `/api/monitors/${pushMonId}`, {
      service_name: 'kumapanel-no-existe.service',
    });
    assert.equal(svcPut.status, 200);
    assert.equal(svcPut.json.monitor.service_name, 'kumapanel-no-existe.service');

    const svcBadAction = await req('POST', `/api/monitors/${pushMonId}/service`, { action: 'explode' });
    assert.equal(svcBadAction.status, 400);
    assert.ok(svcBadAction.json.error);

    // Monitor HTTP sin service_name → no hay destino que controlar
    const svcNoTarget = await req('POST', `/api/monitors/${httpMonId}/service`, { action: 'start' });
    assert.equal(svcNoTarget.status, 400);

    // Ejecución real en local contra un servicio inexistente → fallo controlado
    const svcRun = await req('POST', `/api/monitors/${pushMonId}/service`, { action: 'start' });
    assert.equal(svcRun.status, 502);
    assert.ok(svcRun.json.ok === false);
    assert.ok(String(svcRun.json.error).length > 0);

    // Logs del servicio (resultado depende del host: sin systemd/docker → 502)
    const svcLogs = await req('GET', `/api/monitors/${pushMonId}/service/logs?lines=50`);
    assert.ok(svcLogs.status === 200 || svcLogs.status === 502, `status inesperado: ${svcLogs.status}`);
    if (svcLogs.status === 200) assert.equal(typeof svcLogs.json.logs, 'string');
    else assert.ok(String(svcLogs.json.error).length > 0);

    const svcLogsNone = await req('GET', `/api/monitors/${httpMonId}/service/logs`);
    assert.equal(svcLogsNone.status, 400);

    // Clonar y pausar
    const cloned = await req('POST', `/api/monitors/${httpMonId}/clone`);
    assert.equal(cloned.status, 201);
    assert.equal(cloned.json.monitor.active, false);

    // Servir HTML principal y status page
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const htmlBody = await htmlRes.text();
    assert.ok(htmlBody.includes('<div id="app">'));
    assert.ok(htmlBody.includes('<title>'));

    const statusHtmlRes = await fetch(`${baseUrl}/status/default`);
    assert.equal(statusHtmlRes.status, 200);
    assert.ok((await statusHtmlRes.text()).includes('status-root'));

    // Logout y login incorrecto/correcto
    await req('POST', '/api/auth/logout');
    cookie = '';
    const badLogin = await req('POST', '/api/auth/login', { username: 'admin', password: 'wrong' });
    assert.equal(badLogin.status, 401);

    const goodLogin = await req('POST', '/api/auth/login', { username: 'admin', password: 'password123' });
    assert.equal(goodLogin.status, 200);
    assert.ok(cookie.startsWith('kuma_session='));
  } finally {
    await app.stop();
    closeDb();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore on Windows locked cleanup
    }
  }
});
