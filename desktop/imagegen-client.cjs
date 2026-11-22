'use strict';
async function inspectImageGeneration(store, input = {}, fetcher = fetch) {
  const config = { ...(store.data.image_generation ?? {}), ...input };
  const base = config.base_url ? String(config.base_url).replace(/\/+$/, '') : '';
  if (!base) throw new Error('Enter an image generation Base URL');
  const key = String(input.api_key ?? store.keys.imagegen ?? '');
  const headers = { accept: 'application/json' };
  if (key) {
    if (config.protocol === 'gemini_images') headers['x-goog-api-key'] = key;
    else headers.authorization = `Bearer ${key}`;
  }
  const url = config.protocol === 'gemini_images'
    ? `${base}/models/${encodeURIComponent(config.model_id || 'gemini-2.5-flash-image')}`
    : `${base}/models`;
  const started = performance.now();
  try {
    const response = await fetcher(url, { headers, redirect: 'error', signal: AbortSignal.timeout(12000) });
    const raw = await response.text();
    let data = null;
    try { data = JSON.parse(raw); } catch {}
    if (!response.ok) {
      const detail = data?.error?.message || data?.error || data?.message || raw || response.statusText;
      throw new Error(`HTTP ${response.status} ${url}: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`);
    }
    return { endpoint: url, latency_ms: Math.round(performance.now() - started), model: config.model_id || '', ok: true };
  } catch (error) {
    let message = error.name === 'TimeoutError' ? `Connection timed out after 12 seconds: ${url}` : error.message;
    for (const secret of [key, ...Object.entries(headers).filter(([name]) => /key|auth|token/i.test(name)).map(([, value]) => value)]) {
      if (typeof secret === 'string' && secret) message = message.split(secret).join('[redacted]');
    }
    throw new Error(message.slice(0, 4096), { cause: error });
  }
}

module.exports = { inspectImageGeneration };
