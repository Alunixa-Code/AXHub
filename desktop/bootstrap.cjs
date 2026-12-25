'use strict';
const electron = require('electron');
const { app, ipcMain, BrowserWindow, session, dialog, shell, clipboard, nativeImage } = electron;
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const smokeReport = process.argv.includes('--axhub-unix-smoke') && process.env.AXHUB_HOME
  && process.env.AXHUB_USER_DATA && process.env.AXHUB_UNIX_SMOKE_REPORT;
const startupChecks=smokeReport?require('./startup-check.cjs').observeRenderers(electron):null;
function traceStartup(phase) {
  diagnostics?.write(`startup ${phase}`);
  if (smokeReport) fs.appendFileSync(`${smokeReport}.phases`, `${phase}\n`);
}
let diagnostics;
traceStartup('bootstrap');
app.whenReady().then(() => traceStartup('electron-ready'));
const { HubStore } = require('./store.cjs');
const { BuiltinProviders } = require('./builtin-providers.cjs');
const { repairSharedHistory } = require('./shared-history.cjs');
const { startControl } = require('./control.cjs');
const { EmbeddedGateway } = require('./services.cjs');
const { selectEncryption } = require('./encryption.cjs');
const { importProjects } = require('./projects.cjs');
const { inspectProvider } = require('./provider-client.cjs');
const { inspectImageGeneration } = require('./imagegen-client.cjs');
const { installMediaCsp, mediaResponseHeaders } = require('./local-media.cjs');
const { instanceNamespace, installWindowsTray } = require('./windows-integration.cjs');
const { schedulePing } = require('./usage.cjs');
const { GitHubUpdater, REPO_URL, DISCORD_URL } = require('./github-updater.cjs');
const childProcess = require('node:child_process');
const productVersion = require('../package.json').version;

const home = process.env.AXHUB_HOME || process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
diagnostics = require('./runtime-log.cjs').createRuntimeLog(home);
diagnostics.write(`launch version=${productVersion} platform=${process.platform} arch=${process.arch}`);
const { accessViolation, detectAstrill, astrillHint } = require('./winsock-diagnostics.cjs');
let latestAccessViolation;
function checkWinsock() {
  latestAccessViolation = { time: Date.now(), result: detectAstrill().then(found => {
    diagnostics.write(`Winsock catalog check: ASProxy64.dll ${found ? 'detected' : 'not confirmed'}`);
    return found;
  }) };
  return latestAccessViolation;
}
function diagnosticLocale() {
  try {
    const state = JSON.parse(fs.readFileSync(path.join(home,'axhub.desktop-state.json'),'utf8').replace(/^\uFEFF/,''));
    const selected = state.localeOverride ?? state['electron-persisted-atom-state']?.localeOverride;
    if (typeof selected === 'string' && selected) return selected;
  } catch { /* First start may have no desktop preferences. */ }
  try { return app.getLocale(); } catch { return 'en'; }
}
globalThis[Symbol.for('org.axhub.desktop.diagnostic')] = async error => {
  const reason = error?.message || 'Startup failed';
  const reportedAccessViolation = /\b(?:3221225477|-1073741819|0xc0000005)\b/i.test(reason);
  // The WebSocket can close before Node delivers the child exit event.
  if (!reportedAccessViolation && !latestAccessViolation) await new Promise(resolve => setTimeout(resolve, 120));
  const recent = latestAccessViolation && Date.now() - latestAccessViolation.time < 5000 ? latestAccessViolation : undefined;
  const check = process.platform === 'win32' && (recent || (reportedAccessViolation && checkWinsock()));
  const advice = check && await check.result ? `\n\n${astrillHint(diagnosticLocale())}` : '';
  return `${reason}${advice}\n\n${diagnostics.details()}\n${diagnostics.file}`;
};
const bin = path.join(process.resourcesPath, 'bin');
const runtimeHome = process.env.AXHUB_USER_DATA || path.join(app.getPath('appData'), 'AXHub');
process.env.CODEX_ELECTRON_USER_DATA_PATH = runtimeHome;
fs.mkdirSync(runtimeHome, { recursive: true });
app.setName('AXHub');
app.setPath('userData', runtimeHome);
app.setPath('sessionData', path.join(runtimeHome, 'Chromium'));
if (process.platform === 'win32') app.setAppUserModelId('org.axhub.desktop');
if(process.platform==='linux'){
  app.setDesktopName('AXHub.desktop');
  app.commandLine.appendSwitch('class','AXHub');
}
process.env.AXHUB_IPC_NAMESPACE = instanceNamespace(runtimeHome);
if (!app.requestSingleInstanceLock({ product: 'AXHub' })) app.exit(0);
for (const name of ['enable-gpu-rasterization', 'enable-zero-copy', 'ignore-gpu-blocklist']) app.commandLine.appendSwitch(name);
app.commandLine.appendSwitch('disable-breakpad');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
process.env.AXHUB_MODE = '1';
process.env.CODEX_HOME = home;
process.env.AXHUB_CONFIG = path.join(home, 'axhub.config.toml');
process.env.CODEX_CLI_PATH = path.join(bin, process.platform === 'win32' ? 'codex.exe' : 'codex');
process.env.CODEX_SPARKLE_ENABLED = 'false';
process.env.CODEX_ENABLE_TELEMETRY = '0';
process.env.OTEL_SDK_DISABLED = 'true';
process.env.DO_NOT_TRACK = '1';
// All environment changes above are confined to AXHub and its own descendants.

