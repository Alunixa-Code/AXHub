import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

const require=createRequire(import.meta.url);
const { HubStore }=require('../desktop/store.cjs');
const { startControl }=require('../desktop/control.cjs');
const userText='AXHub repeated retained user message';
const hiddenText='AXHub original assistant-only memory';
const event=(type,fields)=>({type,...fields});
const hasCipher=body=>JSON.stringify(body).includes('"type":"compaction"');
const occurrences=(body,text)=>JSON.stringify(body).split(text).length-1;
const protocols=[
  {id:'r',protocol:'responses',base:'/v1',kernel:'codex'},
  {id:'a',protocol:'anthropic_messages',base:'/v1',kernel:'claude'},
  {id:'c',protocol:'chat_completions',base:'/v1',kernel:'dsh'},
  {id:'g',protocol:'gemini_native',base:'/v1',kernel:'dsh'},
  {id:'other',protocol:'responses',base:'/other/v1',kernel:'codex'},
];

function streamedResponse(protocol,text,ordinal,inputTokens=10) {
  const id=`compact_fixture_${ordinal}`;
  if(protocol==='responses') {
    const item={type:'message',id:`msg_${ordinal}`,role:'assistant',content:[{type:'output_text',text}]};
    return [
      event('response.created',{response:{id}}),
      event('response.output_item.added',{item:{...item,content:[]},output_index:0}),
      event('response.output_text.delta',{delta:text,item_id:item.id,output_index:0,content_index:0}),
      event('response.output_item.done',{item,output_index:0}),
      event('response.completed',{response:{id,status:'completed',usage:{input_tokens:inputTokens,output_tokens:2,total_tokens:inputTokens+2}}}),
    ];
  }
  if(protocol==='anthropic_messages')return [
    event('message_start',{message:{id,usage:{input_tokens:10,output_tokens:0}}}),
    event('content_block_start',{index:0,content_block:{type:'text',text:''}}),
    event('content_block_delta',{index:0,delta:{type:'text_delta',text}}),
    event('content_block_stop',{index:0}),
    event('message_delta',{delta:{stop_reason:'end_turn'},usage:{output_tokens:2}}),
    event('message_stop',{}),
  ];
  if(protocol==='chat_completions')return [{id,choices:[{index:0,delta:{role:'assistant',content:text},finish_reason:'stop'}]},'[DONE]'];
  return [{responseId:id,candidates:[{content:{role:'model',parts:[{text}]},finishReason:'STOP'}],usageMetadata:{promptTokenCount:10,candidatesTokenCount:2}}];
}

