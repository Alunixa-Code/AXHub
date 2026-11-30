import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { Rpc } from '../scripts/verify-backend.mjs';
import { parseImagegen } from '../desktop/renderer/axhub-media.js';

const require = createRequire(import.meta.url);
const { HubStore } = require('../desktop/store.cjs');
const { startControl } = require('../desktop/control.cjs');
const binary = process.env.AXHUB_TEST_BACKEND || path.resolve('.build/bin', process.platform === 'win32' ? 'codex.exe' : 'codex');
const png = Buffer.from(JSON.parse(fs.readFileSync(new URL('./fixtures/background-media.json', import.meta.url), 'utf8')).image, 'base64');

test('actual app-server sends image-only prompts and uploads directly to all image protocols without a text model', {
  skip: !fs.existsSync(binary), timeout: 120000,
}, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'axhub-direct-images-'));
  const home = path.join(directory, 'home'), workspace = path.join(directory, 'workspace');
  fs.mkdirSync(workspace, { recursive: true });
  const reference = path.join(workspace, 'reference.png');
  fs.writeFileSync(reference, png);
  const requests = [];
  let control, rpc;
  const server = http.createServer(async (request, response) => {
    const parts = [];
    for await (const chunk of request) parts.push(chunk);
    const raw = Buffer.concat(parts).toString('utf8');
    requests.push({ url: request.url, headers: request.headers, raw });
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/v1/models/fixture-image:generateContent') {
      response.end(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: {
        mimeType: 'image/png', data: png.toString('base64'),
      } }] } }] }));
    } else if (['/v1/images/generations', '/v1/images/edits'].includes(request.url)) {
      response.end(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }));
    } else {
      response.writeHead(500).end('A direct image turn must never call a text or compact endpoint');
    }
  });
  t.after(async () => {
    if (rpc) {
      await rpc.stop();
      if (rpc.child.exitCode === null && rpc.child.signalCode === null) await once(rpc.child, 'close');
      if (!rpc.log.closed) await once(rpc.log, 'close');
    }
    await control?.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const store = new HubStore(home, { isEncryptionAvailable: () => false });
  store.saveImageGeneration({
    enabled: true, model_id: 'fixture-image', base_url: `http://127.0.0.1:${server.address().port}/v1`,
    api_key: 'fixture-image-key', save_directory: 'generated', supports_reference_images: true,
  });
  assert.equal(store.data.models.length, 0);
  assert.equal(store.data.providers.length, 0);
  control = await startControl(store);
  const env = { ...process.env, CODEX_HOME: home, AXHUB_CONFIG: store.file, AXHUB_MODE: '1',
    AXHUB_CONTROL_URL: control.url, AXHUB_CONTROL_TOKEN: control.token };
  delete env.OPENAI_API_KEY; delete env.CODEX_API_KEY;
  rpc = new Rpc(binary, env, workspace, path.join(directory, 'backend.log'));
  await rpc.init();
  const catalog = await rpc.call('model/list', { limit: 100, includeHidden: true });
  assert.deepEqual(catalog.data.map(model => model.id), ['axhub-imagegen']);
  assert.equal(catalog.data[0].displayName, 'fixture-image');
  const { thread } = await rpc.call('thread/start', {
    cwd: workspace, model: 'axhub-imagegen', ephemeral: true, sandbox: 'danger-full-access', approvalPolicy: 'never',
  });
  for (const protocol of ['openai_images', 'gateway_images', 'gemini_images']) {
    store.saveImageGeneration({ protocol });
    for (const attachment of [false, true]) {
      const prompt = attachment ? 'Edit this uploaded image at 1792x1024' : 'Draw a lake at 1536X864';
      const input = [{ type: 'text', text: prompt, textElements: [] }];
      if (attachment) input.push({ type: 'localImage', path: reference });
      const after = rpc.events.length, before = requests.length;
      const { turn } = await rpc.call('turn/start', { threadId: thread.id, input, model: 'axhub-imagegen' });
      const done = await rpc.wait('turn/completed', value => value.threadId === thread.id && value.turn.id === turn.id, after);
      assert.equal(done.turn.status, 'completed', JSON.stringify(done.turn.error));
      assert.equal(requests.length, before + 1, 'Exactly one image request; no text model or tool-selection round trip');
      const sent = requests.at(-1);
      if (protocol === 'gemini_images') {
        assert.equal(sent.url, '/v1/models/fixture-image:generateContent');
        assert.equal(sent.headers['x-goog-api-key'], 'fixture-image-key');
        const body = JSON.parse(sent.raw);
        assert.equal(body.contents[0].parts[0].text, prompt);
        assert.equal(body.contents[0].parts.length, attachment ? 2 : 1);
        assert.equal(body.generationConfig.imageConfig.imageSize, '2K');
      } else {
        assert.equal(sent.headers.authorization, 'Bearer fixture-image-key');
        assert.equal(sent.url, attachment ? '/v1/images/edits' : '/v1/images/generations');
        if (attachment) {
          assert(sent.raw.includes('name="size"\r\n\r\n1792x1024'));
          assert(sent.raw.includes(prompt));
        } else {
          assert.equal(JSON.parse(sent.raw).prompt, prompt);
          assert.equal(JSON.parse(sent.raw).size, '1536x864');
        }
      }
      const output = rpc.events.slice(after).filter(event => event.method === 'item/completed')
        .map(event => event.params.item).find(item => item.type === 'agentMessage');
      assert(output?.text, 'A normal native assistant bubble must contain the image result');
      const result = parseImagegen(output.text);
      assert.equal(result.prompt, prompt);
      assert.equal(result.images.length, 1);
      assert(result.images[0].data_url.startsWith('data:image/png;base64,'));
      assert.equal(path.dirname(result.images[0].path), path.join(workspace, 'generated'));
      assert.deepEqual(fs.readFileSync(result.images[0].path), png);
    }
  }
  assert.equal(requests.length, 6);
});
