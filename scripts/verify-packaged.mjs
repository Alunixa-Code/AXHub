import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID, createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { HubStore } = require('../desktop/store.cjs');

if (process.platform !== 'win32') {
  throw new Error('Packaged Windows verification is only available on win32');
}

const root = path.resolve(import.meta.dirname, '..');
const artifacts = path.join(root, '.artifacts');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const manifest = JSON.parse(fs.readFileSync(path.join(artifacts, 'release-manifest.json'), 'utf8'));
const byName = name => {
  const item = manifest.artifacts.find(entry => path.basename(entry.file) === name);
  if (!item) throw new Error(`Missing packaged artifact: ${name}`);
  return item;
};

function assertOwnedRun(directory) {
  const relative = path.relative(artifacts, path.resolve(directory));
  assert(relative && !path.isAbsolute(relative) && !relative.startsWith('..'),
    'Verification files must stay in the artifact workspace');
  assert(relative.split(path.sep)[0].startsWith('packaged-verify-'),
    'Only a packaged-verification directory may be removed or uninstalled');
}

async function digest(file) {
  const hash = createHash('sha256');
  await pipeline(fs.createReadStream(file), hash);
  return hash.digest('hex');
}

function existingInstallations() {
  const script = `$ErrorActionPreference='Stop'; $found=@(); foreach($root in @('HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall')) { if(Test-Path -LiteralPath $root) { foreach($key in (Get-ChildItem -LiteralPath $root)) { $item=Get-ItemProperty -LiteralPath $key.PSPath; if($item.DisplayName -match '^AXHub(?: |$)') { $found+=@{uninstall=$item.UninstallString;registry=$key.Name} } } } }; ConvertTo-Json -Compress -InputObject @($found)`;
  return JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
    { encoding: 'utf8', windowsHide: true }).replace(/^\uFEFF/, '').trim());
}

function existingShortcuts() {
  const script = `$ErrorActionPreference='Stop'; $found=@(); $shell=New-Object -ComObject WScript.Shell; foreach($kind in @('Desktop','CommonDesktopDirectory','Programs','CommonPrograms')) { $folder=[Environment]::GetFolderPath($kind); if($folder) { $file=Join-Path $folder 'AXHub.lnk'; if(Test-Path -LiteralPath $file) { $found+=@{file=$file;target=$shell.CreateShortcut($file).TargetPath} } } }; ConvertTo-Json -Compress -InputObject @($found)`;
  return JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
    { encoding: 'utf8', windowsHide: true }).replace(/^\uFEFF/, '').trim());
}

function guardExistingInstallation() {
  for (const entry of existingInstallations()) {
    const executable = /^"([^"]+)"/.exec(entry.uninstall ?? '')?.[1];
    assert(executable, 'An existing AXHub installation has an unrecognized uninstall command');
    assertOwnedRun(path.dirname(executable));
  }
  for (const shortcut of existingShortcuts()) {
    assert(shortcut.target, 'An existing AXHub shortcut has no target');
    assertOwnedRun(path.dirname(shortcut.target));
  }
}

function cleanEnvironment(base, home, profile, report) {
  const env = { ...base, AXHUB_HOME: home, AXHUB_USER_DATA: profile, AXHUB_SMOKE_REPORT: report };
  for (const key of [
    'ELECTRON_RUN_AS_NODE',
    'NODE_OPTIONS',
    'OPENAI_API_KEY',
    'CODEX_API_KEY',
    'AXHUB_CONTROL_URL',
    'AXHUB_CONTROL_TOKEN',
  ]) delete env[key];
  return env;
}

