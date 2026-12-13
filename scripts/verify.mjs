import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { createRequire } from 'node:module';
import * as asar from '@electron/asar';
import { verifyBackend, startDesktopProvider } from './verify-backend.mjs';
import { verifyProxyManagement } from './verify-proxy-management.mjs';

const require = createRequire(import.meta.url);
const { getCurrentFuseWire, FuseV1Options } = require('@electron/fuses');
const { HubStore } = require('../desktop/store.cjs');
const { windowsVault } = require('../desktop/encryption.cjs');
const root = path.resolve(import.meta.dirname, '..');
const artifacts = path.join(root, '.artifacts');
const stage = JSON.parse(fs.readFileSync(path.join(artifacts,'stage-manifest.json'),'utf8'));
const suffix = process.platform === 'win32' ? '.exe' : '';
const backend = path.join(stage.resources,'bin',`codex${suffix}`);
const proxy = path.join(stage.resources,'bin',`CLIProxyAPI${suffix}`);
const archive = path.join(stage.resources,'app.asar');
const webviewArchive = path.join(stage.resources,'webview.asar');
const backendOnly = process.argv.includes('--backend-only');
const desktopOnly = process.argv.includes('--desktop-only');
const read = file => JSON.parse(fs.readFileSync(file,'utf8'));
const report = { stage:stage.stage, patchedArchiveSha256:stage.patchedArchiveSha256, backendSha256:stage.backendSha256, proxySha256:stage.proxySha256 };

async function digest(file) {
  const hash=createHash('sha256');
  await pipeline(fs.createReadStream(file),hash);
  return hash.digest('hex');
}

const resolved = fs.realpathSync(stage.stage);
assert(path.relative(fs.realpathSync(path.join(artifacts,'stage')),resolved).split(path.sep).length === 1);
assert.equal(await digest(backend),stage.backendSha256);
assert.equal(await digest(proxy),stage.proxySha256);
if(stage.vaultSha256)assert.equal(await digest(path.join(stage.resources,'bin/axhub-vault.exe')),stage.vaultSha256);
assert.equal(await digest(archive),stage.patchedArchiveSha256);
if(stage.patchedWebviewArchiveSha256)assert.equal(await digest(webviewArchive),stage.patchedWebviewArchiveSha256);
report.proxyManagement=await verifyProxyManagement(proxy);
const fuses = await getCurrentFuseWire(stage.fuseTarget);
assert.equal(fuses[FuseV1Options.EnableEmbeddedAsarIntegrityValidation],48);
for(const [key,value] of Object.entries(stage.originalFuses)) {
  if (key !== String(FuseV1Options.EnableEmbeddedAsarIntegrityValidation)) assert.equal(fuses[key],value,`Unrelated fuse changed: ${key}`);
}
const appPackage=JSON.parse(asar.extractFile(archive,'package.json'));
assert.equal(appPackage.productName,'AXHub');
assert.equal(appPackage.main,'desktop/bootstrap.cjs');
for (const file of ['desktop/bootstrap.cjs','desktop/store.cjs','desktop/node_modules/smol-toml/dist/index.cjs'])
  assert(asar.extractFile(archive,path.normalize(file)).length);
for (const file of [
  'webview/assets/axhub-entry.js','webview/assets/axhub.css','webview/assets/i18n.js',
  'webview/assets/axhub-diff-viewport.js','webview/assets/diff-viewport.js','webview/assets/diff-limits.js',
]) assert(asar.extractFile(stage.patchedWebviewArchiveSha256?webviewArchive:archive,path.normalize(file)).length);
if(stage.patchedWebviewArchiveSha256){
  const {webviewEntry}=JSON.parse(fs.readFileSync(path.join(root,'.build/desktop-patches.json'),'utf8'));
  assert(asar.statFile(webviewArchive,path.normalize(webviewEntry)).size>0);
  for(const file of fs.readdirSync(path.join(root,'desktop/renderer'))){
    if(!/\.(?:js|css|json)$/.test(file))continue;
    const name=`webview/assets/${file}`;
    if(file==='axhub-native-ui.js')assert(asar.extractFile(webviewArchive,path.normalize(name)).toString().includes('org.axhub.desktop.hostModule'));
    else assert.equal(asar.statFile(webviewArchive,path.normalize(name)).size,fs.statSync(path.join(root,'desktop/renderer',file)).size,name);
  }
}
for (const name of ['codex-LICENSE.txt','codex-NOTICE.txt','CLIProxyAPI-LICENSE.txt','rusty-v8-LICENSE.txt','AXHub-NOTICES.md']) {
  assert(fs.statSync(path.join(stage.resources, 'licenses', name)).size > 0, `Bundled notice is missing: ${name}`);
}
if (process.platform === 'win32') {
  const directory = path.join(stage.resources, 'bin');
  const encryption = windowsVault(directory);
  const fixture = `AXHub disposable credential fixture ${randomUUID()}`;
  const protectedValue = encryption.encryptString(fixture);
  assert(!protectedValue.includes(Buffer.from(fixture)), 'Credential plaintext appeared in its protected value');
  assert.equal(windowsVault(directory).decryptString(protectedValue), fixture);
  const damaged = Buffer.from(protectedValue);
  damaged[damaged.length - 1] ^= 0xff;
  assert.throws(() => encryption.decryptString(damaged), 'Credential tampering was accepted');
  report.credentials = { backend: 'windows_dpapi', encryptedAtRest: true, roundtrip: true, tamperRejected: true };
}

