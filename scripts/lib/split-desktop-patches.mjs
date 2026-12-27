import fs from 'node:fs';
import path from 'node:path';
import { parse, parseExpressionAt } from 'acorn';
import {localSettings} from './desktop-integration-patches.mjs';
import {patchSplitSidebarBrand} from './desktop-ui-patches.mjs';

function replaceOnce(source, original, replacement, name) {
  if (source.includes(replacement)) return source;
  if (source.split(original).length !== 2) throw new Error(`Split Desktop anchor changed: ${name}`);
  return source.replace(original, () => replacement);
}

const requestStart = 'async sendRequest(e,t,n,r){if(null==this.transport)throw Error("AppServerRequestClient is missing a message dispatcher");let i=n??L;';
const request = '"config/read"===e&&null==r?this.sendConfigReadRequest(t,i):this.enqueueRequest(e,t,"plugin/list"===e&&null==i.timeoutMs?{...i,timeoutMs:3e4}:i,void 0,null,r)';
const notification = 'onNotification(e,t,n=null,r,i=Date.now()){if(this.assertActive(),null==this.threadExecution)';

export function patchSplitDesktopRequests(source) {
  const original = `${requestStart}return${request}}`;
  const replacement = `${requestStart}
    const bridge=this.hostId==="local"?globalThis.axhubBridge:null;
    if(!bridge)return ${request};
    const activity=e==="turn/start"?globalThis.__axhubActivity:null;
    const activityParams={threadId:t?.threadId};
    if(e==="turn/start"){
      if(await globalThis.__axhubEnsureModel?.()===false)
        throw Error(globalThis.__axhubSetupMessage?.()??"Add a provider and model in Settings → AXHub before sending a message.");
      const composer=globalThis.__axhubActiveComposer;
      const native=composer&&(composer.threadId===t.threadId||composer.threadId==="")?composer:globalThis.__axhubNativeModels?.get(t.threadId);
      const model=native?.model??t.model??t.collaborationMode?.settings?.model;
      const effort=native?.effort??t.effort??t.collaborationMode?.settings?.reasoning_effort??"auto";
      const pending=globalThis.__axhubRouteWrites?.get(t.threadId)??globalThis.__axhubRouteWrites?.get("");
      if(pending){const result=await pending;if(result.error)throw Error(result.error);}
      await bridge.invoke("claim-draft",{thread_id:t.threadId,model_id:model,effort});
      t={...t,model,effort,...(t.collaborationMode?{collaborationMode:{...t.collaborationMode,settings:{...t.collaborationMode.settings,model,reasoning_effort:effort}}}:{})};
    }
    activity?.("axhub/turn-sent",activityParams);
    let result;
    try{result=await (${request})}
    catch(error){activity?.("axhub/turn-send-failed",activityParams);throw error}
    if(e==="thread/start")await bridge.invoke("register-draft",{thread_id:result.thread.id});
    if(e==="model/list"&&Array.isArray(result.data)){
      const label=globalThis.__axhubSetupLabel?.();
      const models=result.data.map(model=>label&&model.id==="axhub-setup"?{...model,displayName:label}:model);
      return {...result,data:globalThis.__axhubDisplayModels?.(models)??models};
    }
    return result
  }`;
  source = replaceOnce(source, original, replacement, 'request dispatcher');
  source = replaceOnce(source,
    'function j({draft:e,modelSettings:t,executionLocation:n="local"}){if("cloud"===n)',
    'function j({draft:e,modelSettings:t,executionLocation:n="local"}){if(globalThis.axhubBridge&&"local"===n&&null!=t&&!t.isLoading&&null==e.model)return{...e,model:t.model,reasoningEffort:t.reasoningEffort};if("cloud"===n)',
    'native local draft model defaults');
  const notify=source.indexOf('onNotification(e,t,n=null,r,i=Date.now())');
  if(notify<0)throw new Error('Split Desktop notification handler moved');
  const activity='onNotification(e,t,n=null,r,i=Date.now()){if(this.hostId==="local"&&globalThis.axhubBridge)globalThis.__axhubActivity?.(e,t,i);if(this.assertActive(),null==this.threadExecution)';
  if(!source.slice(notify,notify+240).includes('__axhubActivity')){
    source=source.slice(0,notify)+activity+source.slice(notify+notification.length);
  }
  parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
  return source;
}