export async function verifyCompaction(binary,directory,Rpc,officialBinary=null) {
  const home=path.join(directory,'home');
  const workspace=path.join(directory,'workspace');
  fs.mkdirSync(home,{recursive:true});
  fs.mkdirSync(workspace,{recursive:true});
  const requests=[];
  let compactBehavior='valid';
  let nextUsage=10;
  let latestCipher;
  const server=http.createServer(async(req,res)=>{
    try {
      let text='';
      for await(const chunk of req)text+=chunk.toString();
      const body=JSON.parse(text);
      const isCompact=req.url?.endsWith('/responses/compact');
      const protocol=req.url?.endsWith('/messages')?'anthropic_messages'
        :req.url?.endsWith('/chat/completions')?'chat_completions'
          :req.url?.includes(':streamGenerateContent?alt=sse')?'gemini_native'
            :req.url?.endsWith('/responses')||isCompact?'responses':null;
      assert.equal(req.method,'POST');
      assert(protocol,`Unexpected provider endpoint ${req.url}`);
      const entry={url:req.url,protocol,body,compact:isCompact};
      assert.equal(req.headers['x-fixture-header'],'preserved');
      assert.equal(req.headers[protocol==='anthropic_messages'?'x-api-key':protocol==='gemini_native'?'x-goog-api-key':'authorization'],
        protocol==='anthropic_messages'||protocol==='gemini_native'?'fixture-compaction-key':'Bearer fixture-compaction-key');
      requests.push(entry);
      if(isCompact) {
        assert.deepEqual(Object.keys(body).sort(),['input','instructions','model']);
        assert(Array.isArray(body.input));
        if ([400,404,405].includes(compactBehavior)) {
          res.writeHead(compactBehavior,{'Content-Type':'application/json'}).end(JSON.stringify({error:{message:'Fixture relay does not implement Compact'}}));
          return;
        }
        if(compactBehavior==='invalid') {
          res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({
            id:'invalid',object:'response.compaction',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'not an opaque replacement'}]}],
          }));
          return;
        }
        latestCipher=`axhub_compact_cipher_${requests.length}`;
        // The documented output retains user messages and replaces the rest.
        // In particular, the assistant-only memory must not appear in clear.
        const retained=body.input.filter(item=>item.type==='message'&&item.role==='user');
        const prior=body.input.filter(item=>item.type==='compaction');
        entry.output=[...retained,...prior,{type:'compaction',id:`cmp_item_${requests.length}`,encrypted_content:latestCipher}];
        res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({
          id:`cmp_${requests.length}`,object:'response.compaction',output:entry.output,
          usage:{input_tokens:100,output_tokens:20,total_tokens:120},
        }));
        return;
      }
      const inputTokens=nextUsage;
      nextUsage=10;
      const reply=requests.length===1?hiddenText:`AXHub post-compaction reply ${requests.length}`;
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'});
      for(const item of streamedResponse(protocol,reply,requests.length,inputTokens))
        res.write(`data: ${typeof item==='string'?item:JSON.stringify(item)}\n\n`);
      res.end();
    } catch(error) {
      requests.push({error:error.message});
      if(!res.headersSent)res.writeHead(500);
      res.end();
    }
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  let rpc,control;
  const result={ok:false};
  try {
    const store=new HubStore(home,{isEncryptionAvailable:()=>false});
    for(const spec of protocols) {
      store.saveProvider({id:spec.id,name:spec.id,base_url:`http://127.0.0.1:${server.address().port}${spec.base}`,protocol:spec.protocol,
        api_key:'fixture-compaction-key',headers:{'x-fixture-header':'preserved'}});
      store.saveModel({id:spec.id,name:spec.id,provider_id:spec.id,model:`fixture-${spec.id}`,kernel:spec.kernel});
    }
    control=await startControl(store);
    const env={...process.env,CODEX_HOME:home,AXHUB_MODE:'1',AXHUB_CONFIG:store.file,AXHUB_CONTROL_URL:control.url,AXHUB_CONTROL_TOKEN:control.token};
    delete env.OPENAI_API_KEY;delete env.CODEX_API_KEY;
    const start=async log=>{
      rpc=new Rpc(binary,env,workspace,path.join(directory,log));
      await rpc.init();
    };
    await start('backend.stderr.log');
    const common={cwd:workspace,model:'r',ephemeral:false,sandbox:'danger-full-access',approvalPolicy:'never',config:{
      'model_providers.axhub.stream_max_retries':0,model_post_turn_compact_threshold_percent:0,
    }};
    const {thread}=await rpc.call('thread/start',common);
    const select=(id,threadId=thread.id)=>store.select({thread_id:threadId,model_id:id});
    const turn=async(text,threadId=thread.id,expected='completed')=>{
      const after=rpc.events.length;
      const {turn:started}=await rpc.call('turn/start',{threadId,input:[{type:'text',text,textElements:[]}]});
      const completed=await rpc.wait('turn/completed',p=>p.threadId===threadId&&p.turn?.id===started.id,after);
      assert.equal(completed.turn.status,expected,JSON.stringify(completed.turn.error));
      assert(!requests.some(entry=>entry.error),requests.find(entry=>entry.error)?.error);
      return {after,turnId:started.id};
    };
    const compact=async(threadId=thread.id,expectError=false)=>{
      const after=rpc.events.length;
      await rpc.call('thread/compact/start',{threadId});
      const started=await rpc.wait('turn/started',p=>p.threadId===threadId,after);
      await rpc.wait('turn/completed',p=>p.threadId===threadId&&p.turn?.id===started.turn.id,after);
      const events=rpc.events.slice(after).filter(e=>e.params?.threadId===threadId);
      const began=events.find(e=>e.method==='item/started'&&e.params.item?.type==='contextCompaction');
      if (!expectError) assert(began,'Compaction did not emit item/started');
      const ended=began&&events.find(e=>e.method==='item/completed'&&e.params.item?.id===began.params.item.id);
      if(expectError) {
        assert(events.some(e=>e.method==='error'),'Compaction failure was not reported');
        assert(!ended,'Failed compaction was announced as successfully installed');
      } else assert(ended,'Compaction did not emit matching item/completed');
    };
    select('r');
    await turn(userText);
    await turn(userText);
    await compact();
    const firstCompact=requests.find(entry=>entry.compact);
    assert(firstCompact,`Manual compaction never called /responses/compact; requests=${requests.map(r=>r.url??r.error).join(', ')}; events=${rpc.events.map(e=>e.method).join(', ')}`);
    assert(firstCompact.body.input.some(item=>JSON.stringify(item).includes(hiddenText)));
    assert(!JSON.stringify(firstCompact.output).includes(hiddenText));
    result.manual=true;
    await turn('continue on the original Responses provider');
    assert(hasCipher(requests.at(-1).body),'Responses did not replay its opaque context');
    assert.equal(occurrences(requests.at(-1).body,hiddenText),0,'Responses unnecessarily expanded native compacted state');
    result.nativeCipherReplay=true;
    for(const spec of protocols.filter(p=>p.id!=='r')) {
      select(spec.id);
      await turn(`switch compacted context to ${spec.id}`);
      const request=requests.at(-1);
      assert.equal(request.protocol,spec.protocol);
      assert(!hasCipher(request.body),`${spec.id} received an incompatible opaque checkpoint`);
      assert.equal(occurrences(request.body,hiddenText),1,`${spec.id} lost or duplicated the assistant-only history`);
      assert.equal(occurrences(request.body,userText),2,`${spec.id} changed repeated user messages`);
    }
    result.allProtocolRecovery=true;
    result.otherResponsesProviderRecovery=true;
    select('r');
    await compact();
    let cipherAfterSecond=latestCipher;
    assert(requests.filter(entry=>entry.compact).length===2);
    assert(requests.filter(entry=>entry.compact).at(-1).output.filter(item=>item.type==='compaction').length>1);
    result.repeatedCompaction=true;
    result.multipleCheckpointWindow=true;
    await rpc.stop();
    await start('resume.stderr.log');
    await rpc.call('thread/resume',{threadId:thread.id,cwd:workspace});
    select('a');
    await turn('recover compacted history after a clean backend restart');
    assert.equal(occurrences(requests.at(-1).body,hiddenText),1);
    assert.equal(occurrences(requests.at(-1).body,userText),2);
    result.restartRecovery=true;
    select('r');
    // Shared history deliberately stores a portable transcript. Re-establish a
    // native checkpoint after restart before testing failure rollback in memory.
    await compact();
    cipherAfterSecond=latestCipher;
    compactBehavior='invalid';
    await compact(thread.id,true);
    compactBehavior='valid';
    await turn('continue after an invalid compact response');
    assert(requests.at(-1).body.input.some(i=>i.encrypted_content===cipherAfterSecond),'Failed compaction replaced the last valid checkpoint');
    result.invalidResponseRollback=true;
    // Missing recovery data fails closed before sending a lossy foreign request.
    const checkpoint=path.join(home,'axhub/compactions',`${createHash('sha256').update(cipherAfterSecond).digest('hex')}.json`);
    const heldCheckpoint=`${checkpoint}.held`;
    fs.renameSync(checkpoint,heldCheckpoint);
    try {
      const before=requests.length;
      select('a');
      await turn('a missing checkpoint must not lose the conversation',thread.id,'failed');
      assert.equal(requests.length,before,'A request with incomplete history reached the foreign provider');
    } finally { fs.renameSync(heldCheckpoint,checkpoint); }
    result.missingCheckpointRejected=true;
    // A fresh thread isolates storage failure from any existing encrypted input.
    const {thread:writeFailure}=await rpc.call('thread/start',common);
    select('r',writeFailure.id);
    await turn('storage-failure original user',writeFailure.id);
    const checkpointDirectory=path.join(home,'axhub/compactions');
    const heldDirectory=path.join(home,'axhub/compactions-held');
    fs.renameSync(checkpointDirectory,heldDirectory);
    fs.writeFileSync(checkpointDirectory,'fixture storage failure');
    try { await compact(writeFailure.id,true); }
    finally {
      fs.unlinkSync(checkpointDirectory);
      fs.renameSync(heldDirectory,checkpointDirectory);
    }
    await turn('storage recovered',writeFailure.id);
    assert(!hasCipher(requests.at(-1).body));
    assert.equal(occurrences(requests.at(-1).body,'storage-failure original user'),1);
    result.storageFailureRollback=true;
    // Force the real automatic pre-turn path, with the TokenBudget feature on
    // to ensure it cannot bypass the AXHub native protocol dispatch.
    const {thread:auto}=await rpc.call('thread/start',{...common,config:{...common.config,
      model_auto_compact_token_limit:200_000,model_context_window:1_000_000,
      model_post_turn_compact_threshold_percent:0,'features.token_budget':true,
    }});
    select('r',auto.id);
    nextUsage=300_000;
    await turn('automatic compact source',auto.id);
    const beforeAuto=requests.filter(entry=>entry.compact).length;
    const autoTurn=await turn('automatic compact continuation',auto.id);
    assert(requests.filter(entry=>entry.compact).length>beforeAuto,'Automatic compaction never called /responses/compact');
    assert(rpc.events.slice(autoTurn.after).some(e=>e.method==='item/completed'&&e.params?.item?.type==='contextCompaction'),'Automatic compaction lifecycle was not completed');
    assert(hasCipher(requests.at(-1).body));
    result.automatic=true;
    result.tokenBudgetRouteDispatch=true;
    await compact(auto.id);
    result.manualTokenBudgetRouteDispatch=true;
    for (const status of [400,404,405]) {
      const {thread:fallback}=await rpc.call('thread/start',common);
      select('r',fallback.id);
      await turn(`relay fallback source ${status}`,fallback.id);
      compactBehavior=status;
      const count=requests.length;
      await compact(fallback.id);
      const calls=requests.slice(count);
      assert(calls.some(entry=>entry.compact),`HTTP ${status} must attempt Compact`);
      assert(calls.some(entry=>!entry.compact&&entry.protocol==='responses'),`HTTP ${status} must fall back to summarization`);
      compactBehavior='valid';
      await turn(`continue after fallback ${status}`,fallback.id);
    }
    result.relaySummaryFallback=[400,404,405];
    result.protocolOverrides=[];
    for(const [choice,protocol]of Object.entries({google:'gemini_native',anthropic:'anthropic_messages',responses:'responses',chat:'chat_completions'})){
      const {thread:overridden}=await rpc.call('thread/start',{...common,config:{...common.config,
        model_auto_compact_token_limit:200_000,model_context_window:1_000_000,'features.token_budget':true}});
      select('r',overridden.id);
      store.saveDeveloperSettings({compaction_protocol_override_enabled:true,compaction_protocol_override:choice});
      nextUsage=300_000;
      await turn(`override ${choice} source`,overridden.id);
      assert.equal(requests.at(-1).protocol,'responses','Ordinary turns must keep the selected provider protocol');
      let before=requests.length;
      const continuation=await turn(`override ${choice} automatic compaction`,overridden.id);
      const automatic=requests.slice(before);
      assert(automatic.some(entry=>entry.protocol===protocol&&(choice!=='responses'||entry.compact)));
      assert(rpc.events.slice(continuation.after).some(e=>e.method==='item/completed'&&e.params?.item?.type==='contextCompaction'));
      assert.equal(requests.at(-1).protocol,'responses');
      before=requests.length;
      await compact(overridden.id);
      assert(requests.slice(before).every(entry=>entry.protocol===protocol));
      assert(requests.slice(before).every(entry=>entry.url.startsWith('/v1/')));
      store.saveDeveloperSettings({compaction_protocol_override_enabled:false,compaction_protocol_override:choice});
      before=requests.length;
      await compact(overridden.id);
      assert(requests.slice(before).some(entry=>entry.compact&&entry.protocol==='responses'));
      result.protocolOverrides.push({choice,manual:true,automatic:true,defaultOff:true,ordinaryTurnsUnchanged:true});
    }
    if(officialBinary) {
      await rpc.stop();
      const officialEnv={...env};
      for(const key of ['AXHUB_MODE','AXHUB_CONFIG','AXHUB_CONTROL_URL','AXHUB_CONTROL_TOKEN'])delete officialEnv[key];
      rpc=new Rpc(officialBinary,officialEnv,workspace,path.join(directory,'official-read.stderr.log'));
      await rpc.init();
      const read=await rpc.call('thread/read',{threadId:thread.id,includeTurns:true});
      assert.equal(read.thread.id,thread.id);
      assert(JSON.stringify(read.thread).includes(userText),'Official backend lost the compacted thread user history');
      assert(JSON.stringify(read.thread).includes(hiddenText),'Official backend lost the original assistant transcript');
      result.officialReadBack=true;
    }
    assert(!requests.some(entry=>entry.error),requests.find(entry=>entry.error)?.error);
    result.requestCount=requests.length;
    result.ok=true;
    fs.writeFileSync(path.join(directory,'compaction-report.json'),JSON.stringify(result,null,2)+'\n');
    return result;
  } finally {
    await rpc?.stop();
    await control?.close();
    await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
  }
}
