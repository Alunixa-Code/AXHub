import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { Rpc } from '../scripts/verify-backend.mjs';
const require = createRequire(import.meta.url);
const { HubStore, parseGatewayConfig } = require('../desktop/store.cjs');
const { startControl } = require('../desktop/control.cjs');
const { inspectImageGeneration } = require('../desktop/imagegen-client.cjs');
function setup() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'axhub-store-'));
  const encryption = { isEncryptionAvailable: () => true, encryptString: value => Buffer.from(`encrypted-fixture:${value}`), decryptString: value => value.toString().replace('encrypted-fixture:', '') };
  const store = new HubStore(directory, encryption);
  return { store, directory, cleanup: () => fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) };
}
test('fresh installations and removal of the last model keep the native startup catalog valid',()=>{
  const {store,directory,cleanup}=setup();
  try {
    const catalog=()=>JSON.parse(fs.readFileSync(store.catalogFile,'utf8')).models;
    assert.equal(catalog().length,1);
    assert.equal(catalog()[0].slug,'axhub-setup');
    assert.equal(catalog()[0].is_default,true);
    assert.equal(typeof catalog()[0].context_window,'number');
    assert(catalog()[0].context_window>0);
    assert.equal(catalog()[0].display_name,'No model configured (open Settings)');
    assert.equal(store.state().models.length,0);
    assert.equal(store.state().providers.length,0);
    assert(!fs.existsSync(path.join(directory,'config.toml')));
    store.saveProvider({id:'p',name:'Local',base_url:'http://127.0.0.1:8317/v1',protocol:'responses'});
    store.saveModel({id:'m',name:'Model',provider_id:'p',model:'real-model',kernel:'codex'});
    assert.deepEqual(catalog().map(model=>model.slug),['m']);
    assert(!catalog().some(model=>model.slug==='axhub-setup'));
    store.removeModel('m');
    assert.equal(catalog()[0].slug,'axhub-setup');
    assert.equal(store.state().models.length,0);
    const restarted=new HubStore(directory,{isEncryptionAvailable:()=>false});
    assert.equal(restarted.state().models.length,0);
    assert.equal(catalog()[0].slug,'axhub-setup');
  } finally {cleanup();}
});
test('native model/list priority preserves the Settings order from first row to last',()=>{
  const {store,cleanup}=setup();
  try{
    store.saveProvider({id:'p',name:'Fixture',base_url:'https://example.test/v1',protocol:'responses'});
    store.saveModel({id:'zebra',name:'Zulu first',provider_id:'p',model:'zulu-model',kernel:'codex'});
    store.saveModel({id:'alpha',name:'Alpha second',provider_id:'p',model:'alpha-model',kernel:'codex'});
    store.saveModel({id:'middle',name:'Middle third',provider_id:'p',model:'middle-model',kernel:'claude'});
    const settingsOrder=['zebra','middle','alpha'];
    store.reorderModels(settingsOrder);
    const settings=store.state().selectable_models.map(model=>model.id);
    const nativeCatalog=JSON.parse(fs.readFileSync(store.catalogFile,'utf8')).models;
    const nativeOrder=nativeCatalog.toSorted((a,b)=>a.priority-b.priority).map(model=>model.slug);
    assert.deepEqual(settings,settingsOrder);
    assert.deepEqual(nativeOrder,settingsOrder);
    assert.deepEqual(nativeCatalog.map(model=>model.priority),[0,1,2]);
    const reopened=new HubStore(store.home,{isEncryptionAvailable:()=>false});
    assert.deepEqual(reopened.state().selectable_models.map(model=>model.id),nativeOrder);
  }finally{cleanup();}
});
const nativeBinary=process.env.AXHUB_TEST_BACKEND||path.resolve('.build/bin',process.platform==='win32'?'codex.exe':'codex');
test('fresh and cleared configurations boot the unchanged native app-server and hot-replace the setup model',{
  skip:!fs.existsSync(nativeBinary),timeout:60000,
},async()=>{
  const {store,directory,cleanup}=setup();
  let rpc;
  const stop=async()=>{
    if(!rpc)return;
    await rpc.stop();
    rpc=null;
  };
  try{
    const env={...process.env,CODEX_HOME:directory,AXHUB_MODE:'1',AXHUB_CONFIG:store.file};
    for(const key of ['AXHUB_CONTROL_URL','AXHUB_CONTROL_TOKEN','OPENAI_API_KEY','CODEX_API_KEY'])delete env[key];
    const start=async()=>{
      rpc=new Rpc(nativeBinary,env,directory,path.join(directory,`backend-${Date.now()}.log`));
      await rpc.init();
      await rpc.call('config/read',{includeLayers:false});
      return rpc.call('model/list',{limit:100,includeHidden:true});
    };
    assert((await start()).data.some(model=>model.id==='axhub-setup'));
    store.saveProvider({id:'p',name:'Local',base_url:'http://127.0.0.1:8317/v1',protocol:'responses'});
    store.saveModel({id:'first',name:'First',model:'upstream-first',provider_id:'p',kernel:'codex'});
    let models=(await rpc.call('model/list',{limit:100,includeHidden:true})).data;
    assert(models.some(model=>model.id==='first'));
    assert(!models.some(model=>model.id==='axhub-setup'));
    store.removeModel('first');
    models=(await rpc.call('model/list',{limit:100,includeHidden:true})).data;
    assert(models.some(model=>model.id==='axhub-setup'));
    await stop();
    assert((await start()).data.some(model=>model.id==='axhub-setup'));
  }finally{await stop();cleanup();}
});
test('configuration is isolated and API keys never enter TOML or GUI state', () => {
  const {store,directory,cleanup}=setup();
  try {
    fs.writeFileSync(path.join(directory,'config.toml'),'official = true');
    store.saveProvider({id:'p',name:'Test',base_url:'https://example.com/v1',protocol:'responses',api_key:'fixture-secret'});
    assert(!JSON.stringify(store.state()).includes('fixture-secret'));
    assert.match(store.data.providers[0].key_env,/^AXHUB_PROVIDER_KEY_[A-F0-9]{24}$/);
    assert(store.document.shell_environment_policy.exclude.includes(store.data.providers[0].key_env));
    assert(!fs.readFileSync(store.file,'utf8').includes('fixture-secret'));
    assert.equal(fs.readFileSync(path.join(directory,'config.toml'),'utf8'),'official = true');
    assert.equal(store.state().providers[0].has_key,true);
    assert.throws(()=>store.saveProvider({id:'bad',name:'Bad',base_url:'http://example.com',protocol:'responses'}));
  } finally {cleanup();}
});
test('session switch changes only routing and retains independent defaults',()=>{
  const {store,cleanup}=setup();
  try {
    store.saveProvider({id:'p',name:'Test',base_url:'https://example.com/v1',protocol:'anthropic_messages',api_key:'fixture'});
    store.saveModel({id:'m',name:'Model',provider_id:'p',model:'upstream-model',kernel:'codex'});
    const thread='01a1c5ef-7828-7512-89f6-c101d8eb6494';
    store.select({thread_id:thread,model_id:'m',kernel:'claude'});
    assert.equal(store.runtime(thread,'m').model.kernel,'claude');
    assert.equal(store.runtime('different','m').model.kernel,'codex');
    assert.equal(store.runtime(thread,'m').api_key,'fixture');
    assert.throws(()=>store.removeProvider('p'));
  } finally {cleanup();}
});
test('saved conversation binding wins until cleared, matching the Rust registry',()=>{
  const {store,cleanup}=setup();
  try {
    store.saveProvider({id:'p',name:'Test',base_url:'https://example.com/v1',protocol:'responses'});
    store.saveModel({id:'a',name:'A',provider_id:'p',model:'model-one',kernel:'codex'});
    store.saveModel({id:'b',name:'B',provider_id:'p',model:'model-two',kernel:'dsh'});
    const thread='01a1c5ef-7828-7512-89f6-c101d8eb6494';
    store.select({thread_id:thread,model_id:'a',kernel:'claude'});
    assert.equal(store.runtime(thread,'model-two').model.id,'a');
    assert.equal(store.runtime(thread,'model-two').model.kernel,'claude');
    store.select({thread_id:thread,model_id:null});
    assert.equal(store.runtime(thread,'model-two').model.id,'b');
    assert.equal(store.runtime(thread,'model-two').model.kernel,'dsh');
  } finally {cleanup();}
});
test('instruction scope cannot escape the shared home',()=>{
  const {store,directory,cleanup}=setup();
  try {
    fs.writeFileSync(path.join(directory,'AGENTS.md'),'official');
    store.instructions('global','custom global');
    assert.equal(store.instructions('global').content,'custom global');
    assert.equal(fs.readFileSync(path.join(directory,'AGENTS.md'),'utf8'),'official');
    assert.throws(()=>store.instructions('../config','bad'));
  } finally {cleanup();}
});
test('providers without credentials can be removed without a system keyring',()=>{
  const {directory,cleanup}=setup();
  try {
    const store=new HubStore(directory,{isEncryptionAvailable:()=>false});
    store.saveProvider({id:'local',name:'Local',base_url:'http://127.0.0.1:8317/v1',protocol:'responses'});
    store.removeProvider('local');
    assert.equal(store.state().providers.length,0);
    assert(!fs.existsSync(store.vaultFile));
  } finally {cleanup();}
});
test('local control API is authenticated, origin-protected and no-store',async()=>{
  const {store,cleanup}=setup();
  let control;
  try {
    store.saveProvider({id:'p',name:'Test',base_url:'https://example.com/v1',protocol:'responses',api_key:'fixture'});
    store.saveModel({id:'m',name:'Model',provider_id:'p',model:'model',kernel:'dsh'});
    control=await startControl(store);
    assert.equal((await fetch(`${control.url}/runtime`)).status,401);
    assert.equal((await fetch(`${control.url}/runtime`,{headers:{Authorization:`Bearer ${control.token}`,Origin:'https://example.com'}})).status,403);
    const response=await fetch(`${control.url}/runtime?thread=a&model=m`,{headers:{Authorization:`Bearer ${control.token}`}});
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.equal((await response.json()).model.kernel,'dsh');
  } finally {if(control)await control.close();cleanup();}
});
test('embedded gateway config is loopback-only and maintains its generated client credential',()=>{
  const {store,cleanup}=setup();
  try {
    const generated=store.gatewayProcessConfig();
    const parsed=parseGatewayConfig(fs.readFileSync(generated.file,'utf8'));
    assert.equal(parsed.server.host,'127.0.0.1');
    assert.equal(parsed.access['api-keys'][0],store.keys['proxy-client']);
    assert.equal(parsed.oauth['auth-dir'],path.join(store.home,'axhub-proxy','auth').replaceAll('\\','/'));
    assert.equal(parsed.management['allow-remote'],false);
    assert.equal(parsed.management['secret-key'],'');
    assert.equal(parsed.management['disable-control-panel'],true);
    assert.equal(store.keys['proxy-management'].length,64);
    assert.equal(parsed.observability.usage['usage-statistics-enabled'],false);
    const linked=store.connectGatewayProvider();
    assert.deepEqual(linked.providers.find(provider=>provider.id==='axhub-gateway'),{
      id:'axhub-gateway',name:'Embedded CLIProxyAPI',base_url:'http://127.0.0.1:8317/v1',
      protocol:'responses',key_env:store.data.providers.find(provider=>provider.id==='axhub-gateway').key_env,
      headers:{},has_key:true,
    });
    assert.equal(store.keys['axhub-gateway'],store.keys['proxy-client']);
    store.setGatewayPort(8320);
    assert.equal(store.state().providers.find(provider=>provider.id==='axhub-gateway').base_url,
      'http://127.0.0.1:8320/v1');
    assert.equal(store.gatewayProcessConfig().file.endsWith(path.join('axhub-proxy','config.yaml')),true);
    assert.throws(()=>store.proxyConfig('{"server":{"host":"0.0.0.0"}}'),/owned by AXHub/);
    assert(!store.proxyConfig().content.includes(store.keys['proxy-client']));
    assert(!store.proxyConfig().content.includes(store.keys['proxy-management']));
    assert(!JSON.stringify(store.state()).includes(store.keys['proxy-management']));
    store.setGatewayStrategy('weighted-round-robin');
    assert.equal(JSON.parse(fs.readFileSync(store.gatewayProcessConfig().file,'utf8')).routing.strategy,'weighted-round-robin');
    assert.throws(()=>store.setGatewayStrategy('external'),/supported account-pool strategy/);
  } finally {cleanup();}
});