const effortPatches = new Map([
  ['186717.f64aa26a00.js', [
    ['let n=["none","minimal","low","medium","high","xhigh","max","ultra"]',
      'let n=globalThis.axhubBridge?["auto","none","minimal","low","medium","high","xhigh","max","ultra"]:["none","minimal","low","medium","high","xhigh","max","ultra"]'],
  ]],
  ['448563.36528c8104.js', [
    ['MW:function(e,t,n){var r;return o(e,t,"persistent"===n?',
      'MW:function(e,t,n){var r;return o(e,t,!globalThis.axhubBridge&&"persistent"===n?'],
    ['b4:function(e){return"persistent"!==e}',
      'b4:function(e){return Boolean(globalThis.axhubBridge)||"persistent"!==e}'],
  ]],
  ['440541.547c4916e6.js', [
    ['variant:(0,m.jI)(e.reasoningEffort),isLocked:"default"===e9&&e.model===ex',
      'variant:globalThis.axhubBridge&&e.reasoningEffort!=="persistent"?void 0:(0,m.jI)(e.reasoningEffort),isLocked:!globalThis.axhubBridge&&"default"===e9&&e.model===ex'],
    ['t1=!nR&&null!=ty&&th.availableOptions.length>1',
      't1=Boolean(globalThis.axhubBridge&&l9==="local")||!nR&&null!=ty&&th.availableOptions.length>1'],
    ['nT=(0,d.L7)((0,i.yv)(eS.pN));lE[11]',
      'nT=(0,d.L7)((0,i.yv)(eS.pN));if(globalThis.axhubBridge&&l9==="local")nT=new Set(p._.options);lE[11]'],
  ]],
  // Nine normal efforts plus the native Persistent orbit and its infinity toggle.
  ['970561.2d4105351c.js', [
    ['variant:(0,f.jI)(e.reasoningEffort),isLocked:"default"===e4&&e.model===ev',
      'variant:globalThis.axhubBridge&&e.reasoningEffort!=="persistent"?void 0:(0,f.jI)(e.reasoningEffort),isLocked:!globalThis.axhubBridge&&"default"===e4&&e.model===ev'],
    ['let n=(0,r.YK)({none:{id:"composer.mode.local.reasoning.none.label"',
      'let n=(0,r.YK)({auto:{id:"composer.mode.local.reasoning.auto.label",defaultMessage:"Auto"},none:{id:"composer.mode.local.reasoning.none.label"'],
  ]],
  ['526419.962d13c712.js', []],
  ['609687.8ccf759165.js', []],
  ['729004.69b3e97eb0.js', []],
]);

export function prepareSplitDesktopRenderer(read) {
  return Array.from(effortPatches, ([name, replacements]) => {
    const file = `webview/assets/async/${name}`;
    let source = read(file);
    if (!source.includes('composer.mode.local.reasoning.auto.label') &&
        source.includes('({none:{id:"composer.mode.local.reasoning.none.label"')) {
      source = replaceOnce(source, '({none:{id:"composer.mode.local.reasoning.none.label"',
        '({auto:{id:"composer.mode.local.reasoning.auto.label",defaultMessage:"Auto"},none:{id:"composer.mode.local.reasoning.none.label"', name);
    }
    if (name.startsWith('448563.')) source = patchSplitDesktopRequests(source);
    for (const [original, replacement] of replacements) {
      source = replaceOnce(source, original, replacement, name);
    }
    parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
    return { file, source };
  });
}

// Rspack duplicates this module in lazy chunks. Patch every copy so the first
// loaded importer cannot register an older dictionary that lacks Auto.
export function patchSplitEffortLabels(source) {
  const auto='case"auto":return e.formatMessage({id:"composer.mode.local.reasoning.auto.label",defaultMessage:"Auto"});';
  return source.replaceAll('({none:{id:"composer.mode.local.reasoning.none.label"',
    '({auto:{id:"composer.mode.local.reasoning.auto.label",defaultMessage:"Auto"},none:{id:"composer.mode.local.reasoning.none.label"')
    .replaceAll('case"none":return e.formatMessage({id:"composer.mode.local.reasoning.none.label"',
      (match,offset,input)=>input.slice(0,offset).endsWith(auto)?match:auto+match);
}

