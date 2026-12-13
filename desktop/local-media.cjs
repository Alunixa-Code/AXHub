'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MEDIA_TYPES = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
};

function byteRange(header, size) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2]) || size === 0) return false;
  const first = Number(match[1]), last = Number(match[2]);
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last)) return false;
  const start = match[1] ? first : Math.max(0, size - last);
  const end = match[1] && match[2] ? Math.min(last, size - 1) : size - 1;
  return start <= end && start < size ? { start, end } : false;
}

function createBackgroundMedia(store) {
  const capability = crypto.randomBytes(32).toString('hex');
  const route = source => `/axhub-media/${capability}/${crypto.createHash('sha256').update(source).digest('hex')}`;
  async function registerGenerated(source, mime) {
    if (!path.isAbsolute(source) || !['video/mp4', 'video/webm', 'video/quicktime'].includes(mime))
      throw new Error('Invalid generated media registration');
    store.registerGeneratedMedia(source,mime);
    const canonical = path.resolve(source);
    const extension = path.extname(canonical).toLowerCase();
    if (!['.mp4', '.webm', '.mov'].includes(extension) || MEDIA_TYPES[extension] !== mime)
      throw new Error('Generated video type does not match its saved file');
    const file = await fs.promises.open(canonical, 'r');
    try { if (!(await file.stat()).isFile()) throw new Error('Generated video file is unavailable'); }
    finally { await file.close(); }
    return route(canonical);
  }
  return {
    route,
    registerGenerated,
    async serve(request, response) {
      const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
      const source = [
        ...[store.data.background?.source_path, store.data.startup_animation?.source_path].filter(Boolean),
        ...[...store.generatedMedia].reverse().map(item=>item.path),
      ].find(source => pathname === route(source));
      const type = source && (store.generatedMedia.find(item=>item.path===source)?.mime_type
        ??MEDIA_TYPES[path.extname(source).toLowerCase()]);
      if (!source || !type || pathname !== route(source)) {
        response.writeHead(404).end(); return;
      }
      if (request.headers.origin && request.headers.origin !== 'app://-') {
        response.writeHead(403).end(); return;
      }
      if (!['GET', 'HEAD'].includes(request.method)) {
        response.writeHead(405, { Allow: 'GET, HEAD' }).end(); return;
      }
      let file;
      try {
        file = await fs.promises.open(source, 'r');
        const stat = await file.stat();
        if (!stat.isFile()) { await file.close(); response.writeHead(404).end(); return; }
        const range = byteRange(request.headers.range, stat.size);
        const headers = {
          'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', 'Content-Type': type,
          'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'cross-origin',
          'Access-Control-Allow-Origin': 'app://-', Vary: 'Origin',
        };
        if (range === false) {
          await file.close();
          response.writeHead(416, { ...headers, 'Content-Range': `bytes */${stat.size}` }).end(); return;
        }
        const start = range?.start ?? 0, end = range?.end ?? stat.size - 1;
        headers['Content-Length'] = String(range ? end - start + 1 : stat.size);
        if (range) headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
        response.writeHead(range ? 206 : 200, headers);
        if (request.method === 'HEAD' || stat.size === 0) { await file.close(); response.end(); return; }
        const stream = file.createReadStream({ start, end, autoClose: true });
        response.once('close', () => stream.destroy());
        stream.once('error', () => response.destroy());
        stream.pipe(response);
      } catch (error) {
        await file?.close().catch(() => {});
        if (response.headersSent) response.destroy();
        else response.writeHead(['ENOENT', 'EACCES', 'EPERM'].includes(error.code) ? 404 : 500).end();
      }
    },
  };
}

function allowMediaInCsp(policy, origin) {
  const directives = policy.split(';').map(value => value.trim()).filter(Boolean);
  for (const name of ['img-src', 'media-src']) {
    const index = directives.findIndex(value => value.split(/\s/, 1)[0].toLowerCase() === name);
    const fallback = directives.find(value => value.startsWith('default-src '))?.slice('default-src '.length);
    const sources = index < 0 ? (fallback ?? "'self' app: blob: data: https:") : directives[index].slice(name.length).trim();
    const next = `${name} ${[...new Set(sources.split(/\s+/).filter(value => value !== "'none'").concat(origin))].join(' ')}`;
    if (index < 0) directives.push(next); else directives[index] = next;
  }
  return directives.join('; ');
}

function mediaCspHeaders(headers = {}, origin) {
  const result = { ...headers };
  const key = Object.keys(result).find(name => name.toLowerCase() === 'content-security-policy') ?? 'Content-Security-Policy';
  const policies = result[key] == null ? [''] : Array.isArray(result[key]) ? result[key] : [result[key]];
  result[key] = policies.map(policy => allowMediaInCsp(policy, origin));
  return result;
}

function mediaResponseHeaders(headers, origin) {
  const result = new Headers(headers);
  result.set('Content-Security-Policy', allowMediaInCsp(result.get('Content-Security-Policy') ?? '', origin));
  return result;
}

function installMediaCsp({ app, session }, origin) {
  const attach = target => target.webRequest.onHeadersReceived({ urls: ['app://-/*'] }, (details, callback) => {
    callback({ responseHeaders: mediaCspHeaders(details.responseHeaders, origin) });
  });
  attach(session.defaultSession);
  app.on('session-created', attach);
}

module.exports = { byteRange, createBackgroundMedia, allowMediaInCsp, mediaCspHeaders, mediaResponseHeaders, installMediaCsp };
