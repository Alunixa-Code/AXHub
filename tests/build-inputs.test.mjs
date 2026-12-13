import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';

test('desktop-only baseline restore validates every digest and discards stale backend binaries', t => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'axhub-baseline-')));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const write = (name, data) => {
    const target = path.join(directory, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
  };
  for (const name of ['restore-windows-build-inputs.mjs', 'lib/build-inputs.mjs'])
    write(`scripts/${name}`, fs.readFileSync(new URL(`../scripts/${name}`, import.meta.url)));
  execFileSync('git', ['init', '-q', directory]);
  const files = { 'bin/codex.exe': 'old backend', 'upstream/runtime/resources/app.asar': 'verified desktop',
    'upstream/provenance.json': '{}' };
  const hashes = {};
  for (const [name, content] of Object.entries(files)) {
    write(`.build/${name}`, content);
    hashes[name] = createHash('sha256').update(content).digest('hex');
  }
  write('.build/input-manifest.json', JSON.stringify({ backendFingerprint: 'older-source', hashes }));
  const run = (...args) => spawnSync(process.execPath, ['scripts/restore-windows-build-inputs.mjs', ...args],
    { cwd: directory, encoding: 'utf8', windowsHide: true });
  const strict = run();
  assert.notEqual(strict.status, 0);
  assert(strict.stderr.includes('Cached backend does not match'));
  assert.equal(fs.existsSync(path.join(directory, '.build/bin/codex.exe')), true);
  const desktop = run('--runtime-only');
  assert.equal(desktop.status, 0, desktop.stderr);
  assert.equal(fs.existsSync(path.join(directory, '.build/bin')), false);
  const provenance = JSON.parse(fs.readFileSync(path.join(directory, '.build/upstream/provenance.json')));
  assert.equal(provenance.archiveSha256, hashes['upstream/runtime/resources/app.asar']);
  // Recreate original manifest members, then prove runtime-only never bypasses integrity.
  for (const [name, content] of Object.entries(files)) write(`.build/${name}`, content);
  write('.build/upstream/runtime/resources/app.asar', 'tampered');
  const tampered = run('--runtime-only');
  assert.notEqual(tampered.status, 0);
  assert(tampered.stderr.includes('Build input checksum mismatch'));
  assert.equal(fs.existsSync(path.join(directory, '.build/bin/codex.exe')), true);
  write('.build/upstream/runtime/resources/app.asar', files['upstream/runtime/resources/app.asar']);
  const webview = 'upstream/runtime/resources/webview.asar';
  write(`.build/${webview}`, 'renderer');
  assert.match(run('--runtime-only').stderr, /unverified desktop archive/);
  hashes[webview] = createHash('sha256').update('renderer').digest('hex');
  write('.build/input-manifest.json', JSON.stringify({ hashes }));
  write(`.build/${webview}`, 'invalid');
  assert.match(run('--runtime-only').stderr, /Build input checksum mismatch/);
  fs.unlinkSync(path.join(directory, '.build', webview));
  assert.match(run('--runtime-only').stderr, /Incomplete/);
  assert.equal(fs.existsSync(path.join(directory, '.build/bin/codex.exe')), true);
  write(`.build/${webview}`, 'renderer');
  const split = run('--runtime-only');
  assert.equal(split.status, 0, split.stderr);
  const verified = JSON.parse(fs.readFileSync(path.join(directory,'.build/upstream/provenance.json')));
  assert.equal(verified.webviewSha256, hashes[webview]);
  assert.equal(verified.webviewArchive, path.join(directory, '.build', webview));
});
