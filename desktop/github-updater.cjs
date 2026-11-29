'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { Readable, Transform } = require('node:stream');

const REPOSITORY = 'Alunixa-Code/AXHub';
const REPO_URL = `https://github.com/${REPOSITORY}`;
const DISCORD_URL = 'https://discord.gg/Ch3spfD9';
const MAX_DOWNLOAD_BYTES = 3 * 1024 ** 3;
function newerVersion(candidate, current) {
  const parse = value => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(value)?.slice(1).map(Number);
  const next = parse(candidate), previous = parse(current);
  if (!next || !previous) return false;
  for (let i = 0; i < 3; i++) if (next[i] !== previous[i]) return next[i] > previous[i];
  return false;
}
function safeAsset(asset, platform, arch) {
  if (!asset || !Number.isSafeInteger(asset.id) || asset.id <= 0 || !Number.isSafeInteger(asset.size)
    || asset.size <= 0 || asset.size > MAX_DOWNLOAD_BYTES || !/^[\w.+ -]+$/.test(asset.name)) return false;
  let url;
  try { url = new URL(asset.browser_download_url); } catch { return false; }
  if (url.origin !== 'https://github.com' || !url.pathname.startsWith(`/${REPOSITORY}/releases/download/`)) return false;
  const architecture = arch === 'arm64' ? 'arm64' : 'x64';
  if (!asset.name.toLowerCase().includes(architecture)) return false;
  if (platform === 'win32') return /^AXHub[-\w.+ ]+\.(exe|zip)$/i.test(asset.name)
    && !/(?:blockmap|(?:^|[-_ ])(?:mac|darwin|linux)(?:[-_ ]|$))/i.test(asset.name);
  if (platform === 'darwin') return /\.(dmg|zip)$/i.test(asset.name) && /mac|darwin|dmg/i.test(asset.name);
  return /\.(AppImage|deb|tar\.gz)$/i.test(asset.name);
}
class GitHubUpdater {
  constructor({ version, directory, platform = process.platform, arch = process.arch, fetchImpl = globalThis.fetch, changed = () => {} }) {
    Object.assign(this, { version, directory, platform, arch, fetchImpl, changed });
    this.value = { status: 'idle', repository: REPO_URL, release_url: `${REPO_URL}/releases/latest`, assets: [] };
    this.completed = new Map();
  }
  state() { return structuredClone(this.value); }
  update(value) { Object.assign(this.value, value); this.changed(); return this.state(); }
  async check() {
    if (['checking', 'downloading'].includes(this.value.status)) return this.state();
    this.update({ status: 'checking', progress: null, notes: '', assets: [], file: null });
    try {
      const response = await this.fetchImpl(`https://api.github.com/repos/${REPOSITORY}/releases/latest`, {
        headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': `AXHub/${this.version}` },
        redirect: 'error', signal: AbortSignal.timeout(5000),
      });
      if (response.status===403 && response.headers.get('x-ratelimit-remaining')==='0')
        return this.update({status:'unavailable'});
      if ([401, 403, 404].includes(response.status)) return this.update({ status: 'private' });
      if (!response.ok) throw new Error('GitHub unavailable');
      const raw = await response.text();
      if (raw.length > 1024 * 1024) throw new Error('Release metadata too large');
      const release = JSON.parse(raw);
      if (!/^v?\d+\.\d+\.\d+$/.test(release.tag_name) || release.draft || release.prerelease) throw new Error('Invalid stable release');
      const assets = (release.assets ?? []).filter(asset => safeAsset(asset, this.platform, this.arch))
        .map(asset => ({ id: asset.id, name: asset.name, size: asset.size, url: asset.browser_download_url,
          digest: /^sha256:[a-f0-9]{64}$/i.test(asset.digest ?? '') ? asset.digest.slice(7).toLowerCase() : null }));
      return this.update({
        status: newerVersion(release.tag_name, this.version) ? 'available' : 'current',
        latest: release.tag_name, notes: String(release.body ?? '').slice(0, 64 * 1024), assets,
        release_url: `${REPO_URL}/releases/tag/${encodeURIComponent(release.tag_name)}`,
      });
    } catch { return this.update({ status: 'unavailable' }); }
  }
  async download(id) {
    if (this.value.status === 'downloading') return this.state();
    const asset = this.value.assets.find(asset => asset.id === id);
    if (!asset || !['available', 'downloaded', 'downloadError'].includes(this.value.status)) throw new Error('Select an available release asset');
    const destination = path.join(this.directory, asset.name);
    const temporary = `${destination}.part`;
    this.update({ status: 'downloading', progress: 0, received: 0, total: asset.size, file: null, asset_id: id });
    try {
      await fs.promises.mkdir(this.directory, { recursive: true });
      const response = await this.fetchImpl(asset.url, {
        headers: { 'User-Agent': `AXHub/${this.version}` }, signal: AbortSignal.timeout(15 * 60 * 1000),
      });
      if (!response.ok || !response.body) throw new Error('Download failed');
      let received = 0, last = 0;
      const hash = require('node:crypto').createHash('sha256');
      const meter = new Transform({
        transform: (chunk, _encoding, done) => {
          received += chunk.length;
          if (received > asset.size || received > MAX_DOWNLOAD_BYTES) return done(new Error('Download exceeds advertised size'));
          hash.update(chunk);
          const now = Date.now();
          if (now - last >= 100) {
            last = now;
            this.update({ received, progress: Math.min(99, Math.floor(received / asset.size * 100)) });
          }
          done(null, chunk);
        },
      });
      await pipeline(Readable.fromWeb(response.body), meter, fs.createWriteStream(temporary, { flags: 'wx', mode: 0o600 }));
      if (received !== asset.size || asset.digest && hash.digest('hex') !== asset.digest) throw new Error('Download integrity check failed');
      await fs.promises.rename(temporary, destination);
      this.completed.set(id, destination);
      return this.update({ status: 'downloaded', progress: 100, received, file: destination });
    } catch {
      await fs.promises.rm(temporary, { force: true }).catch(() => {});
      return this.update({ status: 'downloadError', progress: null, file: null });
    }
  }
  downloaded(id) {
    const file = this.completed.get(id);
    if (!file || !fs.existsSync(file)) throw new Error('Download this release asset first');
    return file;
  }
}
module.exports = { GitHubUpdater, REPO_URL, DISCORD_URL, newerVersion, safeAsset };
