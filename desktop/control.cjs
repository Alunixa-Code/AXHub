'use strict';
const http = require('node:http');
const crypto = require('node:crypto');
const { createBackgroundMedia } = require('./local-media.cjs');

async function startControl(store, emitActivity = () => {}) {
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
    if (process.env.AXHUB_ROUTE_TRACE_FILE && request.url?.startsWith('/runtime')) {
      fs.appendFileSync(process.env.AXHUB_ROUTE_TRACE_FILE, `${JSON.stringify({
        runtimeRequest:true,method:request.method,authPresent:provided.length>0,
        authValid:provided.length===expected.length&&crypto.timingSafeEqual(provided,expected),
        originPresent:Boolean(request.headers.origin),
      })}\n`);
    }
    if (provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) {
      response.writeHead(401); response.end('{"error":"unauthorized"}'); return;
    }
    if (request.headers.origin) {
      response.writeHead(403); response.end('{"error":"forbidden"}'); return;
    }
    let url;
    try { url = new URL(request.url, 'http://127.0.0.1'); } catch { response.writeHead(400); response.end('{"error":"invalid_request"}'); return; }
    if (url.pathname === '/media-register' && request.method === 'POST') {
      let raw = '';
      let bodySize = 0;
      let tooLarge = false;
      request.setEncoding('utf8');
      request.on('data', chunk => {
        bodySize += Buffer.byteLength(chunk);
        if (bodySize > 8192) tooLarge = true;
        else if (!tooLarge) raw += chunk;
      });
      request.on('end', () => {
        try {
          if (tooLarge) { response.writeHead(413).end(); return; }
          const input = JSON.parse(raw);
          void media.registerGenerated(String(input.path ?? ''), String(input.mime_type ?? ''))
            .then(pathname => {
              response.end(JSON.stringify({ url: `${controlUrl}${pathname}` }));
            })
            .catch(() => {
              if (!response.destroyed) { response.writeHead(400); response.end('{"error":"media_unavailable"}'); }
            });
        } catch {
          response.writeHead(400); response.end('{"error":"invalid_request"}');
        }
      });
      return;
    }
    if (url.pathname === '/activity' && request.method === 'GET') {
      const event = Object.fromEntries(url.searchParams);
      if (!/^[a-f0-9-]{36}$/i.test(event.threadId ?? '') ||
          !/^ax-[a-f0-9]{32}$/.test(event.id ?? '') ||
          !['activityRequest', 'activityImage', 'activityVideo'].includes(event.kind) ||
          !['start', 'polling', 'end'].includes(event.phase)) {
        response.writeHead(400).end(); return;
      }
      const label = value => typeof value === 'string' && value.length <= 72 &&
        /^[\p{L}\p{N}_. -]+$/u.test(value) &&
        !/\b(?:gh[pousr]_|github_pat_|(?:sk|cf[au]t)[-_])|[a-z0-9_-]{24,}/i.test(value) ? value : '';
      emitActivity({ threadId: event.threadId, id: event.id, kind: event.kind, phase: event.phase,
        provider: label(event.provider), model: label(event.model) });
      response.writeHead(204).end(); return;
    }
    if (request.method !== 'GET') { response.writeHead(405).end(); return; }
    if (url.pathname !== '/runtime' && url.pathname !== '/imagegen' && url.pathname !== '/media') { response.writeHead(404); response.end('{"error":"not_found"}'); return; }
    try {
      const result = url.pathname === '/media'
        ? store.mediaRuntime(url.searchParams.get('kind') ?? '', url.searchParams.get('model') ?? '')
        : url.pathname === '/imagegen'
        ? store.imageGenerationRuntime()
        : store.runtime(url.searchParams.get('thread') ?? '', url.searchParams.get('model') ?? '');
      if (process.env.AXHUB_ROUTE_TRACE_FILE && url.pathname === '/runtime') {
        fs.appendFileSync(process.env.AXHUB_ROUTE_TRACE_FILE, `${JSON.stringify({
          runtimePid:process.pid,thread:url.searchParams.get('thread')??'',requestedModel:url.searchParams.get('model')??'',
          providerId:result.provider?.id??'',providerBase:result.provider?.base_url??'',protocol:result.provider?.protocol??'',
          keyPresent:Boolean(result.api_key),proxyEnabled:Boolean(store.data.proxy.enabled),proxyPort:Number(store.data.proxy.port)||8317,
        })}\n`);
      }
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
  const controlUrl = `http://127.0.0.1:${server.address().port}`;
  store.backgroundMediaUrl = source => `${controlUrl}${media.route(source)}`;
  return { url:controlUrl, token, close: () => new Promise(resolve => {
    delete store.backgroundMediaUrl;
    server.close(resolve); server.closeAllConnections();
  }) };
}
module.exports = { startControl };
