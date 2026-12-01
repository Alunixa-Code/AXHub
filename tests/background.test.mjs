import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { createBackgroundEditor } from '../desktop/renderer/background-state.js';
import { patchBackgroundCsp, patchBackgroundResponseHeaders } from '../scripts/lib/desktop-integration-patches.mjs';

const require = createRequire(import.meta.url);
const { HubStore, atomicWrite } = require('../desktop/store.cjs');
const { startControl } = require('../desktop/control.cjs');
const { mediaCspHeaders, mediaResponseHeaders, installMediaCsp } = require('../desktop/local-media.cjs');

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'axhub-background-'));
  t.after(async () => {
    const target = fs.realpathSync(directory);
    assert.equal(path.dirname(target), fs.realpathSync(os.tmpdir()));
    assert(path.basename(target).startsWith('axhub-background-'));
    await fs.promises.rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return { directory, store: new HubStore(directory, { isEncryptionAvailable: () => false }) };
}

test('Windows atomic writes retry transient replacement locks and fall back without temporary files', t => {
  const { directory } = fixture(t);
  const file = path.join(directory, 'locked.json'), original = fs.renameSync;
  let attempts = 0;
  const waits = [];
  const renameMock = t.mock.method(fs, 'renameSync', () => {
    attempts++;
    throw Object.assign(new Error('Sharing violation'), { code: ['EPERM', 'EBUSY', 'EACCES'][attempts % 3] });
  });
  atomicWrite(file, 'fallback', { platform: 'win32', wait: ms => waits.push(ms) });
  assert.equal(attempts, 9);
  assert.deepEqual(waits, Array(8).fill(20));
  assert.equal(fs.readFileSync(file, 'utf8'), 'fallback');
  assert(!fs.readdirSync(directory).some(name => name.endsWith('.tmp')));
  attempts = 0;
  waits.length = 0;
  renameMock.mock.mockImplementation((from, to) => {
    if (++attempts < 4) throw Object.assign(new Error('Sharing violation'), { code: 'EPERM' });
    return original(from, to);
  });
  atomicWrite(file, 'retried', { platform: 'win32', wait: ms => waits.push(ms) });
  assert.equal(attempts, 4);
  assert.deepEqual(waits, [20, 20, 20]);
  assert.equal(fs.readFileSync(file, 'utf8'), 'retried');
  assert(!fs.readdirSync(directory).some(name => name.endsWith('.tmp')));
});

test('Unix replacement errors fall back in place without leaving temp files', t => {
  const { directory } = fixture(t);
  const file = path.join(directory, 'configuration.json');
  for (const platform of ['darwin', 'linux']) {
    for (const code of ['EXDEV', 'EPERM', 'EBUSY']) {
      const rename = t.mock.method(fs, 'renameSync', (from, to) => {
        assert.equal(path.dirname(from), path.dirname(to));
        throw Object.assign(new Error('Fixture replacement failure'), {code});
      });
      try {
        atomicWrite(file, code, {platform});
        assert.equal(fs.readFileSync(file, 'utf8'), code);
        assert(!fs.readdirSync(directory).some(name => name.endsWith('.tmp')));
      } finally { rename.mock.restore(); }
    }
  }
});

test('atomic writes propagate non-lock failures and remove temporary files even if fallback fails', t => {
  const { directory } = fixture(t), file = path.join(directory, 'failed.json');
  fs.writeFileSync(file, 'original');
  const write = fs.writeFileSync;
  let attempts = 0;
  const renameMock = t.mock.method(fs, 'renameSync', () => {
    attempts++;
    throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
  });
  assert.throws(() => atomicWrite(file, 'replacement', { platform: 'win32', wait() { assert.fail('No retry for ENOSPC'); } }), /disk full/);
  assert.equal(attempts, 1);
  assert.equal(fs.readFileSync(file, 'utf8'), 'original');
  renameMock.mock.mockImplementation(() => { throw Object.assign(new Error('locked'), { code: 'EACCES' }); });
  t.mock.method(fs, 'writeFileSync', (target, ...args) => {
    if (target === file) throw Object.assign(new Error('destination denied'), { code: 'EACCES' });
    return write(target, ...args);
  });
  assert.throws(() => atomicWrite(file, 'replacement', { platform: 'win32', wait() {} }), /destination denied/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'original');
  assert(!fs.readdirSync(directory).some(name => name.endsWith('.tmp')));
});

test('unchanged catalogues are not rewritten and appearance saves never access the model file', t => {
  const { directory, store } = fixture(t);
  store.saveProvider({ id: 'p', name: 'Provider', base_url: 'https://example.test/v1', protocol: 'responses' });
  const model = { id: 'm', name: 'Model', provider_id: 'p', model: 'test-model', kernel: 'codex' };
  store.saveModel(model);
  const before = fs.statSync(store.catalogFile).mtimeMs;
  let replacements = 0;
  const rename = fs.renameSync, read = fs.readFileSync;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === store.catalogFile) replacements++;
    return rename(from, to);
  });
  store.saveModel(model);
  store.select({ thread_id: '01a20262-3333-7777-aaaa-bb3983e47ec1', model_id: 'm', kernel: 'dsh' });
  store.save();
  assert.equal(replacements, 0);
  assert.equal(fs.statSync(store.catalogFile).mtimeMs, before);
  t.mock.method(fs, 'readFileSync', (file, ...args) => {
    assert.notEqual(file, store.catalogFile, 'Appearance must not even read the model catalogue');
    return read(file, ...args);
  });
  const image = path.join(directory, 'background.png');
  fs.writeFileSync(image, 'fixture');
  for (let blur = 0; blur < 20; blur++) store.saveBackground({ source_path: image, enabled: true, blur, media_url: 'http://ephemeral.invalid' });
  assert.equal(replacements, 0);
  assert(!fs.readFileSync(store.file, 'utf8').includes('ephemeral.invalid'));
  t.mock.restoreAll();
  store.saveModel({ ...model, name: 'Changed model' });
  assert.equal(JSON.parse(fs.readFileSync(store.catalogFile, 'utf8')).models[0].display_name.startsWith('Changed model'), true);
});

