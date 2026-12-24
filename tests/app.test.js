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
const {
  buildBackupCommand,
  buildCleanupCommand,
  buildListDatabasesCommand,
  buildSshArgs,
  buildSshCommand,
  encryptSecret,
  decryptSecret,
  shq,
  sanitizeName,
  DEFAULT_REMOTE_DIR,
} = require('../src/backupEngine');
const { computeNextRunAt } = require('../src/backupScheduler');
const { dispatchBackupNotification } = require('../src/notifications');
const { parseDockerLines } = require('../src/dockerDiscovery');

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

test('programador de backups: cifrado, retención, discovery y próximo disparo', () => {
  const secret = 'clave-de-prueba-super-segura';
  const enc = encryptSecret('mi$Pass#2026', secret);
  assert.ok(enc.startsWith('enc:v1:'));
  assert.ok(!enc.includes('mi$Pass#2026'));
  assert.equal(decryptSecret(enc, secret), 'mi$Pass#2026');
  assert.equal(decryptSecret(enc, 'clave-incorrecta'), '');
  assert.equal(encryptSecret('', secret), '');

  const cleanup = buildCleanupCommand({ dir: '/var/backups/kumapanel/srv', ext: 'dump', retentionDays: 14 });
  assert.ok(cleanup.includes("find '/var/backups/kumapanel/srv' -maxdepth 1 -type f -name '*.dump' -mtime +14 -delete"));
  const cleanupGz = buildCleanupCommand({ dir: '/var/backups/kumapanel/srv', ext: 'sql.gz', retentionDays: 7 });
  assert.ok(cleanupGz.includes("*.sql") && cleanupGz.includes("*.sql.gz"));
  assert.equal(buildCleanupCommand({ dir: '/var/backups/kumapanel/srv', ext: 'sql', retentionDays: 0 }), '');

  const myGz = buildBackupCommand({
    engine: 'mysql',
    databaseName: 'shop',
    dbHost: '127.0.0.1',
    dbPort: 3306,
    dbUser: 'root',
    dbPassword: 'pw',
    filePath: '/var/backups/kumapanel/x/shop.sql.gz',
    compress: true,
  });
  assert.ok(myGz.includes('set -o pipefail;'));
  assert.ok(myGz.includes('| gzip -c >'));
  assert.ok(myGz.includes('shop.sql.gz'));

  const pgList = buildListDatabasesCommand({ engine: 'postgres', dbHost: '127.0.0.1', dbPort: 5432, dbUser: 'postgres', dbPassword: 'pw' });
  assert.ok(pgList.includes("PGPASSWORD='pw'"));
  assert.ok(pgList.includes('pg_database'));

  const myList = buildListDatabasesCommand({ engine: 'mysql', dbHost: '127.0.0.1', dbPort: 3306, dbUser: 'root', dbPassword: 'pw' });
  assert.ok(myList.includes("MYSQL_PWD='pw'"));
  assert.ok(myList.includes('SHOW DATABASES'));

  const base = new Date('2026-12-24T10:30:00.000Z');
  const intervalNext = computeNextRunAt({ frequency: 'interval', interval_hours: 6 }, base);
  assert.equal(Date.parse(intervalNext) - base.getTime(), 6 * 3600 * 1000);

  const hourlyNext = computeNextRunAt({ frequency: 'hourly', run_time: '00:15' }, base);
  assert.ok(Date.parse(hourlyNext) > base.getTime());

  const dailyNext = computeNextRunAt({ frequency: 'daily', run_time: '03:00' }, base);
  assert.ok(Date.parse(dailyNext) > base.getTime());

  const weeklyNext = computeNextRunAt({ frequency: 'weekly', day_of_week: 1, run_time: '02:00' }, base);
  assert.ok(Date.parse(weeklyNext) > base.getTime());
  assert.equal(new Date(weeklyNext).getDay(), 1);

  const keyCmd = buildSshCommand({ hostname: '10.0.0.2', ssh_user: 'dev', ssh_port: 22 }, 'echo OK', '');
  assert.equal(keyCmd.bin, 'ssh');
  assert.ok(keyCmd.args.includes('BatchMode=yes'));
  assert.equal(keyCmd.usingPassword, false);

  const pwdCmd = buildSshCommand({ hostname: '10.0.0.2', ssh_user: 'dev', ssh_port: 22 }, 'echo OK', 'secretSSH');
  assert.equal(pwdCmd.bin, 'sshpass');
  assert.equal(pwdCmd.args[0], '-e');
  assert.equal(pwdCmd.args[1], 'ssh');
  assert.equal(pwdCmd.env.SSHPASS, 'secretSSH');
  assert.ok(!pwdCmd.args.join(' ').includes('secretSSH'));
  assert.equal(pwdCmd.usingPassword, true);

  const parsed = parseDockerLines(
    '{"ID":"abc123","Names":"nginx","Image":"nginx:latest","State":"running","Status":"Up 2h","Ports":"0.0.0.0:80->80/tcp"}\n' +
    'not-json\n' +
    '{"ID":"def456","Names":"redis","Image":"redis:7","State":"exited","Status":"Exited (0)","Ports":""}\n'
  );
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].name, 'nginx');
  assert.equal(parsed[0].state, 'running');
  assert.equal(parsed[1].name, 'redis');
  assert.equal(parsed[1].state, 'exited');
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
      ssh_password: 'ssh_secret_value',
    });
    assert.equal(srv.status, 201);
    assert.equal(srv.json.server.has_ssh_password, true);
    assert.equal(srv.json.server.ssh_password_enc, undefined);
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
    const pushMonId = pushMon.json.monitor.id;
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

    // --- TAREAS PROGRAMADAS DE BACKUP ---
    const schCreate = await req('POST', '/api/backup-schedules', {
      name: 'Postgres Diario',
      server_id: serverId,
      engine: 'postgres',
      db_host: '127.0.0.1',
      db_port: 5432,
      db_user: 'postgres',
      db_password: 'secreta_no_exponer',
      databases: ['app_prod', 'analytics'],
      frequency: 'daily',
      run_time: '02:30',
      retention_days: 14,
      enabled: true,
    });
    assert.equal(schCreate.status, 201);
    const sch = schCreate.json.schedule;
    assert.equal(sch.name, 'Postgres Diario');
    assert.equal(sch.has_password, true);
    assert.equal(sch.db_password_enc, undefined);
    assert.equal(sch.db_password, undefined);
    assert.ok(sch.next_run_at);

    const schList = await req('GET', '/api/backup-schedules');
    assert.equal(schList.status, 200);
    assert.ok(schList.json.schedules.some((item) => item.id === sch.id));

    const schUpdate = await req('PUT', `/api/backup-schedules/${sch.id}`, {
      engine: 'mysql',
      db_port: 3306,
      frequency: 'weekly',
      day_of_week: 5,
      retention_days: 30,
    });
    assert.equal(schUpdate.status, 200);
    assert.equal(schUpdate.json.schedule.engine, 'mysql');
    assert.equal(schUpdate.json.schedule.has_password, true); // mantiene contraseña si no se envía una nueva

    const schPause = await req('POST', `/api/backup-schedules/${sch.id}/toggle`);
    assert.equal(schPause.status, 200);
    assert.equal(schPause.json.schedule.enabled, false);
    assert.equal(schPause.json.schedule.next_run_at, null);

    const schResume = await req('POST', `/api/backup-schedules/${sch.id}/toggle`);
    assert.equal(schResume.status, 200);
    assert.equal(schResume.json.schedule.enabled, true);
    assert.ok(schResume.json.schedule.next_run_at);

    const discBad = await req('POST', '/api/backups/discover', {
      server_id: serverId,
      engine: 'oracle',
      db_user: 'sys',
    });
    assert.equal(discBad.status, 400);

    // Notificación de fallo de backup usa los canales por defecto (local)
    let loggedBackupAlert = null;
    await dispatchBackupNotification(
      {
        title: '[Backup fallido] srv-test (MySQL)',
        message: 'Falló db_ventas: Connection refused',
        serverName: 'srv-test',
        engine: 'MySQL',
      },
      (log) => {
        loggedBackupAlert = log;
      }
    );
    assert.ok(loggedBackupAlert);
    assert.equal(loggedBackupAlert.status, 'down');
    assert.equal(loggedBackupAlert.ok, 1);

    const schDel = await req('DELETE', `/api/backup-schedules/${sch.id}`);
    assert.equal(schDel.status, 200);
    assert.equal((await req('DELETE', `/api/backup-schedules/${sch.id}`)).status, 404);

    // --- CONTENEDORES DOCKER POR SERVIDOR ---
    const dcMissing = await req('GET', '/api/servers/999999/docker/containers');
    assert.equal(dcMissing.status, 404);

    const dcBadAction = await req('POST', `/api/servers/${serverId}/docker/action`, {
      container: 'nginx',
      action: 'explode',
    });
    assert.equal(dcBadAction.status, 400);

    const dcBadName = await req('POST', `/api/servers/${serverId}/docker/action`, {
      container: 'bad;rm -rf /',
      action: 'restart',
    });
    assert.equal(dcBadName.status, 400);

    const dcBadLogs = await req('GET', `/api/servers/${serverId}/docker/logs?container=bad;name`);
    assert.equal(dcBadLogs.status, 400);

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
