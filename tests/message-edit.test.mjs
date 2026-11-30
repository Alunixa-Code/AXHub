import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import vm from 'node:vm';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { parseExpressionAt } from 'acorn';
import { patchNativeEdit, patchEffortPicker, patchSettingsRegistry } from '../scripts/lib/desktop-integration-patches.mjs';
import { Rpc } from '../scripts/verify-backend.mjs';

const require = createRequire(import.meta.url);
const asar = require('@electron/asar');
const { HubStore } = require('../desktop/store.cjs');
const root = path.resolve(import.meta.dirname, '..');
const archive = process.env.AXHUB_TEST_ASAR || path.join(root, '.build/upstream/runtime/resources/app.asar');
const binary = process.env.AXHUB_TEST_BACKEND || path.join(root, '.build/bin/codex.exe');
const available = fs.existsSync(archive);
const entries = available ? asar.listPackage(archive).map(name => name.replaceAll('\\', '/').replace(/^\//, '')) : [];
const read = name => asar.extractFile(archive, name.split('/').join(path.sep)).toString();
const asset = prefix => {
  const names = entries.filter(name => name.startsWith(`webview/assets/${prefix}`) && name.endsWith('.js'));
  assert.equal(names.length, 1, prefix);
  return { name: names[0], source: read(names[0]) };
};
function expression(source, start) {
  assert(start >= 0);
  const node = parseExpressionAt(source, start, { ecmaVersion: 'latest', sourceType: 'module' });
  return source.slice(node.start, node.end);
}
function functionSource(source, name) {
  let start = source.indexOf(`function ${name}(`);
  assert(start >= 0, name);
  if (source.slice(start - 6, start) === 'async ') start -= 6;
  return expression(source, start);
}
const primary = available ? patchEffortPicker(asset('app-primary-').source) : '';
const shared = available ? patchNativeEdit(asset('app-shared-').source) : '';

test('native model labels show the selected name, model ID or slug and update after catalogue loading', { skip: !available }, () => {
  const jsx = (type, props) => ({ type, props });
  let cache = Array(14).fill(Symbol.for('react.memo_cache_sentinel'));
  const context = vm.createContext({
    axhubBridge: {}, a3e: { c: () => cache }, nU: { jsx, jsxs: jsx },
    $: () => false, ed: {}, Dv: value => value, r3e: 'icon', q: 'translation',
    ld: (...values) => values.filter(Boolean).join(' '),
  });
  const label = vm.runInContext(`(${functionSource(primary, 'tU')})`, context);
  const text = node => typeof node === 'string' ? node : Array.isArray(node)
    ? node.map(text).join(' ') : node?.type === 'translation'
      ? node.props.defaultMessage : text(node?.props?.children ?? '');
  assert(text(label({ model: 'deepseek-v4.1-flash' })).includes('deepseek-v4.1-flash'));
  assert(text(label({ model: 'deepseek-v4.1-flash', displayName: '  ' })).includes('deepseek-v4.1-flash'));
  assert(text(label({ slug: 'claude-sonnet-4-6' })).includes('claude-sonnet-4-6'));
  assert(text(label({ model: 'opaque-id', displayName: 'DeepSeek Flash' })).includes('DeepSeek Flash'));
  assert(!text(label({ model: 'deepseek-v4.1-flash' })).includes('Custom'));

  const start = primary.indexOf('axhubModelName=') + 'axhubModelName='.length;
  assert(start > 'axhubModelName='.length);
  const nameContext = vm.createContext({
    axhubBridge: {}, xt: { displayName: 'Actual selected model' },
    ke: { displayName: 'Unrelated default model' },
  });
  const nameExpression = primary.slice(start, primary.indexOf(',St=', start));
  assert.equal(vm.runInContext(nameExpression, nameContext), 'Actual selected model');
  assert(primary.includes('t[163]!==axhubModelName'));
  assert(primary.includes('t[163]=axhubModelName'));
  const initial = patchSettingsRegistry(asset('app-initial-').source);
  const selectorContext = vm.createContext({ axhubBridge: {}, xsi: value => value, kee: () => true });
  for (const name of ['Esi', 'Asi', 'Csi']) vm.runInContext(functionSource(initial, name), selectorContext);
  const selections = selectorContext.Csi([{
    model: 'deepseek-v4.1-flash',
    supportedReasoningEfforts: [{ reasoningEffort: 'minimal' }],
  }]);
  assert.equal(selections[0].modelLabel, 'deepseek-v4.1-flash');
  assert.equal(patchEffortPicker(primary), primary);
});

function createNativeFlow(rpc, conversation, model, toasts) {
  const thread = read('webview/assets/local-conversation-thread-e78df16ef2b1.js');
  const initial = asset('app-initial-').source;
  const manager = {
    hostId: 'local', history: { turnMergePolicy: undefined },
    getConversation: () => conversation,
    getStreamRole: () => ({ role: 'owner' }),
    sendThreadFollowerRequest: async () => false,
    waitForPendingThreadSettingsUpdate: async () => {},
    requestClient: { getAppServerVersion: () => '0.143.0' },
    sendRequest: (method, params) => rpc.call(method, params),
    updateConversationState: (_id, update) => update(conversation),
    acceptConversationHistory: () => {},
    async executeTurnStart(threadId, { request }) {
      const result = await rpc.call('turn/start', { ...request, threadId, model });
      const done = await rpc.wait('turn/completed', params => params.threadId === threadId && params.turn?.id === result.turn.id);
      assert.equal(done.turn.status, 'completed', JSON.stringify(done.turn.error));
      conversation.turns.push({
        turnId: result.turn.id, status: 'completed',
        params: { input: request.input, attachments: [], commentAttachments: [] },
      });
      return result;
    },
  };
  const context = vm.createContext({
    axhubBridge: {}, CM: () => true, _z: 'Fixture owner mismatch',
    Ioe: () => null, Hoe: /$^/g, fp: () => manager,
    E: { get: key => key === 'toast' ? { danger: message => toasts.push(message) } : key === 'manager' ? manager : false },
    gt: 'local', t: conversation.id, Dt: 'default', Ot: false, ao: 'toast',
    sg: 'manager', PU: 'busy', xce: () => null, tf: class extends Error {},
    uu: async () => null, Et: { formatMessage: descriptor => descriptor.defaultMessage },
  });
  for (const name of ['Ez', 'Tz', 'wz', 'Foe', 'm9t']) vm.runInContext(functionSource(shared, name), context);
  for (const name of ['eCi', 'tCi', 'aCi']) vm.runInContext(functionSource(initial, name), context);
  vm.runInContext(functionSource(shared, 'xin'), context);
  const method = 'editLastUserTurn(e,t){return xin';
  const start = shared.indexOf(method);
  const end = shared.indexOf('startTurn(e,t,n,r){', start);
  assert(start >= 0 && end > start);
  manager.editLastUserTurn = vm.runInContext(`({${shared.slice(start, end)}}).editLastUserTurn`, context).bind(manager);
  const revertStart = shared.indexOf('applyRevertResponseToConversation(e){');
  const revertEnd = shared.indexOf('async setThreadGoal(', revertStart);
  manager.applyRevertResponseToConversation = vm.runInContext(`({${shared.slice(revertStart, revertEnd)}}).applyRevertResponseToConversation`, context).bind(manager);
  context.Pd = context.aCi;
  const callbackStart = thread.indexOf('Qt=Y(async(e,n,r)=>');
  assert(callbackStart >= 0);
  return vm.runInContext(`(${expression(thread, callbackStart + 'Qt=Y('.length)})`, context);
}

function browserMessageModule(source) {
  const editor = functionSource(source, 'bt');
  const message = functionSource(source, 'Ft');
  // Keep native render/submit callbacks; isolate the desktop host and editor transport.
  return `import{ggn as react,pnn as initReact,npn as jsx,hgn as compiler,wD as NativeButton,ED as initButton}from'./app-shared-40678a67f0e3.js';
export function createMessageFixture(scope, formatter) {
  initReact();initButton();
  const React=react(),Rt=React,X=React,$=jsx(),Z=$;
  const Lt=compiler(),Ct=Lt;
  const ze={},tt={},nt={},me={},Oe={},Ue={},Ce={},s={composerEnterBehavior:{},composerPlainTextMode:{}};
  const a=()=>formatter, xe=()=>scope;
  const ve=atom=>atom===Oe?scope.analytics:atom===ze?false:null;
  const ke=(atom,id)=>atom===tt?Rt.useSyncExternalStore(scope.subscribe,()=>scope.get(atom,id),()=>null):false;
  const Se=atom=>atom===s.composerEnterBehavior?'enter':false;
  const t=()=>null,te=value=>value,st=()=>false,g=(...values)=>values.filter(Boolean).join(' ');
  const pe=value=>value,Ge=()=>null,c=async()=>true,gt=({text})=>text;
  const Ae=NativeButton,oe=()=>null,fe=()=>null,re=()=>null,ie=()=>null;
  const ee=()=>null,ne=()=>null,w=()=>null,se=()=>null,ce=()=>null,le=()=>null,ue=()=>null;
  const It=({children})=>React.createElement('span',null,children),ct=()=>null,ft=()=>null;
  const Q={};
  const I=()=>false,He=()=>false,je=()=>false,M=()=>null;
  const Be=text=>{
    let value=text;const element=document.createElement('div');
    const editor={getPlainText:()=>value,getPersistedText:()=>value,getText:()=>value,
      getLiteralMarkdownLinks:()=>null,hasMarkdownFormatting:()=>false,
      setEnterBehavior(){},setPlainTextMode(){},destroy(){editor.view.isDestroyed=true},
      view:{dom:element,isDestroyed:false,state:{doc:{descendants:fn=>fn({isText:true,textContent:value})}}}};
    editor.setText=text=>{value=text};return editor;
  };
  const L=(editor,selector)=>selector(editor),Xe=()=>{},A=()=>()=>{},Ze=()=>()=>{};
  const Ke=text=>text,v=text=>text,D=()=>[],Te='',Ve=()=>null;
  const qe=()=>{};
  function Qe({ariaLabel,placeholder,composerController}) {
    return React.createElement('div',{role:'textbox','aria-label':ariaLabel,contentEditable:true,
      suppressContentEditableWarning:true,'data-placeholder':placeholder,
      onInput:event=>composerController.setText(event.currentTarget.textContent)},composerController.getPlainText());
  }
  const inactive={ui:null,handleMentionEvent(){},addMention(){},closeAutocomplete(){},setSelectedMention(){}};
  const F=()=>inactive,Ie=()=>inactive,rt=()=> 'bottom',h=()=>null,$e=()=>null,Me=()=>null,Pe=()=>null;
  const d=({defaultMessage})=>defaultMessage,de=({children})=>children;
  const St=(${functionSource(source, 'St')});
  const xt=(${functionSource(source, 'xt')});
  const bt=(${editor});
  return (${message});
}
`;
}

test('clicking native Edit, changing text and sending uses actual RPCs across legacy/failed conversations and all kernels', {
  skip: process.platform !== 'win32' || !available || !fs.existsSync(binary), timeout: 180_000,
}, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'axhub-message-edit-'));
  let server, rpc, browser, active;
  const requests = [], toasts = [], cases = [], failures = [];
  t.after(async () => {
    if (browser) await browser.close();
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    if (rpc) {
      const closed = rpc.child.exitCode === null && rpc.child.signalCode === null ? once(rpc.child, 'close') : null;
      await rpc.stop();
      if (closed) await closed;
      if (!rpc.log.closed) { const closed = once(rpc.log, 'close'); rpc.log.destroy(); await closed; }
    }
    const target = fs.realpathSync(directory);
    assert.equal(path.dirname(target), fs.realpathSync(os.tmpdir()));
    assert(path.basename(target).startsWith('axhub-message-edit-'));
    await fs.promises.rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const userMessage = asset('user-message-e90e27df79d9');
  const nativeMessageModule = browserMessageModule(userMessage.source);
  const nativeShared = asset('app-shared-');
  const primaryName = asset('app-primary-').name;
  const labelModule = `import{pnn as initReact,npn as jsx,hgn as compiler}from'./app-shared-40678a67f0e3.js';
export function createLabelFixture(){
initReact();const a3e=compiler(),nU=jsx(),$=()=>false,ed={},Dv=value=>value,r3e=()=>null,q=({defaultMessage})=>defaultMessage,ld=(...values)=>values.filter(Boolean).join(' ');
return (${functionSource(primary, 'tU')});}
`;
  const styles = entries.filter(name => /^webview\/assets\/(?:app-shared-|app-initial-|app-primary-|user-message-).*\.css$/.test(name));
  const html = () => `<!doctype html><html><head><meta charset="utf-8">${styles.map(name => `<link rel="stylesheet" href="/${name}">`).join('')}</head>
<body><main id="fixture" style="width:700px;padding:32px"></main><script type="module">
import{ggn as react,pnn as initReact,$fn as client}from'/${nativeShared.name}';
import{createMessageFixture}from'/${userMessage.name}';
import{createLabelFixture}from'/${primaryName}';
initReact();globalThis.axhubBridge={};const React=react(),listeners=new Set(),drafts=new Map();
const scope={value:{kind:'local'},analytics:{submitCodexAnalyticsEvent(){}},get:(atom,id)=>id==null?false:drafts.get(id)??null,
set:(atom,id,value)=>{drafts.set(id,value);listeners.forEach(fn=>fn())},subscribe:fn=>{listeners.add(fn);return()=>listeners.delete(fn)}};
const format={formatMessage:descriptor=>descriptor.defaultMessage};
const NativeMessage=createMessageFixture(scope,format),NativeLabel=createLabelFixture();
function Fixture(){const[message,setMessage]=React.useState(${JSON.stringify(active?.original)});
return React.createElement(React.Fragment,null,
React.createElement(NativeLabel,{model:'deepseek-v4.1-flash'}),
React.createElement(NativeMessage,{message,initialEditMessage:message,alwaysShowActions:true,threadId:${JSON.stringify(active?.conversation.id)},turnId:${JSON.stringify(active?.turnId)},hostId:'local',isAeonFormatted:false,
messageContent:React.createElement('span',null,message),onEditMessage:async text=>{
const response=await fetch('/edit',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({text})});
const result=await response.json();window.lastEdit=result;
if(!response.ok)throw Error(result.error);setMessage(text);
}}))}
client().createRoot(document.getElementById('fixture')).render(React.createElement(Fixture));
</script></body></html>`;
  server = http.createServer(async (request, response) => {
    try {
      const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
      if (request.method === 'POST') {
        let content = '';
        for await (const chunk of request) content += chunk;
        const body = JSON.parse(content);
        if (pathname === '/edit') {
          try {
            await active.edit(active.turnId, active.model, body.text);
            response.setHeader('content-type', 'application/json');
            response.end(JSON.stringify({ ok: true, toasts }));
          } catch (error) {
            failures.push(error.message);
            response.writeHead(500, { 'content-type': 'application/json' });
            response.end(JSON.stringify({ error: error.message, toasts }));
          }
          return;
        }
        if (pathname === '/v1/chat/completions') {
          requests.push(body);
          const text = JSON.stringify(body.messages);
          if (active?.failOriginal && text.includes(active.original)) {
            response.writeHead(400, { 'content-type': 'application/json' });
            response.end(JSON.stringify({ error: { message: 'Fixture HTTP 400 from the previous request' } }));
            return;
          }
          response.writeHead(200, { 'content-type': 'text/event-stream' });
          response.end(`data: ${JSON.stringify({ id: 'edit-fixture', choices: [{ index: 0, delta: { content: 'Edited fixture answer' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
          return;
        }
        response.writeHead(404).end();
        return;
      }
      if (pathname === '/') { response.setHeader('content-type', 'text/html; charset=utf-8'); response.end(html()); return; }
      const name = decodeURIComponent(pathname).replace(/^\//, '');
      if (!entries.includes(name)) { response.writeHead(404).end(); return; }
      response.setHeader('content-type', name.endsWith('.css') ? 'text/css' : 'application/javascript');
      response.end(name === userMessage.name ? nativeMessageModule : name === primaryName ? labelModule : asar.extractFile(archive, name.split('/').join(path.sep)));
    } catch (error) {
      failures.push(error.message);
      response.writeHead(500).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const store = new HubStore(directory, { isEncryptionAvailable: () => false });
  store.saveProvider({ id: 'p', name: 'Edit fixture', base_url: `${origin}/v1`, protocol: 'chat_completions' });
  for (const kernel of ['codex', 'claude', 'dsh']) {
    store.saveModel({ id: `opaque-${kernel}`, name: 'DeepSeek Flash', provider_id: 'p', model: 'deepseek-v4.1-flash', kernel });
  }
  const env = { ...process.env, CODEX_HOME: directory, AXHUB_MODE: '1', AXHUB_CONFIG: store.file };
  delete env.AXHUB_CONTROL_URL;
  delete env.AXHUB_CONTROL_TOKEN;
  rpc = new Rpc(binary, env, directory, path.join(directory, 'backend.log'));
  await rpc.init();
  const { chromium } = require('playwright');
  const executablePath = [chromium.executablePath(), 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(file => fs.existsSync(file));
  assert(executablePath);
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 900, height: 560 }, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.stack || error.message));
  page.setDefaultTimeout(10_000);
  for (const kernel of ['codex', 'claude', 'dsh']) for (const historyMode of ['legacy', 'paginated']) for (const failed of [false, true]) {
    const model = `opaque-${kernel}`;
    const original = `Original ${kernel} ${failed ? 'failed' : 'completed'} message`;
    const edited = `Edited ${kernel} ${failed ? 'failed' : 'completed'} message`;
    const { thread } = await rpc.call('thread/start', {
      cwd: directory, model, historyMode, ephemeral: false, sandbox: 'danger-full-access', approvalPolicy: 'never',
    });
    const conversation = { id: thread.id, cwd: directory, historyMode, turns: [] };
    active = { original, model, conversation, failOriginal: failed };
    const retained = `Retained context for ${kernel}`;
    const prefix = await rpc.call('turn/start', { threadId: thread.id, model, input: [{ type: 'text', text: retained, textElements: [] }] });
    await rpc.wait('turn/completed', params => params.threadId === thread.id && params.turn?.id === prefix.turn.id);
    conversation.turns.push({ turnId: prefix.turn.id, status: 'completed', params: { input: [{ type: 'text', text: retained }] } });
    const first = await rpc.call('turn/start', { threadId: thread.id, model, input: [{ type: 'text', text: original, textElements: [] }] });
    const done = await rpc.wait('turn/completed', params => params.threadId === thread.id && params.turn?.id === first.turn.id);
    assert.equal(done.turn.status, failed ? 'failed' : 'completed');
    active.turnId = first.turn.id;
    conversation.turns.push({ turnId: first.turn.id, status: done.turn.status, params: { input: [{ type: 'text', text: original }], attachments: [], commentAttachments: [] } });
    active.edit = createNativeFlow(rpc, conversation, model, toasts);
    await page.goto(origin, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: 'Edit message', exact: true }).waitFor().catch(async error => {
      throw new Error(`${error.message}\n${errors.join('\n')}\n${(await page.locator('body').innerHTML()).slice(0, 3000)}`);
    });
    assert(await page.locator('body').innerText().then(text => text.includes('deepseek-v4.1-flash')));
    await page.getByRole('button', { name: 'Edit message', exact: true }).click();
    const editor = page.getByRole('textbox', { name: 'Edit message', exact: true });
    await editor.fill(edited);
    // The HTTP handler awaits revert, turn/start, and the turn's terminal event.
    // Let those bounded RPCs report their own errors instead of racing a 10s UI poll.
    const editResponse = page.waitForResponse(response =>
      response.url() === `${origin}/edit` && response.request().method() === 'POST',
    { timeout: 75_000 });
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const response = await editResponse;
    const result = await response.json();
    assert.equal(result.ok, true, `${kernel}/${historyMode}/${done.turn.status}: ${result.error ?? response.status()}`);
    await page.waitForFunction(() => window.lastEdit != null);
    assert.equal(await page.evaluate(() => window.lastEdit.ok), true);
    assert.deepEqual(toasts, []);
    await page.getByRole('button', { name: 'Edit message', exact: true }).waitFor();
    const view = await rpc.call('thread/read', { threadId: thread.id, includeTurns: false });
    assert.equal(view.thread.historyMode, 'paginated');
    const pageTurns = await rpc.call('thread/turns/list', { threadId: thread.id, limit: 20 });
    assert(!JSON.stringify(pageTurns).includes(original));
    assert(JSON.stringify(pageTurns).includes(edited));
    assert(JSON.stringify(pageTurns).includes(retained));
    cases.push({ kernel, modeBefore: historyMode, previousStatus: done.turn.status, modeAfter: view.thread.historyMode, editSent: true, prefixRetained: true });
  }
  assert.deepEqual(failures, []);
  assert.deepEqual(errors, []);
  assert(requests.every(body => body.model === 'deepseek-v4.1-flash'));
  const evidence = path.join(root, '.artifacts/message-edit');
  fs.mkdirSync(evidence, { recursive: true });
  await page.screenshot({ path: path.join(evidence, 'native-edited-message.png') });
  fs.writeFileSync(path.join(evidence, 'verification.json'), JSON.stringify({
    archive, binary, toastKey: 'localConversation.editLastMessageFailed',
    fixtureBoundary: 'Original native render/submit callbacks and real RPCs; isolated desktop host services and contenteditable transport',
    chain: ['native Ft edit button', 'native bt editor and Send', 'Qt', 'aCi', 'editLastUserTurn', 'xin', 'thread/revert', 'turn/start'],
    cases, toasts, model: 'deepseek-v4.1-flash',
  }, null, 2) + '\n');
});
