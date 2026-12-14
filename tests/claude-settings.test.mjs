import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { parse } from 'smol-toml';
import { dictionaries } from '../desktop/renderer/i18n.js';
const require=createRequire(import.meta.url);
const {HubStore}=require('../desktop/store.cjs');

test('Claude Persistent policy persists, reaches the runtime route, and rejects invalid writes atomically',t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'axhub-claude-settings-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true,maxRetries:5}));
  const open=()=>new HubStore(home,{isEncryptionAvailable:()=>false});
  const store=open();
  store.saveProvider({id:'p',name:'Claude',protocol:'anthropic_messages',base_url:'https://example.test/v1'});
  store.saveModel({id:'m',name:'Claude',provider_id:'p',model:'claude-sonnet-5-5',kernel:'claude'});
  assert.equal(store.state().claude.replace_persistent_with_adaptive,false);
  for(const enabled of [true,false,true]){
    store.saveClaudeSettings({replace_persistent_with_adaptive:enabled});
    const reopened=open();
    assert.equal(reopened.state().claude.replace_persistent_with_adaptive,enabled);
    assert.equal(reopened.runtime('','m').model.claude_persistent_adaptive,enabled);
    assert.equal(parse(fs.readFileSync(store.file,'utf8')).axhub.claude.replace_persistent_with_adaptive,enabled);
  }
  const before=fs.readFileSync(store.file,'utf8');
  for(const invalid of [{},{replace_persistent_with_adaptive:'true'},{replace_persistent_with_adaptive:0},{replace_persistent_with_adaptive:true,extra:true}])
    assert.throws(()=>store.saveClaudeSettings(invalid),/Invalid Claude setting/);
  assert.equal(fs.readFileSync(store.file,'utf8'),before);
  const save=store.save;
  store.save=()=>{throw Error('fixture disk failure')};
  assert.throws(()=>store.saveClaudeSettings({replace_persistent_with_adaptive:false}),/fixture disk failure/);
  assert.equal(store.state().claude.replace_persistent_with_adaptive,true);
  store.save=save;
  for(const locale of Object.values(dictionaries)){
    assert.equal(locale.claude,'Claude');
    assert(locale.claudePersistentAdaptive&&locale.claudePersistentAdaptiveHint&&locale.claudeAdaptiveHint);
  }
  assert.equal(dictionaries.en.claudePersistentAdaptive,'Replace Persistent with Adaptive Thinking');
  assert.equal(dictionaries['zh-CN'].claudePersistentAdaptive,'把 Persistent 替换成自适应思维');
});