test('background editing previews synchronously, debounces 200ms, serializes writes and ignores stale replies', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const previews = [], changes = [], calls = [], errors = [];
  let release;
  const editor = createBackgroundEditor({
    save: background => {
      calls.push(background);
      return new Promise(resolve => { release = () => resolve({ background }); });
    },
    preview: (value, pending) => previews.push({ value, pending }),
    onChange: value => changes.push(value), onError: error => errors.push(error.message),
  });
  editor.load({ blur: 0, overlay_opacity: 42, background_opacity: 100 });
  editor.change({ blur: 4 });
  editor.change({ overlay_opacity: 60 });
  editor.change({ background_opacity: 80 });
  assert.equal(previews.length, 3);
  assert.deepEqual(changes.at(-1), { blur: 4, overlay_opacity: 60, background_opacity: 80 });
  t.mock.timers.tick(199);
  await Promise.resolve();
  assert.equal(calls.length, 0);
  t.mock.timers.tick(1);
  await Promise.resolve();
  assert.equal(calls.length, 1);
  editor.change({ blur: 12 });
  t.mock.timers.tick(200);
  await Promise.resolve();
  assert.equal(calls.length, 1, 'A second write must wait for the first response');
  release();
  for (let i = 0; i < 8; i++) await Promise.resolve();
  assert.equal(calls.length, 2);
  assert.equal(changes.at(-1).blur, 12, 'The first response must not overwrite the current preview');
  release();
  await editor.flush();
  assert.equal(previews.at(-1).pending, false);
  assert.equal(previews.at(-1).value.blur, 12);
  editor.change({ blur: 18 });
  const disposed = editor.dispose();
  for (let i = 0; i < 4; i++) await Promise.resolve();
  assert.equal(calls.length, 3, 'Leaving settings must flush pending edits');
  release();
  await disposed;
  t.mock.timers.tick(1000);
  assert.equal(calls.length, 3);
  assert.deepEqual(errors, []);
});

