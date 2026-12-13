'use strict';
const { endpoint } = require('./store.cjs');

async function inspectProvider(store, input, fetcher = fetch) {
  const saved = store.data.providers.find(p => p.id === input.id);
  const provider = { ...saved, ...input };
  const base = endpoint(provider.base_url, provider.protocol);
  const key = input.api_key?.trim() || store.providerKey?.({ ...provider, base_url: base })
    || store.keys[provider.id] || '';
  const headers = { ...provider.headers, accept: 'application/json' };
  if (key) {
    if (provider.protocol === 'anthropic_messages') headers['x-api-key'] = key;
    else if (provider.protocol === 'gemini_native') headers['x-goog-api-key'] = key;
    else headers.authorization = `Bearer ${key}`;
  }
  if (provider.protocol === 'anthropic_messages') headers['anthropic-version'] = '2023-06-01';
  const url = `${base}/models`;
  const started = performance.now();
  try {
    const response = await fetcher(url, { headers, redirect: 'error', signal: AbortSignal.timeout(12000) });
    const reader = response.body?.getReader();
    const chunks = [];
    let size = 0;
    try {
      if (reader) for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 2 * 1024 * 1024) throw new Error('Model response exceeds 2 MiB');
        chunks.push(Buffer.from(value));
      }
    } finally { if (reader) { await reader.cancel().catch(() => {}); reader.releaseLock(); } }
    const raw = Buffer.concat(chunks).toString('utf8');
    let data;
    try { data = JSON.parse(raw); } catch { data = null; }
    if (!response.ok) {
      const detail = data?.error?.message || data?.error || data?.message || raw || response.statusText;
      throw new Error(`HTTP ${response.status} ${url}: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`);
    }
    const entries = data?.data ?? data?.models ?? (Array.isArray(data) ? data : null);
    if (!Array.isArray(entries)) throw new Error(`Invalid model list returned by ${url}`);
    const models = [...new Set(entries.map(m => typeof m === 'string' ? m : m.id ?? m.name)
      .filter(m => typeof m === 'string' && m.length > 0 && m.length <= 256)
      .map(m => m.replace(/^models\//, '')))].sort();
    return { base_url: base, endpoint: url, latency_ms: Math.round(performance.now() - started), models };
  } catch (error) {
    let message = error.name === 'TimeoutError' ? `Connection timed out after 12 seconds: ${url}` : error.message;
    for (const secret of [key, ...Object.entries(headers).filter(([name]) => /key|auth|token|cookie/i.test(name)).map(([, value]) => value)]) {
      if (typeof secret === 'string' && secret) message = message.split(secret).join('[redacted]');
    }
    throw new Error(message.slice(0, 4096), { cause: error });
  }
}
module.exports = { inspectProvider };