test('custom gateway routes withhold credentials until the gateway passes authenticated readiness',()=>{
  const {store,cleanup}=setup();
  try{
    store.data.proxy.enabled=true;
    store.saveProvider({id:'existing-local',name:'Existing local provider',base_url:'http://127.0.0.1:8317/v1',protocol:'responses'});
    store.saveModel({id:'local-model',name:'Local model',model:'fixture-model',provider_id:'existing-local',kernel:'codex'});
    store.gatewayProcessConfig();
    const key=store.keys['proxy-client'];
    assert.equal(typeof key,'string');
    assert.throws(()=>store.runtime('','local-model'),/gateway is not ready/);
    assert.equal(store.providerKey(store.data.providers[0]),'');
    store.gatewayReady=true;
    assert.equal(store.runtime('','local-model').api_key,key);
    assert.equal(store.providerKey(store.data.providers[0]),key);
    store.gatewayProcessConfig();
    assert.equal(store.keys['proxy-client'],key,'Rewriting gateway config must preserve its client key');
    store.setGatewayPort(8321);
    assert.equal(store.runtime('','local-model').api_key,'','Changing the gateway port invalidates readiness for old provider URLs');
    store.data.proxy.enabled=false;
    store.gatewayReady=false;
    assert.equal(store.runtime('','local-model').api_key,'','A stopped gateway key must not be sent');
    const external={id:'external',base_url:'https://provider.example/v1'};
    store.keys.external='external-fixture-key';
    assert.equal(store.providerKey(external),'external-fixture-key');
  }finally{cleanup();}
});

