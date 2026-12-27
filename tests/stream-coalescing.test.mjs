import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { Rpc } from '../scripts/verify-backend.mjs';
import { coalescingFrames, encodeSse, streamText } from './fixtures/stream-coalescing.mjs';

const require = createRequire(import.meta.url);
const { HubStore } = require('../desktop/store.cjs');
const { startControl } = require('../desktop/control.cjs');
const root = path.resolve(import.meta.dirname, '..');
const binary = process.env.AXHUB_TEST_BACKEND || path.join(root, '.build/bin', process.platform === 'win32' ? 'codex.exe' : 'codex');
const protocols = ['chat_completions', 'responses', 'anthropic_messages', 'gemini_native'];

test('actual app-server coalesces noisy Chinese SSE into one message across all four protocols', {
  skip: !fs.existsSync(binary), timeout: 120000,
}, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'axhub-stream-coalescing-'));
  const workspace = path.join(directory, 'workspace');
  fs.mkdirSync(workspace);
  let rpc, control, server;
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
    await control?.close();
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    const target = fs.realpathSync(directory);
    assert.equal(path.dirname(target), fs.realpathSync(os.tmpdir()));
    assert(path.basename(target).startsWith('axhub-stream-coalescing-'));
    await fs.promises.rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  let variant = 0;
  server = http.createServer(async (request, response) => {
    let raw = ''; for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    const protocol = request.url.endsWith('/chat/completions') ? 'chat_completions'
      : request.url.endsWith('/responses') ? 'responses'
      : request.url.endsWith('/messages') ? 'anthropic_messages'
      : request.url.includes(':streamGenerateContent') ? 'gemini_native' : null;
    captured.push({ protocol, path: request.url, model: body.model });
    assert(protocol);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const frames = coalescingFrames(protocol, variant);
    // Deliberately split the SSE framing and multibyte Chinese UTF-8.
    const bytes = Buffer.from(frames.map(encodeSse).join(''));
    for (let offset = 0; offset < bytes.length; offset += 7) response.write(bytes.subarray(offset, offset + 7));
    response.end();
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const store = new HubStore(path.join(directory, 'home'), { isEncryptionAvailable: () => false });
  for (const protocol of protocols) {
    store.saveProvider({ id: protocol, name: protocol, protocol, base_url: `http://127.0.0.1:${server.address().port}/v1` });
    store.saveModel({ id: protocol, name: protocol, model: protocol === 'chat_completions' ? 'deepseek-v4.1-flash' : protocol,
      provider_id: protocol, kernel: 'codex' });
  }
  control = await startControl(store);
  const env = { ...process.env, CODEX_HOME: path.join(directory, 'home'), AXHUB_CONFIG: store.file, AXHUB_MODE: '1',
    AXHUB_CONTROL_URL: control.url, AXHUB_CONTROL_TOKEN: control.token };
  delete env.OPENAI_API_KEY; delete env.CODEX_API_KEY;
  rpc = new Rpc(binary, env, workspace, path.join(directory, 'backend.log'));
  await rpc.init();
  const cases = protocols.flatMap(protocol => Array.from({ length: protocol === 'chat_completions' ? 5 : 1 },
    (_, index) => ({ protocol, variant: index })));
  for (const scenario of cases) await t.test(`${scenario.protocol}/${scenario.variant}`, async () => {
    const protocol = scenario.protocol;
    variant = scenario.variant;
    const { thread } = await rpc.call('thread/start', { cwd: workspace, model: protocol, ephemeral: true,
      sandbox: 'danger-full-access', approvalPolicy: 'never' });
    const after = rpc.events.length;
    const { turn } = await rpc.call('turn/start', { threadId: thread.id, effort: 'medium',
      input: [{ type: 'text', text: 'Reply continuously.', textElements: [] }] });
    const completed = await rpc.wait('turn/completed', event => event.turn.id === turn.id, after);
    assert.equal(completed.turn.status, 'completed', JSON.stringify(completed.turn.error));
    const events = rpc.events.slice(after).filter(event => event.params?.turnId === turn.id);
    const items = method => events.filter(event => event.method === method && event.params.item?.type === 'agentMessage')
      .map(event => event.params.item);
    const started = items('item/started'), done = items('item/completed');
    assert.equal(started.length, 1, `${protocol}: ${JSON.stringify(started)}`);
    assert.equal(done.length, 1, `${protocol}: ${JSON.stringify(done)}`);
    assert.equal(done[0].id, started[0].id);
    assert.equal(done[0].text, streamText);
    const deltas = events.filter(event => event.method === 'item/agentMessage/delta');
    assert.equal(new Set(deltas.map(event => event.params.itemId)).size, 1);
    assert.equal(deltas.map(event => event.params.delta).join(''), streamText);
    if (protocol !== 'responses') {
      const reasoning = events.filter(event => event.method === 'item/completed' && event.params.item?.type === 'reasoning');
      assert.equal(reasoning.length, 1, `${protocol}: one real, collapsible reasoning item`);
      assert(JSON.stringify(reasoning[0].params.item).includes('先检查'));
    }
    assert.equal(captured.at(-1).protocol, protocol);
    if (protocol === 'chat_completions') assert.equal(captured.at(-1).model, 'deepseek-v4.1-flash');
  });
});