let store, control, gateway, updater, builtins, windowsIntegration, historyRepair, historyRepairJob, quitting = false;
function emitActivity(event) {
  if (!event || typeof event.threadId !== 'string' || !/^[a-fA-F0-9-]{32,64}$/.test(event.threadId)) return;
  for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed())
    window.webContents.send('axhub:activity', event);
}
function repairHistory() {
  if (historyRepairJob) return historyRepairJob;
  historyRepairJob = repairSharedHistory(process.env.CODEX_CLI_PATH, home)
    .then(result => { historyRepair = result; notify(); return result; })
    .finally(() => { historyRepairJob = null; });
  return historyRepairJob;
}
const availableModels = {};
const backends = new Set();
const originalSpawn = childProcess.spawn;
childProcess.spawn = function (file, args, options) {
  const ownBackend = typeof file === 'string' && path.resolve(file).toLowerCase() === path.resolve(process.env.CODEX_CLI_PATH).toLowerCase() && Array.isArray(args);
  if (ownBackend) {
    const env = { ...(options?.env ?? process.env), AXHUB_MODE:'1', CODEX_HOME:home, AXHUB_CONFIG:path.join(home, 'axhub.config.toml') };
    env.NO_PROXY = env.no_proxy = [env.NO_PROXY,env.no_proxy,'127.0.0.1','localhost','::1'].filter(Boolean).join(',');
    delete env.AXHUB_CONTROL_URL;
    delete env.AXHUB_CONTROL_TOKEN;
    if (control && args.includes('app-server')) {
      env.AXHUB_CONTROL_URL = control.url;
      env.AXHUB_CONTROL_TOKEN = control.token;
    }
    if (args.includes('app-server')) {
      let remaining=8192;
      for(const provider of store.data.providers){
        const name=provider.key_env,secret=store.providerKey(provider);
        if(!secret||!/^AXHUB_PROVIDER_KEY_[A-F0-9]{24}$/.test(name))continue;
        const size=Buffer.byteLength(name)+Buffer.byteLength(secret)+2;
        if(size>remaining)continue;
        env[name]=secret;
        remaining-=size;
      }
    }
    delete env.OPENAI_API_KEY;
    delete env.CODEX_API_KEY;
    options = { ...options, env };
  }
  const child = originalSpawn.call(this, file, args, options);
  if (ownBackend && args.includes('app-server')) {
    diagnostics.watch(child, code => {
      if (process.platform === 'win32' && accessViolation(code)) checkWinsock();
    });
    backends.add(child);
    child.once('exit', () => { backends.delete(child); notify(); });
    child.once('error', () => { backends.delete(child); notify(); });
  }
  return child;
};
const originalUtilityFork = electron.utilityProcess?.fork;
if (originalUtilityFork) electron.utilityProcess.fork = function (modulePath, args, options) {
  const child = originalUtilityFork.call(this, modulePath, args, options);
  if (control && typeof modulePath === 'string' && path.basename(modulePath) === 'app-server-host.js') {
    child.postMessage({ type:'axhub-private-control', endpoint:control.url, token:control.token,
      binary:process.env.CODEX_CLI_PATH, home, config:path.join(home,'axhub.config.toml') });
  }
  return child;
};
const notify = () => {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('axhub:changed');
  }
};
const state = () => ({ ...store.state(), history_repair: historyRepair, available_models: availableModels, gateway: gateway.state(), gpu: app.getGPUFeatureStatus(), version: productVersion, backend: { path: process.env.CODEX_CLI_PATH, pids: [...backends].map(child => child.pid).filter(Boolean) }, kernels:['codex','claude','dsh','agy','custom'] });

