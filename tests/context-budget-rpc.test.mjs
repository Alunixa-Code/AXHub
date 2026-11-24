import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { Rpc } from '../scripts/verify-backend.mjs';

const require = createRequire(import.meta.url);
const { HubStore } = require('../desktop/store.cjs');
const { startControl } = require('../desktop/control.cjs');
const root = path.resolve(import.meta.dirname, '..');
const binary = process.env.AXHUB_TEST_BACKEND || path.join(root, '.build/bin/codex.exe');

test('real app-server uses provider percentages beyond 90%, live context windows and explicit off for all kernels', {
  skip: !fs.existsSync(binary), timeout: 120000,
}, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'axhub-context-rpc-'));
  const home = path.join(directory, 'home'), workspace = path.join(directory, 'workspace');
  fs.mkdirSync(workspace, { recursive: true });
  let rpc, control, server, usage = 10, ordinal = 0;
  const requests = [];
  t.after(async () => {
    if (rpc) {
      const closed = rpc.child.exitCode === null && rpc.child.signalCode === null ? once(rpc.child, 'close') : null;
      await rpc.stop();
      if (closed) await closed;
      if (!rpc.log.closed) {
        const closed = once(rpc.log, 'close');
        rpc.log.destroy();
        await closed;
      }
    }
    if (control) await control.close();
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    const target = fs.realpathSync(directory);
    assert.equal(path.dirname(target), fs.realpathSync(os.tmpdir()));
    assert(path.basename(target).startsWith('axhub-context-rpc-'));
    await fs.promises.rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  server = http.createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const input = JSON.parse(body), compact = request.url.endsWith('/responses/compact');
    requests.push({ compact, model: input.model });
    const id = `context_fixture_${++ordinal}`;
    if (compact) {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ id, object: 'response.compaction',
        output: [{ type: 'compaction', encrypted_content: `${id}_opaque` }],
        usage: { input_tokens: 10, output_tokens: 1, total_tokens: 11 } }));
      return;
    }
    const item = { type: 'message', id: `message_${ordinal}`, role: 'assistant',
      content: [{ type: 'output_text', text: 'ok' }] };
    const events = [
      { type: 'response.created', response: { id } },
      { type: 'response.output_item.added', item: { ...item, content: [] }, output_index: 0 },
      { type: 'response.output_text.delta', delta: 'ok', item_id: item.id, output_index: 0, content_index: 0 },
      { type: 'response.output_item.done', item, output_index: 0 },
      { type: 'response.completed', response: { id, status: 'completed',
        usage: { input_tokens: usage, output_tokens: 0, total_tokens: usage } } },
    ];
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const event of events) response.write(`data: ${JSON.stringify(event)}\n\n`);
    response.end();
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const store = new HubStore(home, { isEncryptionAvailable: () => false });
  const provider = { id: 'p', name: 'Provider', base_url: `http://127.0.0.1:${server.address().port}/v1`, protocol: 'responses', auto_compact_percent: 99 };
  store.saveProvider(provider);
  for (const kernel of ['codex', 'claude', 'dsh'])
    store.saveModel({ id: kernel, name: kernel, model: `fixture-${kernel}`, provider_id: 'p', kernel, context_window: 1000000 });
  control = await startControl(store);
  const environment = { ...process.env, CODEX_HOME: home, AXHUB_CONFIG: store.file, AXHUB_MODE: '1',
    AXHUB_CONTROL_URL: control.url, AXHUB_CONTROL_TOKEN: control.token };
  delete environment.OPENAI_API_KEY; delete environment.CODEX_API_KEY;
  rpc = new Rpc(binary, environment, workspace, path.join(directory, 'backend.log'));
  await rpc.init();
  const compactCount = () => requests.filter(request => request.compact).length;
  const turn = async (thread, inputTokens) => {
    usage = inputTokens;
    const after = rpc.events.length;
    const { turn } = await rpc.call('turn/start', { threadId: thread,
      input: [{ type: 'text', text: 'Continue the fixture.', textElements: [] }] });
    const completed = await rpc.wait('turn/completed', value => value.threadId === thread && value.turn.id === turn.id, after);
    assert.equal(completed.turn.status, 'completed', JSON.stringify(completed.turn.error));
    const tokenEvents = rpc.events.slice(after).filter(event => /tokenUsage/i.test(event.method));
    return tokenEvents.map(event => event.params.tokenUsage?.modelContextWindow).filter(value => value != null).at(-1);
  };
  const results = [];
  for (const kernel of ['codex', 'claude', 'dsh']) {
    store.saveProvider(provider);
    const { thread } = await rpc.call('thread/start', { cwd: workspace, model: kernel, ephemeral: true,
      sandbox: 'danger-full-access', approvalPolicy: 'never', config: {
        model_context_window: 64000, model_auto_compact_token_limit: 100,
        model_auto_compact_token_limit_scope: 'body_after_prefix', model_post_turn_compact_threshold_percent: 80,
      } });
    const before = compactCount();
    assert.equal(await turn(thread.id, 980000), 1000000, 'Native UI must receive the configured raw window');
    assert.equal(requests.filter(request => !request.compact).at(-1).model, `fixture-${kernel}`, 'Each kernel must reach its own configured route');
    assert.equal(compactCount(), before, `${kernel} compacted below the provider’s 99% threshold`);
    await turn(thread.id, 990000);
    assert.equal(compactCount(), before + 1, `${kernel} did not compact at 990000 tokens`);
    store.saveProvider({ ...provider, auto_compact_percent: 0 });
    const disabledBefore = compactCount();
    await turn(thread.id, 1100000);
    await turn(thread.id, 1100000);
    assert.equal(compactCount(), disabledBefore, `${kernel} ignored explicit Off`);
    store.saveProvider({ ...provider, auto_compact_percent: 50 });
    await turn(thread.id, 10);
    assert(compactCount() > disabledBefore, `${kernel} did not reload the live provider percentage`);
    store.saveModel({ id: kernel, name: kernel, model: `fixture-${kernel}`, provider_id: 'p', kernel, context_window: 2000000 });
    assert.equal(await turn(thread.id, 10), 2000000, 'A resumed conversation must use an edited context window');
    results.push({ kernel, threshold: 990000, aboveNative90Percent: true, explicitOff: true, liveReload: true, contextWindow: 2000000 });
  }
  const evidence = path.join(root, '.artifacts/settings-controls');
  fs.mkdirSync(evidence, { recursive: true });
  fs.writeFileSync(path.join(evidence, 'context-rpc.json'), JSON.stringify({ binary, results, requests,
    boundary: 'Actual compiled app-server, real config/control route, mocked SSE usage metadata; no large prompts, Diff stress or Electron launch.',
  }, null, 2));
});