async function runSmoke(executable, runRoot, label) {
  const home = path.join(runRoot, 'home');
  const profile = path.join(runRoot, 'profile');
  const reportFile = path.join(runRoot, 'report.json');
  const stdoutFile = path.join(runRoot, 'stdout.log');
  const stderrFile = path.join(runRoot, 'stderr.log');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(profile, { recursive: true });
  const stdout = fs.createWriteStream(stdoutFile);
  const stderr = fs.createWriteStream(stderrFile);
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  new HubStore(home, { isEncryptionAvailable: () => false }).setGatewayPort(port);
  const child = spawn(
    executable,
    ['--axhub-smoke-test', '--enable-logging=stderr', `--user-data-dir=${profile}`],
    {
      cwd: root,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: cleanEnvironment(process.env, home, profile, reportFile),
    },
  );
  child.stdout.pipe(stdout);
  child.stderr.pipe(stderr);
  let spawnError;
  child.once('error', error => { spawnError = error; });
  try {
    const deadline = Date.now() + 120_000;
    while (!fs.existsSync(reportFile) && !spawnError && child.exitCode === null && Date.now() < deadline) {
      await delay(200);
    }
    if (spawnError) throw spawnError;
    if (!fs.existsSync(reportFile)) throw new Error(`${label} did not produce a smoke report`);
    const report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
    assert(report.ok, `${label} smoke failed: ${report.error ?? 'unknown error'}`);
    const exitDeadline = Date.now() + 15_000;
    while (child.exitCode === null && Date.now() < exitDeadline) await delay(100);
    if (child.exitCode === null) {
      child.kill();
      await new Promise(resolve => child.once('close', resolve));
      throw new Error(`${label} did not exit cleanly`);
    }
    assert.equal(child.exitCode, 0, `${label} exited with a failure status`);
    for (const pid of [...(report.backend ?? []), report.gatewayPid].filter(Boolean)) {
      try {
        process.kill(pid, 0);
        throw new Error(`${label} left owned child process ${pid} running`);
      } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
    }
    return { label, ok: true, exitCode: child.exitCode, report };
  } finally {
    if (child.exitCode === null) {
      child.kill();
      await new Promise(resolve => child.once('close', resolve));
    }
    child.stdout?.destroy();
    child.stderr?.destroy();
    await Promise.all([closeWritable(stdout), closeWritable(stderr)]);
  }
}

async function closeWritable(stream) {
  if (stream.closed || stream.destroyed) return;
  await new Promise(resolve => {
    stream.once('close', resolve);
    stream.end();
  });
}

async function runInstaller(installer, installRoot) {
  assertOwnedRun(installRoot);
  fs.mkdirSync(installRoot, { recursive: true });
  const child = spawn(installer, ['/currentuser', '/S', `/D=${installRoot}`], {
    cwd: root,
    windowsHide: true,
    stdio: 'ignore',
    env: cleanEnvironment(process.env, path.join(installRoot, 'home'), path.join(installRoot, 'profile'), path.join(installRoot, 'install-report.json')),
  });
  const code = await processExit(child, 'NSIS installer');
  if (code !== 0) throw new Error(`NSIS installer exited with code ${code}`);
  const executable = path.join(installRoot, 'AXHub.exe');
  if (!fs.existsSync(executable)) throw new Error(`NSIS installer did not create ${executable}`);
  return executable;
}

async function processExit(child, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error(`${label} timed out`)); }, 600_000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => { clearTimeout(timer); resolve(code); });
  });
}

async function uninstall(installRoot, runRoot) {
  assertOwnedRun(installRoot);
  assertOwnedRun(runRoot);
  const original = path.join(installRoot, 'Uninstall AXHub.exe');
  if (!fs.existsSync(original)) return false;
  const copy = path.join(runRoot, 'uninstall-test-copy.exe');
  fs.copyFileSync(original, copy);
  const code = await processExit(spawn(copy, ['/currentuser', '/S', `_?=${installRoot}`],
    { cwd: runRoot, windowsHide: true, stdio: 'ignore' }), 'NSIS uninstaller');
  assert.equal(code, 0, 'NSIS uninstaller failed');
  assert(!fs.existsSync(path.join(installRoot, 'AXHub.exe')), 'NSIS uninstaller retained the app');
  assert.equal(existingInstallations().length, 0, 'NSIS uninstall left AXHub registrations');
  assert.equal(existingShortcuts().length, 0, 'NSIS uninstall left AXHub shortcuts');
  return true;
}