test('image generation credentials stay in the vault and background media uses the scoped loopback server',async()=>{
  const {store,directory,cleanup}=setup();
  let control;
  try {
    control=await startControl(store);
    const imageFile=path.join(directory,'background.png');
    fs.writeFileSync(imageFile,Buffer.from('fixture-image'));
    store.saveImageGeneration({
      enabled:true, model_id:'image-model', base_url:'https://images.example/v1',
      protocol:'openai_images', api_key:'fixture-image-key',
      aspect_ratios:['1:1','16:9'], sizes:['1024x1024','2K'],
      supports_reference_images:true, save_directory:'~/axhub-images',
      extra_json:{style:'fixture'},
    });
    assert.equal(store.imageGenerationRuntime().api_key,'fixture-image-key');
    assert.equal(store.state().image_generation.has_key,true);
    assert(!fs.readFileSync(store.file,'utf8').includes('fixture-image-key'));
    assert(!JSON.stringify(store.state()).includes('fixture-image-key'));
    store.saveBackground({enabled:true,source_path:imageFile,overlay_opacity:55,background_opacity:80,blur:12});
    const background=store.state().background;
    assert.equal(background.source_type,'image');
    assert(background.media_url.startsWith(`${control.url}/axhub-media/`));
    assert.equal(background.overlay_opacity,55);
    assert.equal(background.background_opacity,80);
    assert.equal(background.blur,12);
    store.saveBackground({enabled:false,source_path:''});
    assert.equal(store.state().background.media_url,'');
    assert(!fs.readFileSync(store.file,'utf8').includes('/axhub-media/'));
  } finally {if(control)await control.close();cleanup();}
});