export function patchSplitSpeedPolicy(source) {
  if(!source.includes('Failed to set service tier')||source.includes('/* AXHub local speed policy */'))return source;
  const tree=parse(source,{ecmaVersion:'latest',sourceType:'module'});
  let module;
  const runtimeFunctions=[];
  const visit=node=>{
    if(!node||typeof node!=='object')return;
    if(node.type==='Property'&&(node.key.name??node.key.value)==='gAqY')module=node.value;
    if(node.type==='FunctionDeclaration'){
      const body=source.slice(node.start,node.end);
      if(body.includes('confirmedNewThreadServiceTier:')&&body.includes('serviceTierForRequest:'))runtimeFunctions.push(node);
    }
    for(const value of Object.values(node)){if(Array.isArray(value))value.forEach(visit);else if(value?.type)visit(value);}
  };
  visit(tree);
  if(!module)throw Error('Split speed policy module moved');
  let code=source.slice(module.start,module.end);
  const alias=id=>code.match(new RegExp('([\\w$]+)='+module.params[2].name+'\\("'+id+'"\\)'))?.[1];
  const fields=code.match(/availableOptions:([\w$]+),confirmedNewThreadServiceTier:[\w$]+,isLoading:([\w$]+),pendingServiceTier:[\w$]+,selectedServiceTier:([\w$]+),selectedServiceTierForModel:([\w$]+),serviceTierForRequest:([\w$]+)/);
  const runtime=code.match(/models:([\w$]+),hasManagedNewThreadSettings:[\w$]+,hostId:([\w$]+),configHostId:[\w$]+,serviceTierAccess:([\w$]+)/);
  const latest=code.match(/latestThreadServiceTier:([\w$]+),activeProfileForWrite:/)?.[1];
  const anchor=code.match(/let ([\w$]+)=([\w$]+)\?\.serviceTier\?\?null;return ([\w$]+)\[64\]/);
  const gate=code.match(/if\(!\(0,([\w$]+)\.uw\)\(([\w$]+),([\w$]+)\)\)return!1;/);
  const setterHost=code.match(/serviceTierSettings:[\w$]+,hasManagedNewThreadSettings:[\w$]+,hostId:([\w$]+),configHostId:/)?.[1];
  const saved=code.match(/savedDefaultServiceTier:([\w$]+),latestThreadServiceTier:/)?.[1];
  const draftUpdate=code.match(/let ([\w$]+)=null==([\w$]+)&&([\w$]+)&&\(([\w$]+)\|\|null!=([\w$]+)\|\|null!=([\w$]+)\.serviceTier\);/);
  const runtimeFunction=runtimeFunctions.find(node=>node.start>=module.start&&node.end<=module.end
    &&anchor&&source.slice(node.start,node.end).includes(anchor[0]));
  if(!fields||!runtime||!latest||!anchor||!gate||!setterHost||!saved||!draftUpdate||!runtimeFunction
    ||!alias('l2g8')||!alias('ER5p'))throw Error('Split speed policy bindings changed');
  const [thread,settings,draft]=runtimeFunction.params.map(parameter=>parameter.name);
  const [,options,loading,selected,forModel,forRequest]=fields;
  const [,models,host,access]=runtime;
  const pending=anchor[2];
  const policy=`/* AXHub local speed policy */if(globalThis.axhubBridge&&${host}==="local"){let axTier=(${pending}?${pending}.serviceTier:${settings}.serviceTier!==void 0?${settings}.serviceTier:${thread}==null&&${draft}!=null?${draft}.value:${latest}!==void 0?${latest}:${saved})??null;if(axTier===(0,${alias('l2g8')}.Q7)(null)||axTier==="default")axTier=null;${forRequest}=axTier;${selected}=axTier;${forModel}=()=>axTier;${options}=(0,${alias('l2g8')}.HN)((0,${alias('ER5p')}.bs)(${models},${settings}.model));${access}=true;${loading}=false}`;
  code=code.replace(anchor[0],()=>policy+anchor[0]);
  code=code.replace(gate[0],()=>`if(!(globalThis.axhubBridge&&${setterHost}==="local")&&!\(0,${gate[1]}.uw\)(${gate[2]},${gate[3]}))return!1;`);
  const [,draftFlag,draftThread,isNew,managed,account,draftState]=draftUpdate;
  code=code.replace(draftUpdate[0],()=>`/* AXHub local draft speed */let ${draftFlag}=null==${draftThread}&&${isNew}&&(globalThis.axhubBridge&&${setterHost}==="local"||${managed}||null!=${account}||null!=${draftState}.serviceTier);`);
  return source.slice(0,module.start)+code+source.slice(module.end);
}

