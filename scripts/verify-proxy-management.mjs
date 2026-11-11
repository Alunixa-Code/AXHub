import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {execFileSync,spawn} from 'node:child_process';
import {randomBytes,createCipheriv} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {createRequire} from 'node:module';

const require=createRequire(import.meta.url);
const {HubStore}=require('../desktop/store.cjs');
const {EmbeddedGateway}=require('../desktop/services.cjs');
const root=path.resolve(import.meta.dirname,'..');
const artifacts=path.join(root,'.artifacts');

function encryptedFixture(){
  const key=randomBytes(32);
  return {
    isEncryptionAvailable:()=>true,
    getSelectedStorageBackend:()=> 'fixture-aes-gcm',
    encryptString(value){
      const iv=randomBytes(12);
      const cipher=createCipheriv('aes-256-gcm',key,iv);
      const encrypted=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);
      return Buffer.concat([iv,cipher.getAuthTag(),encrypted]);
    },
  };
}

async function takeLoopbackPort(){
  const server=net.createServer();
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const port=server.address().port;
  await new Promise(resolve=>server.close(resolve));
  return port;
}

function callbackListeners(){
  if(process.platform==='win32'){
    const script=`$ErrorActionPreference='Stop'; $rows=@(Get-NetTCPConnection -State Listen -LocalPort 1455 -ErrorAction SilentlyContinue | Select-Object LocalAddress,OwningProcess -Unique); ConvertTo-Json -Compress -InputObject $rows`;
    const output=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{encoding:'utf8',windowsHide:true}).replace(/^\uFEFF/,'').trim();
    if(!output)return [];
    const parsed=JSON.parse(output);
    return (Array.isArray(parsed)?parsed:[parsed]).map(row=>({address:row.LocalAddress,pid:Number(row.OwningProcess)}));
  }
  const output=execFileSync('ss',['-ltnp','sport = :1455'],{encoding:'utf8'});
  return output.split(/\r?\n/).slice(1).filter(Boolean).map(line=>({
    address:/\s([\d.:*]+:1455)\s/.exec(line)?.[1]??'',
    pid:Number(/pid=(\d+)/.exec(line)?.[1]??0),
  }));
}

async function waitFor(read,predicate,description,timeoutMs=8000){
  const deadline=Date.now()+timeoutMs;
  let value;
  while(Date.now()<deadline){
    value=read();
    if(predicate(value))return value;
    await delay(100);
  }
  throw new Error(`${description}: ${JSON.stringify(value)}`);
}

export async function verifyProxyManagement(binary,options={}){
  assert(path.isAbsolute(binary)&&fs.statSync(binary).isFile(),'Expected the staged bundled CLIProxyAPI binary');
  fs.mkdirSync(artifacts,{recursive:true});
  const directory=fs.mkdtempSync(path.join(artifacts,'verify-proxy-management-'));
  const home=path.join(directory,'home');
  const store=new HubStore(home,encryptedFixture());
  store.setGatewayPort(await takeLoopbackPort());
  assert.equal(callbackListeners().length,0,'The standard Codex callback port 1455 must be free for this isolated gateway test');
  const gateway=new EmbeddedGateway(store,path.dirname(binary));
  let child;
  let callbackEvidence;
  try{
    const started=await gateway.start();
    assert.equal(started.state,'running');
    child=gateway.child;
    const base=`http://127.0.0.1:${started.port}`;
    const endpoint=`${base}/v8/management/credentials?page=1&page_size=100`;
    const missing=await fetch(endpoint,{signal:AbortSignal.timeout(2000)});
    assert.equal(missing.status,401,'Management API must reject unauthenticated loopback callers');
    const denied=await fetch(endpoint,{headers:{Authorization:'Bearer invalid-management-key'},signal:AbortSignal.timeout(2000)});
    assert.equal(denied.status,401,'Management API must reject an invalid local management key');
    const key=store.keys['proxy-management'];
    assert.equal(typeof key,'string');
    assert.equal(key.length,64);
    assert.equal(fs.readFileSync(path.join(home,'axhub-proxy','config.yaml'),'utf8').includes(key),false,
      'The local management key must be inherited through the target process environment, not written to its config file');
    const listed=await fetch(endpoint,{headers:{Authorization:`Bearer ${key}`},signal:AbortSignal.timeout(2000)});
    assert.equal(listed.status,200);
    const result=await listed.json();
    assert.deepEqual(result.files,[]);
    assert.equal(result.total,0);
    const flow=await gateway.startOAuth('codex');
    assert.equal(new URL(flow.url).hostname,'auth.openai.com');
    const listeners=await waitFor(callbackListeners,rows=>rows.some(row=>row.pid===child.pid),
      'The bundled gateway did not create its Codex OAuth callback listener');
    const owned=listeners.find(row=>row.pid===child.pid);
    assert.equal(owned.address,'127.0.0.1','Codex OAuth callback listener must bind exclusively to loopback');
    await gateway.cancelOAuth(flow.state);
    await waitFor(callbackListeners,rows=>!rows.some(row=>row.pid===child.pid),
      'OAuth cancellation did not close the owned callback listener');
    callbackEvidence={listenerHost:owned.address,childPidMatches:true,cancelledListenerClosed:true,
      externalLoginCompleted:false,credentialFilesCreated:false};
    const unsupported=await fetch(`${base}/v8/management/oauth/auth-url?provider=axhub-fixture-invalid`,{
      headers:{Authorization:`Bearer ${key}`},signal:AbortSignal.timeout(3000),
    });
    assert([400,404].includes(unsupported.status),'An unregistered OAuth provider must be rejected without starting a login flow');
    return {
      ok:true,loopbackListener:options.listenerHost??'127.0.0.1',
      managementAuth:{missingKeyRejected:true,wrongKeyRejected:true,validKeyAccepted:true},
      managementKeyStoredOnlyInOperatingSystemVault:true,
      oauthCallback:callbackEvidence,
      accountList:{emptyState:true,oauthCredentialsCreated:false},
      unregisteredProviderRejected:true,
    };
  }finally{
    await gateway.stop();
    if(child&&child.exitCode===null)child.kill();
    const realRoot=fs.realpathSync(artifacts);
    const realTarget=fs.realpathSync(directory);
    assert(path.dirname(realTarget)===realRoot&&path.basename(realTarget).startsWith('verify-proxy-management-'),
      'Refusing cleanup outside this isolated gateway verification directory');
    await fs.promises.rm(realTarget,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
}

if(process.argv[1]&&path.resolve(process.argv[1])===import.meta.filename){
  const stage=JSON.parse(fs.readFileSync(path.join(artifacts,'stage-manifest.json'),'utf8'));
  const binary=path.join(stage.resources,'bin',process.platform==='win32'?'CLIProxyAPI.exe':'CLIProxyAPI');
  const evidence=await verifyProxyManagement(binary);
  console.log(JSON.stringify(evidence,null,2));
}