test('image generation connection checks use the configured model endpoint',async()=>{
  const server=http.createServer((request,response)=>{
    assert.equal(request.url,'/v1/models');
    assert.equal(request.headers.authorization,'Bearer fixture-image-key');
    response.setHeader('Content-Type','application/json');
    response.end('{"data":[{"id":"image-model"}]}');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {
    const port=server.address().port;
    const result=await inspectImageGeneration({
      data:{image_generation:{base_url:`http://127.0.0.1:${port}/v1`,protocol:'openai_images',model_id:'image-model'}},
      keys:{imagegen:'fixture-image-key'},
    });
    assert.equal(result.ok,true);
    assert.equal(result.model,'image-model');
  } finally {await new Promise(resolve=>server.close(resolve));}
});

test('configured image models appear in the native catalog without a text provider and hot-update on save',()=>{
  const {store,directory,cleanup}=setup();
  try {
    const catalog=()=>JSON.parse(fs.readFileSync(store.catalogFile,'utf8')).models;
    store.saveImageGeneration({enabled:true,model_id:'image-only',base_url:'https://images.example/v1',api_key:'fixture-image-key'});
    assert.deepEqual(catalog().map(model=>model.slug),['axhub-imagegen']);
    assert.equal(catalog()[0].display_name,'image-only');
    assert.equal(catalog()[0].is_default,true);
    assert.equal(store.state().models.length,0);
    assert.equal(store.state().selectable_models[0].image_generation,true);
    assert.equal(store.state().default_model,'axhub-imagegen');
    assert.equal(store.runtime('','').model.image_generation,true);
    store.select({model_id:'axhub-imagegen'});
    const thread='01a1c5ef-7828-7512-89f6-c101d8eb6494';
    let route=store.runtime(thread,'axhub-imagegen');
    assert.equal(route.model.model,'image-only');
    assert.equal(route.model.image_generation,true);
    assert.equal(route.api_key,'fixture-image-key');
    assert.equal(route.instructions,'');
    assert.equal(route.provider.auto_compact_percent,0);
    assert(!JSON.stringify(store.state()).includes('fixture-image-key'));
    store.saveImageGeneration({model_id:'updated-image',protocol:'gemini_images'});
    assert.equal(catalog()[0].display_name,'updated-image');
    assert.equal(store.runtime(thread,'axhub-imagegen').provider.protocol,'gemini_native');
    const restarted=new HubStore(directory,{isEncryptionAvailable:()=>false});
    assert.equal(restarted.runtime(thread,'axhub-imagegen').model.model,'updated-image');
    store.saveImageGeneration({enabled:false});
    assert.equal(catalog()[0].slug,'axhub-setup');
    assert.equal(store.data.sessions[thread],undefined);
    assert.equal(store.data.default_model,'');
    assert.equal(new HubStore(directory,{isEncryptionAvailable:()=>false}).data.default_model,'');
  } finally {cleanup();}
});

test('native picker switching between image and text turns updates only isolated conversation bindings',()=>{
  const {store,directory,cleanup}=setup();
  try {
    store.saveProvider({id:'p',name:'Text',base_url:'https://example.test/v1',protocol:'responses'});
    store.saveModel({id:'text',name:'Text',model:'text-model',provider_id:'p',kernel:'claude'});
    store.saveImageGeneration({enabled:true,model_id:'image-only',base_url:'https://images.example/v1'});
    const thread='01a1c5ef-7828-7512-89f6-c101d8eb6494';
    store.select({thread_id:thread,model_id:'text',kernel:'dsh'});
    store.claimDraft({thread_id:thread,model_id:'axhub-imagegen'});
    assert.equal(store.runtime(thread,'axhub-imagegen').model.image_generation,true);
    store.claimDraft({thread_id:thread,model_id:'text'});
    assert.equal(store.runtime(thread,'text').model.kernel,'claude');
    assert.equal(store.data.default_model,'text');
    assert.equal(store.data.models.length,1);
    assert.equal(fs.existsSync(path.join(directory,'sessions')),false);
    store.clearImageGeneration();
    assert.deepEqual(JSON.parse(fs.readFileSync(store.catalogFile,'utf8')).models.map(model=>model.slug),['text']);
  } finally {cleanup();}
});

test('OAuth account actions authenticate only against the bundled loopback management API',async()=>{
  const {EmbeddedGateway,validateOAuthAuthorizationUrl}=require('../desktop/services.cjs');
  const key='fixture-management-key-that-never-enters-renderer-state';
  const requests=[];
  let oauthPoll=0;
  const server=http.createServer(async(request,response)=>{
    let body='';
    for await(const chunk of request)body+=chunk;
    requests.push({method:request.method,url:request.url,authorization:request.headers.authorization,body});
    response.setHeader('Content-Type','application/json');
    if(request.url.startsWith('/v8/management/credentials?')) {
      response.end(JSON.stringify({total:1,files:[{
        name:'claude-user@example.test.json',auth_index:'fixture-index',provider:'claude',
        email:'user@example.test',status:'active',disabled:false,unavailable:false,
        success:7,failed:1,weight:3,updated_at:'2026-11-11T00:00:00Z',access_token:'must-not-leak',
        refresh_token:'must-not-leak-either',path:'C:\\private\\credential.json',
      }]}));
      return;
    }
    if(request.url==='/v8/management/oauth/auth-url') {
      const {provider}=JSON.parse(body);
      const hosts={codex:'auth.openai.com',claude:'claude.ai',xai:'accounts.x.ai',meta:'attacker.invalid'};
      response.end(JSON.stringify({
        status:'ok',
        url:provider==='xai'?`https://${hosts[provider]}/device?user_code=AXHUB-DEVICE-FIXTURE`:`https://${hosts[provider]}/authorize`,
        state:'fixture-oauth-state-12345',
        ...(provider==='xai'?{flow:'device',user_code:'AXHUB-DEVICE-FIXTURE',expires_in:900}:{}),
      }));
      return;
    }
    if(request.url.startsWith('/v8/management/oauth/status?')) {
      oauthPoll++;
      response.end(JSON.stringify({status:oauthPoll===1?'wait':'ok',saved:oauthPoll>1,adopted:oauthPoll>1}));
      return;
    }
    if(request.url.startsWith('/v8/management/oauth/session?')) {
      response.end('{"status":"ok","cancelled":true}');
      return;
    }
    if(request.url==='/v8/management/credentials/refresh') {
      response.end('{"ok":true}');
      return;
    }
    if(request.url==='/v8/management/credentials/status') {
      response.end('{"ok":true}');
      return;
    }
    if(request.url==='/v8/management/credentials/fields') {
      response.end('{"status":"ok"}');
      return;
    }
    if(request.url==='/v8/management/config/routing/strategy'&&request.method==='GET') {
      response.end('"round-robin"');
      return;
    }
    if(request.url==='/v8/management/config/routing/strategy'&&request.method==='PUT') {
      response.end('{"status":"ok","config-version":8}');
      return;
    }
    if(request.url.startsWith('/v8/management/credentials?name=')) {
      response.end('{"ok":true}');
      return;
    }
    response.writeHead(404);response.end('{"error":"not_found"}');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const port=server.address().port;
  const store={keys:{'proxy-management':key},data:{proxy:{port}}};
  const gateway=new EmbeddedGateway(store,'.',{});
  gateway.status.state='running';
  try {
    const accounts=await gateway.accounts();
    assert.equal(accounts.total,1);
    assert.deepEqual(accounts.files[0],{
      name:'claude-user@example.test.json',auth_index:'fixture-index',provider:'claude',
      email:'user@example.test',status:'active',disabled:false,unavailable:false,
      success:7,failed:1,weight:3,updated_at:'2026-11-11T00:00:00Z',last_refresh:'',
    });
    assert(!JSON.stringify(accounts).includes('must-not-leak'));
    assert(!JSON.stringify(accounts).includes('private'));
    const started=await gateway.startOAuth('codex');
    assert.deepEqual({state:started.state,provider:started.provider},{state:'fixture-oauth-state-12345',provider:'codex'});
    assert.equal(started.url,'https://auth.openai.com/authorize');
    assert.equal(JSON.stringify(gateway.oauthSessions()).includes(started.url),false);
    const requestCountBeforeDuplicate=requests.length;
    await assert.rejects(()=>gateway.startOAuth('codex'),/already has a browser sign-in/);
    assert.equal(requests.length,requestCountBeforeDuplicate);
    assert.equal((await gateway.oauthStatus(started.state)).status,'wait');
    assert.equal((await gateway.oauthStatus(started.state)).status,'ok');
    assert.deepEqual(gateway.oauthSessions(),[]);
    await gateway.startOAuth('claude');
    assert.deepEqual(await gateway.cancelOAuth('fixture-oauth-state-12345'),{cancelled:true});
    const deviceFlow=await gateway.startOAuth('xai');
    assert.equal(new URL(deviceFlow.url).hostname,'accounts.x.ai');
    const deviceSession=gateway.oauthSessions().find(session=>session.state===deviceFlow.state);
    assert.equal(deviceSession.flow,'device');
    assert.equal(deviceSession.userCode,'AXHUB-DEVICE-FIXTURE');
    assert(deviceSession.expiresAt>Date.now()&&deviceSession.expiresAt<=Date.now()+900_000);
    await gateway.cancelOAuth(deviceFlow.state);
    await gateway.refreshAccount('claude-user@example.test.json');
    await gateway.setAccountDisabled('claude-user@example.test.json',true);
    await gateway.deleteAccount('claude-user@example.test.json','fixture-index');
    assert.equal(await gateway.routingStrategy(),'round-robin');
    assert.equal(await gateway.setRoutingStrategy('weighted-round-robin'),'weighted-round-robin');
    await assert.rejects(()=>gateway.setRoutingStrategy('external'),/supported account-pool strategy/);
    await gateway.setAccountWeight('claude-user@example.test.json',10);
    await assert.rejects(()=>gateway.setAccountWeight('claude-user@example.test.json',0),/between 1 and 1,000,000/);
    await assert.rejects(()=>gateway.startOAuth('unsupported'),/supported OAuth provider/);
    for(const url of [
      'http://auth.openai.com/authorize','https://auth.openai.com.attacker.invalid/authorize',
      'https://attacker.invalid/?next=https://auth.openai.com','https://user@auth.openai.com/authorize',
      'https://auth.openai.com:444/authorize','https://auth.openai.com/authorize#fragment',
    ])assert.throws(()=>validateOAuthAuthorizationUrl('codex',url),/untrusted sign-in URL/);
    for(const [provider,url] of [
      ['codex','https://auth.openai.com/oauth/authorize'],
      ['claude','https://claude.ai/oauth/authorize'],
      ['antigravity','https://accounts.google.com/o/oauth2/v2/auth'],
      ['kimi','https://auth.kimi.com/verify?user_code=fixture'],
      ['kimi-ai','https://auth.kimi.ai/verify?user_code=fixture'],
      ['xai','https://auth.x.ai/device?user_code=fixture'],
      ['meta','https://auth.meta.com/device?user_code=fixture'],
      ['devin','https://app.devin.ai/auth/cli/continue?state=fixture'],
    ])assert.equal(validateOAuthAuthorizationUrl(provider,url),url);
    const beforeMaliciousStart=requests.length;
    await assert.rejects(()=>gateway.startOAuth('meta'),/untrusted sign-in URL/);
    assert.deepEqual(gateway.oauthSessions(),[]);
    assert(requests.slice(beforeMaliciousStart).some(request=>request.method==='DELETE'
      &&request.url==='/v8/management/oauth/session?state=fixture-oauth-state-12345'));
    assert(requests.every(request=>request.authorization===`Bearer ${key}`));
    const startRequest=requests.find(request=>request.url==='/v8/management/oauth/auth-url');
    assert.deepEqual(JSON.parse(startRequest.body),{provider:'codex',is_webui:true});
    const statusRequest=requests.find(request=>request.url.endsWith('/credentials/status'));
    assert.deepEqual(JSON.parse(statusRequest.body),{name:'claude-user@example.test.json',disabled:true});
    const routingSave=requests.find(request=>request.method==='PUT'&&request.url==='/v8/management/config/routing/strategy');
    assert.equal(JSON.parse(routingSave.body),'weighted-round-robin');
    const weightSave=requests.find(request=>request.url==='/v8/management/credentials/fields');
    assert.deepEqual(JSON.parse(weightSave.body),{name:'claude-user@example.test.json',weight:10});
    assert(requests.some(request=>request.method==='DELETE'&&request.url.includes('auth_index=fixture-index')));
    await assert.rejects(()=>gateway.managementRequest('GET','http://attacker.invalid/v8/management/credentials'),/Invalid embedded gateway management route/);
  } finally {
    gateway.pendingOAuth.clear();
    await new Promise(resolve=>server.close(resolve));
  }
});