test('surface overlays migrate old settings, validate independently and never touch the model catalogue', t => {
  const { directory, store } = fixture(t);
  assert.equal(store.state().background.surface_overlay_color, 'auto');
  assert.equal(store.state().background.surface_overlay_opacity, 82);
  const read = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (file, ...args) => {
    assert.notEqual(file, store.catalogFile);
    return read(file, ...args);
  });
  const global = store.state().background.overlay_opacity;
  for (const opacity of [0, 30, 82, 100])
    store.saveBackground({ surface_overlay_color: '#E8DCC0', surface_overlay_opacity: opacity });
  assert.equal(store.state().background.overlay_opacity, global);
  assert.equal(store.state().background.surface_overlay_opacity, 100);
  t.mock.restoreAll();
  const restarted = new HubStore(directory, { isEncryptionAvailable: () => false });
  assert.equal(restarted.state().background.surface_overlay_color, '#E8DCC0');
  assert.equal(restarted.state().background.surface_overlay_opacity, 100);
  for (const opacity of [-1, 101, 1.5, 'nope'])
    assert.throws(() => store.saveBackground({ surface_overlay_opacity: opacity }), /Surface overlay opacity/);
  for (const color of ['red', '#123', '#12345678', 'url(https://invalid.test)'])
    assert.throws(() => store.saveBackground({ surface_overlay_color: color }), /surface overlay color/i);
  store.saveBackground({ surface_overlay_color: 'auto' });
  assert.equal(store.state().background.surface_overlay_opacity, 100);
  const legacy = fs.readFileSync(store.file, 'utf8').replace(/^surface_overlay_(?:color|opacity)\s*=.*\r?\n/gm, '');
  assert(!legacy.includes('surface_overlay_'));
  fs.writeFileSync(store.file, legacy);
  const migrated = new HubStore(directory, { isEncryptionAvailable: () => false });
  assert.equal(migrated.state().background.surface_overlay_color, 'auto');
  assert.equal(migrated.state().background.surface_overlay_opacity, 82);
});

test('local background media serves byte ranges, suffixes and HEAD without exposing arbitrary files or API credentials', async t => {
  const { directory, store } = fixture(t), video = path.join(directory, 'clip 中文 #.webm');
  const bytes = Buffer.from('0123456789abcdef');
  fs.writeFileSync(video, bytes);
  store.saveBackground({ source_path: video, enabled: true });
  const control = await startControl(store);
  t.after(() => control.close());
  const url = store.state().background.media_url;
  assert(url.startsWith(`${control.url}/axhub-media/`));
  assert(!url.includes(control.token));
  assert(!url.includes('clip'));
  let response = await fetch(url);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'video/webm');
  assert.equal(response.headers.get('accept-ranges'), 'bytes');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  for (const [range, expected, contentRange] of [
    ['bytes=2-5', '2345', 'bytes 2-5/16'], ['bytes=12-', 'cdef', 'bytes 12-15/16'],
    ['bytes=-3', 'def', 'bytes 13-15/16'], ['bytes=10-999', 'abcdef', 'bytes 10-15/16'],
  ]) {
    response = await fetch(url, { headers: { Range: range } });
    assert.equal(response.status, 206);
    assert.equal(response.headers.get('content-range'), contentRange);
    assert.equal(await response.text(), expected);
  }
  response = await fetch(url, { method: 'HEAD', headers: { Range: 'bytes=1-3' } });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('content-length'), '3');
  assert.equal(await response.text(), '');
  for (const range of ['bytes=99-', 'bytes=7-2', 'bytes=-0', 'bytes=', 'bytes=0-1,3-4']) {
    response = await fetch(url, { headers: { Range: range } });
    assert.equal(response.status, 416);
    assert.equal(response.headers.get('content-range'), 'bytes */16');
    await response.arrayBuffer();
  }
  assert.equal((await fetch(url, { method: 'POST' })).status, 405);
  assert.equal((await fetch(url, { headers: { Origin: 'https://attacker.invalid' } })).status, 403);
  assert.equal((await fetch(`${url}/../../axhub.config.toml`)).status, 404);
  assert.equal((await fetch(url.replace(/.$/, 'z'))).status, 404);
  assert.equal((await fetch(`${control.url}/runtime?token=${new URL(url).pathname.split('/')[2]}`)).status, 401);
  assert(!fs.readFileSync(store.file, 'utf8').includes('/axhub-media/'));
  const image = path.join(directory, 'next.png');
  fs.writeFileSync(image, 'PNG');
  store.saveBackground({ source_path: image });
  assert.notEqual(store.state().background.media_url, url);
  assert.equal((await fetch(url)).status, 404, 'A previous source must no longer be readable');
});

