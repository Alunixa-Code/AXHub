import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import * as asar from '@electron/asar';
import { patchDiffRoute, patchDiffLimits } from './lib/diff-patches.mjs';
import { resolveDesktopBaseline, upstreamMain as originalEntrypoint } from './lib/desktop-baseline.mjs';
import { prepareSplitDesktopRenderer } from './lib/split-desktop-patches.mjs';
import { patchNativeModels, patchBrandStrings, patchSidebarBrand } from './lib/desktop-ui-patches.mjs';
import { patchNativeLocaleProvider, patchNativeLanguageSettings, selectNativeLanguageBundle } from './lib/language-patches.mjs';
import {
  patchNativeEdit, patchSettingsRegistry, patchLocalSettings, patchSettingsNavigation,
  patchAppearanceSettings, patchBackgroundCsp, patchBackgroundResponseHeaders, patchEffortPicker, patchWindowsPipe, patchWindowsTray, patchWindowsDatabase,
  patchLocalPlugins, patchLocalPluginSwitch, patchLocalFeatureSwitches,
  patchEffortLocale,
  patchNativeDraftBindings,
  patchNativeActivity,
  patchNativeFloatingLayers,
  patchLocalConfiguration,
} from './lib/desktop-integration-patches.mjs';
const require=createRequire(import.meta.url);
const acorn=require('acorn');

