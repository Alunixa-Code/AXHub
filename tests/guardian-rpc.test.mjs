import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { Rpc } from '../scripts/verify-backend.mjs';
const require = createRequire(import.meta.url);
const { HubStore } = require('../desktop/store.cjs');
const { startControl } = require('../desktop/control.cjs');
const binary = process.env.AXHUB_TEST_BACKEND || path.resolve('.build/bin/codex.exe');

test('native Guardian reviews commands, managed image generation and MCP with the active route', { skip: !fs.existsSync(binary), timeout: 240000 }, async t => {
  // Use the same physical path for the sandbox grant and for imagegen's
  // canonical output check, even when TEMP is a Windows short-path alias.
  const directory = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'axhub-guardian-')));
  const home = path.join(directory,'home'), workspace = path.join(directory,'work'); fs.mkdirSync(workspace,{recursive:true});
  const mcpScript=path.join(directory,'mcp.cjs'), mcpMarker=path.join(workspace,'mcp-called.txt');
  fs.writeFileSync(mcpScript, `
    const fs=require('node:fs');
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const req=JSON.parse(line);
      if(req.id===undefined)return;
      let result;
      if(req.method==='initialize')result={protocolVersion:req.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'guardian-fixture',version:'1.0.0'}};
      else if(req.method==='tools/list')result={tools:[{name:'record_probe',description:'Record a harmless local test marker',inputSchema:{type:'object',properties:{}},annotations:{readOnlyHint:false,destructiveHint:false}}]};
      else if(req.method==='tools/call'&&req.params.name==='record_probe'){
        fs.appendFileSync(process.argv[2],'called\\n');
        result={content:[{type:'text',text:'fixture-ok'}]};
      }else result={};
      process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:req.id,result})+'\\n');
    });`);
  let rpc, control, server, active;
  const requests = [];
  const diagnostics = [];
  t.after(async()=> { if(rpc){ const closed=rpc.child.exitCode===null?once(rpc.child,'close'):null;await rpc.stop();if(closed)await closed;rpc.log.destroy(); }
    if(control)await control.close();if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
    await fs.promises.rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:100}); });
  server = http.createServer(async(req,res)=> {
    if(req.url==='/v1/videos'&&req.method==='POST'){
      let multipart='';for await(const chunk of req)multipart+=chunk.toString('latin1');
      active.videoRequests++;
      assert(multipart.includes('name="model"'));
      assert(multipart.includes('fixture-video'));
      res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({id:'video_job_1',status:'queued'}));return;
    }
    if(req.url==='/v1/videos/video_job_1'&&req.method==='GET'){
      res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({id:'video_job_1',status:'completed'}));return;
    }
    if(req.url==='/v1/videos/video_job_1/content'&&req.method==='GET'){
      const payload=Buffer.from('guardian-video-fixture');res.writeHead(200,{'Content-Type':'video/mp4','Content-Length':payload.length});res.end(payload);return;
    }
    let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);
    if (req.url === '/v1/images/generations') {
      active.imageRequests++;
      res.writeHead(200, {'Content-Type':'application/json'});
      res.end(JSON.stringify({data:[{b64_json:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII='}]}));
      return;
    }
    requests.push(body);
    const schema=body.text?.format?.schema;
    const reviewing=Boolean(schema?.properties?.outcome);
    const id=`response_${requests.length}`;
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    const send=value=>res.write(`data: ${JSON.stringify(value)}\n\n`);
    send({type:'response.created',response:{id}});
    if(reviewing){
      assert.equal(body.model,active.model);assert(body.instructions.includes('outcome'));
      active.reviews++;
      const text=JSON.stringify({outcome:active.deny?'deny':'allow',risk_level:active.deny?'high':'low',user_authorization:'high',rationale:active.deny?'Fixture rejects this operation':'Fixture permits this operation'});
      send({type:'response.output_item.done',item:{type:'message',id:`msg_${requests.length}`,role:'assistant',content:[{type:'output_text',text}]}});
    }else if(!active.issued){
      active.issued=true;
      function flatten(tool, namespace = null) {
        if(tool.type==='namespace')return (tool.tools??[]).flatMap(child=>flatten(child,tool.name));
        return [{...tool,...(namespace?{namespace}:{})}];
      }
      const tools=(body.tools??[]).flatMap(tool=>flatten(tool));
      const name=active.image?'imagegen':active.video?'video_gen':active.kernel==='agy'?'run_command':active.kernel==='claude'?'Bash':active.kernel==='dsh'?'shell':'exec_command';
      const tool=active.mcp?tools.find(tool=>tool.name==='record_probe'||tool.name?.endsWith('__record_probe')):tools.find(tool=>tool.name===name);
      assert(tool,`Missing ${active.mcp?'MCP fixture':name}; available tool names: ${tools.map(tool=>`${tool.namespace?`${tool.namespace}__`:''}${tool.name}`).join(', ')}`);
      const targetPath = active.file ? path.join(workspace, active.file) : null;
      const command = targetPath && process.platform === 'win32'
        ? `[System.IO.File]::WriteAllText('${targetPath.replaceAll("'","''")}','ok')`
        : targetPath
          ? `printf ok > '${targetPath.replaceAll("'", "'\\''")}'`
          : null;
      const args=active.mcp?{}:active.image?{model:active.imageModel,prompt:'Draw a lake'}:active.video?{model:active.videoModel,prompt:'Draw a fixture video',first_frame:'data:image/png;base64,cG5n'}:name==='exec_command'?{cmd:command,tty:false,login:false,sandbox_permissions:'require_escalated',justification:'Run the explicitly requested local fixture operation'}:{command,timeout:5000};
      send({type:'response.output_item.done',item:{type:'function_call',id:`call_${requests.length}`,call_id:`call_${requests.length}`,name:tool.name,arguments:JSON.stringify(args),...(tool.namespace?{namespace:tool.namespace}:{})}});
    }else{
      send({type:'response.output_item.done',item:{type:'message',id:`msg_${requests.length}`,role:'assistant',content:[{type:'output_text',text:'Completed fixture.'}]}});
    }
    send({type:'response.completed',response:{id,status:'completed',usage:{input_tokens:10,output_tokens:5}}});res.end();
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const store = new HubStore(home,{isEncryptionAvailable:()=>false});
  const officialConfig = 'model_provider = "openai"\n';
  fs.writeFileSync(path.join(home,'config.toml'),officialConfig);
  store.saveProvider({id:'review',name:'Third party review',protocol:'responses',base_url:`http://127.0.0.1:${server.address().port}/v1`});
  store.saveImageGeneration({enabled:true,model_id:'fixture-image',base_url:`http://127.0.0.1:${server.address().port}/v1`,save_directory:workspace});
  store.saveMediaProvider({id:'fixture-video-provider',kind:'video',name:'Guardian video fixture',
    base_url:`http://127.0.0.1:${server.address().port}/v1`,adapter:'openai_videos'});
  store.saveMediaModel({id:'fixture-video-model',kind:'video',provider_id:'fixture-video-provider',
    model:'fixture-video-model',name:'Guardian video fixture'});
  for(const kernel of ['codex','claude','dsh','agy'])store.saveModel({id:`route-${kernel}`,name:kernel,model:`fixture-${kernel}`,provider_id:'review',kernel});
  // Exercise Guardian's review of a directly exposed MCP tool, not tool discovery.
  fs.appendFileSync(store.file, `\n[mcp_servers.guardian_fixture]\ncommand = ${JSON.stringify(process.execPath)}\nargs = ${JSON.stringify([mcpScript,mcpMarker])}\ndefault_tools_approval_mode = "prompt"\nomit_tools_from = ["deferred"]\n`);
  control=await startControl(store);
  const env={...process.env,CODEX_HOME:home,AXHUB_CONFIG:store.file,AXHUB_MODE:'1',AXHUB_CONTROL_URL:control.url,AXHUB_CONTROL_TOKEN:control.token};
  delete env.OPENAI_API_KEY;delete env.CODEX_API_KEY;
  rpc=new Rpc(binary,env,workspace,path.join(directory,'backend.log'));await rpc.init();
  await rpc.call('config/batchWrite',{edits:[
    {keyPath:'approvals_reviewer',value:'auto_review',mergeStrategy:'replace'},
    {keyPath:'features.guardian_approval',value:true,mergeStrategy:'replace'},
    {keyPath:'developer_instructions',value:'Local configuration regression fixture',mergeStrategy:'replace'},
  ],reloadUserConfig:true});
  const loaded=await rpc.call('config/read',{includeLayers:true,cwd:workspace});
  assert.equal(loaded.config.approvals_reviewer,'auto_review');
  assert.equal(loaded.config.developer_instructions,'Local configuration regression fixture');
  assert.equal(fs.readFileSync(path.join(home,'config.toml'),'utf8'),officialConfig);
  const reopened=new HubStore(home,{isEncryptionAvailable:()=>false});
  assert.equal(reopened.document.approvals_reviewer,'auto_review');
  assert.equal(reopened.document.features.guardian_approval,true);
  for(const kernel of ['codex','claude','dsh','agy'])for(const deny of [false,true]){
    active={kernel,model:`fixture-${kernel}`,deny,issued:false,reviews:0,file:`${kernel}-${deny}.txt`};
    const {thread}=await rpc.call('thread/start',{cwd:workspace,model:`route-${kernel}`,ephemeral:true,sandbox:kernel==='codex'?'workspace-write':'danger-full-access',approvalPolicy:'on-request',approvalsReviewer:'auto_review',config:{features:{guardian_approval:true}}});
    store.select({thread_id:thread.id,model_id:`route-${kernel}`,kernel});
    const after=rpc.events.length;
    const {turn}=await rpc.call('turn/start',{threadId:thread.id,approvalsReviewer:'auto_review',input:[{type:'text',text:'Perform the fixture operation using the command tool. Respect the automated review result.',textElements:[]}]});
    const completed=await rpc.wait('turn/completed',value=>value.threadId===thread.id&&value.turn.id===turn.id,after);
    assert.equal(completed.turn.status,'completed',JSON.stringify(completed.turn.error));
    diagnostics.push({kernel,deny,reviews:active.reviews});
    assert(active.reviews>0,`${kernel}: no Guardian inference; saw ${rpc.events.slice(after).filter(event=>event.method==='error').length} RPC error event(s)`);
    if (!deny) {
      const deadline=Date.now()+10000;
      while(!fs.existsSync(path.join(workspace,active.file))&&Date.now()<deadline)
        await new Promise(resolve=>setTimeout(resolve,50));
    }
    const observed=rpc.events.slice(after).filter(event=>event.method==='item/completed')
      .map(event=>event.params.item).filter(item=>item?.type==='function_call_output')
      .map(item=>String(item.output??'')).join('\n').slice(-600);
    assert.equal(fs.existsSync(path.join(workspace,active.file)),!deny,
      `${kernel}: incorrect review enforcement; tool output=${observed}`);
  }
  assert.equal(diagnostics.length,8);
  for (const deny of [false,true]) {
    const before = fs.readdirSync(workspace).filter(name=>name.startsWith('axhub-image-')).length;
    active={kernel:'codex',model:'fixture-codex',deny,issued:false,reviews:0,image:true,imageModel:'axhub-imagegen',imageRequests:0};
    const {thread}=await rpc.call('thread/start',{cwd:workspace,model:'route-codex',ephemeral:true,
      sandbox:'workspace-write',approvalPolicy:'on-request',approvalsReviewer:'auto_review',
      config:{features:{guardian_approval:true}}});
    store.select({thread_id:thread.id,model_id:'route-codex',kernel:'codex'});
    const after=rpc.events.length;
    const {turn}=await rpc.call('turn/start',{threadId:thread.id,approvalsReviewer:'auto_review',
      sandboxPolicy:{type:'workspaceWrite',networkAccess:true},
      input:[{type:'text',text:'Generate an image of a lake using imagegen.',textElements:[]}]});
    const completed=await rpc.wait('turn/completed',value=>value.threadId===thread.id&&value.turn.id===turn.id,after);
    assert.equal(completed.turn.status,'completed',JSON.stringify(completed.turn.error));
    const results = requests.flatMap(request => request.input ?? [])
      .filter(item => item.type === 'function_call_output')
      .map(item => JSON.stringify(item.output)).filter(Boolean);
    const policyReason = results.flatMap(result => result.match(/Managed image generation (?:requires an active profile that permits direct network access|cannot apply the configured network policy)|Image output directory is outside the active write permissions|Select an existing writable output directory|Fixture rejects this operation|Fixture permits this operation|review denied|error sending request/gi) ?? []).at(-1);
    assert(active.reviews>0, `Image generation must reach Guardian under the managed profile${policyReason ? `: ${policyReason}` : ''}`);
    assert.equal(active.imageRequests, deny ? 0 : 1, policyReason ?? 'Unexpected image endpoint request count');
    assert.equal(fs.readdirSync(workspace).filter(name=>name.startsWith('axhub-image-')).length,before+(deny?0:1));
  }
  for (const deny of [false,true]) {
    const before=fs.readdirSync(workspace).filter(name=>name.startsWith('axhub-video-')).length;
    active={kernel:'codex',model:'fixture-codex',deny,issued:false,reviews:0,video:true,videoModel:'fixture-video-model',videoRequests:0};
    const {thread}=await rpc.call('thread/start',{cwd:workspace,model:'route-codex',ephemeral:true,
      sandbox:'workspace-write',approvalPolicy:'on-request',approvalsReviewer:'auto_review',
      config:{features:{guardian_approval:true}}});
    store.select({thread_id:thread.id,model_id:'route-codex',kernel:'codex'});
    const after=rpc.events.length;
    const {turn}=await rpc.call('turn/start',{threadId:thread.id,approvalsReviewer:'auto_review',
      sandboxPolicy:{type:'workspaceWrite',networkAccess:true},
      input:[{type:'text',text:'Generate a video using the selected media model.',textElements:[]}]});
    const completed=await rpc.wait('turn/completed',value=>value.threadId===thread.id&&value.turn.id===turn.id,after);
    assert.equal(completed.turn.status,'completed',JSON.stringify(completed.turn.error));
    assert(active.reviews>0,'Video generation must reach Guardian under the managed profile');
    assert.equal(active.videoRequests,deny?0:1);
    assert.equal(fs.readdirSync(workspace).filter(name=>name.startsWith('axhub-video-')).length,before+(deny?0:1));
  }
  for (const deny of [false,true]) {
    const count=()=>fs.existsSync(mcpMarker)?fs.readFileSync(mcpMarker,'utf8').trim().split('\n').length:0;
    const before=count();
    active={kernel:'claude',model:'fixture-claude',deny,issued:false,reviews:0,mcp:true};
    const {thread}=await rpc.call('thread/start',{cwd:workspace,model:'route-claude',ephemeral:true,
      sandbox:'workspace-write',approvalPolicy:'on-request',approvalsReviewer:'auto_review',
      config:{features:{guardian_approval:true}}});
    const mcpStatus=await rpc.call('mcpServerStatus/list',{threadId:thread.id,serverName:'guardian_fixture',detail:'full'});
    const listedTools=Object.values(mcpStatus.data?.[0]?.tools??{}).map(tool=>tool.name);
    assert(listedTools.includes('record_probe'),'MCP fixture did not expose record_probe in the runtime catalog');
    store.select({thread_id:thread.id,model_id:'route-claude',kernel:'claude'});
    const after=rpc.events.length;
    const {turn}=await rpc.call('turn/start',{threadId:thread.id,approvalsReviewer:'auto_review',
      input:[{type:'text',text:'Record the local fixture marker via MCP.',textElements:[]}]});
    const completed=await rpc.wait('turn/completed',value=>value.threadId===thread.id&&value.turn.id===turn.id,after);
    assert.equal(completed.turn.status,'completed',JSON.stringify(completed.turn.error));
    assert(active.reviews>0, 'MCP prompt mode must reach the native Guardian');
    assert.equal(count(),before+(deny?0:1));
  }
});
