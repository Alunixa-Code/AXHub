'use strict';
const http = require('node:http');
const crypto = require('node:crypto');
const { createBackgroundMedia } = require('./local-media.cjs');

async function startControl(store) {
  const token = crypto.randomBytes(32).toString('hex');
  const expected = Buffer.from(`Bearer ${token}`);
  const media = createBackgroundMedia(store);
  const server = http.createServer((request, response) => {
    if (request.url?.startsWith('/axhub-media/')) {
      void media.serve(request, response);
      return;
    }
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Type', 'application/json');
    const provided = Buffer.from(String(request.headers.authorization ?? ''));
    if (provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) {
      response.writeHead(401); response.end('{"error":"unauthorized"}'); return;
    }
    if (request.headers.origin || request.method !== 'GET') {
      response.writeHead(403); response.end('{"error":"forbidden"}'); return;
    }
    let url;
    try { url = new URL(request.url, 'http://127.0.0.1'); } catch { response.writeHead(400); response.end('{"error":"invalid_request"}'); return; }
    if (url.pathname !== '/runtime' && url.pathname !== '/imagegen') { response.writeHead(404); response.end('{"error":"not_found"}'); return; }
    try {
      const result = url.pathname === '/imagegen'
        ? store.imageGenerationRuntime()
        : store.runtime(url.searchParams.get('thread') ?? '', url.searchParams.get('model') ?? '');
      response.end(JSON.stringify(result));
    } catch {
      response.writeHead(409); response.end('{"error":"model_not_configured"}');
    }
  });
  server.headersTimeout = 5000;
  server.requestTimeout = 5000;
  server.keepAliveTimeout = 1000;
  server.maxConnections = 64;
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const url = `http://127.0.0.1:${server.address().port}`;
  store.backgroundMediaUrl = source => `${url}${media.route(source)}`;
  return { url, token, close: () => new Promise(resolve => {
    delete store.backgroundMediaUrl;
    server.close(resolve); server.closeAllConnections();
  }) };
}
module.exports = { startControl };
