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
const {HubStore}=require('../desktop/store.cjs'),{startControl}=require('../desktop/control.cjs');
const binary=process.env.AXHUB_TEST_BACKEND||path.resolve('.build/bin/codex.exe');
function stripMarks(value){
  if(Array.isArray(value))return value.map(stripMarks);
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value)
    .filter(([key])=>key!=='cache_control').map(([key,item])=>[key,stripMarks(item)]));
  return value;
}
function marks(value){
  if(!value||typeof value!=='object')return 0;
  return Number(Object.hasOwn(value,'cache_control'))+Object.values(value).reduce((count,item)=>count+marks(item),0);
}

test('actual Claude app-server preserves signed tool history/cache prefixes and compacts with adaptive thinking', {
  skip:!fs.existsSync(binary),timeout:100000,
},async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'axhub-claude-history-'));
  const workspace=path.join(directory,'workspace'),home=path.join(directory,'home');
  fs.mkdirSync(workspace,{recursive:true});
  fs.writeFileSync(path.join(workspace,'fixture.txt'),'Stable fixture content.');
  let rpc,control,phase='turn',toolCalls=0;
  const captured=[];
  const server=http.createServer(async(req,res)=>{
    let raw='';for await(const part of req)raw+=part;
    const body=JSON.parse(raw);
    captured.push({body,headers:req.headers,path:req.url,phase});
    assert.equal(req.url,'/v1/messages');
    res.writeHead(200,{'content-type':'text/event-stream'});
    const send=value=>res.write(`data: ${JSON.stringify(value)}\n\n`);
    send({type:'message_start',message:{id:`msg_${captured.length}`,usage:{
      input_tokens:5,cache_read_input_tokens:3000,cache_creation_input_tokens:295800}}});
    const tool=phase==='turn'&&toolCalls++%2===0;
    if(tool){
      send({type:'content_block_start',index:0,content_block:{type:'thinking',thinking:''}});
      send({type:'content_block_delta',index:0,delta:{type:'thinking_delta',thinking:'Read the fixture.'}});
      send({type:'content_block_delta',index:0,delta:{type:'signature_delta',signature:`fixture-signature-${toolCalls}`}});
      send({type:'content_block_stop',index:0});
      send({type:'content_block_start',index:1,content_block:{type:'redacted_thinking',data:'fixture-redacted'}});
      send({type:'content_block_stop',index:1});
      send({type:'content_block_start',index:2,content_block:{type:'tool_use',id:`tool_${toolCalls}`,name:'Read',
        input:{file_path:path.join(workspace,'fixture.txt')}}});
      send({type:'content_block_stop',index:2});
    }else{
      send({type:'content_block_start',index:0,content_block:{type:'text',text:''}});
      send({type:'content_block_delta',index:0,delta:{type:'text_delta',text:phase==='turn'?'Fixture inspected.':'Compacted fixture summary.'}});
      send({type:'content_block_stop',index:0});
    }
    send({type:'message_delta',delta:{stop_reason:tool?'tool_use':'end_turn'},usage:{output_tokens:8}});
    send({type:'message_stop'});res.end();
  });
  t.after(async()=>{
    if(rpc){
      const closed=rpc.child.exitCode===null&&rpc.child.signalCode===null?once(rpc.child,'close'):null;
      await rpc.stop();if(closed)await closed;
      if(!rpc.log.closed){const closed=once(rpc.log,'close');rpc.log.destroy();await closed;}
    }
    await control?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
    assert.equal(path.dirname(fs.realpathSync(directory)),fs.realpathSync(os.tmpdir()));
    await fs.promises.rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const store=new HubStore(home,{isEncryptionAvailable:()=>false});
  store.saveProvider({id:'p',name:'fixture',base_url:`http://127.0.0.1:${server.address().port}/v1`,
    protocol:'anthropic_messages',api_key:'fixture-claude-cache-key',auto_compact_percent:98,
    headers:{'anthropic-beta':'fixture-cache-beta'}});
  store.saveModel({id:'m',name:'fixture',model:'[channel-4-5]claude-opus-5-5',provider_id:'p',
    kernel:'claude',context_window:500000,thinking_budget:7000,max_output_tokens:8192});
  store.saveClaudeSettings({replace_persistent_with_adaptive:true});
  control=await startControl(store);
  const env={...process.env,CODEX_HOME:home,AXHUB_CONFIG:store.file,AXHUB_MODE:'1',
    AXHUB_CONTROL_URL:control.url,AXHUB_CONTROL_TOKEN:control.token};
  delete env.OPENAI_API_KEY;delete env.CODEX_API_KEY;
  rpc=new Rpc(binary,env,workspace,path.join(directory,'backend.log'));await rpc.init();
  const {thread}=await rpc.call('thread/start',{cwd:workspace,model:'m',ephemeral:true,
    sandbox:'danger-full-access',approvalPolicy:'never'});
  for(const text of ['Inspect fixture.','Inspect fixture again.']){
    const after=rpc.events.length;
    const {turn}=await rpc.call('turn/start',{threadId:thread.id,effort:'persistent',
      input:[{type:'text',text,textElements:[]}]});
    const done=await rpc.wait('turn/completed',event=>event.turn.id===turn.id,after);
    assert.equal(done.turn.status,'completed',JSON.stringify(done.turn.error));
  }
  const ordinary=captured.filter(item=>item.phase==='turn');
  assert.equal(ordinary.length,4,'Each turn must perform the real Read tool round trip');
  for(let index=0;index<ordinary.length;index++){
    const {body,headers}=ordinary[index];
    assert.deepEqual(body.thinking,{type:'adaptive'});
    assert(!body.output_config?.effort);
    assert(!JSON.stringify(body.thinking).includes('budget_tokens'));
    assert.equal(headers['x-api-key'],'fixture-claude-cache-key');
    assert.equal(headers['anthropic-beta'],'fixture-cache-beta');
    assert(marks(body)<=4);
    for(const message of body.messages)for(const block of message.content)
      if(['thinking','redacted_thinking'].includes(block.type))assert(!block.cache_control);
    if(index===0)continue;
    const old=ordinary[index-1].body;
    assert.equal(JSON.stringify(body.tools),JSON.stringify(old.tools),'Tool serialization changed');
    assert.equal(JSON.stringify(body.system),JSON.stringify(old.system),'System prefix changed');
    assert.equal(JSON.stringify(stripMarks(body.messages.slice(0,old.messages.length))),
      JSON.stringify(stripMarks(old.messages)),'A previous message prefix was rewritten');
    assert.equal(body.messages[old.messages.length-1].content.at(-1).cache_control?.type,'ephemeral');
    assert(JSON.stringify(body.messages).includes('fixture-signature-1'));
    assert(JSON.stringify(body.messages).includes('fixture-redacted'));
  }
  phase='compact';
  const after=rpc.events.length;
  await rpc.call('thread/compact/start',{threadId:thread.id});
  const started=await rpc.wait('turn/started',event=>event.threadId===thread.id,after);
  const done=await rpc.wait('turn/completed',event=>event.turn.id===started.turn.id,after);
  assert.equal(done.turn.status,'completed',JSON.stringify(done.turn.error));
  const compact=captured.filter(item=>item.phase==='compact');
  assert(compact.length>0);
  for(const {body}of compact){
    assert.deepEqual(body.thinking,{type:'adaptive'});
    assert(!body.thinking.budget_tokens);
    assert(!body.output_config?.effort);
  }
});