export function patchSplitGuardianPolicy(source) {
  if(!source.includes('guardian_approval===!0')||!source.includes('isGuardianApprovalEnabledByStatsig:')||source.includes('/* AXHub local Guardian */'))return source;
  const tree=parse(source,{ecmaVersion:'latest',sourceType:'module'}),edits=[];
  const visit=node=>{
    if(!node||typeof node!=='object')return;
    if(node.type==='FunctionDeclaration'){
      const code=source.slice(node.start,node.end);
      if(code.includes('isGuardianApprovalEnabledByStatsig:')&&code.includes('guardian_approval===!0')){
        const host=code.match(/hostId:([\w$]+),cwdOverride:/)?.[1];
        const gate=code.match(/([\w$]+)=([\w$]+)\?\.guardian_approval===!0;return/);
        const pending=code.match(/isConfigDataPending:([\w$]+),isGuardianApprovalEnabledByStatsig:/)?.[1];
        if(!host||!gate||!pending)throw Error('Split Guardian bindings changed');
        const anchor=gate.index+gate[0].length-'return'.length;
        edits.push({start:node.start+anchor,end:node.start+anchor,text:`/* AXHub local Guardian */if(globalThis.axhubBridge&&${host}==="local"){${gate[1]}=true;${pending}=false}`});
      }
    }
    for(const value of Object.values(node)){if(Array.isArray(value))value.forEach(visit);else if(value?.type)visit(value);}
  };
  visit(tree);
  if(edits.length!==1)throw Error('Expected one split Guardian policy');
  for(const edit of edits.sort((a,b)=>b.start-a.start))source=source.slice(0,edit.start)+edit.text+source.slice(edit.end);
  return source;
}

export function patchSplitDictation(source) {
  let changed=false;
  const services='setAppServices:function(e){f=e}';
  if(source.includes(services)){
    source=source.replace(services,'setAppServices:function(e){f=globalThis.axhubBridge?(globalThis.__axhubInstallMetadataServices?.(e)??e):e;if(globalThis.axhubBridge)globalThis.__axhubDesktopServices=f}');
    changed=true;
  }
  if(source.includes('/* AXHub native dictation */'))return source;
  if(source.includes('dictation.chatgpt')&&source.includes('dictation.composer')){
    const gate=/return ([\w$]+)\.isLoading\?null:\1\.isCapable(?=\}\}\))/;
    if(gate.test(source)){
      source=source.replace(gate,match=>'/* AXHub native dictation */return globalThis.axhubBridge&&globalThis.__axhubLocalDictation?.()?true:'+match.slice('return '.length));
      changed=true;
    }
  }
  if(source.includes('jN:()=>')&&source.includes('getIsDictationStarting')){
    const match=source.match(/jN:\(\)=>([\w$]+)[},]/);
    if(match){
      const anchor=`function ${match[1]}(e){`;
      if(!source.includes(anchor))throw Error('Native dictation hook moved');
      source=source.replace(anchor,anchor+'/* AXHub native dictation */if(globalThis.axhubBridge&&globalThis.__axhubUseDictation)return globalThis.__axhubUseDictation(e);');
      changed=true;
    }
  }
  if(changed)parse(source,{ecmaVersion:'latest',sourceType:'module'});
  return source;
}

