'use strict';
const {TASKS, normalizeTasks} = require('./auxiliary.cjs');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { parse, stringify } = require('smol-toml');

const PROTOCOLS = ['responses', 'chat_completions', 'anthropic_messages', 'gemini_native'];
const KERNELS = ['codex', 'claude', 'dsh', 'agy', 'custom'];
const INSTRUCTION_SCOPES = ['global', ...KERNELS];
const IMAGE_PROTOCOLS = ['openai_images', 'gemini_images', 'gateway_images'];
const IMAGE_MODEL_ID = 'axhub-imagegen';
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.mp4', '.webm', '.mov']);
const IMAGE_DEFAULTS = Object.freeze({
  enabled: false, model_id: '', base_url: '', protocol: 'openai_images',
  aspect_ratios: [], sizes: [], quality: 'auto', count: 1,
  supports_reference_images: false, save_directory: '', extra_json: {},
});
const MEDIA_DEFAULTS = Object.freeze({
  image: { aspect_ratio: 'auto', resolution: 'auto', quality: 'auto', mode: 'base64' },
  video: { aspect_ratio: 'auto', resolution: 'auto', quality: 'auto', mode: 'base64', duration: 5 },
});
const MEDIA_ADAPTERS = Object.freeze({
  image: ['openai_images', 'gemini_images', 'gateway_images', 'generic_async_images'],
  video: ['openai_videos', 'gemini_veo', 'generic_async'],
});
const BACKGROUND_DEFAULTS = Object.freeze({
  enabled: false, source_path: '', source_type: '', overlay_color: '#000000',
  overlay_opacity: 42, background_opacity: 100, blur: 0,
  surface_overlay_color: 'auto', surface_overlay_opacity: 82,
  muted: true, fit: 'cover', scale: 1, offsetX: 0, offsetY: 0,
});
const STARTUP_DEFAULTS = Object.freeze({ enabled: false, source_path: '', muted: true, fit: 'cover', scale: 1, offsetX: 0, offsetY: 0 });
function framing(input) {
  check(['cover','contain'].includes(input.fit), 'Invalid media fit');
  for (const [key, min, max] of [['scale',1,3],['offsetX',-1,1],['offsetY',-1,1]]) {
    input[key] = Number(input[key]);
    check(Number.isFinite(input[key]) && input[key] >= min && input[key] <= max, 'Invalid media framing');
  }
  input.muted = input.muted !== false;
}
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
function providerCredentialEnvironment(value) {
  const digest=crypto.createHash('sha256').update(id(value)).digest('hex').slice(0,24).toUpperCase();
  return `AXHUB_PROVIDER_KEY_${digest}`;
}
function endpoint(value, protocol = 'responses') {
  const base = text(value, 'base URL');
  const u = new URL(base);
  check(u.protocol === 'https:' || (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)), 'Use HTTPS or a loopback HTTP endpoint');
  check(!u.username && !u.password && !u.search && !u.hash, 'Base URL must not contain credentials, query parameters or fragments');
  u.pathname = u.pathname.replace(/\/(?:chat\/completions|responses|messages|models)\/?$/, '').replace(/\/+$/, '');
  if (!u.pathname || u.pathname === '/') u.pathname = protocol === 'gemini_native' ? '/v1beta' : '/v1';
  return u.toString().replace(/\/+$/, '');
}
function imageEndpoint(value) {
  const base = text(value, 'image Base URL', 4096);
  const u = new URL(base);
  check(u.protocol === 'https:' || (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)), 'Use HTTPS or a loopback HTTP image endpoint');
  check(!u.username && !u.password && !u.search && !u.hash, 'Image Base URL must not contain credentials, query parameters or fragments');
  u.pathname = u.pathname.replace(/\/(?:images\/(?:generations|edits|jobs(?:\/[^/]+)?)|videos(?:\/[^/]+(?:\/content)?)?|models)\/?$/, '').replace(/\/+$/, '');
  return u.toString().replace(/\/+$/, '');
}
function list(value, name) {
  check(Array.isArray(value), `${name} must be an array`);
  return [...new Set(value.map(item => text(String(item), name, 64)).filter(Boolean))].slice(0, 32);
}
const LOCAL_VAULT = Buffer.from('AXHUB-LOCAL-V1\0');
const WINDOWS_LOCK_ERRORS = new Set(['EPERM', 'EBUSY', 'EACCES']);
const REPLACE_FALLBACK_ERRORS = new Set(['EXDEV', 'EPERM', 'EBUSY']);
const writeWait = new Int32Array(new SharedArrayBuffer(4));
function atomicWrite(file, data, { platform = process.platform, wait = ms => Atomics.wait(writeWait, 0, 0, ms) } = {}) {
  const retry = operation => {
    for (let attempt = 0; ; attempt++) {
      try { return operation(); }
      catch (error) {
        if (platform !== 'win32' || !WINDOWS_LOCK_ERRORS.has(error.code) || attempt >= 8) throw error;
        wait(20);
      }
    }
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, data, { mode: 0o600 });
    try { retry(() => fs.renameSync(tmp, file)); }
    catch (error) {
      if (!REPLACE_FALLBACK_ERRORS.has(error.code) &&
          !(platform === 'win32' && WINDOWS_LOCK_ERRORS.has(error.code))) throw error;
      // Some mounts deny replacement but permit writing the existing inode.
      retry(() => fs.writeFileSync(file, data, { mode: 0o600 }));
    }
  } finally {
    try { retry(() => fs.unlinkSync(tmp)); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}
const parseJson = value => JSON.parse(value.replace(/^\uFEFF/, ''));
const parseToml = value => parse(value.replace(/^\uFEFF/, ''));
function parseGatewayConfig(content) {
  const value = parseJson(content);
  check(value && typeof value === 'object' && !Array.isArray(value), 'Expected a gateway configuration object');
  return value;
}

class HubStore {
  constructor(home, encryption) {
    this.home = home;
    this.file = path.join(home, 'axhub.config.toml');
    this.threadsFile = path.join(home, 'axhub.threads.json');
    this.vaultFile = path.join(home, 'axhub.credentials.bin');
    this.localVaultFile = path.join(home, 'axhub.credentials.local.bin');
    this.localKeyFile = path.join(home, 'axhub.credentials.key');
    this.encryption = encryption;
    this.document = fs.existsSync(this.file) ? parseToml(fs.readFileSync(this.file, 'utf8')) : {
      model: 'axhub-setup', model_provider: 'axhub',
      approval_policy: 'on-request', sandbox_mode: 'workspace-write',
      model_providers: { axhub: { name: 'AXHub', base_url: 'http://127.0.0.1:1/v1', wire_api: 'responses', requires_openai_auth: false, supports_websockets: false } },
      analytics: { enabled: false },
      feedback: { enabled: false },
    };
    this.document.axhub ??= { providers: [], models: [], default_model: '', sessions: {}, proxy: { enabled: false, port: 8317 } };
    this.data = this.document.axhub;
    this.data.providers ??= []; this.data.models ??= []; this.data.sessions ??= {};
    const legacySessions = this.data.sessions;
    this.threadRoutes = fs.existsSync(this.threadsFile)
      ? parseJson(fs.readFileSync(this.threadsFile, 'utf8')) : { version: 1, threads: {} };
    check(this.threadRoutes.version === 1 && this.threadRoutes.threads && typeof this.threadRoutes.threads === 'object', 'Invalid AXHub thread routing table');
    this.data.sessions = { ...legacySessions, ...this.threadRoutes.threads };
    this.data.proxy ??= { enabled: false, port: 8317, strategy:'round-robin' };
    this.data.proxy.strategy ??= 'round-robin';
    this.data.image_generation = { ...IMAGE_DEFAULTS, ...(this.data.image_generation ?? {}) };
    this.data.image_generation.aspect_ratios = [...new Set((this.data.image_generation.aspect_ratios ?? []).filter(Boolean))];
    this.data.image_generation.sizes = [...new Set((this.data.image_generation.sizes ?? []).filter(Boolean))];
    this.data.image_generation.extra_json ??= {};
    this.data.media_generation ??= { providers: [], models: [] };
    this.data.media_generation.providers ??= [];
    this.data.media_generation.models ??= [];
    this.generatedMediaFile=path.join(home,'axhub.generated-media.json');
    this.generatedMedia=[];
    try {
      const saved=parseJson(fs.readFileSync(this.generatedMediaFile,'utf8'));
      check(Array.isArray(saved),'Invalid generated media index');
      this.generatedMedia=saved.filter(item=>
        item&&typeof item.path==='string'&&path.isAbsolute(item.path)&&
        ({'.mp4':'video/mp4','.webm':'video/webm','.mov':'video/quicktime'})[path.extname(item.path).toLowerCase()]===item.mime_type
      ).slice(-128);
    } catch(error) { if(error.code!=='ENOENT') throw error; }
    this.data.background = { ...BACKGROUND_DEFAULTS, ...(this.data.background ?? {}) };
    this.data.startup_animation = { ...STARTUP_DEFAULTS, ...(this.data.startup_animation ?? {}) };
    this.data.media_options = {
      ...(this.data.media_options ?? {}),
      image: { ...MEDIA_DEFAULTS.image, ...(this.data.media_options?.image ?? {}) },
      video: { ...MEDIA_DEFAULTS.video, ...(this.data.media_options?.video ?? {}) },
    };
    this.data.ui_preferences = {
      reasoning_labels_english: this.data.ui_preferences?.reasoning_labels_english === true,
      analyze_confirm_develop: this.data.ui_preferences?.analyze_confirm_develop === true,
      model_selector_order: Array.isArray(this.data.ui_preferences?.model_selector_order)
        ? [...new Set(this.data.ui_preferences.model_selector_order.filter(value => typeof value === 'string'))] : [],
    };
    this.data.claude = {
      replace_persistent_with_adaptive: this.data.claude?.replace_persistent_with_adaptive === true,
    };
    this.data.developer = {
      compaction_protocol_override_enabled: this.data.developer?.compaction_protocol_override_enabled === true,
      compaction_protocol_override: ['google','anthropic','responses','chat'].includes(this.data.developer?.compaction_protocol_override)
        ? this.data.developer.compaction_protocol_override : 'responses',
      auxiliary_models: normalizeTasks(this.data.developer?.auxiliary_models),
    };
    this.admittedTurns = new Map();
    this.draftThreads = new Set();
    for (const model of this.data.models) delete model.reasoning_effort;
    for (const provider of this.data.providers) provider.base_url = endpoint(provider.base_url, provider.protocol);
    this.keys = this.loadVault();
    let migratedCredentials=false;
    for (const provider of this.data.providers) {
      provider.key_env=providerCredentialEnvironment(provider.id);
      if (Object.hasOwn(provider,'api_key')) {
        const key = text(provider.api_key ?? '', 'API key', 16384);
        if (key && !this.keys[provider.id]) this.keys[provider.id] = key;
        delete provider.api_key;
        migratedCredentials=true;
      }
    }
    for(const provider of this.data.media_generation.providers){
      if(!Object.hasOwn(provider,'api_key'))continue;
      const key=provider.api_key,vaultKey=`media:${provider.kind}:${provider.id}`;
      if(typeof key==='string'&&key&&!this.keys[vaultKey])this.keys[vaultKey]=key;
      delete provider.api_key;
      migratedCredentials=true;
    }
    if(migratedCredentials)this.saveVault();
    this.catalogFile=path.join(home,'axhub.models.json');
    const templatePath=process.env.AXHUB_MODEL_TEMPLATE||path.join(__dirname,'model-template.json');
    this.modelTemplate=parseJson(fs.readFileSync(templatePath,'utf8')).models[0];
    this.save();
  }
  loadVault() {
    let keys = {};
    if (fs.existsSync(this.vaultFile)) {
      const raw = fs.readFileSync(this.vaultFile);
      const content = raw.toString('utf8');
      if (raw.subarray(0, LOCAL_VAULT.length).equals(LOCAL_VAULT)) keys = this.decryptLocal(raw);
      else if (content.startsWith('plain:') || content.trimStart().startsWith('{')) {
        keys = parseJson(content.startsWith('plain:') ? content.slice(6) : content);
      } else {
        try {
          if (this.encryption.getSelectedStorageBackend?.() === 'basic_text') throw new Error('Unprotected keyring');
          keys = parseJson(this.encryption.decryptString(raw));
        }
        catch {
          // Keep the unreadable OS vault intact. New credentials use a separate
          // local vault and are merged when the OS key becomes available again.
          this.lockedVault = true;
          this.credentialWarning = 'Existing OS-encrypted credentials are locked; re-enter keys to use them on this machine.';
        }
      }
    }
    if (fs.existsSync(this.localVaultFile)) Object.assign(keys, this.decryptLocal(fs.readFileSync(this.localVaultFile)));
    check(keys && typeof keys === 'object' && !Array.isArray(keys), 'Invalid credential vault');
    return keys;
  }
  localKey(create = false) {
    if (!fs.existsSync(this.localKeyFile) && create) {
      fs.mkdirSync(this.home, { recursive: true });
      try { fs.writeFileSync(this.localKeyFile, crypto.randomBytes(32), { flag: 'wx', mode: 0o600 }); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    const key = fs.readFileSync(this.localKeyFile);
    check(key.length === 32, 'Invalid local credential key');
    return key;
  }
  decryptLocal(raw) {
    check(raw.length >= LOCAL_VAULT.length + 28 && raw.subarray(0, LOCAL_VAULT.length).equals(LOCAL_VAULT), 'Invalid local credential vault');
    const offset = LOCAL_VAULT.length;
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.localKey(), raw.subarray(offset, offset + 12));
    decipher.setAAD(LOCAL_VAULT);
    decipher.setAuthTag(raw.subarray(offset + 12, offset + 28));
    return parseJson(Buffer.concat([decipher.update(raw.subarray(offset + 28)), decipher.final()]).toString('utf8'));
  }
  saveVault() {
    const json = JSON.stringify(this.keys);
    if (!this.lockedVault) {
      try {
        if (this.encryption?.isEncryptionAvailable?.() && this.encryption.getSelectedStorageBackend?.() !== 'basic_text') {
          atomicWrite(this.vaultFile, this.encryption.encryptString(json));
          if (fs.existsSync(this.localVaultFile)) fs.unlinkSync(this.localVaultFile);
          return;
        }
      } catch { /* Administrators and unavailable DPAPI/keyrings use the local vault. */ }
    }
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.localKey(true), iv);
    cipher.setAAD(LOCAL_VAULT);
    const encrypted = Buffer.concat([cipher.update(json, 'utf8'), cipher.final()]);
    atomicWrite(this.lockedVault ? this.localVaultFile : this.vaultFile,
      Buffer.concat([LOCAL_VAULT, iv, cipher.getAuthTag(), encrypted]));
  }
  save({ catalog = true } = {}) {
    if (fs.existsSync(this.file)) this.document = parseToml(fs.readFileSync(this.file, 'utf8'));
    if (catalog) this.writeCatalog();
    this.document.axhub = { ...this.data };
    delete this.document.axhub.sessions;
    this.saveThreadRoutes();
    this.document.analytics = { enabled: false };
    this.document.feedback = { enabled: false };
    this.document.cli_auth_credentials_store = 'ephemeral';
    this.document.shell_environment_policy ??= {};
    this.document.shell_environment_policy.exclude = [...new Set([
      ...(this.document.shell_environment_policy.exclude ?? []),'AXHUB_CONTROL_*',
      ...this.data.providers.map(provider=>provider.key_env).filter(Boolean),
    ])];
    this.document.model_provider = 'axhub';
    this.document.model_catalog_json = this.catalogFile;
    this.document.model_providers ??= {};
    this.document.model_providers.axhub = {
      name:'AXHub',base_url:'http://127.0.0.1:1/v1',wire_api:'responses',
      requires_openai_auth:false,supports_websockets:false,
    };
    atomicWrite(this.file, stringify(this.document));
  }
  saveThreadRoutes() {
    this.threadRoutes.threads = this.data.sessions;
    const content = JSON.stringify(this.threadRoutes, null, 2) + '\n';
    if (!fs.existsSync(this.threadsFile) || fs.readFileSync(this.threadsFile, 'utf8') !== content)
      atomicWrite(this.threadsFile, content);
  }
  setThreadRoute(thread, selection) {
    const previous = this.data.sessions[thread];
    this.data.sessions[thread] = selection;
    try { this.saveThreadRoutes(); }
    catch (error) {
      if (previous === undefined) delete this.data.sessions[thread];
      else this.data.sessions[thread] = previous;
      throw error;
    }
  }
  selectableModels() {
    const media = this.data.media_generation.models.flatMap(model => {
      const provider = this.data.media_generation.providers.find(item =>
        item.id === model.provider_id && item.kind === model.kind && item.enabled);
      if (!provider || !model.model) return [];
      return [{
        ...model, kernel: 'codex',
        image_generation: model.kind === 'image',
        video_generation: model.kind === 'video',
        media_provider_name: provider.name,
      }];
    });
    const legacy = this.data.image_generation;
    if (legacy?.enabled && legacy.model_id && legacy.base_url &&
        !media.some(model => model.id === IMAGE_MODEL_ID)) {
      media.push({ id: IMAGE_MODEL_ID, name: legacy.model_id, model: legacy.model_id,
        provider_id: IMAGE_MODEL_ID, kernel: 'codex', image_generation: true });
    }
    const all = [...this.data.models, ...media];
    const defaultOrder = all.filter(model => !model.image_generation && !model.video_generation)
      .concat(all.filter(model => model.image_generation), all.filter(model => model.video_generation));
    const byId = new Map(all.map(model => [model.id, model]));
    const custom = this.data.ui_preferences.model_selector_order;
    return custom.length
      ? [...custom.filter(id => byId.has(id)).map(id => byId.get(id)),
        ...defaultOrder.filter(model => !custom.includes(model.id))]
      : defaultOrder;
  }
  writeCatalog(){
    // The native startup config reader requires a nonempty catalog before the
    // settings UI exists. Keep this bootstrap entry out of configured routes.
    const available=this.selectableModels();
    if (!available.some(model => model.id === IMAGE_MODEL_ID)) {
      for (const [thread, selection] of Object.entries(this.data.sessions))
        if (selection.model_id === IMAGE_MODEL_ID) delete this.data.sessions[thread];
      if (this.data.default_model === IMAGE_MODEL_ID) this.data.default_model = this.data.models[0]?.id ?? '';
    }
    if (!this.data.default_model && available.length) this.data.default_model = available[0].id;
    const empty=available.length===0;
    const models=!empty ? available : [
      {id:'axhub-setup',name:'AXHub',model:'axhub-setup',provider_id:'AXHub',kernel:'codex'},
    ];
    const catalog={models:models.map((configured,index)=>{
      const model=structuredClone(this.modelTemplate);
      model.slug=configured.id;
      const provider=this.data.providers.find(p=>p.id===configured.provider_id)
        ??this.data.media_generation.providers.find(p=>p.id===configured.provider_id&&p.kind===(configured.video_generation?'video':'image'));
      model.display_name=empty ? 'No model configured (open Settings)' : configured.id===IMAGE_MODEL_ID ? configured.name : configured.image_generation||configured.video_generation ? `${configured.name} · ${provider?.name??configured.provider_id}` : `${configured.name} · ${provider?.name??configured.provider_id} · ${configured.kernel === 'codex' ? 'Codex' : configured.kernel === 'claude' ? 'Claude' : configured.kernel.toUpperCase()}`;
      model.description=empty ? 'Add a provider and model in Settings → AXHub before sending a message.' : configured.image_generation||configured.video_generation ? `${configured.model} · ${provider?.name??configured.provider_id}` : `${configured.model} · ${provider?.name??configured.provider_id} · ${configured.kernel}`;
      model.tool_mode='direct';
      model.use_responses_lite=false;
      model.multi_agent_version=null;
      model.context_window=configured.context_window??model.context_window??200000;
      model.max_context_window=model.context_window;
      model.effective_context_window_percent=100;
      const percent=provider?.auto_compact_percent;
      model.auto_compact_token_limit=percent == null ? null :
        Number(BigInt(model.context_window)*BigInt(percent)/100n);
      model.supported_in_api=true;
      model.visibility='list';
      // Native model/list sorts by ascending priority. Keep its order identical
      // to selectableModels(), which is also what Settings renders.
      model.priority=index;
      model.is_default=configured.id===(this.data.default_model||models[0].id);
      model.default_reasoning_level='medium';
      model.supported_reasoning_levels=['auto','none','minimal','low','medium','high','xhigh','max','ultra','persistent']
        .map(effort=>({effort,description:effort}));
      model.supports_reasoning_effort_updates=true;
      model.service_tiers=[
        {id:'priority',name:'Fast',description:'Priority processing'},
        {id:'ultrafast',name:'Ultrafast',description:'Ultrafast processing'},
      ];
      model.default_service_tier=null;
      if(configured.image_generation||configured.video_generation) {
        model.default_reasoning_level='none';
        model.supported_reasoning_levels=[{effort:'none',description:'Image generation'}];
        model.service_tiers=[];
        // Direct image turns consume only the latest user message, never compact history.
        model.auto_compact_token_limit=Number.MAX_SAFE_INTEGER;
      }
      return model;
    })};
    const content = JSON.stringify(catalog, null, 2) + '\n';
    let previous;
    try { previous = fs.readFileSync(this.catalogFile, 'utf8'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (previous !== content) atomicWrite(this.catalogFile, content);
    const model=available.find(m=>m.id===this.data.default_model);
    this.document.model=model?.id??models[0]?.id??'axhub-setup';
  }
  state() {
    const imageGeneration = { ...structuredClone(this.data.image_generation), has_key: Boolean(this.keys.imagegen) };
    delete imageGeneration.api_key;
    const publicData = structuredClone(this.data);
    delete publicData.generated_media;
    const background = { ...structuredClone(this.data.background) };
    background.media_url = background.source_path && fs.existsSync(background.source_path)
      ? this.backgroundMediaUrl?.(background.source_path) ?? '' : '';
    return {
      ...publicData,
      selectable_models: structuredClone(this.selectableModels()),
      providers: this.data.providers.map(p => ({ ...p, has_key: Boolean(this.providerKey(p)) })),
      media_generation: {
        ...structuredClone(this.data.media_generation),
        providers: this.data.media_generation.providers.map(provider => {
          const publicProvider={...provider};
          delete publicProvider.api_key;
          return {...publicProvider,has_key:Boolean(this.keys[`media:${provider.kind}:${provider.id}`])};
        }),
        options: structuredClone(this.data.media_options),
      },
      image_generation: imageGeneration,
      background,
      startup_animation: { ...structuredClone(this.data.startup_animation), media_url: this.data.startup_animation.source_path && fs.existsSync(this.data.startup_animation.source_path) ? this.backgroundMediaUrl?.(this.data.startup_animation.source_path) ?? '' : '' },
      home: this.home,
      config_file: this.file,
      protocols: PROTOCOLS,
      kernels: KERNELS,
      credential_warning: this.credentialWarning ?? '',
    };
  }
  imageGenerationRuntime() {
    return { ...structuredClone(this.data.image_generation), ...structuredClone(this.data.media_options.image),
      aspect_ratios:[],sizes:[],api_key:this.keys.imagegen??'' };
  }
  registerGeneratedMedia(source, mime) {
    const file=path.resolve(text(source,'generated media path',4096));
    const type=text(mime,'generated media type',64);
    check(/^axhub-video-\d+-[a-f0-9]{32}\.(?:mp4|webm|mov)$/i.test(path.basename(file)),
      'Invalid generated video filename');
    check(({'.mp4':'video/mp4','.webm':'video/webm','.mov':'video/quicktime'})[path.extname(file).toLowerCase()]===type,
      'Generated video type does not match its file extension');
    check(fs.existsSync(file)&&fs.statSync(file).isFile(),'Generated video file is unavailable');
    const previous=this.generatedMedia;
    this.generatedMedia=[...previous.filter(item=>item.path!==file),{path:file,mime_type:type}].slice(-128);
    try{atomicWrite(this.generatedMediaFile,JSON.stringify(this.generatedMedia,null,2)+'\n');}
    catch(error){this.generatedMedia=previous;throw error;}
    return true;
  }
  generatedMediaUrl(source) {
    const file=path.resolve(text(source,'generated media path',4096));
    if(!this.backgroundMediaUrl || !this.generatedMedia.some(item=>item.path===file) || !fs.existsSync(file)) return '';
    return this.backgroundMediaUrl(file);
  }
  saveMediaProvider(input = {}) {
    const kind = text(input.kind, 'media kind', 16);
    check(['image', 'video'].includes(kind), 'Choose image or video');
    const providerId = id(input.id);
    const adapter = text(input.adapter, 'media adapter', 32);
    check(MEDIA_ADAPTERS[kind].includes(adapter), 'Unsupported media adapter for this provider');
    const provider = {
      id: providerId, kind, name: text(input.name, 'provider name', 160),
      base_url: imageEndpoint(input.base_url), adapter, enabled: input.enabled !== false,
      defaults: Object.fromEntries(Object.keys(MEDIA_DEFAULTS[kind]).map(key => [
        key, input.defaults?.[key] ?? MEDIA_DEFAULTS[kind][key],
      ])),
    };
    check(provider.name && provider.base_url, 'Enter provider name and Base URL');
    for (const key of ['aspect_ratio', 'resolution', 'quality'])
      provider.defaults[key] = text(String(provider.defaults[key] ?? 'auto'), `default ${key}`, 48) || 'auto';
    check(['base64', 'async'].includes(provider.defaults.mode), 'Choose base64 or async mode');
    if (kind === 'video') {
      provider.defaults.duration = Number(provider.defaults.duration ?? 5);
      if (adapter === 'gemini_veo' && provider.defaults.duration === 5) provider.defaults.duration = 8;
      check(Number.isInteger(provider.defaults.duration) && provider.defaults.duration >= 1 && provider.defaults.duration <= 60,
        'Video duration must be 1–60 seconds');
      if (adapter === 'gemini_veo') check([4,6,8].includes(provider.defaults.duration), 'Veo supports 4, 6 or 8 second videos');
    }
    const providers = this.data.media_generation.providers;
    const index = providers.findIndex(item => item.id === providerId && item.kind === kind);
    const previous = index < 0 ? null : providers[index];
    if (index < 0) providers.push(provider); else providers[index] = provider;
    const vaultKey = `media:${kind}:${providerId}`, previousKey = this.keys[vaultKey];
    if (input.api_key) this.keys[vaultKey] = text(input.api_key, 'media API key', 16384);
    try { if (input.api_key) this.saveVault(); this.save(); }
    catch (error) {
      if (index < 0) providers.pop(); else providers[index] = previous;
      if (previousKey === undefined) delete this.keys[vaultKey]; else this.keys[vaultKey] = previousKey;
      if (input.api_key) { try { this.saveVault(); } catch { /* Keep the original save error. */ } }
      throw error;
    }
    return this.state();
  }
  saveMediaModel(input = {}) {
    const kind = text(input.kind, 'media kind', 16);
    check(['image', 'video'].includes(kind), 'Choose image or video');
    const model = {
      id: id(input.id), kind, provider_id: id(input.provider_id),
      model: text(input.model, 'media model ID', 256),
      name: text(input.name || input.model, 'media display name', 160),
      default: input.default === true,
    };
    check(model.model && model.name, 'Enter model ID and display name');
    check(this.data.media_generation.providers.some(provider =>
      provider.id === model.provider_id && provider.kind === kind), 'Choose a matching media provider');
    check(!this.data.models.some(item => item.id === model.id), 'Model ID is already used by a conversation model');
    const previous = this.data.media_generation.models;
    const index = previous.findIndex(item => item.id === model.id);
    check(index < 0 || previous[index].kind === kind, 'Model ID is already used by another media type');
    const previousDefault = this.data.default_model;
    const models = previous.map(item => model.default && item.kind === kind
      ? { ...item, default: false } : item);
    if (index < 0) models.push(model); else models[index] = model;
    this.data.media_generation.models = models;
    if (model.default || !this.data.default_model) this.data.default_model = model.id;
    else if (previous[index]?.default && this.data.default_model === model.id) {
      const fallback = models.find(item => item.kind === kind && item.id !== model.id)?.id
        ?? this.data.models[0]?.id
        ?? models.find(item => item.id !== model.id)?.id
        ?? '';
      this.data.default_model = fallback;
    }
    try { this.save(); }
    catch (error) { this.data.media_generation.models = previous; this.data.default_model = previousDefault; throw error; }
    return this.state();
  }
  removeMediaModel(modelId) {
    const key = id(modelId), model = this.data.media_generation.models.find(item => item.id === key);
    if (!model) return this.state();
    const previous = this.data.media_generation.models;
    this.data.media_generation.models = previous.filter(item => item.id !== key).map(item=>({...item}));
    if (model.default) {
      const nextDefault = this.data.media_generation.models.find(item => item.kind === model.kind);
      if (nextDefault) nextDefault.default = true;
    }
    const sessions = this.data.sessions, defaultModel = this.data.default_model;
    this.data.sessions = Object.fromEntries(Object.entries(sessions).filter(([, value]) => value.model_id !== key));
    if (defaultModel === key) this.data.default_model = this.selectableModels()[0]?.id ?? '';
    try { this.save(); }
    catch (error) {
      this.data.media_generation.models = previous; this.data.sessions = sessions;
      this.data.default_model = defaultModel;
      throw error;
    }
    return this.state();
  }
  removeMediaProvider(providerId, kind) {
    const key = id(providerId), type = text(kind, 'media kind', 16);
    check(!this.data.media_generation.models.some(model => model.provider_id === key && model.kind === type),
      'Remove this provider’s models first');
    const list = this.data.media_generation.providers;
    const index = list.findIndex(item => item.id === key && item.kind === type);
    if (index < 0) return this.state();
    const [provider] = list.splice(index, 1);
    const vaultKey = `media:${type}:${key}`, secret = this.keys[vaultKey];
    delete this.keys[vaultKey];
    try { this.saveVault(); this.save(); }
    catch (error) {
      list.splice(index, 0, provider);
      if (secret !== undefined) this.keys[vaultKey] = secret;
      try { this.saveVault(); } catch { /* Keep the original save error. */ }
      throw error;
    }
    return this.state();
  }
  mediaRuntime(kind, modelId) {
    const type = text(kind, 'media kind', 16);
    check(['image', 'video'].includes(type), 'Choose image or video');
    if (type === 'image' && modelId === IMAGE_MODEL_ID && this.data.image_generation.enabled) {
      return this.imageGenerationRuntime();
    }
    const model = this.data.media_generation.models.find(item => item.id === modelId && item.kind === type);
    check(model, `No ${type} model is configured`);
    const provider = this.data.media_generation.providers.find(item =>
      item.id === model.provider_id && item.kind === type && item.enabled);
    check(provider, `The ${type} provider is disabled or missing`);
    return {
      enabled: true, kind: type, model_id: model.model,
      model: structuredClone(model), provider: structuredClone(provider),
      protocol: provider.adapter, adapter: provider.adapter, provider_name: provider.name, base_url: provider.base_url,
      api_key: this.keys[`media:${type}:${provider.id}`] ?? '',
      mode: this.data.media_options[type].mode,
      aspect_ratio: this.data.media_options[type].aspect_ratio,
      resolution: this.data.media_options[type].resolution,
      quality: this.data.media_options[type].quality,
      duration: type==='video'&&provider.adapter==='gemini_veo'&&![4,6,8].includes(this.data.media_options.video.duration)
        ?8:this.data.media_options[type].duration ?? 5,
      save_directory: this.data.image_generation.save_directory ?? '',
      supports_reference_images: true, sizes: [], aspect_ratios: [], count: 1, extra_json: {},
    };
  }
  mediaSelectorOptions() {
    return this.selectableModels().map(model => ({
      id: model.id, name: model.name,
      kind: model.image_generation ? 'image' : model.video_generation ? 'video' : 'text',
      provider_id: model.provider_id,
      provider_name: model.media_provider_name ?? this.data.providers.find(item => item.id === model.provider_id)?.name ?? '',
    }));
  }
  saveMediaOptions(input = {}) {
    const kind = text(input.kind, 'media kind', 16);
    check(['image','video'].includes(kind), 'Choose image or video');
    const previous = this.data.media_options[kind];
    const next = { ...MEDIA_DEFAULTS[kind], ...previous };
    for (const key of ['aspect_ratio','resolution','quality'])
      if (Object.hasOwn(input, key)) next[key] = text(input[key], key, 48) || 'auto';
    const ratios=['auto','1:1','16:9','9:16','4:3','3:4','3:2','2:3','21:9'];
    const resolutions=kind==='image'?['auto','1K','2K','4K']:['auto','480p','720p','1080p','4k'];
    check(ratios.includes(next.aspect_ratio), 'Unsupported aspect ratio');
    check(resolutions.includes(next.resolution), 'Unsupported resolution');
    check(['auto','standard','high','hd'].includes(next.quality), 'Unsupported quality');
    if (Object.hasOwn(input, 'mode')) next.mode = text(input.mode, 'mode', 16);
    check(['base64','async'].includes(next.mode), 'Choose base64 or async mode');
    if (kind === 'video') {
      if (Object.hasOwn(input, 'duration')) next.duration = Number(input.duration);
      check(Number.isInteger(next.duration) && next.duration >= 1 && next.duration <= 60, 'Duration must be 1–60 seconds');
    }
    this.data.media_options[kind] = next;
    try { this.save(); }
    catch(error) { this.data.media_options[kind] = previous; throw error; }
    return this.state();
  }
  reorderModels(order) {
    const available = this.selectableModels().map(model => model.id);
    check(Array.isArray(order) && new Set(order).size === order.length &&
      order.every(id => available.includes(id)), 'Model order must contain unique configured models');
    const previous = this.data.ui_preferences.model_selector_order;
    this.data.ui_preferences.model_selector_order = [...order];
    try { this.save(); }
    catch(error) { this.data.ui_preferences.model_selector_order = previous; throw error; }
    return this.state();
  }
  resetModelOrder() {
    const previous = this.data.ui_preferences.model_selector_order;
    this.data.ui_preferences.model_selector_order = [];
    try { this.save(); }
    catch(error) { this.data.ui_preferences.model_selector_order = previous; throw error; }
    return this.state();
  }
  saveUiPreferences(input = {}) {
    const previous = this.data.ui_preferences;
    const changes = Object.entries(input);
    check(changes.length > 0 && changes.every(([key, value]) =>
      Object.hasOwn(previous, key) && typeof value === 'boolean'), 'Invalid interface preference');
    this.data.ui_preferences = { ...previous, ...input };
    try { this.save({ catalog: false }); }
    catch (error) { this.data.ui_preferences = previous; throw error; }
    return this.state();
  }
  saveClaudeSettings(input = {}) {
    check(Object.keys(input).length === 1 &&
      typeof input.replace_persistent_with_adaptive === 'boolean', 'Invalid Claude setting');
    const previous = this.data.claude;
    this.data.claude = { replace_persistent_with_adaptive: input.replace_persistent_with_adaptive };
    try { this.save({ catalog: false }); }
    catch (error) { this.data.claude = previous; throw error; }
    return this.state();
  }
  saveDeveloperSettings(input = {}) {
    check(Object.keys(input).every(key=>['compaction_protocol_override_enabled','compaction_protocol_override','auxiliary_models'].includes(key)) &&
      Object.hasOwn(input,'compaction_protocol_override_enabled') && Object.hasOwn(input,'compaction_protocol_override') &&
      typeof input.compaction_protocol_override_enabled === 'boolean' &&
      ['google','anthropic','responses','chat'].includes(input.compaction_protocol_override), 'Invalid developer setting');
    const previous = this.data.developer;
    this.data.developer = { ...input, auxiliary_models: normalizeTasks(input.auxiliary_models ?? previous.auxiliary_models, this.selectableModels()) };
    try { this.save({ catalog: false }); }
    catch (error) { this.data.developer = previous; throw error; }
    return this.state();
  }
  saveImageGeneration(input = {}) {
    const next = { ...IMAGE_DEFAULTS, ...this.data.image_generation, ...input };
    delete next.api_key;
    next.enabled = Boolean(next.enabled);
    next.model_id = text(next.model_id ?? '', 'image model ID', 256);
    next.base_url = next.base_url ? imageEndpoint(next.base_url) : '';
    check(IMAGE_PROTOCOLS.includes(next.protocol), 'Unknown image generation protocol');
    next.aspect_ratios = list(next.aspect_ratios, 'aspect ratios');
    next.sizes = list(next.sizes, 'image sizes');
    next.quality = text(next.quality || 'auto', 'image quality', 64);
    next.count = Number(next.count || 1);
    check(Number.isInteger(next.count) && next.count >= 1 && next.count <= 8, 'Image count must be between 1 and 8');
    next.supports_reference_images = Boolean(next.supports_reference_images);
    next.save_directory = text(next.save_directory ?? '', 'image save directory', 1024);
    check(next.extra_json && typeof next.extra_json === 'object' && !Array.isArray(next.extra_json), 'Image extra JSON must be an object');
    this.data.image_generation = { ...next, extra_json: structuredClone(next.extra_json) };
    if (input.api_key !== undefined && input.api_key !== '') {
      const key = text(input.api_key, 'image API key', 16384);
      const previous = this.keys.imagegen;
      this.keys.imagegen = key;
      try { this.saveVault(); } catch (error) {
        if (previous === undefined) delete this.keys.imagegen; else this.keys.imagegen = previous;
        throw error;
      }
    }
    this.save();
    return this.state();
  }
  clearImageGeneration() {
    const previous = this.keys.imagegen;
    delete this.keys.imagegen;
    try { this.saveVault(); } catch (error) { if (previous !== undefined) this.keys.imagegen = previous; throw error; }
    this.data.image_generation = { ...IMAGE_DEFAULTS };
    for (const [thread, selection] of Object.entries(this.data.sessions))
      if (selection.model_id === IMAGE_MODEL_ID) delete this.data.sessions[thread];
    if (this.data.default_model === IMAGE_MODEL_ID) this.data.default_model = this.data.models[0]?.id ?? '';
    this.save();
    return this.state();
  }
  saveBackground(input = {}) {
    const values = { ...BACKGROUND_DEFAULTS, ...this.data.background, ...input };
    const next = Object.fromEntries(Object.keys(BACKGROUND_DEFAULTS).map(key => [key, values[key]]));
    next.enabled = Boolean(next.enabled);
    framing(next);
    next.source_path = text(next.source_path ?? '', 'background path', 4096);
    const extension = path.extname(next.source_path).toLowerCase();
    check(!next.source_path || IMAGE_EXTENSIONS.has(extension), 'Unsupported background file type');
    next.source_type = next.source_path ? (['.mp4', '.webm', '.mov'].includes(extension) ? 'video' : 'image') : '';
    check(Number.isInteger(Number(next.overlay_opacity)) && Number(next.overlay_opacity) >= 0 && Number(next.overlay_opacity) <= 95, 'Overlay opacity must be 0-95');
    check(Number.isInteger(Number(next.background_opacity)) && Number(next.background_opacity) >= 0 && Number(next.background_opacity) <= 100, 'Background opacity must be 0-100');
    check(Number.isInteger(Number(next.blur)) && Number(next.blur) >= 0 && Number(next.blur) <= 40, 'Background blur must be 0-40');
    next.overlay_opacity = Number(next.overlay_opacity);
    next.background_opacity = Number(next.background_opacity);
    next.blur = Number(next.blur);
    next.overlay_color = text(next.overlay_color || '#000000', 'overlay color', 32);
    next.surface_overlay_color = text(next.surface_overlay_color, 'surface overlay color', 16);
    check(next.surface_overlay_color === 'auto' || /^#[\da-f]{6}$/i.test(next.surface_overlay_color), 'Surface overlay color must be auto or #RRGGBB');
    check(Number.isInteger(Number(next.surface_overlay_opacity)) && Number(next.surface_overlay_opacity) >= 0 && Number(next.surface_overlay_opacity) <= 100, 'Surface overlay opacity must be 0-100');
    next.surface_overlay_opacity = Number(next.surface_overlay_opacity);
    this.data.background = next;
    this.save({ catalog: false });
    return this.state();
  }
  saveStartupAnimation(input = {}) {
    const values = { ...STARTUP_DEFAULTS, ...this.data.startup_animation, ...input };
    const next = Object.fromEntries(Object.keys(STARTUP_DEFAULTS).map(key => [key, values[key]]));
    next.enabled = Boolean(next.enabled);
    next.source_path = text(next.source_path, 'startup media', 4096);
    check(!next.source_path || /\.(mp4|webm|mov)$/i.test(next.source_path), 'Unsupported startup video');
    framing(next);
    this.data.startup_animation = next;
    this.save({ catalog: false });
    return this.state();
  }
  providerKey(provider) {
    // Release the managed credential only after authenticated gateway readiness.
    const base = `http://127.0.0.1:${Number(this.data.proxy.port) || 8317}`;
    const local = provider.base_url === `${base}/v1` || provider.base_url === `${base}/v1beta`;
    if (local && this.data.proxy.enabled)
      return this.gatewayReady ? this.keys['proxy-client'] ?? '' : '';
    if (['proxy-client','proxy-management'].includes(provider.id)) return '';
    const key = Object.hasOwn(this.keys, provider.id) ? this.keys[provider.id] : '';
    if (!local && key === this.keys['proxy-client']) return '';
    return key || '';
  }
  connectGatewayProvider() {
    this.gatewayProcessConfig();
    const proxyKey=this.keys['proxy-client'];
    check(typeof proxyKey==='string'&&proxyKey.length>=32,'The secure gateway client credential is unavailable');
    return this.saveProvider({
      id:'axhub-gateway',
      name:'Embedded CLIProxyAPI',
      base_url:`http://127.0.0.1:${Number(this.data.proxy.port)||8317}/v1`,
      protocol:'responses',
      api_key:proxyKey,
    });
  }
  saveProvider(input) {
    const provider = {
      id: id(input.id), name: text(input.name, 'provider name', 160),
      base_url: endpoint(input.base_url, input.protocol), protocol: input.protocol,
      key_env: providerCredentialEnvironment(input.id), headers: {},
    };
    check(PROTOCOLS.includes(provider.protocol), 'Unknown native protocol');
    check(provider.name.length > 0, 'Enter the provider name');
    const index = this.data.providers.findIndex(p => p.id === provider.id);
    const compactPercent = Object.hasOwn(input, 'auto_compact_percent') ?
      input.auto_compact_percent : this.data.providers[index]?.auto_compact_percent;
    if (compactPercent !== '' && compactPercent != null) {
      const percent = Number(compactPercent);
      check(Number.isInteger(percent) && percent >= 0 && percent <= 100, 'Auto-compact percentage must be 1-100, 0 to disable, or blank for the default');
      provider.auto_compact_percent = percent;
    }
    for (const [key, value] of Object.entries(input.headers ?? {})) {
      check(/^[a-zA-Z0-9-]+$/.test(key) && !['authorization', 'x-api-key', 'x-goog-api-key', 'cookie', 'host'].includes(key.toLowerCase()), 'Use the credential field for authentication');
      provider.headers[key] = text(value, 'HTTP header', 2048);
      check(!/[\r\n]/.test(provider.headers[key]), 'Invalid HTTP header');
    }
    check(!['proxy-client','proxy-management'].includes(provider.id), 'Reserved gateway credential ID');
    if (input.api_key?.trim()) {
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
    if (Object.hasOwn(this.keys, key)) {
      const previous = this.keys[key];
      delete this.keys[key];
      try { this.saveVault(); } catch (error) { this.keys[key] = previous; throw error; }
    }
    this.data.providers = this.data.providers.filter(p => p.id !== key);
    this.save(); return this.state();
  }
  saveModel(input) {
    const model = { id: id(input.id), name: text(input.name, 'model name', 160), provider_id: id(input.provider_id), model: text(input.model, 'upstream model', 256), kernel: input.kernel };
    check(model.id !== IMAGE_MODEL_ID, 'This model ID is reserved for image generation');
    check(model.model.length > 0, 'Enter the upstream model ID');
    check(model.name.length > 0, 'Enter the model display name');
    check(this.data.providers.some(p => p.id === model.provider_id), 'Choose a configured provider');
    check(KERNELS.includes(model.kernel), 'Unknown kernel');
    const index = this.data.models.findIndex(m => m.id === model.id);
    model.context_window = Number(input.context_window ?? this.data.models[index]?.context_window ?? this.modelTemplate.context_window ?? 200000);
    check(Number.isSafeInteger(model.context_window) && model.context_window > 0, 'Context window must be a positive safe integer');
    if (input.thinking_budget !== '' && input.thinking_budget != null) {
      model.thinking_budget = Number(input.thinking_budget);
      check(Number.isInteger(model.thinking_budget) && model.thinking_budget >= 0 && model.thinking_budget <= 128000, 'Invalid thinking budget');
    }
    if (input.max_output_tokens !== '' && input.max_output_tokens != null) {
      model.max_output_tokens = Number(input.max_output_tokens);
      check(Number.isInteger(model.max_output_tokens) && model.max_output_tokens > 0 && model.max_output_tokens <= 256000, 'Invalid output-token limit');
    } else delete model.max_output_tokens;
    if (model.kernel === 'custom') model.custom_prompt = text(input.custom_prompt ?? '', 'custom prompt', 256000);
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
    if (thread && input.model_id == null) {
      // An explicit reset must override old private history hints after restart.
      this.setThreadRoute(thread, { model_id: '', inherit: true });
      this.admittedTurns.delete(thread);
      return this.state();
    }
    check(this.selectableModels().some(m => m.id === input.model_id), 'Choose a configured model');
    check(input.kernel == null || KERNELS.includes(input.kernel), 'Unknown kernel');
    check(input.effort == null || ['auto','none','minimal','low','medium','high','xhigh','max','ultra','persistent'].includes(input.effort), 'Invalid reasoning effort');
    if (thread) {
      const selected = this.selectableModels().find(model => model.id === input.model_id);
      this.setThreadRoute(thread, { model_id: input.model_id, provider_id: selected.provider_id, ...(input.kernel ? { kernel: input.kernel } : {}) });
      const admitted=this.admittedTurns.get(thread);
      if(admitted)this.admittedTurns.set(thread,{model_id:selected.id,effort:input.effort??admitted.effort});
      return this.state();
    }
    else {
      this.data.default_model = input.model_id;
      this.data.default_kernel = input.kernel ?? null;
    }
    this.save(); return this.state();
  }
  rememberDraft(input) {
    const thread = text(input.thread_id, 'thread', 128);
    check(/^[a-fA-F0-9-]{32,64}$/.test(thread), 'Invalid thread ID');
    this.draftThreads.add(thread);
  }
  claimDraft(input) {
    const thread = text(input.thread_id, 'thread', 128);
    check(/^[a-fA-F0-9-]{32,64}$/.test(thread), 'Invalid thread ID');
    const requested = this.selectableModels().find(model => model.id === input.model_id || model.model === input.model_id);
    const previous = this.data.sessions[thread];
    check(input.model_id == null || requested, 'The selected model is not configured; choose a model before sending');
    const chosen = requested ?? this.selectableModels().find(model=>model.id===(previous?.model_id||this.data.default_model));
    check(chosen, 'Choose a configured model before sending');
    const effort = input.effort ?? null;
    check(effort===null || ['auto','none','minimal','low','medium','high','xhigh','max','ultra','persistent'].includes(effort), 'Invalid reasoning effort');
    if (requested && requested.id !== previous?.model_id)
      this.select({ thread_id: thread, model_id: requested.id,
        kernel:!previous&&this.draftThreads.has(thread)?this.data.default_kernel??null:null });
    this.admittedTurns.set(thread,{model_id:chosen.id,effort});
    if (!this.draftThreads.has(thread)) return;
    if (!this.data.sessions[thread] && this.data.default_kernel) {
      const model = this.data.models.find(model => model.id === input.model_id || model.model === input.model_id);
      this.select({ thread_id: thread, model_id: model?.id ?? this.data.default_model, kernel: this.data.default_kernel });
    }
    this.draftThreads.delete(thread);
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
  runtime(thread, requestedModel, task = '') {
    check(task === '' || TASKS.includes(task), 'Unknown auxiliary task');
    const selection = this.data.sessions[thread];
    let restoredModel = '';
    if (!selection && /^[a-fA-F0-9-]{32,64}$/.test(thread)) {
      try {
        const saved = parseJson(fs.readFileSync(path.join(this.home, 'axhub', 'thread-state', `${thread}.json`), 'utf8'));
        restoredModel = saved.runtime?.model || saved.runtime?.collaboration_mode?.settings?.model || '';
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    const models = this.selectableModels();
    const known = value => models.some(m => m.id === value || m.model === value);
    const policy = task ? this.data.developer.auxiliary_models[task] : null;
    check(!requestedModel || requestedModel==='axhub-setup' || known(requestedModel) ||
      policy?.enabled || selection?.model_id || this.admittedTurns.has(thread) || known(restoredModel),
      'The requested model is not configured; select a model before sending');
    const admitted = this.admittedTurns.get(thread);
    const selected = policy?.enabled ? policy.model_id :
      (task ? selection?.model_id || admitted?.model_id : admitted?.model_id || selection?.model_id) ||
      (known(requestedModel) ? requestedModel : known(restoredModel) ? restoredModel : this.data.default_model);
    const model = models.find(m => m.id === selected || m.model === selected);
    check(model, 'Add a provider and model in AXHub settings');
    check(!task || !model.image_generation&&!model.video_generation, 'Choose a text or transcription model for this auxiliary task');
    const image = this.data.image_generation;
    if(model.image_generation||model.video_generation) {
      const kind=model.video_generation?'video':'image';
      if(model.id===IMAGE_MODEL_ID && !this.data.media_generation.models.some(item => item.id === model.id)) {
        const provider={id:IMAGE_MODEL_ID,name:image.model_id,base_url:image.base_url,
          protocol:image.protocol==='gemini_images'?'gemini_native':'responses',auto_compact_percent:0};
        if(thread&&!selection)this.setThreadRoute(thread,{model_id:model.id,provider_id:provider.id,kernel:'codex'});
        return {provider,model:{...model,kernel:'codex'},api_key:this.keys.imagegen??'',
          instructions:'',media:this.imageGenerationRuntime()};
      }
      const mediaProvider=this.data.media_generation.providers.find(item=>item.id===model.provider_id&&item.kind===kind);
      check(mediaProvider,`The ${kind} provider no longer exists`);
      const provider={id:mediaProvider.id,name:mediaProvider.name,base_url:mediaProvider.base_url,
        protocol:'responses',auto_compact_percent:0};
      if(thread&&!selection)this.setThreadRoute(thread,{model_id:model.id,provider_id:provider.id,kernel:'codex'});
      return {provider,model:{...model,kernel:'codex',media_kind:kind},api_key:this.keys[`media:${kind}:${provider.id}`]??'',
        instructions:'',media:this.mediaRuntime(kind,model.id)};
    }
    const provider = model.image_generation ? {
      id: IMAGE_MODEL_ID, name: image.model_id, base_url: image.base_url,
      protocol: image.protocol === 'gemini_images' ? 'gemini_native' : 'responses',
      auto_compact_percent: 0,
    } : this.data.providers.find(p => p.id === model.provider_id);
    check(provider, 'The selected provider no longer exists');
    const kernel = model.image_generation ? 'codex' : policy?.enabled ? model.kernel : selection?.kernel || (!thread && this.data.default_kernel) || model.kernel;
    if (thread && !selection && !task) {
      this.setThreadRoute(thread, { model_id: model.id, provider_id: provider.id, kernel });
    }
    const api_key = model.image_generation
      ? this.keys.imagegen ?? ''
      : this.providerKey(provider);
    const gatewayBase = `http://127.0.0.1:${Number(this.data.proxy.port) || 8317}`;
    const managedGateway = this.data.proxy.enabled
      && (provider.base_url === `${gatewayBase}/v1` || provider.base_url === `${gatewayBase}/v1beta`);
    check(!managedGateway || this.gatewayReady, 'The embedded gateway is not ready; wait for its authenticated health check before sending.');
    check(api_key || !this.lockedVault || !managedGateway, this.credentialWarning);
    return { provider, model: { ...model, kernel,
      ...(admitted?.effort!=null?{reasoning_effort:admitted.effort}:{}),
      claude_persistent_adaptive: this.data.claude.replace_persistent_with_adaptive,
      compaction_protocol_override: this.data.developer.compaction_protocol_override_enabled
        ? ({google:'gemini_native',anthropic:'anthropic_messages',responses:'responses',chat:'chat_completions'})[this.data.developer.compaction_protocol_override] : null },
      api_key, instructions: model.image_generation ? '' : `${this.instructions('global').content}\n\n${this.instructions(kernel).content}` };
  }
  proxyConfig(content) {
    const file = path.join(this.home, 'axhub-proxy', 'settings.json');
    if (content !== undefined) {
      check(typeof content === 'string' && Buffer.byteLength(content) <= 512000, 'Proxy configuration is too large');
      const parsed = parseGatewayConfig(content);
      const managed = ['host','port','server','access','remote-management','management','auth-dir','home','observability'];
      check(managed.every(key => !Object.hasOwn(parsed, key)), 'Listener, discovery, client authentication and management are owned by AXHub');
      atomicWrite(file, JSON.stringify(parsed, null, 2) + '\n');
    }
    if (!fs.existsSync(file)) atomicWrite(file, JSON.stringify({ 'config-version': 8, routing: { strategy:'round-robin' } }, null, 2) + '\n');
    return { file, content: fs.readFileSync(file, 'utf8') };
  }
  setGatewayPort(value) {
    const port=Number(value);
    check(Number.isInteger(port)&&port>=1024&&port<=65535, 'Choose a loopback port between 1024 and 65535');
    const previousPort=this.data.proxy.port;
    const provider=this.data.providers.find(item=>item.id==='axhub-gateway');
    const previousUrl=provider?.base_url;
    this.gatewayReady=false;
    this.data.proxy.port=port;
    if(provider)provider.base_url=`http://127.0.0.1:${port}/v1`;
    try{this.save();}
    catch(error){
      this.data.proxy.port=previousPort;
      if(provider)provider.base_url=previousUrl;
      throw error;
    }
    return this.state();
  }
  setGatewayStrategy(value) {
    const strategy=text(value,'account-pool strategy',32);
    check(['round-robin','weighted-round-robin','fill-first'].includes(strategy),'Choose a supported account-pool strategy');
    this.data.proxy.strategy=strategy;
    this.save();
    return strategy;
  }
  gatewayProcessConfig() {
    const file = path.join(this.home, 'axhub-proxy', 'config.yaml');
    if (!this.keys['proxy-client']) {
      this.keys['proxy-client'] ??= crypto.randomBytes(24).toString('hex');
      this.saveVault();
    }
    if (!this.keys['proxy-management']) {
      this.keys['proxy-management'] = crypto.randomBytes(32).toString('hex');
      this.saveVault();
    }
    const config=parseGatewayConfig(this.proxyConfig().content);
    for (const key of ['host','port','remote-management','auth-dir','home','logging-to-file','request-log','usage-statistics-enabled','debug','pprof']) delete config[key];
    config['config-version']=8;
    config.server={host:'127.0.0.1',port:Number(this.data.proxy.port)||8317,discovery:{enabled:false}};
    config.routing={...(config.routing??{}),strategy:this.data.proxy.strategy};
    config.management={
      'allow-remote':false,
      'secret-key':'',
      'disable-control-panel':true,
      'disable-auto-update-panel':true,
    };
    config.oauth={...config.oauth,'auth-dir':path.join(this.home,'axhub-proxy','auth').replaceAll('\\','/')};
    config.access={'api-keys':[this.keys['proxy-client']]};
    config.observability={logs:{'logging-to-file':false,'request-log':false},usage:{'usage-statistics-enabled':false}};
    // JSON is accepted by the gateway's YAML parser; serialization avoids ambiguous scalar syntax.
    atomicWrite(file,JSON.stringify(config,null,2)+'\n');
    return { file };
  }
}
module.exports = { HubStore, PROTOCOLS, KERNELS, atomicWrite, endpoint, parseGatewayConfig };
