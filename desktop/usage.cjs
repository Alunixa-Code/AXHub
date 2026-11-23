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
    for (const file of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
      const value = await fs.readFile(file, 'utf8').catch(() => '');
      if (/^[a-f0-9]{32}$/i.test(value.trim())) return value.trim();
    }
  }
  return '';
}
async function installationHash(directory, readIdentity = machineIdentity) {
  const identity = await readIdentity();
  if (identity) return hashIdentity(identity);
  // Persistent random fallback contains no hardware identifiers.
  const file = path.join(directory, 'axhub-installation-id');
  let value = await fs.readFile(file, 'utf8').catch(() => '');
  if (!/^[a-f0-9]{64}$/.test(value)) {
    await fs.mkdir(directory, { recursive: true });
    value = crypto.randomBytes(32).toString('hex');
    try { await fs.writeFile(file, value, { flag: 'wx', mode: 0o600 }); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      value = await fs.readFile(file, 'utf8');
    }
  }
  return hashIdentity(value);
}
async function ping({ directory, version, platform = process.platform, fetchImpl = globalThis.fetch, readIdentity }) {
  try {
    const hwid = await installationHash(directory ?? path.join(os.homedir(), '.axhub'), readIdentity);
    await fetchImpl(`${STATS_URL}/api/ping`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': `AXHub/${version}` }, redirect: 'error',
      body: JSON.stringify({ hwid, version, platform }), signal: AbortSignal.timeout(5000),
    });
  } catch { /* Offline use and startup are unaffected. */ }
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
