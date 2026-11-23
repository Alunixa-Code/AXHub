import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { compactTokenLimit, modelErrors, providerErrors } from '../desktop/renderer/form-logic.js';
import { parse } from 'smol-toml';

const require = createRequire(import.meta.url);
const { HubStore } = require('../desktop/store.cjs');
const provider = { id: 'p', name: 'Provider', base_url: 'https://example.test/v1', protocol: 'responses' };
const model = { id: 'm', name: 'Model', model: 'upstream', provider_id: 'p', kernel: 'codex' };

test('context windows and provider compaction percentages survive TOML, catalogue, restart and live routes', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'axhub-context-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let store = new HubStore(directory, { isEncryptionAvailable: () => false });
  store.saveProvider({ ...provider, auto_compact_percent: 99 });
  store.saveModel({ ...model, context_window: 1000000 });
  const catalogue = () => JSON.parse(fs.readFileSync(store.catalogFile, 'utf8')).models[0];
  assert.equal(catalogue().context_window, 1000000);
  assert.equal(catalogue().max_context_window, 1000000);
  assert.equal(catalogue().effective_context_window_percent, 100);
  assert.equal(catalogue().auto_compact_token_limit, 990000);
  const config = parse(fs.readFileSync(store.file, 'utf8'));
  assert.equal(config.axhub.providers[0].auto_compact_percent, 99);
  assert.equal(config.axhub.models[0].context_window, 1000000);
  store = new HubStore(directory, { isEncryptionAvailable: () => false });
  assert.equal(store.runtime('', 'm').model.context_window, 1000000);
  assert.equal(store.runtime('', 'm').provider.auto_compact_percent, 99);
  store.saveProvider({ ...provider, name: 'Renamed provider' });
  store.saveModel({ ...model, name: 'Renamed model' });
  assert.equal(store.runtime('', 'm').provider.auto_compact_percent, 99);
  assert.equal(store.runtime('', 'm').model.context_window, 1000000);
  store.saveProvider({ ...provider, auto_compact_percent: 1 });
  assert.equal(catalogue().auto_compact_token_limit, 10000);
  store.saveProvider({ ...provider, auto_compact_percent: 100 });
  assert.equal(catalogue().auto_compact_token_limit, 1000000);
  store.saveProvider({ ...provider, auto_compact_percent: 0 });
  assert.equal(catalogue().auto_compact_token_limit, 0);
  store.saveProvider({ ...provider, auto_compact_percent: '' });
  assert.equal(catalogue().auto_compact_token_limit, null);
  assert.equal(store.runtime('', 'm').provider.auto_compact_percent, undefined);
});

test('Node and form validation reject invalid percentages and unsafe, zero or fractional context windows', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'axhub-context-validation-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const store = new HubStore(directory, { isEncryptionAvailable: () => false });
  store.saveProvider(provider);
  for (const context_window of ['', 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, Infinity, '1e999']) {
    assert.throws(() => store.saveModel({ ...model, context_window }), /Context window/);
    assert.equal(modelErrors({ ...model, context_window }, [provider]).context_window, 'invalidContextWindow');
  }
  for (const auto_compact_percent of [-1, 101, 0.5, Infinity, 'no']) {
    assert.throws(() => store.saveProvider({ ...provider, auto_compact_percent }), /percentage/);
    assert.equal(providerErrors({ ...provider, auto_compact_percent }).auto_compact_percent, 'invalidCompactPercent');
  }
  for (const auto_compact_percent of ['', undefined, 0, 1, 99, 100]) {
    assert.equal(providerErrors({ ...provider, auto_compact_percent }).auto_compact_percent, undefined);
  }
  for (const context_window of [1, 128000, 1000000, Number.MAX_SAFE_INTEGER]) {
    store.saveModel({ ...model, context_window });
    assert.equal(modelErrors({ ...model, context_window }, [provider]).context_window, undefined);
  }
  assert.equal(compactTokenLimit(1000000, 99), 990000);
  assert.equal(compactTokenLimit(101, 99), 99);
  assert.equal(compactTokenLimit(Number.MAX_SAFE_INTEGER, 99), 8917127262193581);
  assert.equal(compactTokenLimit(1000000, 0), null);
});
