import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {Rpc} from '../scripts/verify-backend.mjs';

const require=createRequire(import.meta.url);
const {HubStore}=require('../desktop/store.cjs');
const {startControl}=require('../desktop/control.cjs');
const binary=process.env.AXHUB_TEST_BACKEND||path.resolve('.build/bin/codex.exe');

test('actual backend keeps 500k/98% at 490k across built-in slugs, resume, live routes and reasoning history', {
  skip:!fs.existsSync(binary),timeout:100000,
},async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'axhub-threshold-'));
  const home=path.join(directory,'home'),workspace=path.join(directory,'workspace');
  fs.mkdirSync(workspace,{recursive:true});
  let rpc,control,usage=238000,reasoning=false,ordinal=0;
  let earlyResolve;
  const earlyCompaction=new Promise(resolve=>{earlyResolve=resolve;});
  const captured=[];
  const server=http.createServer(async(req,res)=>{
    let raw='';for await(const bytes of req)raw+=bytes;
    const body=JSON.parse(raw),compact=req.url.endsWith('/responses/compact');
    captured.push({compact,model:body.model});
    const id=`threshold_${++ordinal}`;
    if(compact){
      if(reasoning)earlyResolve();
      res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({
        id,object:'response.compaction',output:[{type:'compaction',encrypted_content:`opaque_${ordinal}`}],
      }));return;
    }
    res.writeHead(200,{'content-type':'text/event-stream'});
    const send=value=>res.write(`data: ${JSON.stringify(value)}\n\n`);
    send({type:'response.created',response:{id}});
    if(reasoning){
      // Synthetic metadata exercises the host's old reasoning estimate without
      // constructing a large user prompt or paying for a provider request.
      const item={type:'reasoning',id:`reason_${ordinal}`,encrypted_content:'A'.repeat(1500000),
        summary:[{type:'summary_text',text:'Fixture reasoning'}]};
      send({type:'response.output_item.added',item:{...item,summary:[]}});
      send({type:'response.output_item.done',item});
    }
    const item={type:'message',id:`reply_${ordinal}`,role:'assistant',content:[{type:'output_text',text:'ok'}]};
    send({type:'response.output_item.added',item:{...item,content:[]}});
    send({type:'response.output_text.delta',delta:'ok',item_id:item.id});
    send({type:'response.output_item.done',item});
    send({type:'response.completed',response:{id,status:'completed',
      usage:{input_tokens:usage,output_tokens:0,total_tokens:usage}}});
    res.end();
  });
  const stop=async()=>{
    if(!rpc)return;
    const child=rpc.child;
    const closed=child.exitCode===null&&child.signalCode===null?once(child,'close'):null;
    await rpc.stop();if(closed)await closed;
    if(!rpc.log.closed){const closed=once(rpc.log,'close');rpc.log.destroy();await closed;}
    rpc=null;
  };
  t.after(async()=>{
    await stop();await control?.close();
    server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
    assert.equal(path.dirname(fs.realpathSync(directory)),fs.realpathSync(os.tmpdir()));
    await fs.promises.rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const store=new HubStore(home,{isEncryptionAvailable:()=>false});
  const provider={id:'p',name:'fixture',base_url:`http://127.0.0.1:${server.address().port}/v1`,
    protocol:'responses',auto_compact_percent:98};
  store.saveProvider(provider);
  for(const id of ['gpt-5.4','gpt-6.1-sol','alternate'])
    store.saveModel({id,name:id,model:id,provider_id:'p',kernel:'codex',context_window:500000});
  const catalog=JSON.parse(fs.readFileSync(store.catalogFile,'utf8'));
  catalog.models.find(model=>model.slug==='alternate').comp_hash='fixture-distinct-format';
  fs.writeFileSync(store.catalogFile,JSON.stringify(catalog));
  control=await startControl(store);
  const env={...process.env,CODEX_HOME:home,AXHUB_CONFIG:store.file,AXHUB_MODE:'1',
    AXHUB_CONTROL_URL:control.url,AXHUB_CONTROL_TOKEN:control.token};
  delete env.OPENAI_API_KEY;delete env.CODEX_API_KEY;
  const start=async()=>{
    rpc=new Rpc(binary,env,workspace,path.join(directory,`backend-${ordinal}.log`));await rpc.init();
  };
  await start();
  const create=async model=>(await rpc.call('thread/start',{cwd:workspace,model,ephemeral:false,
    sandbox:'danger-full-access',approvalPolicy:'never',config:{
      model_context_window:272000,model_auto_compact_token_limit:244800,
      model_auto_compact_token_limit_scope:'body_after_prefix',model_post_turn_compact_threshold_percent:50,
    }})).thread.id;
  const compactCount=()=>captured.filter(item=>item.compact).length;
  const turn=async(thread,tokens,model)=>{
    usage=tokens;
    const after=rpc.events.length;
    const {turn}=await rpc.call('turn/start',{threadId:thread,...(model?{model}:{}),
      input:[{type:'text',text:'Continue fixture.',textElements:[]}]});
    const completion=rpc.wait('turn/completed',event=>event.threadId===thread&&event.turn.id===turn.id,after);
    const done=await (reasoning?Promise.race([completion,earlyCompaction.then(()=>{
      throw new Error('Compaction started below 490000 because reported reasoning was counted again');
    })]):completion);
    assert.equal(done.turn.status,'completed',JSON.stringify(done.turn.error));
    const events=rpc.events.slice(after).filter(event=>/tokenUsage/i.test(event.method));
    assert(events.some(event=>event.params.tokenUsage?.modelContextWindow===500000),
      'The context ring must receive the same configured effective window');
  };
  for(const model of ['gpt-5.4','gpt-6.1-sol']){
    for(const tokens of [238000,489999,490000]){
      const thread=await create(model),before=compactCount();
      await turn(thread,tokens);
      assert.equal(compactCount()-before,Number(tokens>=490000),`${model} at ${tokens}`);
    }
  }
  const resumed=await create('gpt-5.4');
  await turn(resumed,238000);
  await stop();await start();
  await rpc.call('thread/resume',{threadId:resumed,cwd:workspace});
  let before=compactCount();await turn(resumed,238000);
  assert.equal(compactCount(),before,'Resume must not restore a built-in or saved smaller threshold');
  store.setThreadRoute(resumed,{model_id:'alternate'});
  before=compactCount();await turn(resumed,238000,'alternate');
  assert.equal(captured.filter(item=>!item.compact).at(-1).model,'alternate');
  assert.equal(compactCount(),before,'Switching models must use the destination route window');
  store.saveProvider({...provider,auto_compact_percent:0});
  await turn(resumed,550000);
  store.saveProvider(provider);
  await turn(resumed,238000);
  assert(compactCount()>before,'A live re-enable must refresh the threshold');
  reasoning=true;
  const signed=await create('gpt-6.1-sol');
  before=compactCount();
  for(let index=0;index<4;index++)await turn(signed,238000);
  assert.equal(compactCount(),before,'Reported reasoning must not be estimated and counted again');
});