const portable = byName(`AXHub-${packageJson.version}-portable-${manifest.arch}.exe`);
const installer = byName(`AXHub-${packageJson.version}-Setup-${manifest.arch}.exe`);
const runRoot = path.join(artifacts, `packaged-verify-${randomUUID()}`);
const portableRoot = path.join(runRoot, 'portable');
const installerRoot = path.join(runRoot, 'installed');
const output = path.join(artifacts, 'packaged-verification.json');
const evidenceRoot = path.join(artifacts, 'packaged-evidence');
fs.mkdirSync(runRoot, { recursive: true });
let results;
let installed;
try {
  guardExistingInstallation();
  for (const item of [portable, installer]) {
    assert.equal(fs.statSync(item.file).size, item.bytes, 'Packaged artifact size changed');
    assert.equal(await digest(item.file), item.sha256, 'Packaged artifact checksum changed');
  }
  const portableResult = await runSmoke(portable.file, portableRoot, 'portable');
  installed = await runInstaller(installer.file, installerRoot);
  for (const [relative, hash] of [
    ['resources/app.asar', manifest.patchedArchiveSha256],
    ...(manifest.patchedWebviewArchiveSha256 ? [['resources/webview.asar',manifest.patchedWebviewArchiveSha256]] : []),
    ['resources/bin/codex.exe', manifest.backendSha256],
    ['resources/bin/CLIProxyAPI.exe', manifest.proxySha256],
    ['resources/bin/axhub-vault.exe', manifest.vaultSha256],
  ]) assert.equal(await digest(path.join(installerRoot, relative)), hash, `Installed payload mismatch: ${relative}`);
  const installerResult = await runSmoke(installed, path.join(runRoot, 'installer'), 'installer');
  const uninstalled = await uninstall(installerRoot, runRoot);
  installed = null;
  assert(uninstalled, 'The temporary installation did not contain its uninstaller');
  results = {
    ok: true,
    portable: { file: portable.file, sha256: portable.sha256, ...portableResult },
    installer: { file: installer.file, sha256: installer.sha256, payloadHashes: true, uninstalled, shortcutsRemoved: true, ...installerResult },
  };
  for (const [name, source] of [['portable', portableRoot], ['installer', path.join(runRoot, 'installer')]]) {
    const destination = path.join(evidenceRoot, name);
    fs.mkdirSync(destination, { recursive: true });
    for (const file of ['report.json','settings.png','oauth-accounts.png','oauth-accounts-live.png','oauth-provider-linked.png','workspace.png','workspace.txt']) {
      if (fs.existsSync(path.join(source, file))) fs.copyFileSync(path.join(source, file), path.join(destination, file));
    }
  }
  fs.writeFileSync(output, JSON.stringify(results, null, 2) + '\n');
} finally {
  if (installed || fs.existsSync(path.join(installerRoot, 'Uninstall AXHub.exe'))) {
    await uninstall(installerRoot, runRoot);
  }
  if (results?.ok && fs.existsSync(runRoot)) {
    assertOwnedRun(fs.realpathSync(runRoot));
    try {
      await fs.promises.rm(runRoot, { recursive: true, force: true, maxRetries: 15, retryDelay: 500 });
      results.cleanup = true;
    } catch (error) {
      results.cleanup = false;
      results.cleanupError = error.message;
      fs.writeFileSync(output, JSON.stringify(results, null, 2) + '\n');
      throw error;
    }
  }
}
fs.writeFileSync(output, JSON.stringify(results, null, 2) + '\n');
console.log(JSON.stringify({ ...results, output }, null, 2));
