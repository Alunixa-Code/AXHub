'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { parse, stringify } = require('smol-toml');

const PROTOCOLS = ['responses', 'chat_completions', 'anthropic_messages', 'gemini_native'];
const KERNELS = ['codex', 'claude', 'dsh', 'custom'];
const INSTRUCTION_SCOPES = ['global', ...KERNELS];
function check(condition, message) { if (!condition) throw new Error(message); }
function text(value, name, max = 4096) {
  check(typeof value === 'string' && value.length <= max && !value.includes('\0'), `Invalid ${name}`);
  return value.trim();
}
function id(value) {
  const v = text(value, 'id', 96);
  check(/^[a-zA-Z0-9_.-]+$/.test(v), 'Use letters, numbers, underscores, dots or hyphens for IDs');
  return v;
}
function endpoint(value) {
  const base = text(value, 'base URL');
  const u = new URL(base);
  check(u.protocol === 'https:' || (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)), 'Use HTTPS or a loopback HTTP endpoint');
  check(!u.username && !u.password && !u.search && !u.hash, 'Base URL must not contain credentials, query parameters or fragments');
  return base.replace(/\/+$/, '');
}
function atomicWrite(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, data, { mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
}
function parseYamlScalar(raw) {
  const value = raw.trim();
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^-?\d+$/.test(value)) return Number(value);
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) return value.slice(1, -1);
  if (value.startsWith('[') && value.endsWith(']')) return value.slice(1, -1).split(',').map(item => item.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
  return value.replace(/\s+#.*$/, '').trim();
}
function parseGatewayConfig(content) {
  const lines = content.split(/\r?\n/);
  const values = {};
  const seen = new Set();
  let section = '';
  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const match = /^(\s*)([A-Za-z0-9_-]+):(?:\s*(.*))?$/.exec(line);
    if (!match) continue;
    const indent = match[1].length;
    const key = match[2];
    const raw = match[3] ?? '';
    if (indent === 0) {
      if (seen.has(key)) throw new Error(`duplicate YAML keys: ${key}`);
      seen.add(key); section = key;
      if (raw) values[key] = parseYamlScalar(raw);
      else values[key] = {};
    } else if (indent <= 2 && section) {
      const full = `${section}.${key}`;
      if (seen.has(full)) throw new Error(`duplicate YAML keys: ${full}`);
      seen.add(full);
      values[section] ??= {};
      values[section][key] = raw ? parseYamlScalar(raw) : {};
    } else if (indent <= 4 && section && typeof values[section] === 'object') {
      const parent = Object.keys(values[section]).at(-1);
      const full = `${section}.${parent}.${key}`;
      if (seen.has(full)) throw new Error(`duplicate YAML keys: ${full}`);
      seen.add(full);
      values[section][parent] ??= {};
      values[section][parent][key] = parseYamlScalar(raw);
    }
  }
  const apiKeys = [];
  let inAccess = false;
  for (const line of lines) {
    if (/^access:\s*$/.test(line)) { inAccess = true; continue; }
    if (inAccess && /^\S/.test(line)) inAccess = false;
    if (inAccess && /^\s+-\s+/.test(line)) apiKeys.push(parseYamlScalar(line.replace(/^\s+-\s+/, '')));
  }
  values.access ??= {};
  values.access['api-keys'] = apiKeys;
  return values;
}