const testDir = fs.mkdtempSync(path.join(artifacts,'verify-'));
report.run = testDir;
if (!desktopOnly) {
  const sourceCore=path.join(stage.source,process.platform==='darwin'?'Contents/Resources':'resources',`codex${suffix}`);
  report.backend = await verifyBackend(backend,path.join(testDir,'backend'),fs.existsSync(sourceCore)?sourceCore:null);
  for(const name of ['ls','notebookRead','notebookEdit'])assert.equal(report.backend.claudeLocalTools?.[name],true,
    `The actual Claude-compatible app-server did not verify ${name}`);
}
if (!backendOnly && stage.patchedWebviewArchiveSha256) {
  execFileSync(process.execPath,[path.join(root,'scripts/verify-unix-desktop.mjs')],{cwd:root,stdio:'inherit',windowsHide:true,timeout:115000});
  report.desktop=read(path.join(artifacts,'unix-startup.json'));
  assert.equal(report.desktop.configurations?.length,2,'Verify fresh and existing configurations');
  assert(report.desktop.configurations.every(value=>value.ok&&value.pastSplash&&value.renderer.react&&!value.renderer.splash&&!value.rendererFailures.length));
} else if (!backendOnly) {
  const home=report.backend?.threadId ? path.join(testDir,'backend','home') : path.join(testDir,'home');
  const profile=path.join(testDir,'profile');
  const childReport=path.join(testDir,'desktop.json');
  const fixture=report.backend?.threadId ? await startDesktopProvider(home) : null;
  const probe=net.createServer();
  await new Promise((resolve,reject)=>{probe.once('error',reject);probe.listen(0,'127.0.0.1',resolve);});
  const port=probe.address().port;
  await new Promise(resolve=>probe.close(resolve));
  new HubStore(home,{isEncryptionAvailable:()=>false}).setGatewayPort(port);
  const stdout=fs.createWriteStream(path.join(testDir,'desktop.stdout.log'));
  const stderr=fs.createWriteStream(path.join(testDir,'desktop.stderr.log'));
  const env={...process.env,AXHUB_HOME:home,AXHUB_USER_DATA:profile,AXHUB_SMOKE_REPORT:childReport};
  if (report.backend?.threadId) {
    env.AXHUB_SMOKE_THREAD=report.backend.threadId;
    env.AXHUB_SMOKE_THREAD_TITLE='AXHub fixture memory';
    env.AXHUB_SMOKE_SEND_TEXT='AXHub desktop stream probe';
  }
  for(const key of ['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','OPENAI_API_KEY','CODEX_API_KEY','AXHUB_CONTROL_URL','AXHUB_CONTROL_TOKEN']) delete env[key];
  const child=spawn(stage.executable,['--axhub-smoke-test','--enable-logging=stderr',`--user-data-dir=${profile}`],{cwd:stage.stage,windowsHide:true,stdio:['ignore','pipe','pipe'],env});
  child.stdout.pipe(stdout);child.stderr.pipe(stderr);
  let spawnError;
  child.once('error',error=>{spawnError=error;});
  try {
    const deadline=Date.now()+65_000;
    while(!fs.existsSync(childReport)&&!spawnError&&child.exitCode===null&&Date.now()<deadline) await delay(150);
    if(spawnError)throw spawnError;
    if(!fs.existsSync(childReport)) throw new Error(`Desktop did not produce its UI report (exit ${child.exitCode}). See ${testDir}`);
    report.desktop=read(childReport);
    assert(report.desktop.ok,`${report.desktop.error ?? 'Desktop verification failed'}; evidence: ${testDir}`);
    const deadlineForExit=Date.now()+8_000;
    while(child.exitCode===null&&Date.now()<deadlineForExit) await delay(100);
    assert.equal(child.exitCode,0,`Desktop did not quit cleanly; evidence: ${testDir}`);
    for(const pid of [...report.desktop.backend,report.desktop.gatewayPid].filter(Boolean)) {
      assert.throws(()=>process.kill(pid,0),error=>error.code==='ESRCH',`Owned child ${pid} still running`);
    }
    if (fixture) {
      const request=fixture.requests.find(entry=>entry.protocol==='anthropic_messages');
      assert(request,'The real desktop did not send to its selected native provider');
      assert(JSON.stringify(request.body).includes('AXHub fixture memory'),'Desktop streaming lost the shared transcript');
      assert(report.desktop.streamedConversation,'The desktop did not render the native provider reply');
    }
  } finally {
    if(child.exitCode===null)child.kill();
    child.stdout?.destroy();
    child.stderr?.destroy();
    stdout.end();
    stderr.end();
    await fixture?.close();
  }
}
report.ok=Boolean(report.backend?.ok&&report.desktop?.ok);
fs.writeFileSync(path.join(testDir,'verification.json'),JSON.stringify(report,null,2)+'\n');
if (report.ok) fs.writeFileSync(path.join(artifacts,'smoke-report.json'),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(report,null,2));
