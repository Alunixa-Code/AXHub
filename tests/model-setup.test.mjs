import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import vm from 'node:vm';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import * as asar from '@electron/asar';
import {patchNativeDraftBindings} from '../scripts/lib/desktop-integration-patches.mjs';
import {dictionaries} from '../desktop/renderer/i18n.js';

const require=createRequire(import.meta.url),root=path.resolve(import.meta.dirname,'..');
const archive=process.env.AXHUB_TEST_ASAR||path.join(root,'.build/upstream/runtime/resources/app.asar');
const available=fs.existsSync(archive);
const entries=available?asar.listPackage(archive).map(name=>name.replaceAll('\\','/').replace(/^\//,'')):[];
const read=name=>asar.extractFile(archive,name.split('/').join(path.sep));
let requestMethod='';
if(available){
  const name=entries.find(name=>/^webview\/assets\/app-shared-.*\.js$/.test(name));
  const source=patchNativeDraftBindings(read(name).toString());
  assert.equal(patchNativeDraftBindings(source),source,'Draft patch must remain idempotent');
  const start=source.indexOf('async sendRequest(e,t,n){if(this.dispatchMessage');
  assert(start>=0);
  requestMethod=source.slice(start,source.indexOf('return r}',start)+'return r}'.length);
}
test('native local turn requests require a real model before claiming drafts or sending RPCs',{skip:!available},async()=>{
  let sent=0,claims=0,checks=0,ready=false;
  const context=vm.createContext({
    axhubBridge:{invoke:async()=>{claims++;}},
    __axhubEnsureModel:async()=>{checks++;return ready;},
    __axhubSetupMessage:()=>dictionaries.en.setupRequiredMessage,
    __axhubSetupLabel:()=>dictionaries.en.setupPlaceholder,
  });
  const client=vm.runInContext(`({${requestMethod}})`,context);
  Object.assign(client,{hostId:'local',dispatchMessage:{},enqueueRequest:async method=>{
    sent++;return method==='model/list'?{data:[{id:'axhub-setup',displayName:'old'}]}:{ok:true};
  }});
  await assert.rejects(client.sendRequest('turn/start',{threadId:'fixture'}),/Settings → AXHub/);
  assert.equal(sent,0);assert.equal(claims,0);
  ready=true;
  assert.equal((await client.sendRequest('turn/start',{threadId:'fixture'})).ok,true);
  assert.equal(sent,1);assert.equal(claims,1);
  ready=false;client.hostId='remote';
  await client.sendRequest('turn/start',{threadId:'remote'});
  assert.equal(checks,2,'Remote requests must never use the local configuration gate');
  client.hostId='local';
  assert.equal((await client.sendRequest('model/list',{})).data[0].displayName,dictionaries.en.setupPlaceholder);
});

test('zero-model send retains the draft and offers native localized settings navigation',{skip:!available,timeout:60000},async t=>{
  const styles=entries.filter(name=>/^webview\/assets\/(?:app-shared-|app-initial-).*\.css$/.test(name));
  const html=`<!doctype html><html lang="en"><head><meta charset="utf-8">${styles.map(name=>`<link rel="stylesheet" href="${name.replace('webview','')}">`).join('')}</head>
<body><div id="root"><form data-codex-composer-root><div contenteditable="true" role="textbox">Keep my draft</div><button type="submit">Send</button></form></div>
<script type="module">
import {mountModelSetup} from '/assets/model-setup.js';
const callbacks=new Set();window.fixtureState={models:[]};
window.axhubBridge={invoke:async()=>window.fixtureState,subscribe:cb=>{callbacks.add(cb);return()=>callbacks.delete(cb)}};
window.setModels=models=>{window.fixtureState={models};for(const cb of callbacks)cb();};
window.sent=0;document.querySelector('form').addEventListener('submit',event=>{event.preventDefault();window.sent++;});
window.disposeSetup=mountModelSetup();
</script></body></html>`;
  const server=http.createServer((request,response)=>{
    const url=new URL(request.url,'http://127.0.0.1').pathname;
    if(url==='/'){response.setHeader('content-type','text/html');response.end(html);return;}
    const file=path.basename(url);
    if(url.startsWith('/assets/')&&fs.existsSync(path.join(root,'desktop/renderer',file))){
      response.setHeader('content-type','application/javascript');
      let content=fs.readFileSync(path.join(root,'desktop/renderer',file),'utf8');
      if(file==='axhub-native-ui.js')content=content.replace("hostMessages.dispatchHostMessage({ type: 'navigate-to-route', path: '/settings/axhub' });","window.setupDestination='/settings/axhub';");
      response.end(content);return;
    }
    const name=`webview${url}`;
    if(!entries.includes(name)){response.writeHead(404).end();return;}
    response.setHeader('content-type',url.endsWith('.css')?'text/css':'application/javascript');response.end(read(name));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const {chromium}=require('playwright');
  const executablePath=[chromium.executablePath(),'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(file=>fs.existsSync(file));
  let browser;
  t.after(async()=>{await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  browser=await chromium.launch({headless:true,executablePath});
  const page=await browser.newPage({reducedMotion:'reduce'});
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(()=>typeof window.__axhubEnsureModel==='function');
  for(const locale of Object.keys(dictionaries)){
    await page.evaluate(locale=>{document.documentElement.lang=locale;},locale);
    const tr=dictionaries[locale];
    assert.equal(await page.evaluate(()=>window.__axhubEnsureModel()),false);
    const dialog=page.getByRole('dialog');
    await dialog.getByText(tr.setupRequiredMessage,{exact:true}).waitFor();
    const navigation=dialog.getByRole('button',{name:tr.setupOpenSettings,exact:true});
    await navigation.click();await dialog.waitFor({state:'detached'});
    assert.equal(await page.evaluate(()=>window.setupDestination),'/settings/axhub');
  }
  await page.getByRole('button',{name:'Send',exact:true}).click();
  await page.getByRole('dialog').waitFor();
  assert.equal(await page.evaluate(()=>window.sent),0);
  assert.equal(await page.locator('[contenteditable]').textContent(),'Keep my draft');
  await page.evaluate(()=>window.setModels([{id:'first'}]));
  await page.getByRole('dialog').waitFor({state:'detached'});
  await page.getByRole('button',{name:'Send',exact:true}).click();
  assert.equal(await page.evaluate(()=>window.sent),1);
  assert.equal(await page.evaluate(()=>window.__axhubEnsureModel()),true);
  await page.evaluate(()=>{
    window.fixtureState={models:[],selectable_models:[{id:'axhub-imagegen',image_generation:true}]};
  });
  assert.equal(await page.evaluate(()=>window.__axhubEnsureModel()),true);
  await page.getByRole('button',{name:'Send',exact:true}).click();
  assert.equal(await page.evaluate(()=>window.sent),2);
  await page.evaluate(()=>window.setModels([]));
  await page.waitForFunction(()=>window.__axhubSetupLabel()!=null);
  await page.getByRole('textbox').press('Enter');
  await page.getByRole('dialog').waitFor();
  assert.equal(await page.evaluate(()=>window.sent),2);
  await page.getByRole('dialog').getByRole('button',{name:dictionaries.de.cancel,exact:true}).click();
  await page.getByRole('dialog').waitFor({state:'detached'});
  await page.evaluate(()=>history.replaceState(null,'','/#/remote/fixture'));
  await page.getByRole('button',{name:'Send',exact:true}).click();
  assert.equal(await page.evaluate(()=>window.sent),3);
  await page.evaluate(()=>window.disposeSetup());
  assert.equal(await page.evaluate(()=>typeof window.__axhubEnsureModel),'undefined');
  assert.deepEqual(errors,[]);
});