test('both native CSP layers allow only the local media origin and preserve all unrelated directives', () => {
  const policy = "default-src 'none'; img-src 'self' app: data: https:; media-src 'self' app: blob: https:; script-src 'self'; connect-src https://example.test";
  const html = `<meta http-equiv="Content-Security-Policy" content="${policy}">`;
  const patched = patchBackgroundCsp(html);
  assert.equal(patchBackgroundCsp(patched), patched);
  assert(patched.includes("media-src 'self' app: blob: https: http://127.0.0.1:*"));
  assert(patched.includes("script-src 'self'; connect-src https://example.test"));
  const encoded = patchBackgroundCsp(html.replaceAll("'", '&#39;'));
  assert.equal(encoded, patched, 'HTML entities must not split CSP directives');
  const headers = mediaCspHeaders({ 'content-security-policy': [policy], 'X-Existing': ['kept'] }, 'http://127.0.0.1:12345');
  assert(headers['content-security-policy'][0].includes('http://127.0.0.1:12345'));
  assert(!headers['content-security-policy'][0].includes('127.0.0.1:*'));
  assert.deepEqual(headers['X-Existing'], ['kept']);
  assert.equal(mediaCspHeaders(headers, 'http://127.0.0.1:12345')['content-security-policy'][0], headers['content-security-policy'][0]);
  const protocolHeaders = mediaResponseHeaders({ 'Content-Type': 'text/html', 'Content-Security-Policy': policy }, 'http://127.0.0.1:12345');
  assert.equal(protocolHeaders.get('Content-Type'), 'text/html');
  assert(protocolHeaders.get('Content-Security-Policy').includes('media-src'));
  assert(protocolHeaders.get('Content-Security-Policy').includes('http://127.0.0.1:12345'));
  const anchor = 'let e=new Headers(i.headers);e.set(`Document-Policy`,`include-js-call-stacks-in-crash-reports`)';
  const protocol = patchBackgroundResponseHeaders(anchor);
  assert(protocol.includes('org.axhub.desktop.media-headers'));
  assert.equal(patchBackgroundResponseHeaders(protocol), protocol);
  const app = new EventEmitter(), attached = [];
  const target = { webRequest: { onHeadersReceived: (filter, callback) => attached.push({ filter, callback }) } };
  installMediaCsp({ app, session: { defaultSession: target } }, 'http://127.0.0.1:12345');
  app.emit('session-created', target);
  assert.equal(attached.length, 2);
  assert.deepEqual(attached[0].filter.urls, ['app://-/*']);
  attached[0].callback({ responseHeaders: { 'X-Existing': ['kept'] } }, value => {
    assert(value.responseHeaders['Content-Security-Policy'][0].includes('media-src'));
    assert.deepEqual(value.responseHeaders['X-Existing'], ['kept']);
  });
});
