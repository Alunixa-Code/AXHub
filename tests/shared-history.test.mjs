import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import { Rpc } from '../scripts/verify-backend.mjs';

const require = createRequire(import.meta.url);
const { HubStore } = require('../desktop/store.cjs');
const { startControl } = require('../desktop/control.cjs');
const { repairSharedHistory } = require('../desktop/shared-history.cjs');
const { parse, stringify } = require('smol-toml');
const root = path.resolve(import.meta.dirname, '..');
const binary = process.env.AXHUB_TEST_BACKEND || path.join(root, '.build/bin/codex.exe');
const realOfficial = process.env.AXHUB_TEST_OFFICIAL_BACKEND ||
  'C:/Program Files/WindowsApps/OpenAI.Codex_26.1117.4957.0_x64__2p2nqsd0c76g0/app/resources/codex.exe';
const officialBinary = fs.existsSync(realOfficial) ? realOfficial : binary;
const id = '01234567-89ab-cdef-0123-456789abcdef';

test('legacy AXHub bindings migrate into the isolated routing table and survive restart', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'axhub-route-isolation-'));
  try {
    const official = 'model_provider="custom"\nmodel="official-model"\n';
    fs.writeFileSync(path.join(home, 'config.toml'), official);
    let store = new HubStore(home, { isEncryptionAvailable: () => false });
    store.saveProvider({ id: 'p', name: 'Fixture', protocol: 'responses', base_url: 'https://example.com/v1' });
    store.saveModel({ id: 'route', name: 'Route', provider_id: 'p', model: 'actual-model', kernel: 'codex' });
    const legacy = parse(fs.readFileSync(store.file, 'utf8'));
    legacy.axhub.sessions = { [id]: { model_id: 'route', kernel: 'claude' } };
    fs.writeFileSync(store.file, stringify(legacy));
    fs.unlinkSync(store.threadsFile);
    store = new HubStore(home, { isEncryptionAvailable: () => false });
    assert.equal(store.runtime(id, 'different-model').model.kernel, 'claude');
    assert.equal(JSON.parse(fs.readFileSync(store.threadsFile, 'utf8')).threads[id].model_id, 'route');
    assert.equal(parse(fs.readFileSync(store.file, 'utf8')).axhub.sessions, undefined);
    assert.equal(fs.readFileSync(path.join(home, 'config.toml'), 'utf8'), official);
    store = new HubStore(home, { isEncryptionAvailable: () => false });
    assert.equal(store.runtime(id, 'different-model').model.model, 'actual-model');
    const globalConfiguration = fs.readFileSync(store.file);
    const catalogue = fs.readFileSync(store.catalogFile);
    store.select({ thread_id: id, model_id: 'route', kernel: 'dsh' });
    assert.equal(JSON.parse(fs.readFileSync(store.threadsFile, 'utf8')).threads[id].provider_id, 'p');
    assert.equal(JSON.parse(fs.readFileSync(store.threadsFile, 'utf8')).threads[id].kernel, 'dsh');
    assert(fs.readFileSync(store.file).equals(globalConfiguration));
    assert(fs.readFileSync(store.catalogFile).equals(catalogue));
    assert(!JSON.stringify(store.state()).includes('api_key'));
    const legacyThread = '11234567-89ab-cdef-0123-456789abcdef';
    fs.mkdirSync(path.join(home, 'axhub/thread-state'), { recursive: true });
    fs.writeFileSync(path.join(home, 'axhub/thread-state', `${legacyThread}.json`), JSON.stringify({ runtime: { model: 'route' } }));
    assert.equal(store.runtime(legacyThread, 'missing-model').model.model, 'actual-model');
    store.select({ thread_id: legacyThread, model_id: null });
    assert.equal(JSON.parse(fs.readFileSync(store.threadsFile, 'utf8')).threads[legacyThread].inherit, true);
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (to === store.threadsFile) throw Object.assign(new Error('Fixture route replacement failed'), { code: 'EIO' });
      return rename(from, to);
    };
    try {
      assert.throws(() => store.select({ thread_id: id, model_id: 'route', kernel: 'claude' }), /Fixture route replacement failed/);
      assert.equal(store.runtime(id, 'route').model.kernel, 'dsh');
    } finally { fs.renameSync = rename; }
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