// These are the pinned 26.1209 Rspack modules, not the obsolete Vite exports.
export function patchSplitDesktop({ main, assets, record }) {
  const edit = (file, id, transform) => {
    const source = transform(fs.readFileSync(file, 'utf8'));
    parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
    record(file, id, source);
  };
  const once = (source, from, to) => replaceOnce(source, from, to, from.slice(0, 80));
  edit(path.join(main, 'app-server-host.js'), 'split-private-app-server-control', source =>
    `require("../../desktop/app-server-host.cjs");\n${source}`);
  edit(path.join(main, 'early-bootstrap.js'), 'split-host-startup-and-updater', source => {
    const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'script' });
    const methods = new Set(['shouldIncludeSparkle', 'shouldIncludeWindowsUpdater', 'shouldIncludeLinuxPackageUpdater', 'shouldIncludeWindowsMsixUpdater', 'shouldIncludeUpdater']);
    const edits = [];
    const visit = node => {
      if (!node || typeof node !== 'object') return;
      if (node.type === 'Property' && methods.has(node.key?.name) && node.value?.type === 'ArrowFunctionExpression')
        edits.push({ start: node.value.body.start, end: node.value.body.end });
      for (const value of Object.values(node)) {
        if (Array.isArray(value)) value.forEach(visit);
        else if (value?.type) visit(value);
      }
    };
    visit(ast);
    if (edits.length !== methods.size) throw new Error('Split host updater landmarks changed');
    for (const span of edits.sort((a, b) => b.start - a.start)) source = source.slice(0, span.start) + '!1' + source.slice(span.end);
    return once(source, '(async function(){"linux"===process.platform&&await r.app.whenReady()',
      '(async function(){await globalThis[Symbol.for("org.axhub.desktop.startup")];"linux"===process.platform&&await r.app.whenReady()');
  });
  edit(path.join(main, 'early-bootstrap-868-cd0ff5e4458dd792.js'), 'split-isolated-preferences-and-telemetry', source => {
    source = once(source, 'F:".codex-global-state.json"', 'F:"axhub.desktop-state.json"');
    source = once(source, 'g1:".codex-global-state.sqlite"', 'g1:"axhub.desktop-state.sqlite"');
    source = once(source, '(0,i.join)(t,"config.toml"),v)', '(0,i.join)(t,"axhub.config.toml"),v)');
    const start = source.indexOf('a.Ts({ipcMode:a.QU.Classic,dsn:S.dsn,');
    if (start < 0) throw new Error('Split host crash reporter moved');
    const expression = parseExpressionAt(source, start, { ecmaVersion: 'latest' });
    const call = expression.type === 'SequenceExpression' ? expression.expressions[0] : expression;
    return source.slice(0, call.start) + 'void 0' + source.slice(call.end);
  });
  edit(path.join(main,'early-bootstrap-719-53eb3f84c2a5ec2a.js'),'split-product-name',source=>once(source,
    'o.app.setName((0,Y.V)(ep))','o.app.setName("AXHub")'));
  const chunk = (name, id, transform) => edit(path.join(assets, 'async', name), id, transform);
  for (const item of prepareSplitDesktopRenderer(file => fs.readFileSync(path.join(assets, '..', '..', file), 'utf8')))
    edit(path.join(assets, '..', '..', item.file), 'split-native-request-and-persistent-effort', () => item.source);
  chunk('448563.36528c8104.js', 'split-model-catalog-and-native-i18n', source => {
    source = once(source, 'includeUltraReasoningEffort:s,models:o}){let l=[]',
      'includeUltraReasoningEffort:s,models:o,axhubAllEfforts:axhubAllEfforts=!1}){if(axhubAllEfforts){s=!0;a=new Set(o.flatMap(model=>model.supportedReasoningEfforts.map(option=>option.reasoningEffort)))}let l=[]');
    source = once(source, 'select:({data:n,isTeamCatalog:r=!1})=>', 'select:({data:n,isTeamCatalog:axhubTeam=!1})=>');
    source = once(source, 'includeUltraReasoningEffort:j,models:n}),isTeamCatalog:r}',
      'includeUltraReasoningEffort:j,models:n,axhubAllEfforts:Boolean(globalThis.axhubBridge)&&r==="local"}),isTeamCatalog:axhubTeam}');
    source = once(source, 'queryFn:async({queryKey:e,signal:t})=>{let n=null==g.getQueryData(e)',
      'queryFn:async({queryKey:e,signal:t})=>{if(globalThis.axhubBridge&&r==="local"){globalThis.__axhubModelClients??=new WeakSet;if(!globalThis.__axhubModelClients.has(g)){globalThis.__axhubModelClients.add(g);window.addEventListener("axhub:models-changed",()=>g.invalidateQueries({queryKey:["models"]}))}}let n=null==g.getQueryData(e)');
    source = once(source, 'let L=t,U=M?.get("locale_source","IDE")', 'let L=globalThis.axhubBridge?!0:t,U=M?.get("locale_source","IDE")');
    source = once(source, 'let Y=E;O[11]', 'let Y=globalThis.axhubBridge?globalThis.__axhubLanguage.normalizeLocale(E):E;O[11]');
    source = once(source, 'appUpdates:D.d',
      'appUpdates:globalThis.axhubBridge?new Proxy(D.d,{get:(target,key)=>key==="checkForUpdates"?async()=>({status:"unavailable"}):key==="installUpdate"?async()=>false:Reflect.get(target,key)}):D.d');
    const marker='appUpdate.recovery.updateChatGPT', position=source.indexOf(marker);
    if(position<0)throw new Error('Split update recovery surface moved');
    const tree=parse(source,{ecmaVersion:'latest',sourceType:'module'});
    let component;
    const findComponent=node=>{
      if(!node||typeof node!=='object')return;
      if(['FunctionDeclaration','FunctionExpression','ArrowFunctionExpression'].includes(node.type)
        &&node.start<=position&&node.end>=position&&node.body?.type==='BlockStatement'
        &&(!component||node.end-node.start<component.end-component.start))component=node;
      for(const value of Object.values(node)){
        if(Array.isArray(value))value.forEach(findComponent);
        else if(value?.type)findComponent(value);
      }
    };
    findComponent(tree);
    if(!component)throw new Error('Split update recovery component moved');
    if(!source.slice(component.body.start,component.end).includes('if(globalThis.axhubBridge)return null;'))
      source=source.slice(0,component.body.start+1)+'if(globalThis.axhubBridge)return null;'+source.slice(component.body.start+1);
    return once(source, 'let V=w;return O[26]',
      'let axEnglish=(0,l.useSyncExternalStore)(globalThis.__axhubLanguage.subscribeLanguage,globalThis.__axhubLanguage.readEnglishEfforts,globalThis.__axhubLanguage.readEnglishEfforts);let V=globalThis.axhubBridge?globalThis.__axhubLanguage.effortMessages(w,Y,axEnglish):w;return O[26]');
  });
  chunk('897228.23e5da3446.js', 'split-native-settings-registry-and-portals', source => {
    source = once(source, 'HX:[{slug:"general-settings"}', 'HX:[{slug:"axhub"},{slug:"general-settings"}');
    if (source.split('container:eB??void 0').length !== 4) throw new Error('Split menu portal sites moved');
    source = source.replaceAll('container:eB??void 0', 'container:globalThis.axhubBridge?document.body:eB??void 0');
    source = once(source, 'function es(e){let t,n,o,s,l,c=', 'function es(e){if(globalThis.axhubBridge)e={...e,container:document.body};let t,n,o,s,l,c=');
    return source;
  });
  chunk('667577.aea7d0a2b5.js', 'split-native-menu-body-portal', source => once(source,
    'container:u??U,children:', 'container:globalThis.axhubBridge?document.body:u??U,children:'));
  chunk('408819.b3c27fae58.js', 'split-native-settings-label', source => once(source,
    'function g(e,t=!1,n=!1){', 'function g(e,t=!1,n=!1){if(e==="axhub")return{id:"settings.section.axhub",defaultMessage:"AXHub"};'));
  chunk('545487.b340e25ff0.js', 'split-local-settings-capabilities', source => {
    source=once(source,'function eG(e,t){return"appshots"===e',
      'function eG(e,t){if(globalThis.axhubBridge&&e==="axhub")e="mcp-settings";return"appshots"===e');
    return once(source,'nm=f.HX.map(e=>{if(!eR',
      `nm=f.HX.map(e=>{if(globalThis.axhubBridge&&eR&&${JSON.stringify(localSettings)}.includes(e.slug))return{section:e,visible:!0,pending:!1,error:!1};if(!eR`);
  });
  chunk('610328.76ea21ce4f.js', 'split-native-settings-navigation-icon', source => {
    source = once(source,
      'eX=["general-settings","notifications"',
      'eX=["axhub","general-settings","notifications"');
    source = once(source,
      'slugs:["general-settings","appearance","accessibility"',
      'slugs:["axhub","general-settings","appearance","accessibility"');
    return once(source,
      'n=(0,eL.y)(e.slug,ee)', 'n=(0,eL.y)(e.slug==="axhub"?"mcp-settings":e.slug,ee)');
  });
  chunk('925098.35be929f0b.js', 'split-native-settings-route-and-thread', source => {
    source=patchSplitSidebarBrand(source);
    source = once(source, 'if((0,eU.Zj)("2929582856")){',
      'if(!globalThis.axhubBridge&&(0,eU.Zj)("2929582856")){');
    source = once(source, 'c={"native-companion":o,',
      'c={axhub:(0,i.e)(async()=>(await import("../axhub-settings.js")).AxhubSettings),"native-companion":o,');
    source = once(source,
      'appearance:(0,i.e)(async()=>(await Promise.all([n.e(526419),n.e(448594)]).then(()=>n("JXf1"))).AppearanceSettings)',
      'appearance:(0,i.e)(async()=>{let AxhubNative=(await Promise.all([n.e(526419),n.e(448594)]).then(()=>n("JXf1"))).AppearanceSettings,AxhubBackground=(await import("../axhub-appearance.js")).BackgroundSettings;return function AxhubAppearanceSettings(){let React=n("AApV");return React.createElement("div",{className:"axhub-appearance-page"},React.createElement(AxhubNative),React.createElement("div",{className:"axhub-appearance-extras"},React.createElement(AxhubBackground)))}})');
    source = once(source, 'personalization:(0,i.e)(async()=>',
      'personalization:globalThis.axhubBridge?(0,i.e)(async()=>(await import("../axhub-local-rules.js")).LocalRules):(0,i.e)(async()=>');
    source = once(source, '{conversationId:s}=(0,R.g)();if(a[0]',
      '{conversationId:s}=(0,R.g)();if(globalThis.axhubBridge&&document.documentElement.dataset.axhubThread!==(s??""))document.documentElement.dataset.axhubThread=s??"";if(a[0]');
    return once(source, 'return i||r?"login":e.isLoading?', 'return globalThis.axhubBridge?"app":i||r?"login":e.isLoading?');
  });
  chunk('491653.440caa1080.js','split-auto-effort-icon',source=>once(source,
    'let a={none:r.A,minimal:r.A,','let a={auto:r.A,none:r.A,minimal:r.A,'));
  chunk('491653.440caa1080.js','split-ultra-slider-effect',source=>once(source,
    'className:"Container-qxn8NG","data-keyboard-focused":eT,"data-model-picker-power-slider":""',
    'className:"Container-qxn8NG","data-keyboard-focused":eT,"data-axhub-ultra":globalThis.axhubBridge&&tC?.reasoningEffort==="ultra"?"true":void 0,"data-model-picker-power-slider":""'));
  chunk('491653.440caa1080.js','split-native-speed-cycle',source=>once(source,
    'e0=s}let e5=$&&ev&&"ultra"===eg',
    'e0=s}if(globalThis.axhubBridge&&W!=null){let axSpeed=J==="ultrafast"?{id:"serviceTier.ultrafast.label",defaultMessage:"UltraFast"}:J!=null&&J!=="default"?{id:"serviceTier.fast.label",defaultMessage:"Fast"}:{id:"serviceTier.standard.label",defaultMessage:"Standard"};e0=(0,l.jsx)(c.ms.Item,{"aria-label":em.formatMessage(axSpeed),className:ey.A.FastModeToggle,"aria-disabled":!1,"data-fast-mode-enabled":J!=null&&J!=="default","data-max-power-selection":J==="ultrafast","data-axhub-speed":J??"off",onSelect:e=>{e.preventDefault();W(J==null||J==="default"?"priority":J==="ultrafast"?null:"ultrafast")},tooltipSide:"top",tooltipText:(0,l.jsx)(o.A,{...axSpeed}),variant:"unstyled",children:(0,l.jsx)("span",{className:ey.A.FastModeToggleContent,children:J==="ultrafast"?(0,l.jsx)(eS.A,{"aria-hidden":!0,className:ey.A.UltrafastIcon}):(0,l.jsx)(J!=null&&J!=="default"?d.gti:d.h2I,{})})})}let e5=$&&ev&&"ultra"===eg'));
  chunk('526419.962d13c712.js', 'split-native-reasoning-language-setting', source => {
    source = once(source, 'if(!k)return null;M[8]', 'if(!k&&!globalThis.axhubBridge)return null;M[8]');
    source = once(source, 'updates:{section:"general-settings",id:"classic-windows-updates"',
      'updates:{section:"axhub-disabled",id:"classic-windows-updates"');
    source = once(source, 'e(h.H).isAvailable&&t.push(B.desktopBeta)',
      '!globalThis.axhubBridge&&e(h.H).isAvailable&&t.push(B.desktopBeta)');
    source = once(source, 'e(g.h0)&&t.push(B.idleUpdates)',
      '!globalThis.axhubBridge&&e(g.h0)&&t.push(B.idleUpdates)');
    source = once(source, 'e(g.uf)&&t.push(B.updatesPolicy)',
      '!globalThis.axhubBridge&&e(g.uf)&&t.push(B.updatesPolicy)');
    if (source.split('(0,s.jsx)(aG,{})').length !== 3) throw new Error('Split language rows moved');
    return source.replaceAll('(0,s.jsx)(aG,{})', '(0,s.jsxs)(s.Fragment,{children:[(0,s.jsx)(aG,{}),(0,s.jsx)(globalThis.__axhubReasoningLanguage,{})]})');
  });
  chunk('440541.547c4916e6.js', 'split-native-composer-model-binding', source => {
    source=once(source,
      'if(ta){let e=new Intl.Collator(lQ.locale,{numeric:!0,sensitivity:"base"}),l={stripGptPrefix:!lJ};oN.sort((n,t)=>e.compare((0,eC.K)(n.model.displayName,l),(0,eC.K)(t.model.displayName,l)))}',
      'if(ta&&!(globalThis.axhubBridge&&l9==="local")){let e=new Intl.Collator(lQ.locale,{numeric:!0,sensitivity:"base"}),l={stripGptPrefix:!lJ};oN.sort((n,t)=>e.compare((0,eC.K)(n.model.displayName,l),(0,eC.K)(t.model.displayName,l)))}');
    source=once(source,'if(!G||"ultra"!==l||"ultra"===V)return i(o);',
      'if(globalThis.axhubBridge&&P==="local"||!G||"ultra"!==l||"ultra"===V)return i(o);');
    source = once(source, 'k=function(e,l,n,t){let o=', 'k=async function(e,l,n,t){if(globalThis.axhubBridge&&P==="local"){if(e!==B||l!==V){let write=globalThis.axhubBridge.invoke("select",{thread_id:C??"",model_id:e,effort:l??"auto",kernel:null}).then(()=>({ok:true}),error=>({error:error.message}));globalThis.__axhubRouteWrites??=new Map;globalThis.__axhubRouteWrites.set(C??"",write);if(e!==B){let result=await write;if(result.error)throw Error(result.error)}}globalThis.__axhubNativeModels??=new Map;let previous=globalThis.__axhubNativeModels.get(C??"");globalThis.__axhubNativeModels.set(C??"",{...previous,model:e,effort:l??"auto"});globalThis.__axhubActiveComposer={threadId:C??"",model:e,effort:l??"auto"}}let o=');
    source = once(source, 'let Z=k;return I[33]',
      'let Z=k;if(globalThis.axhubBridge&&P==="local"){globalThis.__axhubNativeModels??=new Map;globalThis.__axhubNativeModels.set(C??"",{model:B,effort:V??"auto",select:e=>Z(e,V,()=>{})});globalThis.__axhubActiveComposer={threadId:C??"",model:B,effort:V??"auto"}}return I[33]');
    return once(source, 'let o=await _(e,l,t);return o&&e!==B',
      'let o=await _(e,l,t);if(o&&globalThis.axhubBridge&&P==="local")window.dispatchEvent(new Event("axhub:model-selected"));return o&&e!==B');
  });
  chunk('970561.2d4105351c.js', 'split-native-model-name-font', source => once(source,
    'l=(0,d.A)(x,p),f[6]=p',
    'l=(0,d.A)(x,p,globalThis.axhubBridge&&"axhub-model-name"),f[6]=p'));
  chunk('31059.61f719d37f.js', 'split-renderer-module-readiness', source => {
    source = once(source, 'let{initializeApp:e}=await Promise.all(',
      'let{initializeApp:e}=await (globalThis.__axhubRendererChunksReady=Promise.all(');
    return once(source, '.then(()=>t("US4D"));return e()})()', '.then(()=>t("US4D")));await globalThis.__axhubBeforeAppReady;return e()})()');
  });
}

