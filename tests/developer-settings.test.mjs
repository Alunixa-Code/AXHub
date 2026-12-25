import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {parse} from 'smol-toml';
import {dictionaries} from '../desktop/renderer/i18n.js';
const {HubStore}=createRequire(import.meta.url)('../desktop/store.cjs');
const {normalizeTasks}=createRequire(import.meta.url)('../desktop/auxiliary.cjs');

test('developer compaction policy persists all four choices and default-off without changing normal provider routes',t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'axhub-developer-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true,maxRetries:5}));
  const open=()=>new HubStore(home,{isEncryptionAvailable:()=>false});
  const store=open();
  store.saveProvider({id:'p',name:'Provider',base_url:'https://example.test/v1',protocol:'responses',api_key:'fixture-key'});
  store.saveModel({id:'m',name:'Model',model:'fixture',provider_id:'p',kernel:'codex'});
  assert.deepEqual(store.state().developer,{compaction_protocol_override_enabled:false,compaction_protocol_override:'responses',auxiliary_models:normalizeTasks()});
  for(const [choice,wire] of Object.entries({google:'gemini_native',anthropic:'anthropic_messages',responses:'responses',chat:'chat_completions'})){
    for(const enabled of [true,false]){
      const settings={compaction_protocol_override_enabled:enabled,compaction_protocol_override:choice,auxiliary_models:normalizeTasks()};
      store.saveDeveloperSettings(settings);
      const reopened=open(),route=reopened.runtime('','m');
      assert.deepEqual(reopened.state().developer,settings);
      assert.deepEqual(parse(fs.readFileSync(store.file,'utf8')).axhub.developer,settings);
      assert.equal(route.model.compaction_protocol_override,enabled?wire:null);
      assert.equal(route.provider.protocol,'responses');
      assert.equal(route.api_key,'fixture-key');
    }
  }
  const before=fs.readFileSync(store.file,'utf8');
  for(const invalid of [{},{compaction_protocol_override_enabled:'true',compaction_protocol_override:'chat'},
    {compaction_protocol_override_enabled:true,compaction_protocol_override:'invalid'},
    {compaction_protocol_override_enabled:true,compaction_protocol_override:'google',extra:true}])
    assert.throws(()=>store.saveDeveloperSettings(invalid),/Invalid developer setting/);
  assert.equal(fs.readFileSync(store.file,'utf8'),before);
  const previous=store.state().developer;
  store.save=()=>{throw Error('fixture disk failure')};
  assert.throws(()=>store.saveDeveloperSettings({compaction_protocol_override_enabled:true,compaction_protocol_override:'google'}),/disk failure/);
  assert.deepEqual(store.state().developer,previous);
  assert.equal(dictionaries.en.compactionProtocolOff,'Override compaction protocol');
  assert.equal(dictionaries['zh-CN'].compactionProtocolOn,'压缩上下文使用 {protocol} 协议');
});
