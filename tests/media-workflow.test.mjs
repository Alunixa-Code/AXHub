import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createTurnActivity } from '../desktop/renderer/turn-activity.js';
import { parseImagegen } from '../desktop/renderer/axhub-media.js';
import { dictionaries } from '../desktop/renderer/i18n.js';

const require = createRequire(import.meta.url);
const { HubStore } = require('../desktop/store.cjs');
const { startControl } = require('../desktop/control.cjs');
const { parse, stringify } = require('smol-toml');
const threadId = '01900000-0000-7000-8000-000000000001';

test('turn activity tracks independent phase and total clocks across concurrent steps', () => {
  const activity = createTurnActivity();
  const send = (method, params, now) => activity.accept(method, {threadId,...params}, now);
  send('axhub/turn-sent', {}, 1000);
  send('turn/started', {turn:{id:'turn-1'}}, 1200);
  send('item/started', {turnId:'turn-1', item:{id:'tool-1',type:'mcpToolCall',server:'fixture',tool:'example_search',
    arguments:{secret:'not shown'}}}, 2000);
  send('item/completed', {turnId:'turn-1', item:{id:'tool-1',type:'mcpToolCall'}}, 2500);
  send('item/started', {turnId:'turn-1', item:{id:'skill-1',type:'dynamicToolCall',tool:'view_file',
    arguments:{file_path:'C:\\private\\skills\\frontend-design\\SKILL.md'}}}, 2600);
  send('axhub/activity', {id:'image-1',kind:'activityImage',phase:'start',provider:'Media provider',model:'image model'}, 3000);
  send('item/completed', {turnId:'turn-1', item:{id:'skill-1',type:'dynamicToolCall'}}, 4000);
  send('axhub/activity', {id:'image-1',kind:'activityImage',phase:'polling'}, 5000);
  const turn = activity.get(threadId);
  assert.equal(turn.started,1000);
  assert.deepEqual(turn.steps.get('tool-1'), { id:'tool-1',kind:'activityMcp',name:'fixture / example_search',started:2000,updated:2000,ended:2500 });
  assert.equal(turn.steps.get('skill-1').kind,'activitySkill');
  assert.equal(turn.steps.get('skill-1').name,'frontend-design');
  assert(!JSON.stringify([...turn.steps.values()]).includes('C:\\private'));
  assert.deepEqual(turn.steps.get('image-1'), { id:'image-1',kind:'activityImage',name:'Media provider / image model',
    phase:'polling',started:5000,updated:5000,ended:null });
  assert(!JSON.stringify([...turn.steps.values()]).includes('not shown'));
  send('turn/completed',{turn:{id:'old-turn'}},5500);
  assert.equal(turn.ended,null);
  send('turn/completed',{turn:{id:'turn-1'}},6000);
  assert.equal(turn.ended,6000);
  assert.equal(turn.steps.get('image-1').ended,6000);
});

test('turn-level media activity replaces the request phase and resets its polling clock', () => {
  const activity=createTurnActivity();
  const send=(method,params,now)=>activity.accept(method,{threadId,...params},now);
  send('axhub/turn-sent',{},1000);
  send('axhub/activity',{id:'ax-11111111111111111111111111111111',kind:'activityVideo',
    phase:'start',provider:'Video provider',model:'veo-main'},2500);
  let turn=activity.get(threadId);
  assert.equal(turn.steps.get('request:0').ended,2500);
  assert.equal(turn.steps.get('ax-11111111111111111111111111111111').started,2500);
  send('axhub/activity',{id:'ax-11111111111111111111111111111111',kind:'activityVideo',phase:'polling'},8000);
  turn=activity.get(threadId);
  assert.equal(turn.steps.get('ax-11111111111111111111111111111111').started,8000);
});