class HubStore {
  constructor(home, encryption) {
    this.home = home;
    this.file = path.join(home, 'axhub.config.toml');
    this.vaultFile = path.join(home, 'axhub.credentials.bin');
    this.encryption = encryption;
    this.document = fs.existsSync(this.file) ? parse(fs.readFileSync(this.file, 'utf8')) : {
      model: 'axhub/setup', model_provider: 'axhub',
      approval_policy: 'never', sandbox_mode: 'danger-full-access',
      model_providers: { axhub: { name: 'AXHub', base_url: 'http://127.0.0.1:1/v1', wire_api: 'responses', requires_openai_auth: false, supports_websockets: false } },
      analytics: { enabled: false },
      feedback: { enabled: false },
    };
    this.document.axhub ??= { providers: [], models: [], default_model: '', sessions: {}, proxy: { enabled: false, port: 8317 } };
    this.data = this.document.axhub;
    this.data.providers ??= []; this.data.models ??= []; this.data.sessions ??= {};
    this.data.proxy ??= { enabled: false, port: 8317 };
    this.keys = this.loadVault();
    this.catalogFile=path.join(home,'axhub.models.json');
    const templatePath=process.env.AXHUB_MODEL_TEMPLATE||path.join(__dirname,'model-template.json');
    this.modelTemplate=JSON.parse(fs.readFileSync(templatePath,'utf8')).models[0];
    this.document.model_provider='axhub';
    this.document.model_catalog_json=this.catalogFile;
    this.document.model_providers??={};
    this.document.model_providers.axhub={name:'AXHub',base_url:'https://127.0.0.1.invalid/v1',wire_api:'responses',requires_openai_auth:false,supports_websockets:false,env_key:'AXHUB_IN_PROCESS_ROUTING'};
    if (!fs.existsSync(this.file)) this.save();
  }
  loadVault() {
    if (!fs.existsSync(this.vaultFile)) return {};
    check(this.encryption.isEncryptionAvailable(), 'Unlock the operating-system credential store to read API keys');
    return JSON.parse(this.encryption.decryptString(fs.readFileSync(this.vaultFile)));
  }
  saveVault() {
    check(this.encryption.isEncryptionAvailable(), 'An operating-system credential store is required to save API keys');
    check(this.encryption.getSelectedStorageBackend?.() !== 'basic_text', 'A secure system credential store is required');
    atomicWrite(this.vaultFile, this.encryption.encryptString(JSON.stringify(this.keys)));
  }
  save() {
    this.document.analytics = { enabled: false };
    this.document.feedback = { enabled: false };
    this.writeCatalog();
    atomicWrite(this.file, stringify(this.document));
  }
  writeCatalog(){
    if(this.data.models.length===0){if(fs.existsSync(this.catalogFile))fs.unlinkSync(this.catalogFile);return;}
    const catalog={models:this.data.models.map((configured,index)=>{
      const model=structuredClone(this.modelTemplate);
      model.slug=configured.id;
      model.display_name=configured.name;
      model.description=`${configured.name} · ${this.data.providers.find(p=>p.id===configured.provider_id)?.name??configured.provider_id}`;
      model.tool_mode='direct';
      model.multi_agent_version=null;
      model.context_window=model.context_window||200000;
      model.max_context_window=model.max_context_window||model.context_window;
      model.supported_in_api=true;
      model.visibility='list';
      model.priority=this.data.models.length-index;
      model.is_default=configured.id===this.data.default_model;
      if(configured.reasoning_effort)model.default_reasoning_level=configured.reasoning_effort;
      model.supported_reasoning_levels=model.supported_reasoning_levels.filter(e=>e.effort!=='ultra');
      return model;
    })};
    atomicWrite(this.catalogFile,JSON.stringify(catalog,null,2)+'\n');
    const model=this.data.models.find(m=>m.id===this.data.default_model);
    this.document.model=model?.id??this.data.models[0]?.id??'';
    const provider=this.data.providers.find(p=>p.id===model?.provider_id);
    this.document.model_providers.axhub.base_url=provider?.base_url??'https://127.0.0.1.invalid/v1';
    this.document.model_providers.axhub.name=provider?.name??'AXHub';
  }
  state() {
    return {
      ...structuredClone(this.data),
      providers: this.data.providers.map(p => ({ ...p, has_key: Boolean(this.keys[p.id]) })),
      home: this.home,
      config_file: this.file,
      protocols: PROTOCOLS,
      kernels: KERNELS,
    };
  }
  saveProvider(input) {
    const provider = {
      id: id(input.id), name: text(input.name, 'provider name', 160),
      base_url: endpoint(input.base_url), protocol: input.protocol,
      key_env: '', headers: {},
    };
    check(PROTOCOLS.includes(provider.protocol), 'Unknown native protocol');
    for (const [key, value] of Object.entries(input.headers ?? {})) {
      check(/^[a-zA-Z0-9-]+$/.test(key) && !['authorization', 'x-api-key', 'x-goog-api-key', 'cookie', 'host'].includes(key.toLowerCase()), 'Use the credential field for authentication');
      provider.headers[key] = text(value, 'HTTP header', 2048);
      check(!/[\r\n]/.test(provider.headers[key]), 'Invalid HTTP header');
    }
    const index = this.data.providers.findIndex(p => p.id === provider.id);
    if (input.api_key !== undefined && input.api_key !== '') {
      const key = text(input.api_key, 'API key', 16384);
      const old = this.keys[provider.id];
      this.keys[provider.id] = key;
      try { this.saveVault(); } catch (error) { if (old === undefined) delete this.keys[provider.id]; else this.keys[provider.id] = old; throw error; }
    }
    if (index < 0) this.data.providers.push(provider); else this.data.providers[index] = provider;
    this.save();
    return this.state();
  }
  removeProvider(providerId) {
    const key = id(providerId);
    check(!this.data.models.some(m => m.provider_id === key), 'Remove or reassign this provider’s models first');
    this.data.providers = this.data.providers.filter(p => p.id !== key);
    delete this.keys[key]; this.saveVault(); this.save(); return this.state();
  }
  saveModel(input) {
    const model = { id: id(input.id), name: text(input.name, 'model name', 160), provider_id: id(input.provider_id), model: text(input.model, 'upstream model', 256), kernel: input.kernel };
    check(model.model.length > 0, 'Enter the upstream model ID');
    check(this.data.providers.some(p => p.id === model.provider_id), 'Choose a configured provider');
    check(KERNELS.includes(model.kernel), 'Unknown kernel');
    if (input.reasoning_effort) model.reasoning_effort = text(input.reasoning_effort, 'reasoning effort', 32);
    if (input.thinking_budget !== '' && input.thinking_budget != null) {
      model.thinking_budget = Number(input.thinking_budget);
      check(Number.isInteger(model.thinking_budget) && model.thinking_budget >= 0 && model.thinking_budget <= 128000, 'Invalid thinking budget');
    }
    model.max_output_tokens = Number(input.max_output_tokens || 8192);
    check(Number.isInteger(model.max_output_tokens) && model.max_output_tokens >= 256 && model.max_output_tokens <= 256000, 'Invalid output-token limit');
    if (model.kernel === 'custom') model.custom_prompt = text(input.custom_prompt ?? '', 'custom prompt', 256000);
    const index = this.data.models.findIndex(m => m.id === model.id);
    if (index < 0) this.data.models.push(model); else this.data.models[index] = model;
    if (!this.data.default_model || input.default) {
      this.data.default_model = model.id;
      this.document.model = model.model;
    }
    this.save(); return this.state();
  }
  removeModel(modelId) {
    const key = id(modelId);
    this.data.models = this.data.models.filter(m => m.id !== key);
    for (const [thread, selection] of Object.entries(this.data.sessions)) if (selection.model_id === key) delete this.data.sessions[thread];
    if (this.data.default_model === key) this.data.default_model = this.data.models[0]?.id ?? '';
    this.save(); return this.state();
  }
  select(input) {
    const thread = text(input.thread_id ?? '', 'thread', 128);
    check(thread === '' || /^[a-fA-F0-9-]{32,64}$/.test(thread), 'Invalid thread ID');
    check(this.data.models.some(m => m.id === input.model_id), 'Choose a configured model');
    check(input.kernel == null || KERNELS.includes(input.kernel), 'Unknown kernel');
    if (thread) this.data.sessions[thread] = { model_id: input.model_id, ...(input.kernel ? { kernel: input.kernel } : {}) };
    else this.data.default_model = input.model_id;
    this.save(); return this.state();
  }
  instructions(scope, content) {
    check(INSTRUCTION_SCOPES.includes(scope), 'Unknown instruction scope');
    const file = path.join(this.home, scope === 'global' ? 'axhub.instructions.md' : `axhub.${scope}.instructions.md`);
    if (content !== undefined) {
      check(typeof content === 'string' && Buffer.byteLength(content) <= 256000 && !content.includes('\0'), 'Instruction text exceeds the size limit');
      atomicWrite(file, content);
    }
    return { scope, file, content: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '' };
  }
  runtime(thread, requestedModel) {
    const selection = this.data.sessions[thread];
    const selected = this.data.models.some(m => m.id === requestedModel || m.model === requestedModel) ? requestedModel : (selection?.model_id || this.data.default_model);
    const model = this.data.models.find(m => m.id === selected || m.model === selected);
    check(model, 'Add a provider and model in AXHub settings');
    const provider = this.data.providers.find(p => p.id === model.provider_id);
    check(provider, 'The selected provider no longer exists');
    const kernel = selection?.kernel || model.kernel;
    return { provider, model: { ...model, kernel }, api_key: this.keys[provider.id] ?? '', instructions: `${this.instructions('global').content}\n\n${this.instructions(kernel).content}` };
  }
  proxyConfig(content) {
    const file = path.join(this.home, 'axhub-proxy', 'config.yaml');
    if (content !== undefined) {
      check(typeof content === 'string' && Buffer.byteLength(content) <= 512000, 'Proxy configuration is too large');
      const parsed = parseGatewayConfig(content);
      check(parsed?.server?.host === '127.0.0.1', 'The embedded gateway must bind to 127.0.0.1');
      check(parsed.server.port === (Number(this.data.proxy.port) || 8317), 'The gateway port must match the AXHub port');
      check(parsed?.server?.discovery?.enabled !== true, 'Local-network discovery must remain disabled');
      check(parsed?.management?.['allow-remote'] !== true, 'Remote management must remain disabled');
      check(parsed?.['access']?.['api-keys']?.includes(this.keys['proxy-client']), 'The local gateway credential is required');
      atomicWrite(file, content);
    }
    if (!fs.existsSync(file)) {
      this.keys['proxy-client'] ??= crypto.randomBytes(24).toString('hex');
      this.saveVault();
      const auth = path.join(this.home, 'axhub-proxy', 'auth').replace(/\\/g, '/');
      const yaml = `config-version: 8\nserver:\n  host: "127.0.0.1"\n  port: ${Number(this.data.proxy.port) || 8317}\n  discovery:\n    enabled: false\nmanagement:\n  allow-remote: false\n  secret-key: ""\n  disable-control-panel: true\noauth:\n  auth-dir: ${JSON.stringify(auth)}\naccess:\n  api-keys:\n    - ${JSON.stringify(this.keys['proxy-client'])}\nobservability:\n  logs:\n    logging-to-file: false\n    request-log: false\n  usage:\n    usage-statistics-enabled: false\n`;
      atomicWrite(file, yaml);
    }
    return { file, content: fs.readFileSync(file, 'utf8') };
  }
}
module.exports = { HubStore, PROTOCOLS, KERNELS, atomicWrite, endpoint, parseGatewayConfig };
