'use strict';
const crypto = require('node:crypto');
const REGISTRY = Object.freeze({ '9527code': { name: '9527Code', nodes: ['https://cdn.9527.codes', 'https://9527.codes'] } });
class BuiltinProviders {
  constructor(store, { registry = REGISTRY, fetchImpl = fetch } = {}) { this.store = store; this.registry = registry; this.fetch = fetchImpl; this.probes = {}; }
  config(id) { if (!this.registry[id]) throw new Error('Unknown built-in provider'); return this.store.data.builtin_providers?.[id] ?? {}; }
  state(id) { const config = this.config(id); return { ...this.registry[id], ...config, has_key: Boolean(this.store.keys[`builtin-${id}`]), probes: this.probes[id] ?? [] }; }
  save(id, input) {
    this.config(id);
    if (!/^\d{1,16}$/.test(String(input.user_id))) throw new Error('Invalid New API user ID');
    if (input.node && !this.registry[id].nodes.includes(input.node)) throw new Error('Unknown built-in node');
    if (input.access_token) {
      const token = String(input.access_token).trim();
      if (token.length > 16384 || /[\r\n\0]/.test(token)) throw new Error('Invalid access token');
      const key = `builtin-${id}`, previous = this.store.keys[key]; this.store.keys[key] = token;
      try { this.store.saveVault(); } catch (error) { if (previous === undefined) delete this.store.keys[key]; else this.store.keys[key] = previous; throw error; }
    }
    this.store.data.builtin_providers ??= {};
    this.store.data.builtin_providers[id] = { ...this.config(id), user_id: String(input.user_id), node: input.node || this.config(id).node || this.registry[id].nodes[0], manual: input.manual === true };
    for (const provider of this.store.data.providers.filter(provider => provider.id.startsWith(`builtin-${id}-`)))
      provider.base_url = `${this.store.data.builtin_providers[id].node}/${provider.protocol === 'gemini_native' ? 'v1beta' : 'v1'}`;
    this.store.save(); return this.state(id);
  }
  async measure(id) {
    this.config(id);
    const results = await Promise.all(this.registry[id].nodes.map(async node => {
      const start = performance.now();
      try { const response = await this.fetch(`${node}/api/status`, { signal: AbortSignal.timeout(5000), redirect: 'error' });
        await response.body?.cancel(); return { node, ok: response.ok, ms: Math.round(performance.now()-start) }; }
      catch { return { node, ok: false, ms: null }; }
    }));
    this.probes[id] = results;
    const fastest = results.filter(result => result.ok).sort((a,b) => a.ms-b.ms)[0];
    const config = this.config(id);
    if (fastest && !config.manual) {
      this.store.data.builtin_providers ??= {};
      this.store.data.builtin_providers[id] = { ...config, node: fastest.node };
      for (const provider of this.store.data.providers.filter(provider => provider.id.startsWith(`builtin-${id}-`)))
        provider.base_url = `${fastest.node}/${provider.protocol === 'gemini_native' ? 'v1beta' : 'v1'}`;
      this.store.save();
    }
    return this.state(id);
  }
  async request(id, route, method = 'GET', body) {
    const config = this.config(id), token = this.store.keys[`builtin-${id}`];
    if (!config.user_id || !token) throw new Error('Configure New API user ID and access token');
    const response = await this.fetch(`${config.node || this.registry[id].nodes[0]}${route}`, {
      method, redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { Authorization: `Bearer ${token}`, 'New-Api-User': config.user_id, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    // Do not expose raw upstream bodies: token endpoints can echo private keys.
    if (!response.ok) throw new Error(`New API HTTP ${response.status}`);
    const chunks = []; let bytes = 0;
    for await (const chunk of response.body) { bytes += chunk.length; if (bytes > 4*1024*1024) throw new Error('New API response too large'); chunks.push(chunk); }
    const text = Buffer.concat(chunks).toString('utf8');
    const result = JSON.parse(text);
    if (result.success === false) throw new Error('New API rejected the request');
    return result.data;
  }
  async models(id, group = '') {
    if (typeof group !== 'string' || group.length > 256) throw new Error('Invalid group');
    return this.request(id, `/api/user/models${group ? `?group=${encodeURIComponent(group)}` : ''}`);
  }
  async tokens(id) {
    const entries = [];
    for (let page = 1; page <= 100; page++) {
      const data = await this.request(id, `/api/token/?p=${page}&page_size=100`);
      const items = Array.isArray(data) ? data : data?.items ?? [];
      entries.push(...items);
      if (items.length < 100 || (Number.isFinite(data?.total) && entries.length >= data.total)) return entries;
    }
    throw new Error('Too many API tokens; narrow the account token list');
  }
  async account(id) {
    const [account, entries, groups, models] = await Promise.all([
      this.request(id, '/api/user/self'), this.tokens(id),
      this.request(id, '/api/user/self/groups'), this.models(id),
    ]);
    return { quota: account?.quota, used_quota: account?.used_quota, groups, models,
      tokens: entries.map(({ id, name, status, group, model_limits, model_limits_enabled, remain_quota, expired_time, unlimited_quota, allow_ips, cross_group_retry, allow_user_quota_query }) =>
        ({ id, name, status, group, model_limits, model_limits_enabled, remain_quota, expired_time, unlimited_quota, allow_ips, cross_group_retry, allow_user_quota_query })) };
  }
  async editToken(id, input) {
    const tokenId = Number(input.id);
    if (input.id != null && (!Number.isSafeInteger(tokenId) || tokenId < 1)) throw new Error('Invalid token ID');
    const body = { name: String(input.name || 'AXHub').slice(0,50), group: String(input.group || ''),
      expired_time: Number(input.expired_time ?? -1), remain_quota: Number(input.remain_quota ?? 0),
      unlimited_quota: input.unlimited_quota === true, model_limits_enabled: input.model_limits_enabled === true,
      model_limits: String(input.model_limits || '') };
    if (input.id != null) { body.id = tokenId; body.status = Number(input.status ?? 1); }
    if (input.id == null) body.status = Number(input.status ?? 1);
    for (const name of ['allow_ips','cross_group_retry','allow_user_quota_query'])
      if (Object.hasOwn(input,name)) body[name] = input[name];
    if (![1,2].includes(body.status ?? 1) || !Number.isSafeInteger(body.remain_quota) || body.remain_quota < 0 || !Number.isSafeInteger(body.expired_time)) throw new Error('Invalid token parameters');
    await this.request(id, '/api/token/', input.id == null ? 'POST' : 'PUT', body);
    // New API separates status updates from ordinary token edits.
    if (input.id != null && Object.hasOwn(input,'status'))
      await this.request(id, '/api/token/?status_only=true', 'PUT', { id: tokenId, status: body.status });
    return { saved: true };
  }
  async sync(id, { token_id, models }) {
    const numericId = Number(token_id);
    if (!Number.isSafeInteger(numericId) || numericId < 1 || !Array.isArray(models) || !models.length || models.length > 200) throw new Error('Select a token and models');
    const validated = models.map(model => { if (typeof model !== 'string' || !model.trim() || model.length > 256) throw new Error('Invalid model'); return model; });
    const data = await this.request(id, `/api/token/${numericId}/key`, 'POST');
    const key = data?.key; if (typeof key !== 'string' || !key || /\*{3}/.test(key)) throw new Error('Token key unavailable');
    const base = this.config(id).node || this.registry[id].nodes[0];
    const recommendRoute = model => /claude|anthropic/i.test(model) ? { protocol: 'anthropic_messages', kernel: 'claude' } :
      /deepseek/i.test(model) ? { protocol: 'chat_completions', kernel: 'dsh' } :
      /gemini/i.test(model) ? { protocol: 'gemini_native', kernel: 'agy' } : { protocol: 'responses', kernel: 'codex' };
    const modelId = (provider, model) => `${provider}-${model}`.replace(/[^a-zA-Z0-9_.-]/g, '-').slice(0,80) + '-' + crypto.createHash('sha256').update(model).digest('hex').slice(0,12);
    for (const model of validated) {
      const { protocol, kernel } = recommendRoute(model), providerId = `builtin-${id}-${protocol}`;
      this.store.saveProvider({ ...this.store.data.providers.find(provider => provider.id === providerId), id: providerId, name: `${this.registry[id].name} · ${protocol}`, protocol,
        base_url: `${base}/${protocol === 'gemini_native' ? 'v1beta' : 'v1'}`, api_key: key.startsWith('sk-') ? key : `sk-${key}` });
      const identifier = modelId(providerId, model);
      this.store.saveModel({ ...this.store.data.models.find(existing => existing.id === identifier), id: identifier, name: model.slice(0,160), provider_id: providerId, model, kernel });
    }
    return { configured: validated.length };
  }
}
module.exports = { BuiltinProviders, REGISTRY };
