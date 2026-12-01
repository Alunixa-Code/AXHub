'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');

const STATS_URL = 'https://axhub-stats.alunixa.art';
const APP_SALT = 'AXHub:installation-count:v1:2397b1a9';
const command = (file, args) => new Promise(resolve => {
  execFile(file, args, { timeout: 1800, windowsHide: true, maxBuffer: 64 * 1024 },
    (error, stdout) => resolve(error ? '' : stdout));
});
function hashIdentity(identity) {
  const normalized = String(identity).trim().toLowerCase();
  if (!normalized) throw new Error('Installation identity unavailable');
  return crypto.createHash('sha256').update(`${APP_SALT}\0${normalized}`).digest('hex');
}
async function machineIdentity(platform = process.platform) {
  if (platform === 'win32') {
    const output = await command('reg.exe', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid', '/reg:64']);
    return output.match(/MachineGuid\s+REG_SZ\s+([a-f0-9-]{32,36})/i)?.[1] ?? '';
  }
  if (platform === 'darwin') {
    const output = await command('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice']);
    return output.match(/"IOPlatformUUID"\s*=\s*"([a-f0-9-]+)"/i)?.[1] ?? '';
  }
  if (platform === 'linux') {
    for (const file of ['/etc/machine-id', '/var/lib/dbus/machine-id', '/sys/class/dmi/id/product_uuid']) {
      const value = await fs.readFile(file, 'utf8').catch(() => '');
      const id = value.trim();
      if (/^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.test(id)) return id;
    }
  }
  return '';
}
async function installationHash(directory, readIdentity = machineIdentity, platform = process.platform) {
  const identity = await Promise.resolve().then(() => readIdentity(platform)).catch(() => '');
  if (String(identity ?? '').trim()) return hashIdentity(identity);
  // Persistent random fallback contains no hardware identifiers.
  const file = path.join(directory, 'axhub-installation-id');
  const legacy = await fs.readFile(file, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return '';
  });
  if (/^[a-f0-9]{64}$/i.test(legacy.trim())) return hashIdentity(legacy);
  // Keep the legacy file intact and use a separate durable fallback if it is corrupt.
  const installationFile = path.join(directory, 'installation_id');
  await fs.mkdir(directory, { recursive: true });
  try { await fs.writeFile(installationFile, crypto.randomUUID(), { flag: 'wx', mode: 0o600 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  return hashIdentity(await fs.readFile(installationFile, 'utf8'));
}
async function ping({ directory, version, platform = process.platform, fetchImpl = globalThis.fetch, readIdentity, log = () => {} }) {
  try {
    const hwid = await installationHash(directory ?? path.join(os.homedir(), '.axhub'), readIdentity, platform);
    const response = await fetchImpl(`${STATS_URL}/api/ping`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': `AXHub/${version}` }, redirect: 'error',
      body: JSON.stringify({ hwid, version, platform }), signal: AbortSignal.timeout(5000),
    });
    if (response?.ok === false) log(`usage ping HTTP ${Number(response.status) || 0}`);
  } catch (error) {
    const code = error?.cause?.code ?? error?.code ?? error?.name;
    log(`usage ping failed: ${/^(?:E[A-Z0-9]{2,20}|TimeoutError|AbortError)$/.test(code) ? code : 'network or identity error'}`);
  }
}
let scheduled = false;
function schedulePing(options) {
  if (scheduled || process.env.AXHUB_DISABLE_USAGE === '1'
    || process.argv.some(arg => arg.startsWith('--axhub-'))) return;
  scheduled = true;
  const timer = setTimeout(() => { void ping(options); }, 1500);
  timer.unref?.();
}
module.exports = { STATS_URL, hashIdentity, installationHash, machineIdentity, ping, schedulePing };
