import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { decodeMsixPaths } from '../scripts/lib/desktop-archives.mjs';

function temporary(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'axhub-msix-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('MSIX native module paths decode to the exact ASAR paths', t => {
  const root = temporary(t);
  const encoded = 'app/resources/app.asar.unpacked/node_modules/%40worklouder/device-kit-oai/node_modules/%40serialport/bindings-cpp/build/Release/bindings.node';
  fs.mkdirSync(path.dirname(path.join(root, encoded)), { recursive: true });
  fs.writeFileSync(path.join(root, encoded), 'native-module-fixture');
  fs.writeFileSync(path.join(root, 'file%20name.txt'), 'space');
  decodeMsixPaths(root);
  assert.equal(fs.readFileSync(path.join(root, encoded.replaceAll('%40', '@')), 'utf8'), 'native-module-fixture');
  assert.equal(fs.readFileSync(path.join(root, 'file name.txt'), 'utf8'), 'space');
  decodeMsixPaths(root);
});

test('MSIX path decoding rejects traversal and conflicting entries', t => {
  const root = temporary(t);
  fs.writeFileSync(path.join(root, '%2e%2e'), 'invalid');
  assert.throws(() => decodeMsixPaths(root), /Invalid decoded MSIX path/);
  fs.unlinkSync(path.join(root, '%2e%2e'));
  fs.writeFileSync(path.join(root, '%40scope'), 'encoded');
  fs.writeFileSync(path.join(root, '@scope'), 'existing');
  assert.throws(() => decodeMsixPaths(root), /already exists/);
  assert.equal(fs.readFileSync(path.join(root, '@scope'), 'utf8'), 'existing');
});
