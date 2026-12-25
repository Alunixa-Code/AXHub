export function normalizeBaseUrl(value, protocol = 'responses') {
  const url = new URL(value.trim());
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))) throw new Error('urlHttps');
  if (url.username || url.password || url.search || url.hash) throw new Error('urlCredentials');
  url.pathname = url.pathname.replace(/\/(?:chat\/completions|responses|messages|models)\/?$/, '').replace(/\/+$/, '');
  if (!url.pathname || url.pathname === '/') url.pathname = protocol === 'gemini_native' ? '/v1beta' : '/v1';
  return url.toString().replace(/\/+$/, '');
}
export function normalizeProtocol(value = '') {
  const name = String(value).trim().toLowerCase().replace(/[\s-]+/g, '_');
  return ({
    openai_responses: 'responses',
    openai_chat: 'chat_completions',
    openai_chat_completions: 'chat_completions',
    chat: 'chat_completions',
    anthropic: 'anthropic_messages',
    claude: 'anthropic_messages',
    gemini: 'gemini_native',
  })[name] ?? name;
}
export function recommendRoute(model = '', provider = {}) {
  // A gateway's name or URL may mention a different family than the chosen model.
  // Classify the upstream model itself first and leave unknown models unrestricted.
  const signature = String(model).toLowerCase();
  if (/claude|anthropic/.test(signature)) return { protocol: 'anthropic_messages', kernel: 'claude' };
  if (/deepseek/.test(signature)) return { protocol: 'chat_completions', kernel: 'dsh' };
  if (/gemini/.test(signature)) return { protocol: 'gemini_native', kernel: 'agy' };
  if (/(?:^|[/:])(?:gpt(?:[-_.\d]|$)|o[134](?:[-_.\d]|$)|codex(?:[-_.\d]|$))/.test(signature))
    return { protocol: 'responses', kernel: 'codex' };
  return { protocol: normalizeProtocol(provider.protocol) || 'responses', kernel: 'codex' };
}
export function protocolMismatch(model, provider) {
  return normalizeProtocol(recommendRoute(model, provider).protocol) !== normalizeProtocol(provider?.protocol);
}
export function providerErrors(values) {
  const errors = {};
  if (!/^[a-zA-Z0-9_.-]{1,96}$/.test(values.id ?? '')) errors.id = 'invalidId';
  if (!values.name?.trim()) errors.name = 'requiredField';
  if (!['responses', 'chat_completions', 'anthropic_messages', 'gemini_native'].includes(values.protocol)) errors.protocol = 'invalidProtocol';
  try { normalizeBaseUrl(values.base_url ?? '', values.protocol); } catch (error) { errors.base_url = ['urlHttps','urlCredentials'].includes(error.message) ? error.message : 'invalidUrl'; }
  try {
    const headers = JSON.parse(values.headers || '{}');
    if (!headers || typeof headers !== 'object' || Array.isArray(headers)) throw new Error();
    for (const [key, value] of Object.entries(headers)) if (!/^[a-zA-Z0-9-]+$/.test(key) || /^(authorization|x-api-key|x-goog-api-key|cookie|host)$/i.test(key) || typeof value !== 'string' || /[\r\n]/.test(value)) throw new Error();
  } catch { errors.headers = 'invalidHeaders'; }
  if (values.auto_compact_percent !== '' && values.auto_compact_percent != null) {
    const percent = Number(values.auto_compact_percent);
    if (!Number.isInteger(percent) || percent < 0 || percent > 100) errors.auto_compact_percent = 'invalidCompactPercent';
  }
  return errors;
}
export function modelErrors(values, providers) {
  const errors = {};
  if (!/^[a-zA-Z0-9_.-]{1,96}$/.test(values.id ?? '')) errors.id = 'invalidId';
  if (!values.name?.trim()) errors.name = 'requiredField';
  if (!values.model?.trim()) errors.model = 'requiredField';
  if (!providers.some(p => p.id === values.provider_id)) errors.provider_id = 'chooseProvider';
  if (!['codex', 'claude', 'dsh', 'agy', 'custom'].includes(values.kernel)) errors.kernel = 'invalidKernel';
  if (values.context_window !== undefined) {
    const context = Number(values.context_window);
    if (!Number.isSafeInteger(context) || context < 1) errors.context_window = 'invalidContextWindow';
  }
  const max = values.max_output_tokens === '' || values.max_output_tokens == null ? null : Number(values.max_output_tokens);
  if (max !== null && (!Number.isInteger(max) || max <= 0 || max > 256000)) errors.max_output_tokens = 'invalidTokens';
  if (values.thinking_budget !== '' && values.thinking_budget != null) {
    const budget = Number(values.thinking_budget);
    if (!Number.isInteger(budget) || budget < 0 || budget > 128000 || max !== null && budget >= max) errors.thinking_budget = 'invalidBudget';
  }
  return errors;
}
export function compactTokenLimit(context, percent) {
  const window = Number(context), value = Number(percent);
  if (!Number.isSafeInteger(window) || window < 1 || !Number.isInteger(value) || value < 1 || value > 100) return null;
  return Number(BigInt(window) * BigInt(value) / 100n);
}
export function modelId(provider, model) {
  return `${provider}-${model}`.replace(/[^a-zA-Z0-9_.-]/g, '-').slice(0, 96);
}