export const splitNativeUi = `import * as runtime from './348410.b9b1b0bef0.js';
const require=runtime.__webpack_require__;
await globalThis.__axhubRendererChunksReady;
await Promise.all([361296,130032,231920,526419,667577,897228].map(id=>require.e(id)));
const React=require('AApV'), h=React.createElement;
const Section=require('jxU8').P, Group=require('BSnr').X, Block=require('ZEx5').t, Row=require('AWNZ').ic;
const Button=require('ygO2').$, Input=require('zLIa').pd, Textarea=require('zLIa').TM, Switch=require('F0xz').l;
const Menu=require('Pqk8').W1, dialog=require('t6CX');
const {Dialog,DialogContent,DialogPortal,DialogTitle,DialogDescription,DialogClose}=dialog;
function Select({options,value,onChange,renderLabel,disabled,...props}){
  return h(Menu,null,h(Menu.Trigger,null,h(Button,{type:'button',color:'secondary',size:'toolbar',disabled,...props},renderLabel?.(value)??options.find(option=>option.value===value)?.label??value)),
    h(Menu.Content,{container:document.body,align:'end','data-axhub-select':true},...options.map(option=>h(Menu.Item,{key:option.value,disabled:option.disabled,'aria-label':option.label,onSelect:()=>onChange(option.value)},option.label))));
}
const createRoot=element=>require('f45R').createRoot(element);
function navigateSettings(){require('TL6G').O1.dispatchHostMessage({type:'navigate-to-route',path:'/settings/axhub'});}
globalThis.__axhubDesktopServices=require('GaA7').appServices;
globalThis.__axhubSetDesktopServices=require('GaA7').setAppServices;
globalThis[Symbol.for('org.axhub.desktop.hostModule')]={React,Menu,Dialog};
export {React,h,Section,Group,Block,Row,Button,Input,Textarea,Select,Switch,Dialog,DialogContent,DialogPortal,DialogTitle,DialogDescription,DialogClose,createRoot,navigateSettings};
`;
