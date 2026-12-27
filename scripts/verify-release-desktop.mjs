import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import http from 'node:http';
import {spawn,execFileSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {chromium} from 'playwright';
import {Rpc} from './verify-backend.mjs';
import {verifySessionCommands} from './verify-session-commands.mjs';
import {acceptReleaseDesktop} from './lib/release-desktop-acceptance.mjs';
import {coalescingFrames,encodeSse,streamChunks,streamText} from '../tests/fixtures/stream-coalescing.mjs';

if(process.platform!=='win32')throw Error('This acceptance entry point requires the native Windows desktop');
const root=path.resolve(import.meta.dirname,'..');
const require=createRequire(import.meta.url),{HubStore}=require('../desktop/store.cjs');
const {startControl}=require('../desktop/control.cjs');
const stage=JSON.parse(fs.readFileSync(path.join(root,'.artifacts/stage-manifest.json')));
const arg=process.argv.indexOf('--executable');
const executable=arg<0?stage.executable:path.resolve(process.argv[arg+1]);
const resources=path.join(path.dirname(executable),'resources');
const backend=path.join(resources,'bin/codex.exe');
const version=JSON.parse(fs.readFileSync(path.join(root,'package.json'))).version;
const output=path.resolve(process.env.AXHUB_RELEASE_DIR||path.join(root,'.artifacts/release-desktop'));
fs.mkdirSync(output,{recursive:true});
const directory=fs.mkdtempSync(path.join(output,'live-')),home=path.join(directory,'home'),profile=path.join(directory,'profile');
for(const child of ['home','profile','temp','workspace','AppData/Roaming','AppData/Local'])fs.mkdirSync(path.join(directory,child),{recursive:true});
const proof={version,checks:{},wire:[],errors:[],payload:{}};
for(const name of ['app.asar','webview.asar','bin/codex.exe'])
  proof.payload[name]=createHash('sha256').update(fs.readFileSync(path.join(resources,name))).digest('hex');
const save=()=>fs.writeFileSync(path.join(output,'packaged-live-proof.json'),JSON.stringify(proof,null,2));
const key='fixture-desktop-acceptance-key';
let uiScenario=null,uiTargetId;
const server=http.createServer(async(req,res)=>{
  let raw='';for await(const chunk of req)raw+=chunk;
  if(req.url.endsWith('/audio/transcriptions')){
    const ok=req.headers.authorization===`Bearer ${key}`;
    const model=raw.match(/name="model"\r\n\r\n([^\r]+)/)?.[1];
    proof.wire.push({path:req.url,ok,body:{model}});
    res.writeHead(ok?200:401,{'Content-Type':'application/json'}).end(JSON.stringify({text:'AXHub dictation fixture'}));return;
  }
  let body;try{body=JSON.parse(raw)}catch{}
  if(req.method!=='POST'||!body){res.writeHead(404).end();return;}
  const ok=req.headers.authorization===`Bearer ${key}`||req.headers['x-api-key']===key;
  proof.wire.push({path:req.url,ok,body:Object.fromEntries(['model','reasoning','reasoning_effort','thinking','output_config','generationConfig','service_tier','speed','serviceTier']
    .filter(name=>body[name]!==undefined).map(name=>[name,body[name]]))});
  if(!ok){res.writeHead(401).end('{"error":{"message":"Missing fixture API key"}}');return;}
  const metadata=body.text?.format?.schema?.properties?.title||
    body.output_config?.format?.schema?.properties?.title||
    body.response_format?.json_schema?.schema?.properties?.title;
  const reviewing=Boolean(body.text?.format?.schema?.properties?.outcome);
  if(uiScenario&&!metadata&&!reviewing&&body.model==='axhub-fixture-openai'
    &&JSON.stringify(body.input).includes('AXHUB_SESSION_COMMAND_FIXTURE')){
    const flatten=tools=>tools.flatMap(t=>t.type==='namespace'?flatten(t.tools??[]).map(c=>({...c,namespace:t.name})):t);
    const tools=flatten([...(body.tools??[]),...(body.input??[]).filter(i=>i.type==='tool_search_output').flatMap(i=>i.tools??[])]);
    const outputs=(body.input??[]).filter(i=>i.type==='function_call_output');
    uiScenario.outputs=outputs;
    const name=['send_input','wait_agent','exec_command'][uiScenario.step];
    let item;
    if(name){
      const tool=tools.find(t=>t.name===name);
      if(!tool)item={type:'tool_search_call',id:`search_${name}`,call_id:`search_${name}`,
        execution:'client',arguments:{query:name,limit:8}};
      else{
        const args=name==='send_input'?{target:uiTargetId,message:'Packaged session wakeup',interrupt:false}
          :name==='wait_agent'?{targets:[uiTargetId],timeout_ms:10000}
          :{cmd:String.raw`$values = @('中文', 'single '' quote', '"double"'); $values | ForEach-Object { Write-Output $_ }; if (Test-Path -LiteralPath .) { Write-Output 'PACKAGED_COMMAND_OK' }`,
            login:false,tty:false,yield_time_ms:10000};
        item={type:'function_call',id:`ui_${name}`,call_id:`ui_${name}`,name,arguments:JSON.stringify(args),
          ...(tool.namespace?{namespace:tool.namespace}:{})};
        uiScenario.step++;
      }
    }else item={type:'message',id:'ui_done',role:'assistant',
      content:[{type:'output_text',text:'AXHub session and command verified'}]};
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    for(const value of [{type:'response.created',response:{id:'ui_response'}},
      {type:'response.output_item.done',item,output_index:0},
      {type:'response.completed',response:{id:'ui_response',status:'completed',usage:{input_tokens:8,output_tokens:4}}}])
      res.write(`data: ${JSON.stringify(value)}\n\n`);
    res.end();return;
  }
  if(body.model==='deepseek-v4.1-flash'&&!metadata){
    assert(req.url.endsWith('/chat/completions'),'DeepSeek acceptance must use Chat Completions');
    res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'});
    for(const frame of coalescingFrames('chat_completions')){
      res.write(encodeSse(frame));
      await delay(12);
    }
    res.end();return;
  }
  const text=reviewing?JSON.stringify({outcome:'allow',risk_level:'low',user_authorization:'high',
    rationale:'Explicit read-only packaged fixture'})
    :metadata?'{"title":"Fixture title","description":"Fixture description"}':'AXHub verified reply';
  if(req.url.endsWith('/responses/compact')){
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({id:'cmp_fixture',object:'response.compaction',
      output:[...body.input.filter(item=>item.type==='message'&&item.role==='user'),{type:'compaction',encrypted_content:`fixture-cipher-${proof.wire.length}`}]}));return;
  }
  res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'});
  if(req.url.endsWith('/messages')){
    for(const [event,data]of [
      ['message_start',{type:'message_start',message:{id:'msg_fixture',type:'message',role:'assistant',model:body.model,content:[],usage:{input_tokens:4,output_tokens:0}}}],
      ['content_block_start',{type:'content_block_start',index:0,content_block:{type:'text',text:''}}],
      ['content_block_delta',{type:'content_block_delta',index:0,delta:{type:'text_delta',text}}],
      ['content_block_stop',{type:'content_block_stop',index:0}],
      ['message_delta',{type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:4}}],
      ['message_stop',{type:'message_stop'}],
    ])res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }else if(req.url.endsWith('/chat/completions')){
    res.write(`data: ${JSON.stringify({id:'chat_fixture',choices:[{index:0,delta:{role:'assistant',content:text},finish_reason:'stop'}]})}\n\ndata: [DONE]\n\n`);
  }else if(req.url.includes(':streamGenerateContent')){
    res.write(`data: ${JSON.stringify({responseId:'gemini_fixture',candidates:[{content:{role:'model',parts:[{text}]},finishReason:'STOP'}],usageMetadata:{promptTokenCount:4,candidatesTokenCount:4}})}\n\n`);
  }else{
    const item={id:'msg_fixture',type:'message',role:'assistant',content:[{type:'output_text',text}]};
    for(const data of [
      {type:'response.created',response:{id:'resp_fixture'}},
      {type:'response.output_item.added',item:{...item,content:[]},output_index:0},
      {type:'response.output_text.delta',delta:text,item_id:item.id,output_index:0,content_index:0},
      {type:'response.output_item.done',item,output_index:0},
      {type:'response.completed',response:{id:'resp_fixture',status:'completed',usage:{input_tokens:4,output_tokens:4,total_tokens:8}}},
    ])res.write(`data: ${JSON.stringify(data)}\n\n`);
  }
  res.end();
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const store=new HubStore(home,{isEncryptionAvailable:()=>false});
store.data.proxy.enabled=false;
for(const [id,protocol,model,kernel]of [['openai','responses','axhub-fixture-openai','codex'],
  ['claude','anthropic_messages','claude-sonnet-5-5','claude'],
  ['deepseek','chat_completions','deepseek-v4.1-flash','codex']]){
  store.saveProvider({id,name:id,protocol,base_url:`http://127.0.0.1:${server.address().port}/v1`,api_key:key});
  store.saveModel({id:`${id}-fixture`,name:id==='openai'?'openai fixture · Zebra order':
    id==='claude'?'claude fixture · Middle order':'deepseek fixture · Stream continuity',
    provider_id:id,model,kernel});
}
const orderIds=Array.from({length:10},(_,index)=>`order-${String(index+1).padStart(2,'0')}`);
for(const id of orderIds)store.saveModel({
  id,name:`Order ${id.slice(-2)}`,provider_id:'openai',model:`fixture-${id}`,kernel:'codex',
});
store.data.default_model='openai-fixture';store.save();
store.reorderModels(['openai-fixture','order-07','order-01','claude-fixture',
  'order-10','order-02','order-09','order-03','order-08','order-04','order-06','order-05']);
fs.writeFileSync(path.join(home,'axhub.desktop-state.json'),JSON.stringify({
  'electron-saved-workspace-roots':[path.join(directory,'workspace')],'active-workspace-roots':[path.join(directory,'workspace')],
}));
const env={...process.env};
for(const name of Object.keys(env))if(/TOKEN|SECRET|PASSWORD|API_KEY|NODE_OPTIONS|ELECTRON_RUN_AS_NODE|AXHUB_CONTROL|^CODEX_THREAD/.test(name))delete env[name];
Object.assign(env,{HOME:directory,USERPROFILE:directory,AXHUB_HOME:home,CODEX_HOME:home,AXHUB_USER_DATA:profile,CODEX_ELECTRON_USER_DATA_PATH:profile,
  TEMP:path.join(directory,'temp'),TMP:path.join(directory,'temp'),APPDATA:path.join(directory,'AppData/Roaming'),LOCALAPPDATA:path.join(directory,'AppData/Local'),AXHUB_DISABLE_USAGE:'1'});
let browser,page,child,control,seed,stderr='';
try{
  if(!process.argv.includes('--stream-only')){
    const diagnostics=path.join(directory,'session-command-verification');
    const result=await verifySessionCommands(backend,diagnostics);
    fs.writeFileSync(path.join(diagnostics,'proof.json'),JSON.stringify(result,null,2));
    proof.checks.packagedSessionStates=result.sessions.length===3;
    proof.checks.packagedPowerShellApprovalModes=result.commands.length===5;
  }
  control=await startControl(store);
  seed=new Rpc(backend,{...env,AXHUB_MODE:'1',AXHUB_CONFIG:store.file,AXHUB_CONTROL_URL:control.url,AXHUB_CONTROL_TOKEN:control.token},
    path.join(directory,'workspace'),path.join(directory,'seed.stderr.log'));
  await seed.init();
  for(const name of ['Lobehub','Other fixture','Session wakeup fixture']){
    const {thread}=await seed.call('thread/start',{cwd:path.join(directory,'workspace'),model:'openai-fixture',ephemeral:false,sandbox:'danger-full-access',approvalPolicy:'never'});
    if(name==='Session wakeup fixture')uiTargetId=thread.id;
    await seed.call('thread/name/set',{threadId:thread.id,name});
    const {turn}=await seed.call('turn/start',{threadId:thread.id,input:[{type:'text',text:`${name} fixture`,textElements:[]}],effort:'medium'});
    await seed.wait('turn/completed',p=>p.turn.id===turn.id);
  }
  await seed.stop();seed=null;await control.close();control=null;
  child=spawn(executable,['--enable-logging=stderr','--lang=en-US','--remote-debugging-port=0',`--user-data-dir=${profile}`],
    {cwd:directory,env,windowsHide:true,stdio:['ignore','ignore','pipe']});
  child.stderr.on('data',bytes=>stderr=(stderr+bytes).slice(-128000));
  const deadline=Date.now()+30000;
  while(!/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[\w-]+)/.test(stderr)&&child.exitCode===null&&Date.now()<deadline)await delay(150);
  const endpoint=stderr.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[\w-]+)/)?.[1];
  assert(endpoint,'The packaged desktop must expose its isolated CDP endpoint');
  browser=await chromium.connectOverCDP(endpoint,{timeout:10000});
  const context=browser.contexts()[0];
  context.on('weberror',event=>proof.errors.push(event.error().message));
  const rendererDeadline=Date.now()+30000;
  while(!page&&Date.now()<rendererDeadline){page=context.pages().find(page=>page.url().startsWith('app://'));if(!page)await delay(100);}
  assert(page,'The native renderer must be created');
  page.setDefaultTimeout(20000);await page.bringToFront();
  page.on('dialog',dialog=>{(proof.dialogs??=[]).push(dialog.message());void dialog.dismiss();});
  page.on('pageerror',error=>proof.errors.push(error.message));
  page.on('console',message=>{
    if(message.type()==='error')proof.errors.push(message.text());
  });
  await page.locator('[contenteditable=true]').first().waitFor({timeout:60000});
  const skip=page.getByRole('button',{name:/without administrator access|没有管理员访问权限/});
  if(await skip.first().waitFor({timeout:8000}).then(()=>true,()=>false))await skip.first().click();
  const icon=`data:image/png;base64,${fs.readFileSync(path.join(root,'desktop/assets/axhub.png')).toString('base64')}`;
  if(!process.argv.includes('--stream-only'))
    await acceptReleaseDesktop({page,proof,home,save,output,version,icon});
  if(!process.argv.includes('--stream-only')){
    await page.locator('button[aria-haspopup]:visible').filter({hasText:/openai fixture|claude fixture|Order \d{2}/}).first().click();
    if(await page.locator('[data-model-picker-view]').getAttribute('data-model-picker-view')!=='advanced')
      await page.locator('[data-model-picker-view-toggle]:visible').first().click();
    await page.locator('[data-active=true] [role=menuitemradio]').filter({hasText:'openai fixture · Zebra order'}).click();
    await page.keyboard.press('Escape');
    uiScenario={step:0,outputs:[]};
    const editor=page.locator('[contenteditable=true]:visible').first();
    await editor.fill('AXHUB_SESSION_COMMAND_FIXTURE');await editor.press('Enter');
    await page.getByText('AXHub session and command verified',{exact:true}).waitFor({timeout:45000});
    const outputs=uiScenario.outputs;
    assert.equal(outputs.length,3,'Native UI must execute all three tool calls');
    assert(!JSON.stringify(outputs).includes('not found'));
    assert(!JSON.stringify(outputs).includes('not_found'));
    assert(outputs.find(i=>i.call_id==='ui_exec_command')?.output.includes('PACKAGED_COMMAND_OK'));
    proof.checks.nativeUiSessionMessaging=true;
    proof.checks.nativeUiPowerShell=true;
    uiScenario=null;
  }
  await page.locator('button[aria-haspopup]:visible').filter({hasText:/openai fixture|claude fixture|Order \d{2}/}).first().click();
  if(await page.locator('[data-model-picker-view]').getAttribute('data-model-picker-view')!=='advanced'){
    const toggle=page.locator('[data-model-picker-view-toggle]:visible').first();
    await toggle.focus();await page.keyboard.press('Enter');
  }
  await page.locator('[data-model-picker-view="advanced"]').waitFor();
  await page.locator('[data-active=true] [role=menuitemradio]').filter({hasText:'deepseek fixture · Stream continuity'}).click();
  await page.keyboard.press('Escape');
  const count=proof.wire.length;
  const editor=page.locator('[contenteditable=true]:visible').first();
  await editor.fill('Verify continuous DeepSeek streaming.');await editor.press('Enter');
  const streamDeadline=Date.now()+30000;
  while(proof.wire.length<=count&&Date.now()<streamDeadline)await delay(50);
  assert(proof.wire.length>count,'DeepSeek turn must reach the mock Chat endpoint');
  await page.getByText(streamText,{exact:true}).waitFor({timeout:30000});
  await page.getByRole('button',{name:/Send$|^发送$/}).waitFor({timeout:30000});
  const paragraphs=await page.locator('p').allTextContents();
  assert.equal(paragraphs.filter(text=>text===streamText).length,1,'Ten deltas must render inside exactly one paragraph');
  assert.deepEqual(paragraphs.filter(text=>streamChunks.includes(text.trim())),[],'No per-token paragraph fragments');
  assert(proof.wire.slice(count).some(wire=>wire.path.endsWith('/chat/completions')&&wire.body.model==='deepseek-v4.1-flash'));
  proof.streamContinuity={protocol:'chat_completions',model:'deepseek-v4.1-flash',chunks:10,paragraphs:1,fragments:0};
  proof.checks.deepseekStreamSingleParagraph=true;
  assert.deepEqual(proof.errors,[]);
  proof.ok=Object.values(proof.checks).every(Boolean);save();
  console.log(JSON.stringify({ok:proof.ok,checks:proof.checks,wireRequests:proof.wire.length,payload:proof.payload}));
}catch(error){
  proof.ok=false;
  proof.failure=error.stack;
  proof.lastBody=await page?.locator('body').innerText().catch(()=>null);
  await page?.screenshot({path:path.join(output,'packaged-live-failure.png')}).catch(()=>{});
  save();throw error;
}finally{
  await seed?.stop().catch(()=>{});await control?.close().catch(()=>{});
  if(browser){
    const session=await browser.newBrowserCDPSession().catch(()=>null);
    await Promise.race([session?.send('Browser.close').catch(()=>{}),delay(1200)]);
    await Promise.race([browser.close().catch(()=>{}),delay(1200)]);
  }
  if(child){
    for(let i=0;i<30&&child.exitCode===null;i++)await delay(100);
    if(child.exitCode===null)try{execFileSync('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore',timeout:5000})}catch{}
    // Windows helper descendants may retain stderr after the desktop exits.
    // Assertions and shutdown are complete; release our end of that pipe.
    child.stderr.destroy();
  }
  server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
  fs.writeFileSync(path.join(directory,'desktop.stderr.log'),stderr);
}