function rollouts(home) {
  const output = [];
  const walk = directory => {
    if (!fs.existsSync(directory)) return;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile() && (entry.name.endsWith('.jsonl') || entry.name.endsWith('.jsonl.zst'))) output.push(file);
    }
  };
  walk(path.join(home, 'sessions')); walk(path.join(home, 'archived_sessions'));
  return output;
}
function readRollout(file) {
  const bytes = fs.readFileSync(file);
  return (file.endsWith('.zst') ? zstdDecompressSync(bytes) : bytes).toString('utf8');
}
function assertShared(home, expected) {
  for (const file of rollouts(home)) {
    for (const line of readRollout(file).trim().split('\n')) {
      const record = JSON.parse(line);
      const inspect = value => {
        if (!value || typeof value !== 'object') return;
        for (const [key, nested] of Object.entries(value)) {
          if (key === 'model_provider' || key === 'model_provider_id') assert.notEqual(nested, 'axhub', file);
          if (nested && typeof nested === 'object') inspect(nested);
        }
      };
      if (['session_meta', 'turn_context', 'event_msg'].includes(record.type)) inspect(record.payload);
    }
  }
  const db = new DatabaseSync(path.join(home, 'state_5.sqlite'), { readOnly: true });
  try {
    assert.equal(db.prepare("SELECT count(*) AS n FROM threads WHERE model_provider='axhub'").get().n, 0);
    for (const [thread, provider] of expected)
      assert.equal(db.prepare('SELECT model_provider FROM threads WHERE id=?').get(thread).model_provider, provider);
  } finally { db.close(); }
}
async function closeRpc(rpc) {
  if (!rpc) return;
  const closed = rpc.child.exitCode === null && rpc.child.signalCode === null ? once(rpc.child, 'close') : null;
  await rpc.stop();
  if (closed) await closed;
  if (!rpc.log.closed) { const closed = once(rpc.log, 'close'); rpc.log.destroy(); await closed; }
}

