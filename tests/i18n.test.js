'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const rootDir = path.resolve(__dirname, '..');

// Entorno mínimo para cargar el módulo de navegador en Node
global.window = {};
global.localStorage = {
  values: {},
  getItem(key) {
    return this.values[key] || null;
  },
  setItem(key, value) {
    this.values[key] = value;
  },
};
global.document = { documentElement: { lang: 'es' }, createTreeWalker: () => ({ nextNode: () => null }) };
global.NodeFilter = { SHOW_TEXT: 4, FILTER_REJECT: 2, FILTER_ACCEPT: 1 };

require('../public/i18n.js');
const I18n = global.window.I18n;

test('i18n: idioma por defecto, cambio y diccionario exacto', () => {
  assert.equal(I18n.getLang(), 'es');
  assert.equal(I18n.t('Caído'), 'Caído');
  assert.equal(I18n.setLang('en'), 'en');
  assert.equal(global.document.documentElement.lang, 'en');
  assert.equal(I18n.t('Caído'), 'Down');
  assert.equal(I18n.t('  Caído  '), '  Down  ');
  assert.equal(I18n.t('Páginas de Estado Públicas'), 'Public Status Pages');
  assert.equal(I18n.t('Notificaciones y Alertas'), 'Notifications & Alerts');
  assert.equal(I18n.t('Verificación en dos pasos'), 'Two-factor authentication');
  assert.equal(I18n.toggle(), 'es');
  assert.equal(I18n.t('Caído'), 'Caído');
  I18n.setLang('en');
});

test('i18n: reglas dinámicas y respeto por contenido del usuario', () => {
  assert.equal(I18n.t('2 monitor(es) incluidos'), '2 monitor(s) included');
  assert.equal(I18n.t('1 de 3 monitores caídos'), '1 of 3 monitors down');
  assert.equal(I18n.t('Se cargaron 5 monitores de ejemplo'), 'Loaded 5 sample monitors');
  assert.equal(I18n.t('Reintento 1/2: Tiempo de espera agotado (15s)'), 'Retry 1/2: Timeout (15s)');
  assert.equal(I18n.t('¡Alerta! "API" está CAÍDO: no responde'), 'Alert! "..." is down: no responde');
  assert.equal(I18n.t('Activo'), 'Active');
  assert.equal(I18n.t('Ubicación'), 'Location');
  assert.equal(I18n.t('Título'), 'Title');
  assert.equal(I18n.t('Descripción'), 'Description');
  assert.equal(I18n.t('Contraseña'), 'Password');
  assert.equal(I18n.t('Automático'), 'Automatic');
  assert.equal(I18n.t('Acción'), 'Action');
  assert.equal(I18n.t('Caídos'), 'Down');
  assert.equal(I18n.t('Distinto de (!=)'), 'Different from (!=)');
  assert.equal(I18n.t('¿Eliminar el monitor?'), 'Delete this monitor?');
  assert.equal(I18n.t('Operativo'), 'Operational');
  assert.equal(I18n.t('Monitor pausado'), 'Monitor paused');
  assert.equal(I18n.t('Uptime (30d)'), 'Uptime (30d)');
  assert.equal(I18n.t('Servidor Producción 01'), 'Servidor Producción 01');
  assert.equal(I18n.t(''), '');
});

test('i18n: translateDOM tolera un DOM vacío y está conectado en las vistas', () => {
  I18n.setLang('en');
  assert.doesNotThrow(() => I18n.translateDOM({ querySelectorAll: () => [] }));
  assert.doesNotThrow(() => I18n.translateDOM(null));

  const indexHtml = fs.readFileSync(path.join(rootDir, 'public/index.html'), 'utf8');
  const statusHtml = fs.readFileSync(path.join(rootDir, 'public/status.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(rootDir, 'public/app.js'), 'utf8');
  const statusJs = fs.readFileSync(path.join(rootDir, 'public/status.js'), 'utf8');

  assert.match(indexHtml, /\/i18n\.js/);
  assert.match(statusHtml, /\/i18n\.js/);
  assert.match(appJs, /window\.I18n\.translateDOM\(appEl\)/);
  assert.match(appJs, /window\.I18n\.translateDOM\(modalRoot\)/);
  assert.match(appJs, /id="toggle-lang"/);
  assert.match(statusJs, /window\.I18n\.translateDOM\(root\)/);
});
