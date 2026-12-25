import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {Rpc} from '../scripts/verify-backend.mjs';
const require=createRequire(import.meta.url);
const {HubStore}=require('../desktop/store.cjs'),{startControl}=require('../desktop/control.cjs');
const {generateMetadata}=require('../desktop/metadata.cjs');
const binary=process.env.AXHUB_TEST_BACKEND||path.resolve('.build/bin/codex.exe');

test('actual app-server switches Claude medium to Astra high without stale provider or effort and scopes auxiliary calls', {
  skip:!fs.existsSync(binary),timeout:100000,
},async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'axhub-auxiliary-rpc-'));
  const home=path.join(directory,'home'),workspace=path.join(directory,'workspace');
  fs.mkdirSync(workspace,{recursive:true});
  const captured=[];let rpc,control;
  const server=http.createServer(async(req,res)=>{
    let raw='';for await(const bytes of req)raw+=bytes;
    const body=JSON.parse(raw);captured.push({path:req.url,headers:req.headers,body});
    const metadata=body.text?.format?.schema?.properties?.title||body.output_config?.format?.schema?.properties?.title;
    const text=metadata?'{"title":"Fixture title","description":"Fixture description"}':'Fixture complete';
    if(req.url.endsWith('/responses/compact')){
      res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({id:'fixture-compact',object:'response.compaction',
        output:[{type:'compaction',encrypted_content:'fixture-compact-history'}]}));return;
    }
    res.writeHead(200,{'content-type':'text/event-stream'});
    const events=req.url.endsWith('/messages')?[
      {type:'message_start',message:{id:'fixture',usage:{input_tokens:4,output_tokens:0}}},
      {type:'content_block_start',index:0,content_block:{type:'text',text:''}},
      {type:'content_block_delta',index:0,delta:{type:'text_delta',text}},
      {type:'content_block_stop',index:0},{type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:4}},
      {type:'message_stop'},
    ]:[
      {type:'response.created',response:{id:'fixture'}},
      {type:'response.output_item.added',item:{id:'message',type:'message',role:'assistant',content:[]}},
      {type:'response.output_text.delta',delta:text,item_id:'message'},
      {type:'response.output_item.done',item:{id:'message',type:'message',role:'assistant',content:[{type:'output_text',text}]}},
      {type:'response.completed',response:{id:'fixture',status:'completed',usage:{input_tokens:4,output_tokens:4,total_tokens:8}}},
    ];
    for(const event of events)res.write(`data: ${JSON.stringify(event)}\n\n`);res.end();
  });
  t.after(async()=>{
    if(rpc){const closed=rpc.child.exitCode===null?once(rpc.child,'close'):null;await rpc.stop();if(closed)await closed;}
    await control?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
    await fs.promises.rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const store=new HubStore(home,{isEncryptionAvailable:()=>false});
  for(const [id,protocol,key]of [['responses','responses','fixture-astra-key'],['claude','anthropic_messages','fixture-claude-key']])
    store.saveProvider({id,name:id,base_url:`http://127.0.0.1:${server.address().port}/${id}/v1`,protocol,api_key:key});
  store.saveModel({id:'astra',name:'6.3 Astra',provider_id:'responses',model:'gpt-6.3-astra',kernel:'codex'});
  store.saveModel({id:'claude',name:'Claude',provider_id:'claude',model:'claude-sonnet-5-5',kernel:'claude'});
  control=await startControl(store);
  const env={...process.env,CODEX_HOME:home,AXHUB_CONFIG:store.file,AXHUB_MODE:'1',
    AXHUB_CONTROL_URL:control.url,AXHUB_CONTROL_TOKEN:control.token};
  delete env.OPENAI_API_KEY;delete env.CODEX_API_KEY;
  rpc=new Rpc(binary,env,workspace,path.join(directory,'backend.log'));await rpc.init();
  const {thread}=await rpc.call('thread/start',{cwd:workspace,model:'claude',ephemeral:true,sandbox:'danger-full-access',approvalPolicy:'never'});
  const turn=async(model,effort)=>{
    const after=rpc.events.length;
    store.claimDraft({thread_id:thread.id,model_id:model,effort});
    const {turn}=await rpc.call('turn/start',{threadId:thread.id,model,effort,input:[{type:'text',text:'Continue fixture.',textElements:[]}]});
    const done=await rpc.wait('turn/completed',event=>event.turn.id===turn.id,after);
    assert.equal(done.turn.status,'completed',JSON.stringify(done.turn.error));
    return captured.at(-1);
  };
  const claude=await turn('claude','medium');
  assert.equal(claude.path,'/claude/v1/messages');assert.equal(claude.body.output_config.effort,'medium');
  store.reorderModels(['astra','claude']);
  const astra=await turn('astra','high');
  assert.equal(astra.path,'/responses/v1/responses');
  assert.equal(astra.body.model,'gpt-6.3-astra');
  assert.equal(astra.body.reasoning.effort,'high');
  assert.equal(astra.headers.authorization,'Bearer fixture-astra-key');
  const settings=store.state().developer;
  store.saveDeveloperSettings({...settings,auxiliary_models:{...settings.auxiliary_models,compaction:{enabled:true,model_id:'claude'}}});
  const after=rpc.events.length,before=captured.length;
  await rpc.call('thread/compact/start',{threadId:thread.id});
  const started=await rpc.wait('turn/started',event=>event.threadId===thread.id,after);
  await rpc.wait('turn/completed',event=>event.turn.id===started.turn.id,after);
  assert(captured.slice(before).length>0);
  for(const compact of captured.slice(before)){
    assert.equal(compact.path,'/claude/v1/messages');
    assert.equal(compact.body.model,'claude-sonnet-5-5');
    assert.equal(compact.headers['x-api-key'],'fixture-claude-key');
  }
  assert.equal((await turn('astra','high')).path,'/responses/v1/responses');
  const metadataRequest={task:'title',thread_id:thread.id,model_id:'claude',prompt:'Name this fixture',maxTitleChars:100};
  assert.deepEqual(await generateMetadata(store,binary,metadataRequest),{title:'Fixture title',description:'Fixture description'});
  assert.equal(captured.at(-1).path,'/responses/v1/responses','Default titles follow the main model even when the host requests a stale one');
  assert.equal(captured.at(-1).headers.authorization,'Bearer fixture-astra-key');
  let policies=store.state().developer;
  store.saveDeveloperSettings({...policies,auxiliary_models:{...policies.auxiliary_models,title:{enabled:true,model_id:'claude'}}});
  await generateMetadata(store,binary,metadataRequest);
  assert.equal(captured.at(-1).path,'/claude/v1/messages');
  assert.equal(captured.at(-1).headers['x-api-key'],'fixture-claude-key');
  policies=store.state().developer;
  store.saveDeveloperSettings({...policies,auxiliary_models:{...policies.auxiliary_models,other:{enabled:true,model_id:'claude'}}});
  await generateMetadata(store,binary,{...metadataRequest,task:'description',model_id:'astra'});
  assert.equal(captured.at(-1).path,'/claude/v1/messages');
  assert.equal(store.runtime(thread.id,'claude').model.id,'astra','Metadata must not change the main route');
});