test('media providers, independent options and model order survive UTF-8 no-BOM restart', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'axhub-media-test-'));
  t.after(() => fs.rmSync(home,{recursive:true,force:true}));
  const open = () => new HubStore(home,{isEncryptionAvailable:()=>false});
  let store=open();
  const fixtureKey='fixture-media-secret';
  store.saveProvider({id:'chat',name:'Chat',base_url:'https://example.test/v1',protocol:'responses'});
  store.saveModel({id:'chat-model',name:'Chat',provider_id:'chat',model:'fixture-text',kernel:'codex'});
  store.saveMediaProvider({id:'img',kind:'image',name:'画图',base_url:'https://example.test/v1',adapter:'openai_images',api_key:fixtureKey});
  store.saveMediaProvider({id:'vid',kind:'video',name:'影片',base_url:'https://example.test/v1',adapter:'openai_videos'});
  const imageModel={kind:'image',provider_id:'img'};
  store.saveMediaModel({...imageModel,id:'img-1',model:'fixture-image',default:true});
  assert.equal(store.data.default_model,'img-1');
  store.saveMediaModel({...imageModel,id:'img-2',model:'fixture-extra'});
  store.saveMediaModel({...imageModel,id:'img-1',model:'fixture-image',default:false});
  assert.equal(store.data.default_model,'img-2','Clearing a media default selects another usable model');
  store.saveMediaModel({...imageModel,id:'img-1',model:'fixture-image',default:true});
  store.saveMediaModel({id:'vid-1',kind:'video',provider_id:'vid',model:'fixture-video'});
  const ids=()=>store.selectableModels().map(model=>model.id);
  assert.deepEqual(ids(),['chat-model','img-1','img-2','vid-1']);
  store.saveMediaOptions({kind:'image',aspect_ratio:'16:9'});
  store.saveMediaOptions({kind:'image',resolution:'2K'});
  store.saveMediaOptions({kind:'video',resolution:'4k'});
  store.reorderModels(['vid-1','img-1','chat-model','img-2']);
  assert.deepEqual(JSON.parse(fs.readFileSync(store.catalogFile,'utf8')).models.map(model=>model.slug),
    ['vid-1','img-1','chat-model','img-2'],'Persisted model order is projected to the native model catalogue');
  store.removeMediaModel('img-2');
  assert.equal(store.data.media_generation.models.find(model=>model.kind==='image').default,true);
  store=open();
  assert.deepEqual(ids(),['vid-1','img-1','chat-model']);
  assert.deepEqual(JSON.parse(fs.readFileSync(store.catalogFile,'utf8')).models.map(model=>model.slug),ids(),
    'Model selector display order survives restart in the native catalogue');
  assert.equal(store.mediaRuntime('image','img-1').api_key,fixtureKey);
  assert.equal(store.mediaRuntime('image','img-1').aspect_ratio,'16:9');
  assert.equal(store.mediaRuntime('image','img-1').resolution,'2K');
  assert.equal(store.mediaRuntime('video','vid-1').mode,'base64');
  assert.equal(store.mediaRuntime('video','vid-1').aspect_ratio,'auto');
  assert.equal(store.mediaRuntime('video','vid-1').resolution,'4k');
  assert(!JSON.stringify(store.state()).includes(fixtureKey));
  for(const file of [store.file,store.catalogFile]){
    const bytes=fs.readFileSync(file);
    assert.notEqual(bytes.subarray(0,3).toString('hex'),'efbbbf');
    assert(!bytes.includes(fixtureKey));
  }
  assert(!fs.existsSync(path.join(home,'config.toml')));
  const rawConfig=parse(fs.readFileSync(store.file,'utf8'));
  rawConfig.axhub.media_generation.providers[1].api_key='legacy-inline-fixture-key';
  fs.writeFileSync(store.file,stringify(rawConfig)+'\n');
  store=open();
  assert.equal(store.mediaRuntime('image','img-1').api_key,fixtureKey,'Existing vault credential wins over inline legacy value');
  assert.equal(store.mediaRuntime('video','vid-1').api_key,'legacy-inline-fixture-key');
  assert(!fs.readFileSync(store.file,'utf8').includes('legacy-inline-fixture-key'));
  assert(!JSON.stringify(store.state()).includes('legacy-inline-fixture-key'));
  assert(!fs.readFileSync(store.vaultFile).includes('legacy-inline-fixture-key'));
  store.claimDraft({thread_id:threadId,model_id:'vid-1'});
  assert.equal(store.runtime(threadId,'vid-1').model.video_generation,true);
  store.claimDraft({thread_id:threadId,model_id:'chat-model'});
  assert.equal(store.runtime(threadId,'chat-model').model.id,'chat-model');
  store.resetModelOrder();
  assert.deepEqual(ids(),['chat-model','img-1','vid-1']);

  const events=[];
  const control=await startControl(store,event=>events.push(event));
  try {
    const args=new URLSearchParams({threadId,id:'ax-00000000000000000000000000000000',
      phase:'start',kind:'activityVideo',provider:'Safe Label',model:'https://example.test/?token=not-an-id'});
    const endpoint=`${control.url}/activity?${args}`;
    assert.equal((await fetch(endpoint)).status,401);
    assert.equal((await fetch(endpoint,{headers:{Authorization:`Bearer ${control.token}`}})).status,204);
    assert.equal(events[0].provider,'Safe Label');
    assert.equal(events[0].model,'');
    const video=path.join(home,`axhub-video-123-${'a'.repeat(32)}.mp4`);
    fs.writeFileSync(video,Buffer.from('video-fixture'));
    const registration=await fetch(`${control.url}/media-register`,{
      method:'POST',headers:{Authorization:`Bearer ${control.token}`,'content-type':'application/json'},
      body:JSON.stringify({path:video,mime_type:'video/mp4'}),
    });
    assert.equal(registration.status,200);
    const playback=(await registration.json()).url;
    const playbackResponse=await fetch(playback,{headers:{Range:'bytes=0-4'}});
    assert.equal(playbackResponse.status,206,`media route ${playback}: ${await playbackResponse.text()}`);
    assert.equal(await (await fetch(playback,{headers:{Range:'bytes=0-4'}})).text(),'video');
    const restartedMedia=await startControl(new HubStore(home,{isEncryptionAvailable:()=>false}));
    const restored=await fetch(`${restartedMedia.url}/media-register`,{
      method:'POST',headers:{Authorization:`Bearer ${restartedMedia.token}`,'content-type':'application/json'},
      body:JSON.stringify({path:video,mime_type:'video/mp4'}),
    });
    assert.equal(restored.status,200);
    const persistedUrl=(await restored.json()).url;
    assert.equal((await fetch(persistedUrl,{headers:{Range:'bytes=0-4'}})).status,206);
    await restartedMedia.close();
    assert.equal((await fetch(`${control.url}/axhub-media/not-a-capability`)).status,404);
  } finally { await control.close(); }
});

test('activity labels exist in every supported language and video result is recognized', () => {
  for(const labels of Object.values(dictionaries)){
    assert.match(labels.activityTotal,/\{time\}/);
    assert.match(labels.activitySeconds,/\{seconds\}/);
    assert.ok(labels.activityPolling && labels.videoSave && labels.mediaAuto);
  }
  assert.equal(parseImagegen('{"axhub_videogen":true,"videos":[{"mime_type":"video/mp4"}]}').videos[0].mime_type,'video/mp4');
});