function authorized(event) {
  if (event.sender.isDestroyed() || !event.senderFrame || event.senderFrame.parent) return false;
  let url;
  try { url = new URL(event.senderFrame.url); } catch { return false; }
  return url.protocol === 'app:' && ['-', ''].includes(url.hostname);
}
function installIPC() {
  ipcMain.handle('axhub:invoke', async (event, request) => {
    if (!authorized(event)) return { ok: false, error: 'This page cannot access AXHub settings' };
    try {
      if (!request || typeof request !== 'object') throw new Error('Invalid request');
      let value;
      switch (request.action) {
        case 'builtin-state': value = (builtins ??= new BuiltinProviders(store)).state(request.data.id); break;
        case 'builtin-save': value = (builtins ??= new BuiltinProviders(store)).save(request.data.id, request.data); notify(); break;
        case 'builtin-measure': value = await (builtins ??= new BuiltinProviders(store)).measure(request.data.id); notify(); break;
        case 'builtin-account': value = await (builtins ??= new BuiltinProviders(store)).account(request.data.id); break;
        case 'builtin-models': value = await (builtins ??= new BuiltinProviders(store)).models(request.data.id, request.data.group); break;
        case 'builtin-token': value = await (builtins ??= new BuiltinProviders(store)).editToken(request.data.id, request.data.token); break;
        case 'builtin-sync': value = await (builtins ??= new BuiltinProviders(store)).sync(request.data.id, request.data); notify(); break;
        case 'state': value = state(); break;
        case 'generated-media-url': value = store.generatedMediaUrl(request.data.path); break;
        case 'repair-shared-history': value = await repairHistory(); break;
        case 'about-info': value = { version: productVersion, repository: REPO_URL, discord: DISCORD_URL, qq: '1093394496', update: updater.state() }; break;
        case 'open-about-link': {
          const url = { repository: REPO_URL, discord: DISCORD_URL, release: updater.state().release_url }[request.data.kind];
          if (!url) throw new Error('Unknown external link');
          await shell.openExternal(url); value = true; break;
        }
        case 'copy-contact': clipboard.writeText('1093394496'); value = true; break;
        case 'check-github-update': value = await updater.check(); break;
        case 'github-update-state': value = updater.state(); break;
        case 'download-github-update': value = await updater.download(request.data.id); break;
        case 'show-update-download': shell.showItemInFolder(updater.downloaded(request.data.id)); value = true; break;
        case 'install-github-update': {
          const target = updater.downloaded(request.data.id);
          if (process.platform !== 'win32' || !/\.exe$/i.test(target)) throw new Error('Open the downloaded archive from its folder');
          const result = await dialog.showMessageBox(BrowserWindow.fromWebContents(event.sender), {
            type: 'question', title: 'AXHub', message: String(request.data.message ?? '').slice(0, 1024),
            buttons: [String(request.data.confirm ?? 'Install'), String(request.data.cancel ?? 'Cancel')],
            defaultId: 1, cancelId: 1, noLink: true,
          });
          if (result.response === 0) {
            const error = await shell.openPath(target);
            if (error) throw new Error(error);
          }
          value = result.response === 0; break;
        }
        case 'test-provider':
        case 'fetch-models':
          value = await inspectProvider(store, request.data);
          if (request.action === 'fetch-models' && request.data.id) availableModels[request.data.id] = value.models;
          break;
        case 'test-image-generation':
          value = await inspectImageGeneration(store, request.data);
          break;
        case 'confirm': {
          const result = await dialog.showMessageBox(BrowserWindow.fromWebContents(event.sender), {
            type: 'question', title: 'AXHub', message: String(request.data.message ?? '').slice(0, 4096),
            buttons: [String(request.data.confirm ?? 'Continue'), String(request.data.cancel ?? 'Cancel')],
            defaultId: 1, cancelId: 1, noLink: true,
          });
          value = result.response === 0; break;
        }
        case 'save-provider': store.saveProvider(request.data); value = state(); notify(); break;
        case 'remove-provider': store.removeProvider(request.data.id); value = state(); notify(); break;
        case 'save-model': store.saveModel(request.data); value = state(); notify(); break;
        case 'remove-model': store.removeModel(request.data.id); value = state(); notify(); break;
        case 'save-image-generation': store.saveImageGeneration(request.data); value = state(); notify(); break;
        case 'clear-image-generation': store.clearImageGeneration(); value = state(); notify(); break;
        case 'save-media-provider': store.saveMediaProvider(request.data); value = state(); notify(); break;
        case 'save-media-model': store.saveMediaModel(request.data); value = state(); notify(); break;
        case 'remove-media-model': store.removeMediaModel(request.data.id); value = state(); notify(); break;
        case 'remove-media-provider': store.removeMediaProvider(request.data.id, request.data.kind); value = state(); notify(); break;
        case 'save-media-options': store.saveMediaOptions(request.data); value = state(); notify(); break;
        case 'reorder-models': store.reorderModels(request.data.order); value = state(); notify(); break;
        case 'reset-model-order': store.resetModelOrder(); value = state(); notify(); break;
        case 'save-background': store.saveBackground(request.data); value = state(); notify(); break;
        case 'save-ui-preferences': store.saveUiPreferences(request.data); value = state(); notify(); break;
        case 'save-claude-settings': store.saveClaudeSettings(request.data); value = state(); notify(); break;
        case 'save-developer-settings': store.saveDeveloperSettings(request.data); value = state(); notify(); break;
        case 'save-startup-animation': store.saveStartupAnimation(request.data); value = state(); notify(); break;
        case 'select': store.select(request.data); value = state(); notify(); break;
        case 'register-draft': store.rememberDraft(request.data); value = null; break;
        case 'claim-draft': store.claimDraft(request.data); value = null; break;
        case 'transcribe-audio': value = await require('./transcription.cjs').transcribe(store,request.data); break;
        case 'generate-metadata': value = await require('./metadata.cjs').generateMetadata(store,process.env.CODEX_CLI_PATH,request.data); break;
        case 'read-instructions': value = store.instructions(request.data.scope); break;
        case 'save-instructions': value = store.instructions(request.data.scope, request.data.content); notify(); break;
        case 'read-proxy-config': value = store.proxyConfig(); break;
        case 'save-proxy-port':
          if (!['stopped','failed'].includes(gateway.state().state)) throw new Error('Stop the gateway before changing its port');
          store.setGatewayPort(request.data.port); value = state(); notify(); break;
        case 'connect-gateway-provider': value=store.connectGatewayProvider(); notify(); break;
        case 'save-proxy-config': {
          if (gateway.state().state !== 'stopped') throw new Error('Stop the gateway before editing its configuration');
          value = store.proxyConfig(request.data.content); break;
        }
        case 'start-proxy': value = await gateway.start(); store.data.proxy.enabled = true; store.save(); notify(); break;
        case 'stop-proxy': value = await gateway.stop(); store.data.proxy.enabled = false; store.save(); notify(); break;
        case 'proxy-accounts': value = await gateway.accounts(); break;
        case 'proxy-oauth-pending': value = gateway.oauthSessions(); break;
        case 'proxy-oauth-start': {
          const flow = await gateway.startOAuth(request.data.provider);
          try { await shell.openExternal(flow.url); }
          catch (error) { await gateway.cancelOAuth(flow.state).catch(() => {}); throw error; }
          value = {state:flow.state,provider:flow.provider};
          notify(); break;
        }
        case 'proxy-oauth-status': {
          value = await gateway.oauthStatus(request.data.state);
          if (value.status === 'ok' || value.status === 'error') notify();
          break;
        }
        case 'proxy-oauth-cancel': value = await gateway.cancelOAuth(request.data.state); notify(); break;
        case 'proxy-account-refresh': await gateway.refreshAccount(request.data.name); value = {ok:true}; notify(); break;
        case 'proxy-account-refresh-all': await gateway.refreshAllAccounts(); value = {ok:true}; notify(); break;
        case 'proxy-account-status': await gateway.setAccountDisabled(request.data.name,request.data.disabled); value = {ok:true}; notify(); break;
        case 'proxy-account-weight': await gateway.setAccountWeight(request.data.name,request.data.weight); value = {ok:true}; notify(); break;
        case 'proxy-account-delete': await gateway.deleteAccount(request.data.name,request.data.auth_index); value = {ok:true}; notify(); break;
        case 'proxy-routing-strategy': value = await gateway.routingStrategy(); break;
        case 'proxy-routing-strategy-save':
          {
            const previous=store.data.proxy.strategy;
            const requested=store.setGatewayStrategy(request.data.strategy);
            try{value=await gateway.setRoutingStrategy(requested);}
            catch(error){store.setGatewayStrategy(previous);throw error;}
            notify(); break;
          }
        case 'directory': {
          const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), { properties: ['openDirectory'] });
          value = result.canceled ? null : result.filePaths[0]; break;
        }
        case 'choose-file': {
          const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
            properties: ['openFile'],
            filters: request.data.kind === 'background'
              ? [{ name: 'Background media', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'mp4', 'webm', 'mov'] }]
              : request.data.kind === 'startup' ? [{ name: 'Video', extensions: ['mp4', 'webm', 'mov'] }]
              : [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }],
          });
          value = result.canceled ? null : result.filePaths[0]; break;
        }
        case 'open-path': {
          const target = String(request.data.path ?? '');
          if (!path.isAbsolute(target)) throw new Error('Only absolute paths can be opened');
          value = await shell.openPath(target);
          if (value) throw new Error(value);
          break;
        }
        case 'copy-image': {
          const target = String(request.data.path ?? '');
          if (!path.isAbsolute(target) || !fs.existsSync(target)) throw new Error('Image file is unavailable');
          const image = nativeImage.createFromPath(target);
          if (image.isEmpty()) throw new Error('Image file could not be decoded');
          clipboard.writeImage(image);
          value = { ok: true }; break;
        }
        default: throw new Error('Unknown AXHub operation');
      }
      return { ok: true, value };
    } catch (error) {
      if (/^(?:save-|clear-|remove-|select$|start-proxy$|builtin-(?:save|sync)$)/.test(request?.action ?? '')) {
        const code = error?.code;
        if (typeof code === 'string' && /^E[A-Z0-9]{2,20}$/.test(code)) {
          diagnostics.write(`settings write failed: ${code}`);
          return { ok: false, error: `${code}: ${String(error.syscall || 'write').replace(/[^a-z_]/gi, '')}` };
        }
        diagnostics.write('settings write rejected: validation or storage error');
      }
      return { ok: false, error: error.message || 'AXHub operation failed' };
    }
  });
}

