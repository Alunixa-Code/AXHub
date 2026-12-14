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

test('actual app-server routes all four protocols and preserves the three speed states for every kernel', {
  skip: !fs.existsSync(binary), timeout: 120000,
}, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'axhub-protocol-speed-'));
  const home = path.join(directory, 'home'), workspace = path.join(directory, 'workspace');
  fs.mkdirSync(workspace, { recursive: true });
  let rpc, control, server, ordinal = 0;
  const captured = [];
  t.after(async () => {
    if (rpc) {
      const closed = rpc.child.exitCode === null && rpc.child.signalCode === null ? once(rpc.child, 'close') : null;
      await rpc.stop();
      if (closed) await closed;
      if (!rpc.log.closed) {
        const closed = once(rpc.log, 'close'); rpc.log.destroy(); await closed;
      }
    }
    if (control) await control.close();
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    const target = fs.realpathSync(directory);
    assert.equal(path.dirname(target), fs.realpathSync(os.tmpdir()));
    assert(path.basename(target).startsWith('axhub-protocol-speed-'));
    await fs.promises.rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  server = http.createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw), id = `protocol_fixture_${++ordinal}`;
    captured.push({ url: request.url, body, headers: request.headers });
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = value => response.write(`data: ${JSON.stringify(value)}\n\n`);
    if (request.url.endsWith('/responses')) {
      const item = { type: 'message', id: `message_${ordinal}`, role: 'assistant',
        content: [{ type: 'output_text', text: 'Hi from the fixture.' }] };
      send({ type: 'response.created', response: { id } });
      send({ type: 'response.output_item.added', item: { ...item, content: [] } });
      send({ type: 'response.output_text.delta', delta: 'Hi from the fixture.', item_id: item.id });
      send({ type: 'response.output_item.done', item });
      send({ type: 'response.completed', response: { id, status: 'completed', usage: { input_tokens: 10, output_tokens: 5 } } });
    } else if (request.url.endsWith('/chat/completions')) {
      send({ id, choices: [{ index: 0, delta: { content: 'Hi from the fixture.' }, finish_reason: 'stop' }] });
      send({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } });
      response.write('data: [DONE]\n\n');
    } else if (request.url.endsWith('/messages')) {
      send({ type: 'message_start', message: { id, usage: { input_tokens: 10 } } });
      send({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
      send({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hi from the fixture.' } });
      send({ type: 'content_block_stop', index: 0 });
      send({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } });
      send({ type: 'message_stop' });
    } else {
      send({ responseId: id, candidates: [{ index: 0, content: { role: 'model', parts: [{ text: 'Hi from the fixture.' }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } });
    }
    response.end();
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const store = new HubStore(home, { isEncryptionAvailable: () => false });
  const cases = [
    ['responses', 'gpt-5.4', '/v1/responses'],
    ['chat_completions', 'deepseek-v4.1-flash', '/v1/chat/completions'],
    ['anthropic_messages', 'claude-opus-5-5', '/v1/messages'],
    ['gemini_native', 'gemini-4-hydrogen', '/v1/models/gemini-4-hydrogen:streamGenerateContent?alt=sse'],
  ];
  for (const [protocol, model] of cases) {
    store.saveProvider({ id: protocol, name: `Gateway ${protocol}`, base_url: `http://127.0.0.1:${server.address().port}/v1`, protocol });
    for (const kernel of ['codex', 'claude', 'dsh', 'agy'])
      store.saveModel({ id: `${protocol}-${kernel}`, name: model, model, provider_id: protocol, kernel });
  }
  control = await startControl(store);
  const environment = { ...process.env, CODEX_HOME: home, AXHUB_CONFIG: store.file, AXHUB_MODE: '1',
    AXHUB_CONTROL_URL: control.url, AXHUB_CONTROL_TOKEN: control.token };
  delete environment.OPENAI_API_KEY; delete environment.CODEX_API_KEY;
  rpc = new Rpc(binary, environment, workspace, path.join(directory, 'backend.log'));
  await rpc.init();
  const catalogue = await rpc.call('model/list', { limit: 100, includeHidden: true });
  const results = [];
  for (const [protocol, model, endpoint] of cases) for (const kernel of ['codex', 'claude', 'dsh', 'agy']) {
    const modelId = `${protocol}-${kernel}`;
    const entry = catalogue.data.find(entry => entry.id === modelId);
    assert.deepEqual(entry.serviceTiers.map(tier => tier.id), ['priority', 'ultrafast']);
    const { thread } = await rpc.call('thread/start', { cwd: workspace, model: modelId, ephemeral: true,
      sandbox: 'danger-full-access', approvalPolicy: 'never', config: { features: { fast_mode: false, ultrafast_mode: false } } });
    for (const [tier, effort] of [[null, 'low'], ['priority', 'xhigh'], ['ultrafast', 'max'], [null, 'persistent'], [null, 'medium'], [null, 'high'], ...(protocol==='anthropic_messages'?[[null,'minimal'],[null,'none']]:[])]) {
      const after = rpc.events.length, count = captured.length;
      const { turn } = await rpc.call('turn/start', { threadId: thread.id, effort, serviceTier: tier,
        input: [{ type: 'text', text: 'hi', textElements: [] }] });
      const completed = await rpc.wait('turn/completed', value => value.threadId === thread.id && value.turn.id === turn.id, after);
      assert.equal(completed.turn.status, 'completed', JSON.stringify(completed.turn.error));
      assert.equal(captured.length, count + 1);
      const sent = captured.at(-1);
      assert.equal(sent.url, endpoint);
      const expected = {
        chat_completions: { low:'low', xhigh:'high', max:'max', persistent:'max', medium:'high', high:'high' },
        anthropic_messages: { low:'low', xhigh:'xhigh', max:'max', persistent:'max', medium:'medium', high:'high', minimal:'low' },
        gemini_native: { low:'low', xhigh:'xhigh', max:'xhigh', persistent:'xhigh', medium:'medium', high:'high' },
      };
      const outbound = sent.body.reasoning?.effort ?? sent.body.reasoning_effort ??
        sent.body.output_config?.effort ?? sent.body.generationConfig?.thinkingConfig?.thinkingLevel;
      if (protocol === 'anthropic_messages') {
        assert(!JSON.stringify(sent.body).includes('budget_tokens'));
        if (effort === 'none') {
          assert(!Object.hasOwn(sent.body, 'thinking'));
          assert(!Object.hasOwn(sent.body, 'output_config'));
        } else assert.deepEqual(sent.body.thinking, { type:'adaptive' });
      }
      if (effort === 'none') {
        assert.equal(sent.body.model,model);
        results.push({protocol,kernel,effort,outbound:'omitted',tier:'off',endpoint,completed:true});
        continue;
      }
      if (protocol === 'responses') assert.equal(sent.body.reasoning?.effort, effort, `${protocol}/${kernel}: ${effort}`);
      else assert.equal(outbound, expected[protocol][effort], `${protocol}/${kernel}: ${effort}`);
      if (protocol !== 'gemini_native') assert.equal(sent.body.model, model);
      if (tier === null) {
        for (const field of ['service_tier', 'speed', 'serviceTier']) assert(!Object.hasOwn(sent.body, field), `${protocol}: disabled ${field}`);
      } else if (protocol === 'anthropic_messages') {
        assert.equal(sent.body.speed, 'fast');
        assert(sent.headers['anthropic-beta'].includes('fast-mode-2026-02-01'));
        assert.equal(sent.body.thinking.type, 'adaptive');
        assert(!Object.hasOwn(sent.body, 'service_tier'));
      } else if (protocol === 'gemini_native') assert.equal(sent.body.serviceTier, 'priority');
      else assert.equal(sent.body.service_tier, tier);
      results.push({ protocol, kernel, effort, outbound, tier: tier ?? 'off', endpoint, completed: true });
    }
  }
  const evidence = path.join(root, '.artifacts/protocol-speed');
  fs.mkdirSync(evidence, { recursive: true });
  fs.writeFileSync(path.join(evidence, 'rpc.json'), JSON.stringify({ binary, results,
    boundary: 'Actual staged app-server, production HubStore/control route and four loopback SSE providers; no paid network calls or Electron launch.' }, null, 2) + '\n');
});