const root=path.resolve(import.meta.dirname,'..');
const buildRoot=path.join(root,'.build');
const upstream=path.join(buildRoot,'upstream');
const provenance=resolveDesktopBaseline(root);
const locked=JSON.parse(fs.readFileSync(path.join(root,'upstream.lock.json'),'utf8')).desktop.version;
async function fileDigest(file) {
  const hash=createHash('sha256');
  await pipeline(fs.createReadStream(file),hash);
  return hash.digest('hex');
}
const digest=data=>createHash('sha256').update(data).digest('hex');
function splitWebviewStreams(directory){
  const streams=[];
  function visit(folder){
    for(const item of fs.readdirSync(folder,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
      const file=path.join(folder,item.name),relative=path.relative(webviewUnpacked,file).replaceAll('\\','/');
      if(item.isDirectory()){
        streams.push({type:'directory',path:relative});
        visit(file);
      }else if(item.isSymbolicLink()){
        const target=path.relative(path.dirname(file),fs.realpathSync(file));
        streams.push({type:'link',path:relative,symlink:target});
      }else if(item.isFile()){
        streams.push({type:'file',path:relative,streamGenerator:()=>fs.createReadStream(file),stat:fs.statSync(file)});
      }
    }
  }
  visit(directory);
  return streams;
}
const sourceMetadata=JSON.parse(asar.extractFile(provenance.archive,'package.json'));
const sourceResources=path.dirname(provenance.archive);
const splitArchives=fs.existsSync(path.join(sourceResources,'webview.asar'));
if(splitArchives&&!provenance.webviewSha256)throw new Error('Split desktop baseline was not restored with its verified renderer archive');
if(splitArchives&&await fileDigest(path.join(sourceResources,'webview.asar'))!==provenance.webviewSha256)throw new Error('Source webview archive changed after inspection');
const patchedBaseline=sourceMetadata.name==='axhub-desktop';
const sourceVersion=patchedBaseline ? provenance.version : sourceMetadata.version;
if(sourceVersion!==locked)throw new Error(`Desktop ${sourceVersion} was discovered; this static queue supports ${locked}. Restore a cached baseline for the supported version.`);
const sourceHash=await fileDigest(provenance.archive);
if(!patchedBaseline&&!provenance.discovered&&sourceHash!==provenance.archiveSha256)throw new Error('Source ASAR changed after preparation');
Object.assign(provenance,{archiveSha256:sourceHash,version:sourceVersion,patchedBaseline});
const webviewArchive=provenance.webviewArchive??(fs.existsSync(path.join(sourceResources,'webview.asar'))
  ?path.join(sourceResources,'webview.asar'):undefined);
const webviewDigest=webviewArchive?await fileDigest(webviewArchive):undefined;
if(webviewDigest&&provenance.webviewSha256&&webviewDigest!==provenance.webviewSha256)throw new Error('The source webview archive changed after preparation');
fs.writeFileSync(path.join(upstream,'provenance.json'),JSON.stringify(provenance,null,2)+'\n');
const unpacked=fs.mkdtempSync(path.join(upstream,'patch-'));
const webviewUnpacked=splitArchives?fs.mkdtempSync(path.join(upstream,'patch-webview-')):unpacked;
const nativeEntries=new Map();
function rememberNative(entries,parent='') {
  for(const [name,entry] of Object.entries(entries)) {
    const file=path.join(parent,name);
    if(entry.unpacked)nativeEntries.set(file,true);
    if(entry.files)rememberNative(entry.files,file);
  }
}
rememberNative(asar.getRawHeader(provenance.archive).header.files);
try {
asar.extractAll(provenance.archive,unpacked);
if(splitArchives)asar.extractAll(path.join(sourceResources,'webview.asar'),webviewUnpacked);
const sourcePackage=path.join(unpacked,'package.json');
const patches=[];
const record=(file,id,to)=>{
  const from=fs.readFileSync(file);
  fs.writeFileSync(file,to);
  patches.push({file:path.relative(unpacked,file).replaceAll('\\','/'),id,sourceSha256:digest(from),patchedSha256:digest(to)});
};
function unique(source, anchor, replacement) {
  if(source.includes(replacement)&&!source.includes(anchor))return source;
  if(source.split(anchor).length!==2)throw new Error(`Expected a unique desktop patch anchor: ${anchor.slice(0,140)}`);
  return source.replace(anchor,replacement);
}

const metadata=JSON.parse(fs.readFileSync(sourcePackage,'utf8'));
const upstreamMain=originalEntrypoint(metadata);
  const runtimeReactFiles=fs.readdirSync(path.join(unpacked,'node_modules')).filter(name=>/^(react|react-dom)$/.test(name));
metadata.name='axhub-desktop';
metadata.productName='AXHub';
metadata.author='AXHub contributors';
metadata.version=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')).version;
metadata.description='AXHub multi-provider engineering workspace';
metadata.main='desktop/bootstrap.cjs';
metadata.codexWindowsPackageIdentity='org.axhub.desktop';
delete metadata.codexWindowsPackagePublisher;
delete metadata.codexWindowsAppContainedCore;
metadata.axhubBuildFlavor='production';
metadata.axhubUpstreamMain=upstreamMain;
record(sourcePackage,'product-metadata',JSON.stringify(metadata,null,2)+'\n');
// The original distribution metadata identifies the Windows Store package and updater feed.
const main=path.join(unpacked,'.vite/build');
function oneBundle(prefix) {
  const files=fs.readdirSync(main).filter(n=>n.startsWith(prefix)&&n.endsWith('.js'));
  if(files.length!==1)throw new Error(`Expected one ${prefix} desktop bundle, got ${files.length}`);
  return files[0];
}
{
  const name=oneBundle('build-flavor-');
  const file=path.join(main,name),source=fs.readFileSync(file,'utf8'),ast=acorn.parse(source,{ecmaVersion:'latest',sourceType:'module'});
  const methods=new Set(['shouldIncludeSparkle','shouldIncludeWindowsUpdater','shouldIncludeWindowsMsixUpdater','shouldIncludeLinuxPackageUpdater','shouldIncludeUpdater']);
  const spans=[];
  const visit=node=>{
    if(!node||typeof node!=='object')return;
    if(node.type==='Property'&&methods.has(node.key?.name??node.key?.value)&&node.value?.type==='FunctionExpression'){
      if(node.value.body?.type!=='BlockStatement'||node.value.body.body.length!==1||node.value.body.body[0].type!=='ReturnStatement')throw new Error(`Unexpected updater implementation: ${node.key.name}`);
      const returned=node.value.body.body[0];
      if(!(returned.argument?.type==='UnaryExpression'&&returned.argument.operator==='!'&&returned.argument.argument.type==='Literal'&&returned.argument.argument.value===1)){
        spans.push({id:node.key.name,start:node.value.body.start,end:node.value.body.end});
      }
    }
    for(const [key,value]of Object.entries(node)){
      if(key==='start'||key==='end')continue;
      if(Array.isArray(value)){for(const child of value)if(child?.type)visit(child);}
      else if(value?.type)visit(value);
    }
  };
  visit(ast);
  if(spans.length!==methods.size&&!(patchedBaseline&&spans.length===0))throw new Error(`Expected ${methods.size} updater landmarks in ${name}, found ${spans.length}`);
  let patched=source;
  for(const span of spans.sort((a,b)=>b.start-a.start))patched=patched.slice(0,span.start)+'{return !1}'+patched.slice(span.end);
  record(file,'disable-upstream-updater',patched);
}
{
  const file=path.join(main,oneBundle('bootstrap-'));
  let source=fs.readFileSync(file,'utf8');
  source=unique(source,'p.app.setName(r.Rt(Q9))','p.app.setName(`AXHub`)');
  source=unique(source,'p.app.setAppUserModelId(NY(Q9))','p.app.setAppUserModelId(`org.axhub.desktop`)');
  source=unique(source,'e.setAsDefaultProtocolClient(t)||m.warning','true||m.warning');
  source=unique(source,'var dwe=`.codex-global-state.json`,fwe=`config.toml`','var dwe=`axhub.desktop-state.json`,fwe=`axhub.config.toml`');
  const sentry='gSe({ipcMode:x8.Classic,dsn:D5.dsn,transport:o5(NSe(t))';
  if(source.split(sentry).length!==2&&!patchedBaseline)throw new Error('Expected one upstream crash reporter initialization');
  const start=source.indexOf(sentry);
  if(start>=0){
  const call=acorn.parseExpressionAt(source,start,{ecmaVersion:'latest'});
  // parseExpressionAt can include a comma expression; target only the first call.
  const init=call.type==='SequenceExpression'?call.expressions[0]:call;
  if(init.type!=='CallExpression'||init.callee.name!=='gSe')throw new Error('Unexpected crash reporter initialization');
  source=source.slice(0,init.start)+'void 0'+source.slice(init.end);
  }
  record(file,'isolate-desktop-identity-and-preferences',patchWindowsDatabase(source));
}
{
  const file=path.resolve(unpacked,upstreamMain);
  if(!file.startsWith(unpacked+path.sep))throw new Error('Invalid upstream entrypoint');
  const source=fs.readFileSync(file,'utf8');
  const anchor='await n.a();let{initializeNodeNetworkPermissions:';
  record(file,'await-owned-runtime-after-scheme-registration',unique(source,anchor,'await n.a();await globalThis[Symbol.for(`org.axhub.desktop.startup`)];let{initializeNodeNetworkPermissions:'));
}
const preload=path.join(unpacked,'.vite/build/preload.js');
const preloadSource=fs.readFileSync(preload,'utf8');
if(!preloadSource.includes('electronBridge'))throw new Error('Expected Codex preload bridge is missing');
const preloadExtension=fs.readFileSync(path.join(root,'desktop/preload-extension.cjs'),'utf8');
let hostPreload = preloadSource;
if (hostPreload.includes("exposeInMainWorld('axhubBridge'")) {
  const extensionStart = hostPreload.lastIndexOf("'use strict';");
  if (extensionStart <= 0 || hostPreload.slice(extensionStart).indexOf("exposeInMainWorld('axhubBridge'") < 0)
    throw new Error('Cannot locate the previous AXHub preload extension');
  hostPreload = hostPreload.slice(0, extensionStart);
}
record(preload,'axhub-owned-settings-bridge',`${hostPreload}\n;${preloadExtension}\n`);
const rendererRoot=splitArchives?webviewUnpacked:unpacked;
const htmlPath=path.join(rendererRoot,'webview/index.html');
let html=fs.readFileSync(htmlPath,'utf8');
html=patchBackgroundCsp(html);
html=html.replace(/<title>[^<]*<\/title>/,'<title>AXHub</title>');
const closeBody=html.lastIndexOf('</body>');
if(closeBody<0)throw new Error('Codex webview document structure changed');
if(!html.includes('assets/axhub-entry.js'))html=`${html.slice(0,closeBody)}\n<link rel="stylesheet" href="./assets/axhub.css">\n<script type="module" src="./assets/axhub-entry.js"></script>\n${html.slice(closeBody)}`;
record(htmlPath,'localized-settings-entry',html);
const assets=path.join(rendererRoot,'webview/assets');
{
  const file=path.join(main,oneBundle('main-'));
  const original='m.dialog.showErrorBox(e.getName(),t.message),e.exit(1)';
  const replacement='void Promise.resolve(globalThis[Symbol.for(`org.axhub.desktop.diagnostic`)]?.(t)).catch(()=>null).then(n=>{m.dialog.showErrorBox(e.getName(),n??t.message),e.exit(1)})';
  record(file,'include-backend-diagnostics-in-startup-error',unique(fs.readFileSync(file,'utf8'),original,replacement));
}
{
  const file=path.join(main,oneBundle('startup-requirements-'));
  let s=fs.readFileSync(file,'utf8');
  const old='catch(t){if(process.env.AXHUB_MODE&&!(t instanceof r.t)){await s.app.whenReady();s.dialog.showErrorBox(`AXHub`,globalThis[Symbol.for(`org.axhub.desktop.diagnostic`)]?.(t)??`Startup failed`);s.app.exit(1);return !1}if(!i&&Ii(t))';
  const next=old.replace('showErrorBox(`AXHub`,globalThis','showErrorBox(`AXHub`,await globalThis');
  if (!s.includes(next)) s=s.includes(old)?unique(s,old,next):unique(s,'catch(t){if(!i&&Ii(t))',next);
  s=unique(s,'if(process.platform===`win32`){let t=r.at();e=new Di','if(!process.env.AXHUB_MODE&&process.platform===`win32`){let t=r.at();e=new Di');
  record(file,'distinguish-backend-failure-from-account-recovery',s);
}
for (const name of fs.readdirSync(assets)) {
  const locale = /^(zh-CN|zh-TW|zh-HK|en-US|en-GB|ja-JP|ko-KR|es-ES|fr-FR|fr-CA|de-DE)-[a-f0-9]+\.js$/.exec(name)?.[1];
  if (!locale) continue;
  const file = path.join(assets, name), source = fs.readFileSync(file, 'utf8');
  const patched = patchEffortLocale(source, locale);
  if (patched !== source) record(file, 'native-reasoning-effort-labels', patched);
}
for (const [directory, prefix, id, transform] of [
  [main, 'browser-background-switches-', 'background-media-response-csp', patchBackgroundResponseHeaders],
  [main, 'application-network-startup-', 'axhub-windows-pipe', patchWindowsPipe],
  [main, 'main-', 'axhub-windows-tray-owner', patchWindowsTray],
  [assets, 'app-shared-', 'native-edit-resend', source => patchNativeActivity(patchNativeDraftBindings(patchNativeEdit(source)))],
  [assets, 'use-visible-settings-sections-', 'local-settings-capabilities', patchLocalSettings],
  [assets, 'settings-page-', 'native-settings-navigation', patchSettingsNavigation],
  [assets, 'appearance-settings-', 'native-appearance-background', patchAppearanceSettings],
  [assets, 'configuration-panel-', 'native-local-configuration-fields', patchLocalConfiguration],
  [assets, 'general-settings-', 'native-language-preferences', patchNativeLanguageSettings],
  [assets, 'app-primary-', 'native-effort-picker', patchEffortPicker],
  [assets, 'plugins-settings-5b', 'native-local-plugin-management', patchLocalPlugins],
  [assets, 'plugins-settings-row-', 'native-local-plugin-switch', patchLocalPluginSwitch],
  [assets, 'experimental-feature-visibility-', 'native-local-feature-switches', patchLocalFeatureSwitches],
]) {
  const names = fs.readdirSync(directory);
  const candidates = id === 'native-language-preferences'
    ? [selectNativeLanguageBundle(names, name => fs.readFileSync(path.join(directory, name), 'utf8'))]
    : names.filter(name => name.startsWith(prefix) && name.endsWith('.js'));
  if (candidates.length !== 1) throw new Error(`Expected one ${prefix} integration bundle`);
  const file = path.join(directory, candidates[0]);
  const source = transform(fs.readFileSync(file, 'utf8'));
  acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
  record(file, id, source);
}
if(splitArchives){
  const chunks=fs.readdirSync(assets).filter(name=>name.endsWith('.js'));
  const nativeUiFile=path.join(webviewUnpacked,'webview/assets/axhub-native-ui.js');
  const nativeUi=fs.readFileSync(nativeUiFile,'utf8');
  const nativeUiImport="import { React, h, Section, Group, Block, Row, Button, Input, Textarea, Select, Switch } from './axhub-native-ui.js';";
  const nativeUiRuntime=`import * as runtime from './348410.b9b1b0bef0.js';
const hostModuleId=Symbol.for('org.axhub.desktop.hostModule');
if(!globalThis[hostModuleId]){
  const installed=globalThis.webpackChunk_codex_webview;
  if(!installed)throw new Error('Official renderer module loader is not ready');
  const key=Object.keys(installed).map(Number).find(id=>id>0&&id%1===0);
  if(key==null)throw new Error('Official renderer module registration is unavailable');
  const react=runtime.__webpack_require__(421959);
  const jsx=runtime.__webpack_require__(883398);
  const shared=runtime.__webpack_require__(203305);
  const initial=runtime.__webpack_require__(356023);
  globalThis[hostModuleId]={React:react,jsx,shared,initial};
}
const {React,jsx,shared,initial}=globalThis[hostModuleId];
const h=React.createElement, Fragment=React.Fragment, Section=shared.Section, Group=shared.Group, Block=shared.Block, Row=shared.Row, Button=shared.Button, Input=shared.Input, Textarea=shared.Textarea, Select=initial.Select, Switch=initial.Switch;`;
  if(nativeUi.includes(nativeUiImport)){
    fs.writeFileSync(nativeUiFile,nativeUi.replace(nativeUiImport,nativeUiRuntime));
    const source=fs.readFileSync(nativeUiFile,'utf8');
    acorn.parse(source,{ecmaVersion:'latest',sourceType:'module'});
  }
  const routeChunks=chunks.filter(name=>name.startsWith('app-initial-'));
  if(routeChunks.length!==1)throw new Error('Expected one split renderer route bundle');
  let route=fs.readFileSync(path.join(assets,routeChunks[0]),'utf8');
  route=unique(route,'function M6(e,t=!1,n=!1){','function M6(e,t=!1,n=!1){if(e===`axhub`)return{id:`settings.section.axhub`,defaultMessage:`AXHub`};');
  route=unique(route,'function la(e,t){return ','function la(e,t){if(e===`axhub`)return ua[`mcp-settings`];return ');
  route=unique(route,'case`general-settings`:{let e;return t[17]','case`axhub`:return `AXHub`;case`general-settings`:{let e;return t[17]');
  record(path.join(assets,routeChunks[0]),'split-renderer-native-settings-route',route);
  const entrypoint=path.join(unpacked,'.vite/build/early-bootstrap.js');
  const bootstrap=fs.readFileSync(entrypoint,'utf8');
  if(!bootstrap.includes('webview.asar')||!bootstrap.includes('function x(e)'))
    throw new Error('Split webview archive resolver moved');
  const pageChunks=chunks.filter(name=>name.startsWith('app-initial-')||name.startsWith('app-primary-'));
  const registryChunks=pageChunks.filter(name=>fs.readFileSync(path.join(assets,name),'utf8').includes('fMa=[{slug:`general-settings`}'));
  if(registryChunks.length!==1)throw new Error(`Expected one split renderer settings registry; found ${registryChunks.length}`);
  const registryFile=path.join(assets,registryChunks[0]);
  let registry=fs.readFileSync(registryFile,'utf8');
  registry=unique(registry,'fMa=[{slug:`general-settings`}','fMa=[{slug:`axhub`},{slug:`general-settings`}');
  record(registryFile,'split-renderer-settings-section-registry',registry);
}
for(const [prefix,id,patch] of [
  ['editor-diff-page-','native-diff-virtualized-viewport',patchDiffRoute],
  ['code-diff-','bounded-virtualized-diff-preview',patchDiffLimits],
]) {
  const names=fs.readdirSync(assets).filter(name=>name.startsWith(prefix)&&name.endsWith('.js'));
  if(names.length!==1)throw new Error(`Expected one pinned ${prefix} asset`);
  const file=path.join(assets,names[0]);
  const input=fs.readFileSync(file,'utf8');
  const patched=(id==='native-diff-virtualized-viewport'&&input.includes('import{DiffViewport as AxhubDiffViewport}'))||
    (id==='bounded-virtualized-diff-preview'&&input.includes('virtualSummaryTooLarge as axhubVirtualSummaryTooLarge'))?input:patch(input);
  acorn.parse(patched,{ecmaVersion:'latest',sourceType:'module'});
  record(file,id,patched);
}
{
  const candidates=fs.readdirSync(assets).filter(name=>name.startsWith('app-initial-')&&name.endsWith('.js'));
  if(candidates.length!==1)throw new Error('Expected a single desktop route bundle');
  const file=path.join(assets,candidates[0]);
  let source=fs.readFileSync(file,'utf8');
  if(source.includes('if(yi(`2929582856`)){'))source=unique(source,'if(yi(`2929582856`)){','if(!1){');
  const onboarding='return i||r?`login`:e.isLoading?null:!e.authMethod&&e.requiresAuth||e.authMethod===`chatgpt`&&e.hasChatGptToken===!1?`login`:t.status===`loading`?null:t.status===`allowed`?a===`loading`?null:a===`required`?`login`:o||(n||l||f||(u?.roots.length??0)>0?`app`:c&&!s||d?null:`welcome`):`app`';
  if(source.includes(onboarding))source=unique(source,onboarding,'return `app`');
  const anchor='i=t?.params.conversationId??n?.params.conversationId??r?.params.conversationId,a;return e[0]===i';
  const hook='i=t?.params.conversationId??n?.params.conversationId??r?.params.conversationId,a;let axhubThread=t?.params.conversationId??``;if(document.documentElement.dataset.axhubThread!==axhubThread)document.documentElement.dataset.axhubThread=axhubThread;return e[0]===i';
  source=unique(source,anchor,hook);
  record(file,'independent-version-lifecycle-and-local-session-route',patchNativeLocaleProvider(patchSidebarBrand(patchNativeFloatingLayers(patchSettingsRegistry(patchNativeModels(source))))));
}
for(const dir of [assets,main,path.join(unpacked,'native-menu-locales')]){
  if(!fs.existsSync(dir))continue;
  for(const name of fs.readdirSync(dir)){
    const file=path.join(dir,name);
    if(!fs.statSync(file).isFile()||!/\.(js|json|html)$/.test(name)||name.startsWith('axhub-'))continue;
    const source=fs.readFileSync(file,'utf8');
    const patched=patchBrandStrings(source,name.endsWith('.json'));
    if(source!==patched)record(file,'axhub-display-branding',patched);
  }
}
let patchedWebviewEntry;
if(splitArchives){
  const prepared=prepareSplitDesktopRenderer(file=>
    fs.readFileSync(path.join(webviewUnpacked,file.split('/').join(path.sep)),'utf8'));
  for(const item of prepared){
    const file=path.join(webviewUnpacked,item.file.split('/').join(path.sep));
    const before=fs.readFileSync(file);
    fs.writeFileSync(file,item.source);
    patches.push({file:path.relative(webviewUnpacked,file).replaceAll('\\','/'),id:'native-split-request-and-persistent-effort',sourceSha256:digest(before),patchedSha256:digest(item.source)});
  }
  patchedWebviewEntry=path.join(webviewUnpacked,'webview/assets/index.html');
  let html=fs.readFileSync(patchedWebviewEntry,'utf8');
  html=html.replace(/<title>[^<]*<\/title>/,'<title>AXHub</title>');
  if(!html.includes('assets/axhub-entry.js')){
    const end=html.lastIndexOf('</body>');
    if(end<0)throw new Error('Split renderer document has no body close');
    html=`${html.slice(0,end)}\n<link rel="stylesheet" href="./assets/axhub.css">\n<script type="module" src="./assets/axhub-entry.js"></script>\n${html.slice(end)}`;
  }
  fs.writeFileSync(patchedWebviewEntry,html);
}
for(const entry of fs.readdirSync(path.join(root,'desktop/renderer'),{withFileTypes:true}))if(entry.isFile())fs.copyFileSync(path.join(root,'desktop/renderer',entry.name),path.join(splitArchives?webviewUnpacked:'webview/assets',entry.name));
if(splitArchives)fs.cpSync(path.join(root,'desktop/renderer'),path.join(webviewUnpacked,'webview/assets'),{recursive:true});
if(splitArchives)fs.cpSync(path.join(root,'desktop/assets/sponsor'),path.join(webviewUnpacked,'webview/assets/axhub-sponsor'),{recursive:true});
fs.mkdirSync(path.join(unpacked,'desktop'),{recursive:true});
for(const file of ['bootstrap.cjs','runtime-log.cjs','winsock-diagnostics.cjs','unix-smoke.cjs','builtin-providers.cjs','diff-benchmark.cjs','control.cjs','local-media.cjs','encryption.cjs','services.cjs','store.cjs','shared-history.cjs','projects.cjs','provider-client.cjs','imagegen-client.cjs','windows-integration.cjs','usage.cjs','github-updater.cjs','model-template.json'])fs.copyFileSync(path.join(root,'desktop',file),path.join(unpacked,'desktop',file));
if(splitArchives){
  const entry=path.join(unpacked,'.vite/build/early-bootstrap-868-cd0ff5e4458dd792.js');
  let source=fs.readFileSync(entry,'utf8');
  const loader='(async function(){"linux"===process.platform&&await r.app.whenReady()';
  const patched='(async function(){await globalThis[Symbol.for("org.axhub.desktop.startup")];"linux"===process.platform&&await r.app.whenReady()';
  source=unique(source,loader,patched);
  record(entry,'await-axhub-startup-before-split-webview',source);
}
fs.cpSync(path.join(root,'desktop/assets/sponsor'),path.join(assets,'axhub-sponsor'),{recursive:true});
fs.cpSync(path.join(root,'desktop/assets'),path.join(unpacked,'desktop/assets'),{recursive:true});
fs.cpSync(path.join(root,'backend/native/assets/analyze-confirm-develop'),path.join(unpacked,'desktop/assets/builtin-workflows/analyze-confirm-develop'),{recursive:true});
// Keep the application dependencies separate from upstream node_modules.
fs.cpSync(path.join(root,'node_modules/smol-toml'),path.join(unpacked,'desktop/node_modules/smol-toml'),{recursive:true});
const streams=[];
const webviewStreams=[];
function files(directory, base=unpacked) {
  const entries=fs.readdirSync(directory,{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
  for(const entry of entries) {
    const file=path.join(directory,entry.name),relative=path.relative(base,file);
    const external=splitArchives&&(base===webviewUnpacked||file.startsWith(webviewUnpacked+path.sep));
    const unpackedEntry=nativeEntries.has(relative);
    if(entry.isDirectory()) {
      (external?webviewStreams:streams).push({type:'directory',path:relative,unpacked:unpackedEntry});
      files(file,base);
    } else if(entry.isSymbolicLink()) {
      const target=path.relative(path.dirname(file),fs.realpathSync(file));
      (external?webviewStreams:streams).push({type:'link',path:relative,symlink:target,unpacked:unpackedEntry,stat:fs.lstatSync(file)});
    } else if(entry.isFile()) {
      (external?webviewStreams:streams).push({type:'file',path:relative,unpacked:unpackedEntry,streamGenerator:()=>fs.createReadStream(file),stat:fs.statSync(file)});
    }
  }
}
files(unpacked);
const bundleDir=path.join(buildRoot,'desktop-bundle');
fs.mkdirSync(bundleDir,{recursive:true});
let webviewOutput,webviewPatchedSha256;
if(splitArchives){
  webviewOutput=path.join(bundleDir,'webview.asar');
  await asar.createPackageFromStreams(webviewOutput,splitWebviewStreams(webviewUnpacked));
  webviewPatchedSha256=await fileDigest(webviewOutput);
}
const archive=path.join(bundleDir,'app.asar');
await asar.createPackageFromStreams(archive,streams);
const contents={sourceVersion:provenance.version,axhubVersion:metadata.version,sourceArchiveSha256:provenance.archiveSha256,
  ...(webviewDigest?{sourceWebviewArchiveSha256:webviewDigest,...(webviewOutput?{patchedWebviewArchiveSha256:webviewPatchedSha256,webviewOutput}:{})}:{}),
  webviewEntry:splitArchives?'webview/index.html':undefined,
  patchedArchiveSha256:await fileDigest(archive),nativeEntryCount:nativeEntries.size,patches,output:archive};
fs.writeFileSync(path.join(buildRoot,'desktop-patches.json'),JSON.stringify(contents,null,2));
console.log(JSON.stringify(contents,null,2));
} finally {
  const checked=fs.realpathSync(unpacked), parent=fs.realpathSync(upstream);
  if(path.dirname(checked)!==parent||!path.basename(checked).startsWith('patch-'))throw new Error('Unsafe ASAR staging cleanup path');
  fs.rmSync(checked,{recursive:true,force:true});
  if(splitArchives){
    const rendererPath=fs.realpathSync(webviewUnpacked);
    if(path.dirname(rendererPath)!==parent||!path.basename(rendererPath).startsWith('patch-webview-'))throw new Error('Unsafe renderer cleanup path');
    fs.rmSync(rendererPath,{recursive:true,force:true});
  }
}
