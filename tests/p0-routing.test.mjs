import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import vm from 'node:vm';
import {parse} from 'smol-toml';
import {modelErrors} from '../desktop/renderer/form-logic.js';
const require=createRequire(import.meta.url);
const {HubStore}=require('../desktop/store.cjs');
const {TASKS}=require('../desktop/auxiliary.cjs');
const {transcribe}=require('../desktop/transcription.cjs');
const thread='11111111-1111-4111-8111-111111111111';
test('cancelling dictation during microphone permission acquisition stops the eventual stream without recording or billing',async()=>{
  let grant,stops=0,cancelled=0,requests=0;
  const context=vm.createContext({
    React:{useState:value=>[value,()=>{}],useReducer:(_reducer,value)=>[value,()=>{}],
      useRef:current=>({current}),useCallback:callback=>callback,useEffect:effect=>effect()},
    translator:()=>key=>key,localeFor:()=>'',activeLocalThread:()=>thread,
    document:{documentElement:{dataset:{},lang:'en'}},navigator:{language:'en',
      mediaDevices:{getUserMedia:()=>new Promise(resolve=>{grant=resolve;})}},
    MediaRecorder:class {constructor(){throw Error('Cancelled capture must never create a recorder');}},
    location:{pathname:'/index.html'},__axhubActiveComposer:{threadId:thread,model:'claude'},
    axhubBridge:{invoke:async()=>{requests++;}},alert:message=>{throw Error(message);},
  });
  context.window=context;
  const source=fs.readFileSync(new URL('../desktop/renderer/dictation.js',import.meta.url),'utf8')
    .replace(/^import .+;\r?$/gm,'').replace('export function useDictation','function useDictation');
  vm.runInContext(source,context);
  const dictation=context.__axhubUseDictation({enabled:true,onTranscriptCancel:()=>{cancelled++;}});
  const pending=dictation.startDictation();
  await dictation.abortDictation();
  grant({getTracks:()=>[{stop:()=>{stops++;}}]});
  assert.equal(await pending,false);
  assert.equal(cancelled,1);assert.equal(stops,1);assert.equal(requests,0);
});
test('metadata service wrapper supports frozen native services and uses the live composer identity',async()=>{
  const calls=[];
  const native=Object.freeze({
    generateTitle:async()=>({title:'remote title'}),
    generateDescription:async()=>({description:'remote description'}),
  });
  const services=Object.freeze({threadMetadataGeneration:native});
  const context=vm.createContext({
    React:{},translator:()=>()=>'',localeFor:()=>'',activeLocalThread:()=>'',
    document:{documentElement:{dataset:{axhubThread:''}}},
    location:{pathname:'/index.html'},
    __axhubActiveComposer:{threadId:thread,model:'claude',effort:'high'},
    __axhubNativeModels:new Map([[thread,{model:'claude'}]]),
    axhubBridge:{invoke:async(action,data)=>{calls.push({action,data});return{title:'local title',description:'local description'};}},
  });
  const source=fs.readFileSync(new URL('../desktop/renderer/dictation.js',import.meta.url),'utf8')
    .replace(/^import .+;\r?$/gm,'').replace('export function useDictation','function useDictation');
  context.window=context;
  vm.runInContext(source,context);
  const wrapped=context.__axhubInstallMetadataServices(services);
  await wrapped.threadMetadataGeneration.generateTitle({hostId:'local',prompt:'fixture'});
  assert.equal(calls[0].action,'generate-metadata');
  assert.equal(calls[0].data.thread_id,thread);
  assert.equal(calls[0].data.model_id,'claude');
  assert.equal(calls[0].data.task,'title');
  assert.deepEqual(await wrapped.threadMetadataGeneration.generateTitle({hostId:'remote',prompt:'remote'}),{title:'remote title'});
  assert.equal(calls.length,1);
  assert.equal(context.__axhubInstallMetadataServices(wrapped),wrapped);
  assert.equal(services.threadMetadataGeneration,native);
});
function fixture(t){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'axhub-p0-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true,maxRetries:5}));
  const store=new HubStore(home,{isEncryptionAvailable:()=>false});
  store.saveProvider({id:'p',name:'Responses',base_url:'https://example.test/v1',protocol:'responses',api_key:'fixture-responses-key'});
  store.saveProvider({id:'q',name:'Claude',base_url:'https://claude.example.test/v1',protocol:'anthropic_messages',api_key:'fixture-claude-key'});
  store.saveModel({id:'astra',name:'6.3 Astra',model:'gpt-6.3-astra',provider_id:'p',kernel:'codex'});
  store.saveModel({id:'claude',name:'Claude',model:'claude-sonnet-5-5',provider_id:'q',kernel:'claude'});
  return store;
}
test('composer admission replaces stale thread binding and pins exact model/provider/protocol/effort',t=>{
  const store=fixture(t);
  store.select({thread_id:thread,model_id:'claude'});
  store.claimDraft({thread_id:thread,model_id:'claude',effort:'medium'});
  store.reorderModels(['claude','astra']);
  store.claimDraft({thread_id:thread,model_id:'astra',effort:'high'});
  const route=store.runtime(thread,'claude-sonnet-5-5');
  assert.equal(route.model.model,'gpt-6.3-astra');
  assert.equal(route.model.reasoning_effort,'high');
  assert.equal(route.provider.protocol,'responses');
  assert.equal(route.provider.base_url,'https://example.test/v1');
  assert.equal(route.api_key,'fixture-responses-key');
  assert.equal(store.state().sessions[thread].model_id,'astra');
  assert.throws(()=>store.claimDraft({thread_id:thread,model_id:'deleted',effort:'high'}),/not configured/);
  assert.throws(()=>store.claimDraft({thread_id:thread,model_id:'astra',effort:'invalid'}),/effort/);
  assert.equal(store.runtime(thread,'claude').model.id,'astra');
  store.select({thread_id:thread,model_id:'claude',effort:'medium'});
  assert.equal(store.runtime(thread,'astra').model.id,'claude');
  assert.equal(store.runtime(thread,'astra').model.reasoning_effort,'medium');
  store.select({thread_id:thread,model_id:'astra',effort:'high'});
  assert.equal(store.runtime(thread,'claude').model.id,'astra');
});
test('each auxiliary override is default-follow, persisted, exact-route when enabled, and rejects missing models',t=>{
  const store=fixture(t);
  store.claimDraft({thread_id:thread,model_id:'astra',effort:'high'});
  for(const task of TASKS){
    assert.equal(store.runtime(thread,'claude',task).model.id,'astra',task);
    const settings=store.state().developer;
    store.saveDeveloperSettings({...settings,auxiliary_models:{...settings.auxiliary_models,[task]:{enabled:true,model_id:'claude'}}});
    const reopened=new HubStore(store.home,{isEncryptionAvailable:()=>false});
    const actual=reopened.runtime(thread,'astra',task);
    assert.equal(actual.model.id,'claude',task);
    assert.equal(actual.provider.base_url,'https://claude.example.test/v1');
    assert.equal(actual.api_key,'fixture-claude-key');
    assert.equal(actual.provider.protocol,'anthropic_messages');
    assert.deepEqual(parse(fs.readFileSync(store.file,'utf8')).axhub.developer.auxiliary_models[task],{enabled:true,model_id:'claude'});
    assert.equal(store.runtime(thread,'claude').model.id,'astra');
    const previous=store.state().developer;
    assert.throws(()=>store.saveDeveloperSettings({...previous,auxiliary_models:{...previous.auxiliary_models,[task]:{enabled:true,model_id:'deleted'}}}),/configured/);
    store.saveDeveloperSettings({...previous,auxiliary_models:{...previous.auxiliary_models,[task]:{enabled:false,model_id:'claude'}}});
    assert.equal(store.runtime(thread,'claude',task).model.id,'astra');
    const unselected={...store.state().developer};
    store.saveDeveloperSettings({...unselected,auxiliary_models:{...unselected.auxiliary_models,[task]:{enabled:true,model_id:''}}});
    assert.throws(()=>store.runtime(thread,'astra',task),/Add a provider/,'An enabled but unselected policy must not bill the first model');
    store.saveDeveloperSettings({...unselected,auxiliary_models:{...unselected.auxiliary_models,[task]:{enabled:false,model_id:''}}});
  }
  const unbound='22222222-2222-4222-8222-222222222222';
  const settings=store.state().developer;
  store.saveDeveloperSettings({...settings,auxiliary_models:{...settings.auxiliary_models,title:{enabled:true,model_id:'claude'}}});
  assert.equal(store.runtime(unbound,'unknown-title-default','title').model.id,'claude');
  assert.equal(store.state().sessions[unbound],undefined,'An auxiliary task must not create a main conversation binding');
});
test('blank output limit persists as omitted and explicit positive values survive restart',t=>{
  const store=fixture(t),model=store.state().models.find(model=>model.id==='astra');
  for(const value of ['',null,undefined,25000,1]){
    store.saveModel({...model,max_output_tokens:value});
    const reopened=new HubStore(store.home,{isEncryptionAvailable:()=>false});
    const saved=parse(fs.readFileSync(store.file,'utf8')).axhub.models.find(model=>model.id==='astra');
    assert.equal(saved.max_output_tokens,value==null||value===''?undefined:value);
    assert.equal(reopened.runtime('','astra').model.max_output_tokens,saved.max_output_tokens);
    assert(!modelErrors({...model,max_output_tokens:value},store.state().providers).max_output_tokens);
  }
  for(const value of [0,-1,1.5,'no'])assert.throws(()=>store.saveModel({...model,max_output_tokens:value}));
});
test('transcription wire uses selected task provider credentials and multipart model/audio, never OAuth',async t=>{
  const store=fixture(t),captured=[];
  const server=http.createServer(async(req,res)=>{
    let raw='';for await(const bytes of req)raw+=bytes.toString('latin1');
    captured.push({path:req.url,headers:req.headers,raw});
    res.writeHead(200,{'content-type':'application/json'}).end('{"text":"Fixture transcript"}');
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  store.saveProvider({...store.state().providers.find(p=>p.id==='p'),base_url:`http://127.0.0.1:${server.address().port}/v1`});
  store.claimDraft({thread_id:thread,model_id:'astra',effort:'high'});
  const request={thread_id:thread,model_id:'astra',audio:Buffer.from('fixture-audio').toString('base64'),mime:'audio/webm'};
  assert.equal((await transcribe(store,request)).text,'Fixture transcript');
  assert.equal(captured[0].path,'/v1/audio/transcriptions');
  assert.equal(captured[0].headers.authorization,'Bearer fixture-responses-key');
  assert.match(captured[0].raw,/name="model"\r\n\r\ngpt-6.3-astra\r\n/);
  assert.match(captured[0].raw,/fixture-audio/);
  store.saveModel({id:'stt',name:'Transcription',model:'whisper-fixture',provider_id:'p',kernel:'codex'});
  const settings=store.state().developer;
  store.saveDeveloperSettings({...settings,auxiliary_models:{...settings.auxiliary_models,transcription:{enabled:true,model_id:'stt'}}});
  await transcribe(store,request);
  assert.match(captured[1].raw,/name="model"\r\n\r\nwhisper-fixture\r\n/);
  assert.equal(store.runtime(thread,'astra').model.id,'astra');
  await assert.rejects(transcribe(store,{...request,audio:'not/base64%%%'}));
});
