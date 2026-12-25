import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { createRequire } from 'node:module';
import { normalizeBaseUrl, providerErrors, modelErrors, recommendRoute, protocolMismatch } from '../desktop/renderer/form-logic.js';
import { latestWindowsApp } from '../scripts/lib/desktop-baseline.mjs';
import { patchBrandStrings } from '../scripts/lib/desktop-ui-patches.mjs';
import { parse } from 'acorn';
const require=createRequire(import.meta.url);
const { HubStore, endpoint }=require('../desktop/store.cjs');
const { inspectProvider }=require('../desktop/provider-client.cjs');
const { importProjects }=require('../desktop/projects.cjs');
const { selectEncryption }=require('../desktop/encryption.cjs');
const unavailable={isEncryptionAvailable:()=>false};
function fixture(t){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'axhub-fixes-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  return directory;
}
const provider={id:'deepseek',name:'DeepSeek',base_url:'https://api.deepseek.com',protocol:'chat_completions',api_key:'test-fixture-key'};
test('Administrator without OS credentials saves encrypted keys, restarts and starts gateway configuration',t=>{
  const directory=fixture(t),store=new HubStore(directory,unavailable);
  store.saveProvider(provider);
  store.gatewayProcessConfig();
  const vault=fs.readFileSync(store.vaultFile);
  assert(vault.toString().startsWith('AXHUB-LOCAL-V1'));
  assert(!vault.toString().includes(provider.api_key));
  assert.equal(fs.readFileSync(store.localKeyFile).length,32);
  const reloaded=new HubStore(directory,unavailable);
  assert.equal(reloaded.keys.deepseek,provider.api_key);
  assert.equal(reloaded.keys['proxy-client'],store.keys['proxy-client']);
  assert(!JSON.stringify(reloaded.state()).includes(provider.api_key));
  assert(!fs.readFileSync(store.file,'utf8').includes(provider.api_key));
});
test('OS encryption failure and basic_text both use authenticated local encryption',t=>{
  for(const encryption of [
    {isEncryptionAvailable:()=>true,encryptString:()=>{throw new Error('DPAPI unavailable');}},
    {isEncryptionAvailable:()=>true,getSelectedStorageBackend:()=> 'basic_text'},
  ]){
    const directory=path.join(fixture(t),'home'),store=new HubStore(directory,encryption);
    store.saveProvider(provider);
    assert.equal(new HubStore(directory,unavailable).keys.deepseek,provider.api_key);
    const tampered=fs.readFileSync(store.vaultFile);tampered[tampered.length-1]^=1;fs.writeFileSync(store.vaultFile,tampered);
    assert.throws(()=>new HubStore(directory,unavailable));
  }
});
test('legacy plaintext vaults remain readable and migrate on the next credential write',t=>{
  for(const prefix of ['', 'plain:']){
    const directory=fixture(t);
    fs.writeFileSync(path.join(directory,'axhub.credentials.bin'),prefix+'{"old":"old-fixture-key"}');
    const store=new HubStore(directory,unavailable);
    store.saveProvider(provider);
    assert.equal(new HubStore(directory,unavailable).keys.old,'old-fixture-key');
    assert(!fs.readFileSync(store.vaultFile).toString().includes('old-fixture-key'));
  }
});
test('legacy Electron encrypted credentials remain readable even when new OS encryption is unavailable',{skip:process.platform!=='win32'},t=>{
  const directory=fixture(t);
  fs.writeFileSync(path.join(directory,'axhub.credentials.bin'),Buffer.from('legacy-electron-blob'));
  const encryption=selectEncryption({safeStorage:{
    isEncryptionAvailable:()=>false,
    decryptString:bytes=>{
      assert.equal(bytes.toString(),'legacy-electron-blob');
      return '{"legacy":"legacy-fixture-key"}';
    },
  }},path.join(directory,'missing-helper'));
  const store=new HubStore(directory,encryption);
  assert.equal(store.keys.legacy,'legacy-fixture-key');
  store.saveProvider(provider);
  assert.equal(new HubStore(directory,unavailable).keys.legacy,'legacy-fixture-key');
});
test('locked legacy OS vault is preserved while new local keys save and later merge',t=>{
  const directory=fixture(t),original=Buffer.from('old-os-encrypted-fixture');
  fs.writeFileSync(path.join(directory,'axhub.credentials.bin'),original);
  const store=new HubStore(directory,unavailable);
  store.saveProvider(provider);
  assert.deepEqual(fs.readFileSync(store.vaultFile),original);
  assert.equal(new HubStore(directory,unavailable).keys.deepseek,provider.api_key);
  const unlocked=new HubStore(directory,{
    isEncryptionAvailable:()=>false,
    decryptString:()=> '{"original-provider":"old-os-key"}',
  });
  assert.equal(unlocked.keys['original-provider'],'old-os-key');
  assert.equal(unlocked.keys.deepseek,provider.api_key);
});
test('catalogue tracks real model/provider/kernel names through edits and deletion',t=>{
  const directory=fixture(t),store=new HubStore(directory,unavailable);
  assert.deepEqual(JSON.parse(fs.readFileSync(store.catalogFile)).models.map(model=>model.slug),['axhub-setup']);
  assert.deepEqual(store.state().models,[]);
  store.saveProvider(provider);
  store.saveModel({id:'ds-flash',name:'DeepSeek Flash',provider_id:'deepseek',model:'deepseek-v4.1-flash',kernel:'dsh'});
  store.saveModel({id:'ds-reason',name:'DeepSeek Reasoner',provider_id:'deepseek',model:'deepseek-reasoner',kernel:'codex'});
  let models=JSON.parse(fs.readFileSync(store.catalogFile)).models;
  assert.deepEqual(models.map(m=>m.slug),['ds-flash','ds-reason']);
  assert(models[0].display_name.includes('DeepSeek Flash · DeepSeek · DSH'));
  assert.throws(()=>store.runtime('old-thread','AXHub'),/not configured/);
  assert.equal(store.runtime('old-thread','ds-flash').model.model,'deepseek-v4.1-flash');
  store.saveProvider({...provider,name:'DeepSeek Direct'});
  assert(JSON.parse(fs.readFileSync(store.catalogFile)).models[0].display_name.includes('DeepSeek Direct'));
  store.select({model_id:'ds-flash',kernel:'claude'});
  assert.equal(store.runtime('','ds-flash').model.kernel,'claude');
  assert.throws(()=>store.removeProvider('deepseek'),/reassign/);
  store.removeModel('ds-flash');
  models=JSON.parse(fs.readFileSync(store.catalogFile)).models;
  assert.equal(models.length,1);assert.equal(models[0].slug,'ds-reason');
});
test('URL normalization removes duplicated endpoints and supplies the protocol version path',()=>{
  for(const [input,protocol,expected] of [
    ['https://api.deepseek.com','chat_completions','https://api.deepseek.com/v1'],
    ['http://127.0.0.1:8317','responses','http://127.0.0.1:8317/v1'],
    ['https://api.test/v1/chat/completions/','chat_completions','https://api.test/v1'],
    ['https://generativelanguage.googleapis.com','gemini_native','https://generativelanguage.googleapis.com/v1beta'],
  ]){assert.equal(endpoint(input,protocol),expected);assert.equal(normalizeBaseUrl(input,protocol),expected);}
});
test('form validation blocks empty model/provider fields and recommends native DeepSeek routing',()=>{
  assert(providerErrors({}).id);assert(providerErrors({}).base_url);
  assert(modelErrors({},[]).provider_id);assert(modelErrors({},[]).model);
  assert.deepEqual(recommendRoute('deepseek-v4.1-flash',{protocol:'responses'}),{protocol:'chat_completions',kernel:'dsh'});
  assert(modelErrors({id:'m',name:'M',model:'test',provider_id:'p',thinking_budget:9000,max_output_tokens:8192},[{id:'p'}]).thinking_budget);
});
test('protocol recommendations compare the chosen model family and normalized provider protocol',()=>{
  const cases = [
    ['claude-sonnet-4-6', 'anthropic_messages', 'anthropic'],
    ['anthropic/claude-opus-4', 'anthropic_messages', 'claude'],
    ['gpt-5.4', 'responses', 'openai_responses'],
    ['openai/o3-mini', 'responses', 'responses'],
    ['deepseek-v4.1-flash', 'chat_completions', 'openai_chat_completions'],
    ['gemini-3-flash', 'gemini_native', 'gemini'],
  ];
  for (const [model, protocol, alias] of cases) {
    assert.equal(recommendRoute(model, { protocol: 'responses' }).protocol, protocol, model);
    assert.equal(protocolMismatch(model, { protocol }), false, `${model} ${protocol}`);
    assert.equal(protocolMismatch(model, { protocol: alias }), false, `${model} ${alias}`);
    assert.equal(protocolMismatch(model, { protocol, name: 'DeepSeek Gemini Anthropic Gateway', base_url: 'https://gemini.example.test/v1' }), false, model);
    const wrong = protocol === 'responses' ? 'anthropic_messages' : 'responses';
    assert.equal(protocolMismatch(model, { protocol: wrong }), true, `${model} ${wrong}`);
  }
  assert.equal(protocolMismatch('vendor/custom', { protocol: 'anthropic_messages' }), false);
});
test('catalogue exposes speed choices for every configured model', t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'axhub-speed-catalog-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  const store=new HubStore(directory,{isEncryptionAvailable:()=>false});
  store.saveProvider({id:'fixture',name:'Fixture',protocol:'anthropic_messages',base_url:'https://example.test/v1'});
  for(const [id,model] of [['claude','claude-sonnet'],['custom','vendor/model']])
    store.saveModel({id,name:id,model,provider_id:'fixture',kernel:'codex'});
  const catalog=JSON.parse(fs.readFileSync(path.join(directory,'axhub.models.json'),'utf8'));
  for(const model of catalog.models) {
    assert.deepEqual(model.service_tiers.map(tier=>tier.id),['priority','ultrafast']);
    assert.equal(model.default_service_tier,null);
  }
});
test('provider probe uses /v1/models and returns latency or the real redacted upstream error',async t=>{
  const requests=[];
  const server=http.createServer((req,res)=>{
    requests.push(req.url);
    if(req.headers.authorization==='Bearer bad-fixture-key'){
      res.writeHead(400);res.end('{"error":{"message":"model is invalid; echoed bad-fixture-key"}}');
    }else{res.setHeader('Content-Type','application/json');res.end('{"data":[{"id":"deepseek-v4.1-flash"},{"id":"deepseek-reasoner"}]}');}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const store={data:{providers:[]},keys:{}},base_url=`http://127.0.0.1:${server.address().port}`;
  const result=await inspectProvider(store,{...provider,base_url});
  assert.deepEqual(result.models,['deepseek-reasoner','deepseek-v4.1-flash']);
  assert(result.latency_ms>=0);assert.equal(requests[0],'/v1/models');
  await assert.rejects(()=>inspectProvider(store,{...provider,base_url,api_key:'bad-fixture-key'}),error=>{
    assert(error.message.includes('HTTP 400'));assert(error.message.includes('model is invalid'));
    assert(!error.message.includes('bad-fixture-key'));return true;
  });
});
test('official projects and thread grouping import without changing official preferences',t=>{
  const directory=fixture(t),officialFile=path.join(directory,'.codex-global-state.json'),localFile=path.join(directory,'axhub.desktop-state.json');
  const first=path.join(directory,'one'),second=path.join(directory,'two');
  const official=JSON.stringify({'electron-saved-workspace-roots':[first],'project-order':[first],'thread-workspace-root-hints':{'old-thread':first},unrelated:'official-only'});
  fs.writeFileSync(officialFile,official);
  fs.writeFileSync(localFile,JSON.stringify({'electron-saved-workspace-roots':[second],unrelated:'keep-local'}));
  const merged=importProjects(directory);
  assert.deepEqual(merged['electron-saved-workspace-roots'],[second,first]);
  assert.equal(merged['thread-workspace-root-hints']['old-thread'],first);
  assert.equal(merged.unrelated,'keep-local');
  assert.equal(fs.readFileSync(officialFile,'utf8'),official);
  assert.deepEqual(importProjects(directory),merged);
});
test('modern project records and owner-scoped roots retain IDs, order and conversation membership',t=>{
  const directory=fixture(t),projectRoot=path.join(directory,'workspace');
  const project={id:'project-fixture',name:'Workspace',rootPaths:[projectRoot],createdAt:1,updatedAt:2};
  const source={
    'local-projects':{[project.id]:project},'project-order':[project.id],
    'thread-project-assignments':{'thread-fixture':{projectKind:'local',projectId:project.id}},
    'electron-owner-value:electron-saved-workspace-roots:signed-out':[projectRoot],
    'electron-owner-value:thread-workspace-root-hints:signed-out':{'thread-fixture':projectRoot},
  };
  fs.writeFileSync(path.join(directory,'.codex-global-state.json'),JSON.stringify(source));
  const result=importProjects(directory);
  assert.deepEqual(result['local-projects'][project.id],project);
  assert.equal(result['project-order'][0],project.id);
  assert.deepEqual(result['thread-project-assignments']['thread-fixture'],source['thread-project-assignments']['thread-fixture']);
  assert.equal(result['thread-workspace-root-hints']['thread-fixture'],projectRoot);
  assert.deepEqual(importProjects(directory),result);
});
test('Windows package discovery chooses the newest numeric version with an archive',t=>{
  const directory=fixture(t);
  for(const version of ['26.9.1.0','26.1117.4957.0','26.1111.2228.0']){
    const resources=path.join(directory,`OpenAI.Codex_${version}_x64__fixture`,'app/resources');fs.mkdirSync(resources,{recursive:true});fs.writeFileSync(path.join(resources,'app.asar'),'fixture');
  }
  assert(latestWindowsApp(directory).includes('26.1117.4957.0'));
});
test('Windows package discovery rejects a split app archive without its renderer archive',t=>{
  const directory=fixture(t);
  const older=path.join(directory,'OpenAI.Codex_26.1208.1.0_x64__fixture','app/resources');
  const newest=path.join(directory,'OpenAI.Codex_26.1209.2.0_x64__fixture','app/resources');
  fs.mkdirSync(older,{recursive:true});fs.mkdirSync(newest,{recursive:true});
  fs.writeFileSync(path.join(older,'app.asar'),'single archive');
  fs.writeFileSync(path.join(newest,'app.asar'),'split shell');
  fs.writeFileSync(path.join(newest,'webview.asar'),'split renderer');
  assert.equal(latestWindowsApp(directory),path.join(directory,'OpenAI.Codex_26.1208.1.0_x64__fixture','app'));
});
test('branding replaces display strings while retaining identifiers, URLs and kernel labels',()=>{
  const source='const codexId=`codex`;const label=`与 Codex 协作`;const kernel="Codex Kernel";const url="https://codex.example";const help={defaultMessage:`Codex`};';
  const result=patchBrandStrings(source);
  assert(result.includes('与 AXHub 协作'));assert(result.includes('defaultMessage:`AXHub`'));
  assert.equal(patchBrandStrings('const product=`ChatGPT Work`;'),'const product=`AXHub Work`;');
  assert(result.includes('"Codex Kernel"'));assert(result.includes('`codex`'));assert(result.includes('https://codex.example'));
  assert.equal(patchBrandStrings('const title=`应如何批准 ChatGPT 操作？`;'),'const title=`应如何批准 AXHub 操作？`;');
  assert.equal(patchBrandStrings('const title=`How should ChatGPT actions be approved?`;'),'const title=`How should AXHub actions be approved?`;');
});
test('desktop source modules parse without launching the application',()=>{
  for(const directory of ['desktop','desktop/renderer']){
    for(const name of fs.readdirSync(new URL(`../${directory}/`,import.meta.url))){
      if(!/\.(?:js|cjs)$/.test(name))continue;
      const source=fs.readFileSync(new URL(`../${directory}/${name}`,import.meta.url),'utf8');
      assert.doesNotThrow(()=>parse(source,{ecmaVersion:'latest',sourceType:name.endsWith('.cjs')?'script':'module'}),`${directory}/${name}`);
    }
  }
});
