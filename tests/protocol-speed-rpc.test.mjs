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
  let rpc, control, server, ordinal = 0, listFixture = false;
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
      const returned = body.contents.flatMap(message => message.parts).some(part => part.functionResponse);
      const parts = listFixture && !returned
        ? [{ functionCall: { name: 'list_directory', args: { path: '.' } }, thoughtSignature: 'fixture-signature' }]
        : [{ text: 'Hi from the fixture.' }];
      send({ responseId: id, candidates: [{ index: 0, content: { role: 'model', parts }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } });
    }
    response.end();
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const store = new HubStore(home, { isEncryptionAvailable: () => false });
  const cases = [
    ['responses', 'gpt-5.4', '/v1/responses'],
    ['chat_completions', 'deepseek-v4.1-flash', '/v1/chat/completions'],
    ['anthropic_messages', 'claude-sonnet-5-5', '/v1/messages'],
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
    for (const [tier, effort] of [[null, 'low'], ['priority', 'xhigh'], ['ultrafast', 'max'], [null, 'medium']]) {
      const after = rpc.events.length, count = captured.length;
      const { turn } = await rpc.call('turn/start', { threadId: thread.id, effort, serviceTier: tier,
        input: [{ type: 'text', text: 'hi', textElements: [] }] });
      const completed = await rpc.wait('turn/completed', value => value.threadId === thread.id && value.turn.id === turn.id, after);
      assert.equal(completed.turn.status, 'completed', JSON.stringify(completed.turn.error));
      assert.equal(captured.length, count + 1);
      const sent = captured.at(-1);
      assert.equal(sent.url, endpoint);
      const expected = {
        responses: { low:'low', xhigh:'xhigh', max:'xhigh', medium:'medium' },
        chat_completions: { low:'low', xhigh:'high', max:'max', medium:'high' },
        anthropic_messages: { low:'low', xhigh:'high', max:'high', medium:'medium' },
        gemini_native: { low:'low', xhigh:'high', max:'high', medium:'high' },
      };
      const outbound = sent.body.reasoning?.effort ?? sent.body.reasoning_effort ??
        sent.body.output_config?.effort ?? sent.body.generationConfig?.thinkingConfig?.thinkingLevel;
      assert.equal(outbound, expected[protocol][effort], `${protocol}/${kernel}: ${effort}`);
      const exposed = (sent.body.tools ?? []).flatMap(tool =>
        (tool.functionDeclarations ?? tool.tools ?? [tool.function ?? tool]).map(declaration => declaration.name));
      const expectedTools = {
        codex: ['exec_command', 'imagegen'],
        claude: ['Read', 'Write', 'Grep', 'Bash', 'imagegen'],
        dsh: ['read_file', 'write_file', 'shell', 'imagegen'],
        agy: ['view_file', 'write_to_file', 'replace_file_content', 'list_directory', 'grep_search', 'run_command', 'imagegen'],
      };
      for (const name of expectedTools[kernel]) {
        assert(exposed.some(wire => wire === name || wire?.endsWith(`__${name}`)), `${protocol}/${kernel}: ${name} missing`);
      }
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
      results.push({ protocol, kernel, tier: tier ?? 'off', endpoint, completed: true });
    }
  }
  fs.writeFileSync(path.join(workspace, 'agy-list-probe.txt'), 'fixture');
  const { thread: agy } = await rpc.call('thread/start', {
    cwd: workspace, model: 'gemini_native-agy', ephemeral: true,
    sandbox: 'danger-full-access', approvalPolicy: 'never',
  });
  const after = rpc.events.length, count = captured.length;
  listFixture = true;
  const { turn: agyTurn } = await rpc.call('turn/start', { threadId: agy.id,
    input: [{ type: 'text', text: 'List the workspace files', textElements: [] }] });
  const agyCompleted = await rpc.wait('turn/completed', value => value.threadId === agy.id && value.turn.id === agyTurn.id, after);
  assert.equal(agyCompleted.turn.status, 'completed');
  assert.equal(captured[count].body.toolConfig.functionCallingConfig.mode, 'AUTO');
  const responses = captured.slice(count).flatMap(request => request.body.contents ?? [])
    .flatMap(message => message.parts).filter(part => part.functionResponse);
  assert(responses.some(part => part.functionResponse.name === 'list_directory'
    && JSON.stringify(part.functionResponse.response).includes('agy-list-probe.txt')));
  const evidence = path.join(root, '.artifacts/protocol-speed');
  fs.mkdirSync(evidence, { recursive: true });
  fs.writeFileSync(path.join(evidence, 'rpc.json'), JSON.stringify({ binary, results,
    boundary: 'Actual staged app-server, production HubStore/control route and four loopback SSE providers; no paid network calls or Electron launch.' }, null, 2) + '\n');
});
