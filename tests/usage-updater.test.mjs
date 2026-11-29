import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { patchSidebarBrand } from '../scripts/lib/desktop-ui-patches.mjs';
const require = createRequire(import.meta.url);
const { hashIdentity, installationHash, ping, STATS_URL } = require('../desktop/usage.cjs');
const { GitHubUpdater, REPO_URL, newerVersion } = require('../desktop/github-updater.cjs');
const directory = t => {
  const value = fs.mkdtempSync(path.join(os.tmpdir(), 'axhub-about-'));
  t.after(() => fs.rmSync(value, { recursive: true, force: true }));
  return value;
};
test('usage identity is stable, salted and anonymous with persistent random fallback', async t => {
  const home = directory(t);
  assert.equal(hashIdentity(' Device-ID '), hashIdentity('device-id'));
  assert.notEqual(hashIdentity('device-id'), crypto.createHash('sha256').update('device-id').digest('hex'));
  assert.match(hashIdentity('device-id'), /^[a-f0-9]{64}$/);
  const initial = await installationHash(home, async () => '');
  assert.equal(await installationHash(home, async () => ''), initial);
  assert.equal(await installationHash(home, async () => 'device-id'), hashIdentity('device-id'));
  const requests = [];
  await ping({ directory: home, version: '0.1.10', platform: 'win32', readIdentity: async () => 'device-id',
    fetchImpl: async (url, options) => {
      requests.push({ url, data: JSON.parse(options.body) });
      assert(options.signal instanceof AbortSignal);
      assert.equal(options.redirect, 'error');
      return new Response('{"ok":true}');
    } });
  assert.deepEqual(requests, [{ url: `${STATS_URL}/api/ping`, data: { hwid: hashIdentity('device-id'), version: '0.1.10', platform: 'win32' } }]);
  await assert.doesNotReject(() => ping({ directory: home, version: '0.1.10', readIdentity: async () => { throw Error('hardware unavailable'); } }));
  await assert.doesNotReject(() => ping({ directory: home, version: '0.1.10', readIdentity: async () => 'id',
    fetchImpl: async () => { throw Error('offline'); } }));
});
const release = (assets = []) => ({ tag_name: 'v0.1.11', body: 'Changes\nand fixes', draft: false, prerelease: false, assets });
const content = Buffer.from('fixture installer content');
const asset = {
  id: 123, name: 'AXHub-0.1.11-Setup-x64.exe', size: content.length,
  browser_download_url: `${REPO_URL}/releases/download/v0.1.11/AXHub-0.1.11-Setup-x64.exe`,
  digest: `sha256:${crypto.createHash('sha256').update(content).digest('hex')}`,
};
test('GitHub updater handles private repositories and unavailable networks without credentials', async t => {
  const limited=new GitHubUpdater({version:'0.1.10',directory:directory(t),
    fetchImpl:async()=>new Response('{}',{status:403,headers:{'x-ratelimit-remaining':'0'}})});
  assert.equal((await limited.check()).status,'unavailable');
  for (const status of [401, 403, 404, 500]) {
    const updater = new GitHubUpdater({ version: '0.1.10', directory: directory(t),
      fetchImpl: async (_url, options) => {
        assert(!Object.keys(options.headers).some(key => key.toLowerCase() === 'authorization'));
        return new Response('{}', { status });
      } });
    assert.equal((await updater.check()).status, status === 500 ? 'unavailable' : 'private');
  }
  const updater = new GitHubUpdater({ version: '0.1.10', directory: directory(t), fetchImpl: async () => { throw Error('offline'); } });
  assert.equal((await updater.check()).status, 'unavailable');
  assert(newerVersion('v0.1.10', '0.1.9'));
  assert(!newerVersion('v0.1.9', '0.1.10'));
  assert(!newerVersion('v0.1.11-beta', '0.1.10'));
});
test('GitHub update downloads exact platform assets, reports progress and verifies integrity', async t => {
  const changes = [];
  const updater = new GitHubUpdater({ version: '0.1.10', directory: directory(t), platform: 'win32', arch: 'x64',
    changed: () => changes.push(updater.state()), fetchImpl: async (url, options) => {
      assert(options.signal instanceof AbortSignal);
      if (url.includes('api.github.com')) return Response.json(release([asset,
        { ...asset, id: 2, name: '../escape.exe' }, { ...asset, id: 3, browser_download_url: 'https://example.com/evil.exe' },
        { ...asset, id: 4, name: 'AXHub-0.1.11-Setup-arm64.exe' }]));
      return new Response(content);
    } });
  const found = await updater.check();
  assert.equal(found.status, 'available');
  assert.deepEqual(found.assets.map(item => item.id), [123]);
  const downloaded = await updater.download(123);
  assert.equal(downloaded.status, 'downloaded');
  assert.equal(downloaded.progress, 100);
  assert.deepEqual(fs.readFileSync(updater.downloaded(123)), content);
  assert(changes.some(state => state.status === 'downloading'));
  assert(!fs.existsSync(`${downloaded.file}.part`));
  assert.throws(() => updater.downloaded(999));
  await assert.rejects(() => updater.download(999));
});
test('failed update downloads remove partial files and never become runnable', async t => {
  for (const response of [new Response(content.subarray(0, 5)), new Response(Buffer.alloc(content.length, 1))]) {
    const home = directory(t);
    const updater = new GitHubUpdater({ version: '0.1.10', directory: home, platform: 'win32', arch: 'x64',
      fetchImpl: async url => url.includes('api.github.com') ? Response.json(release([asset])) : response });
    await updater.check();
    assert.equal((await updater.download(123)).status, 'downloadError');
    assert.deepEqual(fs.readdirSync(home), []);
    assert.throws(() => updater.downloaded(123));
  }
});
test('sidebar branding replaces the actual native vector wordmark without renaming the Codex kernel', () => {
  const source = 'if(i===`codex`){h=n0o.codex;let e;e=(0,g4.jsx)(Y1o,{"aria-hidden":`true`,className:`h-[1em] w-auto overflow-visible`,"data-no-autosize":!0})}const kernels=[["codex","Codex"]]';
  const patched = patchSidebarBrand(source);
  assert(patched.includes('children:`AXHub`'));
  assert(patched.includes('kernels=[["codex","Codex"]]'));
  assert.equal(patchSidebarBrand(patched), patched);
  assert.throws(() => patchSidebarBrand('changed upstream'), /anchor changed/);
});