function disableUpstreamTraffic() {
  const domains = [
    '*://*.sentry.io/*', '*://*.sentry.dev/*',
    '*://*.datadoghq.com/*', '*://*.datadoghq.eu/*',
    '*://*.browser-intake-datadoghq.com/*',
    '*://api.statsig.com/*', '*://events.statsigapi.net/*',
    '*://ab.chatgpt.com/*', '*://events.openai.com/*',
    '*://persistent.oaistatic.com/codex-app-prod/*update*',
    '*://persistent.oaistatic.com/codex-app-prod/windows-release.json',
    '*://persistent.oaistatic.com/codex-app-prod/windows-store-update.json',
    '*://persistent.oaistatic.com/codex-app-beta/*update*',
    '*://persistent.oaistatic.com/codex-app-beta/windows-release.json',
    '*://persistent.oaistatic.com/codex-app-beta/windows-store-update.json',
  ];
  const attach = target => target.webRequest.onBeforeRequest({ urls: domains }, (_details, callback) => callback({ cancel: true }));
  attach(session.defaultSession);
  app.on('session-created', attach);
}

async function start() {
  traceStartup('configuration');
  fs.mkdirSync(home, { recursive: true });
  try { importProjects(home); } catch { diagnostics.write('optional project import unavailable'); }
  // Legacy Windows vaults can still require Electron safeStorage.
  await app.whenReady();
  disableUpstreamTraffic();
  traceStartup('store');
  store = new HubStore(home, selectEncryption(electron,bin));
  // Complete migration before the native host can resume and append any shared thread.
  await repairHistory().catch(() => { historyRepair = { failed: true }; });
  traceStartup('history');
  gateway = new EmbeddedGateway(store, bin, notify);
  let downloads;
  try{downloads=app.getPath('downloads');}catch{downloads=path.join(os.homedir(),'Downloads');}
  updater = new GitHubUpdater({ version: productVersion, directory: path.join(downloads, 'AXHub'), changed: notify });
  control = await startControl(store, emitActivity);
  traceStartup('control');
  builtins = new BuiltinProviders(store);
  if (store.data.builtin_providers?.['9527code']) void builtins.measure('9527code').then(notify).catch(() => {});
  globalThis[Symbol.for('org.axhub.desktop.media-headers')] = headers => mediaResponseHeaders(headers, control.url);
  app.whenReady().then(() => installMediaCsp(electron, control.url));
  app.whenReady().then(() => {
    const icon=process.platform==='win32'?'axhub.ico':process.platform==='darwin'?'trayTemplate.png':'axhub.png';
    windowsIntegration = installWindowsTray(electron, path.join(__dirname, 'assets', icon), () => quitting);
  }).catch(startupError);
  installIPC();
  app.whenReady().then(() => schedulePing({ directory: runtimeHome, version: productVersion, log: diagnostics.write })).catch(() => {});
  app.on('before-quit', event => {
    if (quitting) return;
    quitting = true; event.preventDefault();
    Promise.allSettled([...backends].map(async child => {
      if (child.exitCode !== null) return;
      const exited = new Promise(resolve => child.once('exit', resolve));
      if (child.stdin?.writable) child.stdin.end();
      await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 1800))]);
      if (child.exitCode === null) child.kill();
    })).then(() => Promise.allSettled([gateway.stop(), control.close()])).finally(() => {
      windowsIntegration?.dispose(); app.quit();
    });
  });
  app.on('browser-window-created', (_event, window) => {
    traceStartup('window-created');
    window.on('page-title-updated', event => { event.preventDefault(); if (!window.isDestroyed()) window.setTitle('AXHub'); });
  });
  if (store.data.proxy.enabled) gateway.start().catch(() => notify());
}
async function smokeDesktop(reportFile) {
  const evidence = { config: store.file, home, bin, gpu: {}, ui: false, workspace: false, backend: [], gateway: false, oauthAccountsUI:false, oauthGatewayProvider:false };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const expectedThread=process.env.AXHUB_SMOKE_THREAD;
  const expectedTitle=process.env.AXHUB_SMOKE_THREAD_TITLE;
  let smokeWindow;
  try {
    const deadline = Date.now() + 35_000;
    while (Date.now() < deadline) {
      for (const window of BrowserWindow.getAllWindows()) {
        const contents = window.webContents;
        if (contents.isDestroyed() || !contents.getURL().startsWith('app://')) continue;
        try {
          const visible = await contents.executeJavaScript(`Boolean(window.axhubBridge && document.querySelector('.axhub-launch'))`);
          if (visible && backends.size) {
            smokeWindow=window;
            const workspace = await contents.executeJavaScript(`(() => {
              const root = document.getElementById('root');
              return {
                ready: Boolean(root && !root.querySelector('.startup-loader') && root.innerText.trim()
                  && root.querySelector('[contenteditable="true"],textarea')
                  && !/Update required|This version of the app is no longer supported/.test(root.innerText)),
                text: root?.innerText.slice(0, 6000) ?? '',
              };
            })()`);
            if (!workspace.ready) continue;
            if (expectedThread) {
              const shared = await contents.executeJavaScript(`(() => {
                if(document.documentElement.dataset.axhubThread===${JSON.stringify(expectedThread)})return true;
                const title=${JSON.stringify(expectedTitle)};
                const target=[...document.querySelectorAll('#root button,#root a,#root [role="button"]')]
                  .find(el=>el.textContent.trim()===title || el.getAttribute('aria-label')?.includes(title));
                target?.click();
                return false;
              })()`);
              if (!shared) continue;
              evidence.sharedSession=true;
            }
            evidence.workspace = true;
            fs.writeFileSync(path.join(path.dirname(reportFile),'workspace.txt'),workspace.text);
            fs.writeFileSync(path.join(path.dirname(reportFile),'workspace.png'),(await window.capturePage()).toPNG());
            evidence.ui = true;
            evidence.url = contents.getURL();
            evidence.backend = [...backends].map(child => child.pid).filter(Boolean);
            await contents.executeJavaScript(`document.querySelector('.axhub-launch').click()`);
            await wait(300);
            evidence.settings = await contents.executeJavaScript(`Boolean(document.querySelector('.axhub-panel h1')?.textContent)`);
            if (evidence.settings) {
              const capture = await window.capturePage();
              fs.writeFileSync(path.join(path.dirname(reportFile),'settings.png'),capture.toPNG());
              evidence.localized = await contents.executeJavaScript(`(async () => {
                const original = document.documentElement.lang;
                document.documentElement.lang = 'zh-CN';
                await new Promise(r => setTimeout(r, 150));
                const label = document.querySelector('.axhub-panel h1')?.textContent ?? '';
                document.documentElement.lang = original;
                return label.includes('原生协议');
              })()`);
              evidence.oauthAccountsUI=await contents.executeJavaScript(`(async () => {
                const original=document.documentElement.lang;
                document.documentElement.lang='zh-CN';
                await new Promise(resolve=>setTimeout(resolve,180));
                const tab=[...document.querySelectorAll('.axhub-nav-item')]
                  .find(button=>button.textContent.includes('账号'));
                tab?.click();
                await new Promise(resolve=>setTimeout(resolve,180));
                const heading=document.querySelector('.axhub-content h1')?.textContent??'';
                const prompt=document.querySelector('.axhub-content')?.innerText??'';
                document.documentElement.lang=original;
                return heading.includes('OAuth 账号')&&prompt.includes('请先启动内置网关')
                  &&Boolean(document.querySelector('.axhub-content button'));
              })()`);
              if(evidence.oauthAccountsUI)fs.writeFileSync(path.join(path.dirname(reportFile),'oauth-accounts.png'),(await window.capturePage()).toPNG());
            }
            if (expectedThread) {
              evidence.sessionSwitcher=await contents.executeJavaScript(`(async () => {
                document.querySelector('.axhub-close')?.click();
                document.querySelector('.axhub-thread-launch')?.click();
                for(let attempt=0;attempt<40;attempt++){
                  const model=document.querySelector('[name="session_model"]');
                  const kernel=document.querySelector('[name="session_kernel"]');
                  if(model&&kernel){
                    model.value='messages';model.dispatchEvent(new Event('change',{bubbles:true}));
                    kernel.value='claude';
                    document.querySelector('.axhub-binding button')?.click();
                    await new Promise(resolve=>setTimeout(resolve,300));
                    const state=await window.axhubBridge.invoke('state');
                    const selected=state.sessions?.[${JSON.stringify(expectedThread)}];
                    return selected?.model_id==='messages'&&selected?.kernel==='claude';
                  }
                  await new Promise(resolve=>setTimeout(resolve,100));
                }
                return false;
              })()`);
            }
            if (evidence.sessionSwitcher && process.env.AXHUB_SMOKE_SEND_TEXT) {
              evidence.fixturePermission=await contents.executeJavaScript(`(async () => {
                document.querySelector('.axhub-close')?.click();
                const controls=[...document.querySelectorAll('#root button')];
                const permissions=controls.find(el=>/^(请求批准|Ask for approval)$/.test(el.textContent.trim())
                  || /^(更改权限|Change permissions)$/.test(el.getAttribute('aria-label')??''));
                permissions?.click();
                await new Promise(resolve=>setTimeout(resolve,200));
                const choice=[...document.querySelectorAll('[role="menuitem"],[role="menuitemradio"],[role="option"]')]
                  .find(el=>/完全访问权限|Full access/i.test(el.textContent));
                choice?.click();
                await new Promise(resolve=>setTimeout(resolve,200));
                const confirm=[...document.querySelectorAll('[role="dialog"] button')]
                  .find(el=>/^(确认|Confirm|Turn on|使用完整访问权限)$/.test(el.textContent.trim()));
                confirm?.click();
                await new Promise(resolve=>setTimeout(resolve,500));
                return {opened:Boolean(permissions),selected:Boolean(choice),confirmed:Boolean(confirm)};
              })()`);
              const inserted=await contents.executeJavaScript(`(() => {
                const composer=document.querySelector('#root [contenteditable="true"]');
                if(!composer)return false;
                composer.focus();
                const range=document.createRange();range.selectNodeContents(composer);
                const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);
                return document.execCommand('insertText',false,${JSON.stringify(process.env.AXHUB_SMOKE_SEND_TEXT)});
              })()`);
              if (inserted) {
                contents.sendInputEvent({type:'keyDown',keyCode:'ENTER'});
                contents.sendInputEvent({type:'keyUp',keyCode:'ENTER'});
                for(let attempt=0;attempt<120;attempt++){
                  evidence.streamedConversation=await contents.executeJavaScript(`Boolean(document.getElementById('root')?.innerText.includes('AXHub desktop streaming verified'))`);
                  if(evidence.streamedConversation)break;
                  await wait(100);
                }
              }
              fs.writeFileSync(path.join(path.dirname(reportFile),'workspace.png'),(await window.capturePage()).toPNG());
              fs.writeFileSync(path.join(path.dirname(reportFile),'workspace.txt'),await contents.executeJavaScript(`document.getElementById('root')?.innerText ?? ''`));
            }
            break;
          }
        } catch { /* The renderer may still be navigating. */ }
      }
      if (evidence.ui && evidence.settings && evidence.backend.length) break;
      await wait(400);
    }
    evidence.gpu = app.getGPUFeatureStatus();
    const gatewayState = await gateway.start();
    evidence.gateway = gatewayState.state === 'running';
    evidence.gatewayPid = gatewayState.pid;
    if(evidence.gateway&&smokeWindow&&!smokeWindow.isDestroyed()){
      evidence.oauthAccountsGateway=await smokeWindow.webContents.executeJavaScript(`(async () => {
        if(!document.querySelector('.axhub-panel[open]'))document.querySelector('.axhub-launch')?.click();
        for(let attempt=0;attempt<40&&!document.querySelector('.axhub-panel[open]');attempt++)
          await new Promise(resolve=>setTimeout(resolve,100));
        if(!document.querySelector('.axhub-panel[open]'))return false;
        const original=document.documentElement.lang;
        document.documentElement.lang='zh-CN';
        await new Promise(resolve=>setTimeout(resolve,150));
        const tab=[...document.querySelectorAll('.axhub-nav-item')]
          .find(button=>button.textContent.includes('账号'));
        tab?.click();
        for(let attempt=0;attempt<40;attempt++){
          await new Promise(resolve=>setTimeout(resolve,100));
          const text=document.querySelector('.axhub-content')?.innerText??'';
          const provider=document.querySelector('[name="oauth-provider"]');
          const strategy=document.querySelector('[name="pool-strategy"]');
          if(text.includes('尚未连接 OAuth 账号')&&provider&&strategy){
            await new Promise(resolve=>setTimeout(resolve,250));
            const stableText=document.querySelector('.axhub-content')?.innerText??'';
            const stableProvider=document.querySelector('[name="oauth-provider"]');
            const stableStrategy=document.querySelector('[name="pool-strategy"]');
            const state=await window.axhubBridge.invoke('state');
            return state.gateway.state==='running'
              &&stableText.includes('尚未连接 OAuth 账号')&&stableText.includes('账号池路由')
              &&Boolean(stableProvider)&&Boolean(stableStrategy)
              &&[...stableStrategy.options].some(option=>option.value==='weighted-round-robin');
          }
        }
        document.documentElement.lang=original;
        return false;
      })()`);
      evidence.oauthGatewayProvider=await smokeWindow.webContents.executeJavaScript(`(async () => {
        const button=[...document.querySelectorAll('.axhub-content button')]
          .find(item=>item.textContent.includes('添加网关到模型'));
        if(!button)return false;
        button.click();
        for(let attempt=0;attempt<40;attempt++){
          await new Promise(resolve=>setTimeout(resolve,100));
          const state=await window.axhubBridge.invoke('state');
          const provider=state.providers.find(item=>item.id==='axhub-gateway');
          if(provider)return provider.protocol==='responses'
            &&provider.base_url===\`http://127.0.0.1:\${state.gateway.port}/v1\`
            &&provider.has_key===true
            &&!Object.hasOwn(provider,'api_key')
            &&document.querySelector('.axhub-content h1')?.textContent.includes('选择合适的内核');
        }
        return false;
      })()`);
      if(evidence.oauthGatewayProvider){
        evidence.oauthGatewayModelSelection=await smokeWindow.webContents.executeJavaScript(`(async () => {
          const add=[...document.querySelectorAll('.axhub-content button')]
            .find(button=>button.textContent.trim()==='添加模型');
          add?.click();
          for(let attempt=0;attempt<30;attempt++){
            await new Promise(resolve=>setTimeout(resolve,100));
            const provider=document.querySelector('.axhub-form [name="provider_id"]');
            if(provider){
              const connected=[...provider.options].some(option=>option.value==='axhub-gateway');
              return connected;
            }
          }
          return false;
        })()`);
        if(evidence.oauthGatewayModelSelection)fs.writeFileSync(path.join(path.dirname(reportFile),'oauth-provider-linked.png'),(await smokeWindow.capturePage()).toPNG());
        await smokeWindow.webContents.executeJavaScript(`document.querySelector('.axhub-edit-footer .quiet')?.click()`);
      }
      if(evidence.oauthAccountsGateway)fs.writeFileSync(path.join(path.dirname(reportFile),'oauth-accounts-live.png'),(await smokeWindow.capturePage()).toPNG());
    }
    evidence.ok = Boolean(evidence.workspace && evidence.settings && evidence.localized && evidence.oauthAccountsUI && evidence.ui && evidence.backend.length && evidence.gateway
      && evidence.oauthAccountsGateway && evidence.oauthGatewayProvider && evidence.oauthGatewayModelSelection
      && (!expectedThread || (evidence.sharedSession && evidence.sessionSwitcher)));
    if (process.env.AXHUB_SMOKE_SEND_TEXT && !evidence.streamedConversation) {
      evidence.ok=false;
      evidence.error='The desktop composer did not render its native streaming response';
    }
    if (!evidence.ok) evidence.error ??= 'The packaged window, settings panel, backend or gateway was not ready';
  } catch (error) {
    evidence.ok = false;
    evidence.error = error.message;
  } finally {
    fs.writeFileSync(reportFile, JSON.stringify(evidence,null,2)+'\n');
    app.quit();
  }
}
async function startupError(error) {
  // A concise local error dialog, never an upstream telemetry report.
  if (smokeReport) {
    fs.writeFileSync(smokeReport, JSON.stringify({ok:false,error:error.stack ?? error.message}));
  } else if (process.argv.includes('--axhub-smoke-test') && process.env.AXHUB_SMOKE_REPORT) {
    fs.writeFileSync(process.env.AXHUB_SMOKE_REPORT,JSON.stringify({ok:false,error:error.message}));
  } else {
    dialog.showErrorBox('AXHub startup', await globalThis[Symbol.for('org.axhub.desktop.diagnostic')](error));
  }
  app.exit(1);
}
const startup = start();
globalThis[Symbol.for('org.axhub.desktop.startup')] = startup;
try {
  // The copied preload must register its local schemes synchronously, before ready.
  require(`../${require('../package.json').axhubUpstreamMain}`);
  traceStartup('host-required');
  startup.then(async () => {
    traceStartup('startup-complete');
    if(process.argv.includes('--axhub-unix-smoke')&&process.env.AXHUB_UNIX_SMOKE_REPORT&&process.env.AXHUB_HOME&&process.env.AXHUB_USER_DATA){
      await app.whenReady();
      await require('./unix-smoke.cjs').verifyDesktop(electron,process.env.AXHUB_UNIX_SMOKE_REPORT,{store,gateway,startupChecks});
      return;
    }
    const benchmark = process.argv.includes('--axhub-diff-benchmark') && process.env.AXHUB_DIFF_BENCHMARK_REPORT
      && process.env.AXHUB_DIFF_BENCHMARK_FIXTURES && process.env.AXHUB_HOME && process.env.AXHUB_USER_DATA;
    if (benchmark) {
      await app.whenReady();
      await require('./diff-benchmark.cjs').benchmarkDesktop({
        app, BrowserWindow, backends, version: productVersion,
        reportFile: process.env.AXHUB_DIFF_BENCHMARK_REPORT,
        fixtureFile: process.env.AXHUB_DIFF_BENCHMARK_FIXTURES,
      });
      return;
    }
    const smoke = process.argv.includes('--axhub-smoke-test') && process.env.AXHUB_SMOKE_REPORT && process.env.AXHUB_HOME && process.env.AXHUB_USER_DATA;
    if (smoke) { await app.whenReady(); await smokeDesktop(process.env.AXHUB_SMOKE_REPORT); }
  }).catch(startupError);
} catch(error) { startupError(error); }
