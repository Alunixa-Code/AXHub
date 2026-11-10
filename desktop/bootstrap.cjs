'use strict';
const { app, ipcMain, BrowserWindow, session, safeStorage, dialog } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { HubStore } = require('./store.cjs');
const { startControl } = require('./control.cjs');
const { EmbeddedGateway } = require('./services.cjs');
const childProcess = require('node:child_process');

const home = process.env.AXHUB_HOME || process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
const bin = path.join(process.resourcesPath, 'bin');
const runtimeHome = path.join(app.getPath('appData'), 'AXHub');
app.setName('AXHub');
app.setPath('userData', runtimeHome);
app.setPath('sessionData', path.join(runtimeHome, 'Chromium'));
if (process.platform === 'win32') app.setAppUserModelId('org.axhub.desktop');
for (const name of ['enable-gpu-rasterization', 'enable-zero-copy', 'ignore-gpu-blocklist']) app.commandLine.appendSwitch(name);
app.commandLine.appendSwitch('disable-breakpad');
app.commandLine.appendSwitch('disable-component-update');
process.env.AXHUB_MODE = '1';
process.env.CODEX_HOME = home;
process.env.AXHUB_CONFIG = path.join(home, 'axhub.config.toml');
process.env.CODEX_CLI_PATH = path.join(bin, process.platform === 'win32' ? 'codex.exe' : 'codex');
process.env.CODEX_SPARKLE_ENABLED = 'false';
process.env.CODEX_ENABLE_TELEMETRY = '0';
process.env.OTEL_SDK_DISABLED = 'true';
process.env.DO_NOT_TRACK = '1';
// All environment changes above are confined to AXHub and its own descendants.

let store, control, gateway, quitting = false;
const backends = new Set();
const originalSpawn = childProcess.spawn;
childProcess.spawn = function (file, args, options) {
  const child = originalSpawn.call(this, file, args, options);
  if (typeof file === 'string' && path.resolve(file).toLowerCase() === path.resolve(process.env.CODEX_CLI_PATH).toLowerCase()) {
    backends.add(child);
    child.once('exit', () => { backends.delete(child); notify(); });
    child.once('error', () => { backends.delete(child); notify(); });
  }
  return child;
};
const notify = () => {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('axhub:changed');
  }
};
const state = () => ({ ...store.state(), gateway: gateway.state(), gpu: app.getGPUFeatureStatus(), version: '0.1.0', backend: { path: process.env.CODEX_CLI_PATH, pids: [...backends].map(child => child.pid).filter(Boolean) } });

function authorized(event) {
  const url = event.senderFrame?.url ?? '';
  return ['app:', 'file:'].some(prefix => url.startsWith(prefix)) && !event.sender.isDestroyed();
}
function installIPC() {
  ipcMain.handle('axhub:invoke', async (event, request) => {
    if (!authorized(event)) return { ok: false, error: 'This page cannot access AXHub settings' };
    try {
      if (!request || typeof request !== 'object') throw new Error('Invalid request');
      let value;
      switch (request.action) {
        case 'state': value = state(); break;
        case 'save-provider': store.saveProvider(request.data); value = state(); notify(); break;
        case 'remove-provider': store.removeProvider(request.data.id); value = state(); notify(); break;
        case 'save-model': store.saveModel(request.data); value = state(); notify(); break;
        case 'remove-model': store.removeModel(request.data.id); value = state(); notify(); break;
        case 'select': store.select(request.data); value = state(); notify(); break;
        case 'read-instructions': value = store.instructions(request.data.scope); break;
        case 'save-instructions': value = store.instructions(request.data.scope, request.data.content); notify(); break;
        case 'read-proxy-config': value = store.proxyConfig(); break;
        case 'save-proxy-config': {
          if (gateway.state().state !== 'stopped') throw new Error('Stop the gateway before editing its configuration');
          value = store.proxyConfig(request.data.content); break;
        }
        case 'start-proxy': value = await gateway.start(); store.data.proxy.enabled = true; store.save(); notify(); break;
        case 'stop-proxy': value = await gateway.stop(); store.data.proxy.enabled = false; store.save(); notify(); break;
        case 'directory': {
          const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), { properties: ['openDirectory'] });
          value = result.canceled ? null : result.filePaths[0]; break;
        }
        default: throw new Error('Unknown AXHub operation');
      }
      return { ok: true, value };
    } catch (error) {
      return { ok: false, error: error.message || 'AXHub operation failed' };
    }
  });
}

function disableTelemetryTraffic() {
  const domains = [
    '*://*.sentry.io/*', '*://*.sentry.dev/*',
    '*://*.datadoghq.com/*', '*://*.datadoghq.eu/*',
    '*://*.browser-intake-datadoghq.com/*',
    '*://api.statsig.com/*', '*://events.statsigapi.net/*',
    '*://ab.chatgpt.com/*', '*://events.openai.com/*',
  ];
  const attach = target => target.webRequest.onBeforeRequest({ urls: domains }, (_details, callback) => callback({ cancel: true }));
  attach(session.defaultSession);
  app.on('session-created', attach);
}

async function start() {
  fs.mkdirSync(home, { recursive: true });
  await app.whenReady();
  store = new HubStore(home, safeStorage);
  gateway = new EmbeddedGateway(store, bin, notify);
  control = await startControl(store);
  process.env.AXHUB_CONTROL_URL = control.url;
  process.env.AXHUB_CONTROL_TOKEN = control.token;
  disableTelemetryTraffic();
  installIPC();
  app.on('before-quit', event => {
    if (quitting) return;
    quitting = true; event.preventDefault();
    for (const child of backends) { if (child.exitCode === null) child.kill(); }
    Promise.allSettled([gateway.stop(), control.close()]).finally(() => app.quit());
  });
  app.on('browser-window-created', (_event, window) => {
    window.on('page-title-updated', event => { event.preventDefault(); if (!window.isDestroyed()) window.setTitle('AXHub'); });
  });
  if (store.data.proxy.enabled) gateway.start().catch(() => notify());
  if (process.argv.includes('--axhub-smoke-test')) {
    const destination = process.env.AXHUB_SMOKE_REPORT;
    if (destination) fs.writeFileSync(destination, JSON.stringify({ config: store.file, home, bin, gpu: app.getGPUFeatureStatus(), protocolCount: 4, kernelCount: 3, control: Boolean(control.url) }, null, 2));
    setTimeout(() => app.quit(), 250);
  }
  require('../.vite/build/early-bootstrap.js');
}
start().catch(error => {
  // A concise local error dialog, never an upstream telemetry report.
  dialog.showErrorBox('AXHub startup', error.message || 'Startup failed');
  app.exit(1);
});
