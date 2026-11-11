import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { HubStore, parseGatewayConfig } = require('../desktop/store.cjs');
const { startControl } = require('../desktop/control.cjs');
function setup() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'axhub-store-'));
  const encryption = { isEncryptionAvailable: () => true, encryptString: value => Buffer.from(`encrypted-fixture:${value}`), decryptString: value => value.toString().replace('encrypted-fixture:', '') };
  const store = new HubStore(directory, encryption);
  return { store, directory, cleanup: () => fs.rmSync(directory, { recursive: true, force: true }) };
}
test('configuration is isolated and API keys never enter TOML or GUI state', () => {
  const {store,directory,cleanup}=setup();
  try {
    fs.writeFileSync(path.join(directory,'config.toml'),'official = true');
    store.saveProvider({id:'p',name:'Test',base_url:'https://example.com/v1',protocol:'responses',api_key:'fixture-secret'});
    assert(!fs.readFileSync(store.file,'utf8').includes('fixture-secret'));
    assert(!JSON.stringify(store.state()).includes('fixture-secret'));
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
    assert.equal(parsed.observability.usage['usage-statistics-enabled'],false);
    assert.throws(()=>store.proxyConfig('{"server":{"host":"0.0.0.0"}}'),/owned by AXHub/);
    assert(!store.proxyConfig().content.includes(store.keys['proxy-client']));
  } finally {cleanup();}
});
