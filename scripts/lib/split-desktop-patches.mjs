import { parse } from 'acorn';

function replaceOnce(source, original, replacement, name) {
  if (source.includes(replacement)) return source;
  if (source.split(original).length !== 2) throw new Error(`Split Desktop anchor changed: ${name}`);
  return source.replace(original, replacement);
}

const requestStart = 'async sendRequest(e,t,n,r){if(null==this.transport)throw Error("AppServerRequestClient is missing a message dispatcher");let i=n??L;';
const request = '"config/read"===e&&null==r?this.sendConfigReadRequest(t,i):this.enqueueRequest(e,t,"plugin/list"===e&&null==i.timeoutMs?{...i,timeoutMs:3e4}:i,void 0,null,r)';
const notification = 'onNotification(e,t,n=null,r,i=Date.now()){if(this.assertActive(),null==this.threadExecution)';
  const notificationV2 = 'onNotification(e,t,n=null,r,i=Date.now()){if(this.assertActive(),null==this.threadExecution)';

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
      await bridge.invoke("claim-draft",{thread_id:t.threadId,model_id:t.model??t.collaborationMode?.settings?.model});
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
    source=source.slice(0,notify)+activity+source.slice(notify+notificationV2.length);
  }
  parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
  return source;
}

const effortPatches = new Map([
  ['448563.36528c8104.js', [
    ['supportedReasoningEfforts.filter(e=>"persistent"!==e.reasoningEffort)',
      'supportedReasoningEfforts.filter(e=>Boolean(globalThis.axhubBridge)||"persistent"!==e.reasoningEffort)'],
    ['MW:function(e,t,n){var r;return o(e,t,"persistent"===n?',
      'MW:function(e,t,n){var r;return o(e,t,!globalThis.axhubBridge&&"persistent"===n?'],
    ['b4:function(e){return"persistent"!==e}',
      'b4:function(e){return Boolean(globalThis.axhubBridge)||"persistent"!==e}'],
  ]],
  ['440541.547c4916e6.js', [
    ['function k(e){let{reasoningEffort:l}=e;return"persistent"!==l}',
      'function k(e){let{reasoningEffort:l}=e;return Boolean(globalThis.axhubBridge)||"persistent"!==l}'],
    ['function c(e){let{reasoningEffort:l}=e;return"persistent"!==l}',
      'function c(e){let{reasoningEffort:l}=e;return Boolean(globalThis.axhubBridge)||"persistent"!==l}'],
  ]],
  ['970561.2d4105351c.js', [
    ['function S(e){let{reasoningEffort:o}=e;return"persistent"!==o}',
      'function S(e){let{reasoningEffort:o}=e;return Boolean(globalThis.axhubBridge)||"persistent"!==o}'],
  ]],
  ['609687.8ccf759165.js', [
    ['function W(e){return"persistent"!==e.reasoningEffort}',
      'function W(e){return Boolean(globalThis.axhubBridge)||"persistent"!==e.reasoningEffort}'],
    ['function $(e){return"persistent"!==e.reasoningEffort}',
      'function $(e){return Boolean(globalThis.axhubBridge)||"persistent"!==e.reasoningEffort}'],
  ]],
  ['729004.69b3e97eb0.js', [
    ['function Y(e){return"persistent"!==e.reasoningEffort}',
      'function Y(e){return Boolean(globalThis.axhubBridge)||"persistent"!==e.reasoningEffort}'],
    ['function $(e){return"persistent"!==e.reasoningEffort}',
      'function $(e){return Boolean(globalThis.axhubBridge)||"persistent"!==e.reasoningEffort}'],
  ]],
]);

export function prepareSplitDesktopRenderer(read) {
  return Array.from(effortPatches, ([name, replacements]) => {
    const file = `webview/assets/async/${name}`;
    let source = read(file);
    if (name.startsWith('448563.')) source = patchSplitDesktopRequests(source);
    for (const [original, replacement] of replacements) {
      source = replaceOnce(source, original, replacement, name);
    }
    parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
    return { file, source };
  });
}
