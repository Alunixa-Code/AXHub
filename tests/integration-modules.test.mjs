import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { frameGeometry, normalizeFraming } from '../desktop/renderer/media-framing.js';
import { recommendRoute } from '../desktop/renderer/form-logic.js';
const require = createRequire(import.meta.url);
const { HubStore } = require('../desktop/store.cjs');
const { BuiltinProviders } = require('../desktop/builtin-providers.cjs');
const { startControl } = require('../desktop/control.cjs');

test('framing clamps cover edges and is invariant under proportional viewport resizing', () => {
  const input = { fit: 'cover', scale: 2, offsetX: 1, offsetY: -1 };
  const first = frameGeometry(1000,500,1000,1000,input), second = frameGeometry(500,250,1000,1000,input);
  assert.equal(first.left, 0); assert.equal(first.top, -1500);
  for (const key of Object.keys(first)) assert.equal(second[key], first[key]/2);
  assert.deepEqual(normalizeFraming({ scale: Infinity, offsetX: 999, offsetY: -999 }), { fit:'cover',scale:1,offsetX:1,offsetY:-1 });
});

test('startup and background settings persist independently; both support scoped video ranges', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(),'axhub-media-settings-'));
  let control;
  t.after(async () => { if (control) await control.close(); fs.rmSync(home,{recursive:true,force:true}); });
  const background = path.join(home,'background.mp4'), startup = path.join(home,'startup.webm');
  fs.writeFileSync(background,'0123456789'); fs.writeFileSync(startup,'abcdefghij');
  const store = new HubStore(home,{isEncryptionAvailable:()=>false});
  store.saveBackground({enabled:true,source_path:background,muted:false,scale:2,offsetX:.3});
  store.saveStartupAnimation({enabled:true,source_path:startup,muted:true,fit:'contain',scale:1.5,offsetY:-.5});
  const catalogTime = fs.statSync(store.catalogFile).mtimeMs;
  store.saveStartupAnimation({scale:2}); assert.equal(fs.statSync(store.catalogFile).mtimeMs,catalogTime);
  control = await startControl(store);
  const state = store.state();
  for (const [config, expected] of [[state.background,'234'],[state.startup_animation,'cde']]) {
    const response = await fetch(config.media_url,{headers:{Range:'bytes=2-4'}});
    assert.equal(response.status,206); assert.equal(await response.text(),expected);
  }
  const reopened = new HubStore(home,{isEncryptionAvailable:()=>false});
  assert.equal(reopened.state().background.muted,false); assert.equal(reopened.state().startup_animation.muted,true);
  assert.equal(reopened.state().background.offsetX,.3); assert.equal(reopened.state().startup_animation.offsetY,-.5);
  assert.throws(()=>store.saveStartupAnimation({scale:9}));
});

test('New API management uses user auth, selects fastest healthy node and syncs four families with vaulted keys', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(),'axhub-builtin-'));
  const calls = [];
  const servers = [];
  t.after(async()=> { for(const server of servers) { server.closeAllConnections(); await new Promise(resolve=>server.close(resolve)); } fs.rmSync(home,{recursive:true,force:true}); });
  const makeServer = async delay => {
    const server = http.createServer(async(req,res)=> {
      if(req.url === '/api/status') { await new Promise(resolve=>setTimeout(resolve,delay)); res.end('{}'); return; }
      assert.equal(req.headers['new-api-user'],'42'); assert.equal(req.headers.authorization,'Bearer management-fixture');
      let body=''; for await(const chunk of req) body+=chunk;
      calls.push({url:req.url,method:req.method,body:body?JSON.parse(body):null});
      if (req.method==='GET' && req.url.startsWith('/api/token/?')) assert.equal(new URL(req.url,'http://localhost').searchParams.get('p'),'1');
      const data = req.url.endsWith('/key') ? {key:'model-fixture'} : req.url === '/api/user/self' ? {quota:123} :
        req.url === '/api/user/self/groups' ? {default:{},special:{}} : req.url === '/api/user/models?group=special' ? ['gemini-3-flash'] : req.url === '/api/user/models' ? ['gpt-5','claude-sonnet','deepseek-chat','gemini-3-flash'] :
        req.url.startsWith('/api/token/?') ? {items:[{id:1,name:'test',key:'must-not-render',status:1,group:'default'}]} : {};
      res.setHeader('Content-Type','application/json');res.end(JSON.stringify({success:true,data}));
    }); servers.push(server); await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve)); return `http://127.0.0.1:${server.address().port}`;
  };
  const slow = await makeServer(200), fast = await makeServer(0);
  const store = new HubStore(home,{isEncryptionAvailable:()=>false});
  const service = new BuiltinProviders(store,{registry:{test:{name:'Fixture',nodes:[slow,fast]}}});
  service.save('test',{user_id:'42',access_token:'management-fixture'});
  assert.equal((await service.measure('test')).node,fast);
  const account = await service.account('test'); assert.equal(account.quota,123); assert(!JSON.stringify(account).includes('must-not-render'));
  assert.deepEqual(await service.models('test','special'),['gemini-3-flash']);
  await service.editToken('test',{name:'new',group:'default',remain_quota:100});
  await service.editToken('test',{id:1,name:'test',status:2,remain_quota:100});
  await service.sync('test',{token_id:1,models:account.models});
  assert.deepEqual(store.data.models.map(model=>model.kernel),['codex','claude','dsh','agy']);
  const gemini = store.data.models.find(model=>model.kernel==='agy');
  store.saveModel({...gemini,context_window:1000000,max_output_tokens:16384});
  await service.sync('test',{token_id:1,models:['gemini-3-flash']});
  assert.equal(store.data.models.find(model=>model.id===gemini.id).context_window,1000000);
  assert.equal(store.data.models.find(model=>model.id===gemini.id).max_output_tokens,16384);
  assert(store.data.providers.every(provider=>provider.base_url.startsWith(fast)));
  const config = fs.readFileSync(store.file,'utf8'); assert(!config.includes('management-fixture')); assert(!config.includes('model-fixture'));
  assert(calls.some(call=>call.method==='POST'&&call.url==='/api/token/'));
  assert(calls.some(call=>call.method==='PUT'&&call.body.status===2));
  assert(calls.some(call=>call.method==='PUT'&&call.url==='/api/token/?status_only=true'&&call.body.status===2));
  service.save('test',{user_id:'42',node:slow,manual:true}); await service.measure('test'); assert.equal(service.state('test').node,slow);
  assert.equal(recommendRoute('gemini-3-flash').kernel,'agy');
});