test('shared JSONL and SQLite retain official identity across all kernels, migration and official resume/send', {
  skip: !fs.existsSync(binary), timeout: 180000,
}, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'axhub-shared-history-'));
  const home = path.join(directory, 'home'), workspace = path.join(directory, 'workspace');
  fs.mkdirSync(home); fs.mkdirSync(workspace);
  let rpc, control, ordinal = 0;
  const captured = [];
  const server = http.createServer(async (request, response) => {
    let raw = ''; for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw), responseId = `shared_fixture_${++ordinal}`;
    const geminiModel = request.url.match(/\/models\/([^/:?]+):streamGenerateContent/);
    captured.push({ url: request.url, model: body.model ?? (geminiModel ? decodeURIComponent(geminiModel[1]) : undefined) });
    const send = value => response.write(`data: ${JSON.stringify(value)}\n\n`);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (request.url.endsWith('/responses')) {
      const item = { type: 'message', id: `msg_${ordinal}`, role: 'assistant', content: [{ type: 'output_text', text: 'Shared history fixture reply.' }] };
      send({ type: 'response.created', response: { id: responseId } });
      send({ type: 'response.output_item.added', item: { ...item, content: [] } });
      send({ type: 'response.output_text.delta', delta: 'Shared history fixture reply.', item_id: item.id });
      send({ type: 'response.output_item.done', item });
      send({ type: 'response.completed', response: { id: responseId, status: 'completed',
        usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12,
          input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } });
    } else if (request.url.endsWith('/chat/completions')) {
      send({ id: responseId, choices: [{ index: 0, delta: { content: 'Shared history fixture reply.', reasoning_content: 'Local thought' }, finish_reason: 'stop' }] });
      response.write('data: [DONE]\n\n');
    } else if (request.url.endsWith('/messages')) {
      send({ type: 'message_start', message: { id: responseId, usage: { input_tokens: 10 } } });
      send({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
      send({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Shared history fixture reply.' } });
      send({ type: 'content_block_stop', index: 0 });
      send({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } });
      send({ type: 'message_stop' });
    } else {
      send({ responseId, candidates: [{ index: 0, content: { role: 'model', parts: [{ text: 'Shared history fixture reply.' }] }, finishReason: 'STOP' }] });
    }
    response.end();
  });
  t.after(async () => {
    await closeRpc(rpc);
    if (control) await control.close();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    const target = fs.realpathSync(directory);
    assert.equal(path.dirname(target), fs.realpathSync(os.tmpdir()));
    assert(path.basename(target).startsWith('axhub-shared-history-'));
    await fs.promises.rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/v1`;
  const officialConfig = { model_provider: 'custom', model: 'gpt-5.4', cli_auth_credentials_store: 'ephemeral',
    model_providers: {
      custom: { name: 'Official default fixture', base_url: base, wire_api: 'responses', requires_openai_auth: false },
      original: { name: 'Original conversation fixture', base_url: base, wire_api: 'responses', requires_openai_auth: false },
    } };
  const originalConfig = stringify(officialConfig);
  fs.writeFileSync(path.join(home, 'config.toml'), originalConfig);
  const store = new HubStore(home, { isEncryptionAvailable: () => false });
  const cases = [['responses', 'gpt-5.4'], ['chat_completions', 'deepseek-fixture'],
    ['anthropic_messages', 'claude-sonnet-4-6'], ['gemini_native', 'gemini-3-pro']];
  for (const [protocol, model] of cases) {
    store.saveProvider({ id: protocol, name: protocol, protocol, base_url: base });
    for (const kernel of ['codex', 'claude', 'dsh', 'agy'])
      store.saveModel({ id: `${protocol}-${kernel}`, name: model, model, provider_id: protocol, kernel });
  }
  const axhubConfig = fs.readFileSync(store.file, 'utf8');
  const sharedEnv = { ...process.env, CODEX_HOME: home };
  for (const key of ['AXHUB_MODE', 'AXHUB_CONFIG', 'AXHUB_CONTROL_URL', 'AXHUB_CONTROL_TOKEN', 'OPENAI_API_KEY', 'CODEX_API_KEY']) delete sharedEnv[key];
  let rpcIndex = 0;
  async function start(official = false) {
    await closeRpc(rpc); rpc = null;
    if (officialBinary === binary) fs.writeFileSync(store.file, official ? originalConfig : axhubConfig);
    const env = official ? sharedEnv : { ...sharedEnv, AXHUB_MODE: '1', AXHUB_CONFIG: store.file,
      AXHUB_CONTROL_URL: control.url, AXHUB_CONTROL_TOKEN: control.token };
    rpc = new Rpc(official ? officialBinary : binary, env, workspace, path.join(directory, `backend-${++rpcIndex}.log`));
    await rpc.init();
  }
  async function turn(thread, text, model, extra = {}) {
    const after = rpc.events.length;
    const started = await rpc.call('turn/start', { threadId: thread, model,
      input: [{ type: 'text', text, textElements: [] }], ...extra });
    const done = await rpc.wait('turn/completed', params => params.threadId === thread && params.turn?.id === started.turn.id, after);
    assert.equal(done.turn.status, 'completed', JSON.stringify(done.turn.error));
  }
  await start(true);
  const original = (await rpc.call('thread/start', { cwd: workspace, model: 'gpt-5.4', modelProvider: 'original', ephemeral: false,
    approvalPolicy: 'never', sandbox: 'danger-full-access' })).thread;
  await turn(original.id, 'Preserve original user message.', 'gpt-5.4');
  await closeRpc(rpc); rpc = null;
  control = await startControl(store);
  await start();
  await rpc.call('thread/resume', { threadId: original.id, cwd: workspace, model: 'responses-codex' });
  const expected = [[original.id, 'original']];
  const matrix = [];
  for (const [protocol, model] of cases) for (const kernel of ['codex', 'claude', 'dsh', 'agy']) {
    store.select({ thread_id: original.id, model_id: `${protocol}-${kernel}`, kernel });
    await turn(original.id, `Continue with ${protocol}/${kernel}.`, `${protocol}-${kernel}`, { effort: 'ultra', serviceTier: 'ultrafast' });
    assert.equal(captured.at(-1).model, model);
    assertShared(home, expected);
    matrix.push({ protocol, kernel });
  }
  const created = (await rpc.call('thread/start', { cwd: workspace, model: 'chat_completions-dsh', ephemeral: false,
    approvalPolicy: 'never', sandbox: 'danger-full-access' })).thread;
  const settingsAfter = rpc.events.length;
  await rpc.call('thread/settings/update', { threadId: created.id, model: 'chat_completions-dsh',
    effort: 'ultra', serviceTier: 'ultrafast' });
  await rpc.wait('thread/settings/updated', params => params.threadId === created.id, settingsAfter);
  await turn(created.id, 'New AXHub conversation.', 'chat_completions-dsh', { effort: 'ultra', serviceTier: 'ultrafast' });
  expected.push([created.id, 'custom']);
  assertShared(home, expected);
  await closeRpc(rpc); rpc = null;
  const privateSettings = JSON.parse(fs.readFileSync(path.join(home, 'axhub/thread-state', `${created.id}.json`), 'utf8'));
  assert.equal(privateSettings.runtime.effort ?? privateSettings.runtime.reasoning_effort, 'ultra',
    'Private effort must be persisted before restart');
  assert.equal(privateSettings.runtime.service_tier, 'ultrafast', 'Private speed must be persisted before restart');
  await start();
  const axhubResume = await rpc.call('thread/resume', { threadId: created.id, cwd: workspace, modelProvider: 'axhub' });
  assert.equal(axhubResume.model, 'chat_completions-dsh', 'AXHub must restore its isolated model into the native composer');
  assert.equal(axhubResume.reasoningEffort, 'ultra', 'Private effort must survive shared metadata normalization');
  assert.equal(axhubResume.serviceTier, 'ultrafast', 'Private speed must survive shared metadata normalization');
  await turn(created.id, 'Continue with the isolated route after restart.', undefined);
  assert.equal(captured.at(-1).model, 'deepseek-fixture');
  assertShared(home, expected);
  await closeRpc(rpc); rpc = null;
  await start();
  const explicitResume = await rpc.call('thread/resume', { threadId: created.id, cwd: workspace,
    modelProvider: 'axhub', config: { model_reasoning_effort: 'low' }, serviceTier: null });
  assert.equal(explicitResume.reasoningEffort, 'low', 'Explicit effort must override private resume settings');
  assert.equal(explicitResume.serviceTier, null, 'Explicit speed-off must override private resume settings');
  await closeRpc(rpc); rpc = null;
  await start(true);
  for (const thread of [original, created]) {
    const resumed = await rpc.call('thread/resume', { threadId: thread.id, cwd: workspace });
    assert.equal(resumed.thread.id, thread.id);
    assert.equal(resumed.model, 'gpt-5.4', 'Official resume must work without a model override');
    await turn(thread.id, 'Continue in official Codex.');
    assert.equal(captured.at(-1).url, '/v1/responses');
  }
  assertShared(home, expected);
  await closeRpc(rpc); rpc = null;

  // Reproduce old AXHub metadata pollution without touching any message bytes.
  let contaminated = 0;
  for (const file of rollouts(home)) {
    const before = readRollout(file);
    const lines = before.trimEnd().split('\n').map(line => {
      const item = JSON.parse(line);
      if (item.type === 'session_meta' && item.payload.id === created.id) {
        item.payload.model_provider = 'axhub';
        item.payload.axhub_coexistence_fixture = { source: 'existing-extension', preserve: true };
      }
      if (item.type === 'event_msg' && item.payload.type === 'thread_settings_applied' && item.payload.thread_id === created.id)
        item.payload.thread_settings.model_provider_id = 'axhub';
      return JSON.stringify(item);
    });
    const after = lines.join('\n') + '\n';
    if (after.includes('"model_provider":"axhub"') || after.includes('"model_provider_id":"axhub"')) {
      fs.writeFileSync(file, file.endsWith('.zst') ? zstdCompressSync(Buffer.from(after)) : after); contaminated++;
    }
  }
  assert(contaminated > 0);
  const db = new DatabaseSync(path.join(home, 'state_5.sqlite'));
  db.prepare("UPDATE threads SET model_provider='axhub' WHERE id=?").run(created.id); db.close();
  await start();
  await rpc.call('thread/resume', { threadId: created.id, cwd: workspace, model: 'chat_completions-dsh' });
  const beforeDeferred = new Map(rollouts(home).map(file => [file, fs.readFileSync(file)]));
  const deferred = await repairSharedHistory(binary, home);
  assert(deferred.busy > 0, 'An active rollout writer must defer publication');
  assert.equal(deferred.files_repaired, 0);
  for (const [file, bytes] of beforeDeferred) assert(fs.readFileSync(file).equals(bytes));
  await turn(created.id, 'Continue while repair is deferred.', 'chat_completions-dsh');
  await closeRpc(rpc); rpc = null;
  const legacyIndex = new DatabaseSync(path.join(home, 'state_5.sqlite'));
  legacyIndex.prepare("UPDATE threads SET model_provider='axhub' WHERE id=?").run(created.id); legacyIndex.close();
  // The official client's SQLite path can point to a compressed sibling.
  const immutableRollout = randomUUID();
  let renamedRollout;
  for (const file of rollouts(home)) {
    if (file.endsWith('.zst')) continue;
    const header = JSON.parse(readRollout(file).split('\n')[0]);
    if (header.payload.id === created.id) {
      renamedRollout = file.replace(/[0-9a-f-]{36}(?=\.jsonl$)/i, immutableRollout);
      assert.notEqual(renamedRollout, file);
      fs.writeFileSync(`${renamedRollout}.zst`, zstdCompressSync(fs.readFileSync(file)));
      fs.unlinkSync(file);
    }
  }
  assert(renamedRollout);
  const rolloutIndex = new DatabaseSync(path.join(home, 'state_5.sqlite'));
  rolloutIndex.prepare('UPDATE threads SET rollout_path=? WHERE id=?').run(renamedRollout, created.id);
  rolloutIndex.close();
  const projectionFile = path.join(home, 'thread_history_1.sqlite');
  const projection = new DatabaseSync(projectionFile);
  projection.prepare('INSERT OR REPLACE INTO thread_history_projection_state(thread_id,next_rollout_byte_offset,next_rollout_ordinal) VALUES(?,?,?)')
    .run(immutableRollout, 1, 1);
  projection.close();
  const repaired = await repairSharedHistory(binary, home);
  assert.equal(repaired.busy, 0);
  assert.equal(repaired.files_repaired, contaminated);
  assert.equal(repaired.database_rows_repaired, 1);
  const repairedProjection = new DatabaseSync(projectionFile, { readOnly: true });
  assert.equal(repairedProjection.prepare('SELECT count(*) AS n FROM thread_history_projection_state WHERE thread_id=?').get(immutableRollout).n, 0,
    'Repair must invalidate projection caches by immutable rollout ID as well as conversation ID');
  repairedProjection.close();
  assertShared(home, expected);
  const repairedHeader = rollouts(home).map(file => JSON.parse(readRollout(file).split('\n')[0]))
    .find(record => record.payload.id === created.id);
  assert.deepEqual(repairedHeader.payload.axhub_coexistence_fixture, { source: 'existing-extension', preserve: true },
    'Migration must preserve unknown metadata extensions');
  const privateBackup = path.join(home, 'axhub/history-repair');
  const completedJournal = path.join(privateBackup, fs.readdirSync(privateBackup).find(name => name.startsWith('completed-')));
  const legacyJournal = JSON.parse(fs.readFileSync(completedJournal, 'utf8'));
  delete legacyJournal.projections_repaired;
  fs.writeFileSync(completedJournal, JSON.stringify(legacyJournal));
  const legacyProjection = new DatabaseSync(projectionFile);
  legacyProjection.prepare('INSERT INTO thread_history_projection_state(thread_id,next_rollout_byte_offset,next_rollout_ordinal) VALUES(?,?,?)')
    .run(immutableRollout, 1, 1);
  legacyProjection.close();
  const second = await repairSharedHistory(binary, home);
  assert.equal(second.files_repaired, 0);
  assert.equal(second.database_rows_repaired, 0);
  assert.equal(JSON.parse(fs.readFileSync(completedJournal, 'utf8')).projections_repaired, true);
  const completedProjection = new DatabaseSync(projectionFile, { readOnly: true });
  assert.equal(completedProjection.prepare('SELECT count(*) AS n FROM thread_history_projection_state WHERE thread_id=?').get(immutableRollout).n, 0);
  completedProjection.close();
  const completedBytes = fs.readFileSync(completedJournal);
  const third = await repairSharedHistory(binary, home);
  assert.equal(third.files_repaired, 0);
  assert.equal(third.database_rows_repaired, 0);
  assert(fs.readFileSync(completedJournal).equals(completedBytes), 'Completed projection repair must be idempotent');
  assert(fs.readdirSync(privateBackup).some(name => name.endsWith('.backup')));
  assert.equal(fs.readFileSync(path.join(home, 'config.toml'), 'utf8'), originalConfig);
  await start(true);
  const restored = await rpc.call('thread/resume', { threadId: created.id, cwd: workspace });
  assert.equal(restored.thread.id, created.id);
  assert.equal(restored.model, 'gpt-5.4');
  await turn(created.id, 'Continue after repairing old history.');
  assertShared(home, expected);
  const evidence = path.join(root, '.artifacts/shared-history');
  fs.mkdirSync(evidence, { recursive: true });
  fs.writeFileSync(path.join(evidence, 'regression.json'), JSON.stringify({
    binary, officialBinary, realOfficial: officialBinary !== binary, matrix, repaired, deferred, idempotent: true,
    originalProviderPreserved: true, originalProvider: 'original', newProvider: 'custom',
    officialResumeAndSend: true, officialModelOverrideRequired: false, compressedMigration: true,
    immutableRolloutProjectionInvalidated: true, legacyProjectionRepair: true, metadataExtensionsPreserved: true,
    explicitResumeOverridesPreserved: true,
    boundary: 'Real app-server RPCs, JSONL, SQLite and native repair; loopback SSE fixture. No Electron launch.',
  }, null, 2));
});
