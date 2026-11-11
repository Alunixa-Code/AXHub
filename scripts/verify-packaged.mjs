import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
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
  fs.mkdirSync(installRoot, { recursive: true });
  const child = spawn(installer, ['/S', `/D=${installRoot}`], {
    cwd: root,
    windowsHide: true,
    stdio: 'ignore',
    env: cleanEnvironment(process.env, path.join(installRoot, 'home'), path.join(installRoot, 'profile'), path.join(installRoot, 'install-report.json')),
  });
  const [code] = await new Promise(resolve => child.once('close', (...args) => resolve(args)));
  if (code !== 0) throw new Error(`NSIS installer exited with code ${code}`);
  const executable = path.join(installRoot, 'AXHub.exe');
  if (!fs.existsSync(executable)) throw new Error(`NSIS installer did not create ${executable}`);
  return executable;
}

const portable = byName(`AXHub-${packageJson.version}-portable-x64.exe`);
const installer = byName(`AXHub-${packageJson.version}-Setup-x64.exe`);
const runRoot = path.join(artifacts, `packaged-verify-${randomUUID()}`);
const portableRoot = path.join(runRoot, 'portable');
const installerRoot = path.join(runRoot, 'installed');
fs.mkdirSync(runRoot, { recursive: true });
let results;
try {
  const portableResult = await runSmoke(portable.file, portableRoot, 'portable');
  const installed = await runInstaller(installer.file, installerRoot);
  const installerResult = await runSmoke(installed, path.join(runRoot, 'installer'), 'installer');
  results = {
    ok: true,
    portable: { file: portable.file, sha256: portable.sha256, ...portableResult },
    installer: { file: installer.file, sha256: installer.sha256, ...installerResult },
  };
} finally {
  if (fs.existsSync(runRoot)) fs.rmSync(runRoot, { recursive: true, force: true });
}
const output = path.join(artifacts, 'packaged-verification.json');
fs.writeFileSync(output, JSON.stringify(results, null, 2) + '\n');
console.log(JSON.stringify({ ...results, output }, null, 2));
