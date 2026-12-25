import { parseExpressionAt } from 'acorn';
import { reasoningLabels } from '../../desktop/renderer/effort-labels.js';
import { localeFor } from '../../desktop/renderer/i18n.js';

function replace(source, from, to) {
  if (source.includes(to)) return source;
  if (source.split(from).length !== 2) throw new Error(`Native integration anchor changed: ${from.slice(0, 100)}`);
  return source.replace(from, to);
}

export function patchNativeFloatingLayers(source) {
  const start = source.indexOf('ons=({children:e,className:t,container:n,');
  const end = source.indexOf(',pns=({children:e,value:t,onChange:n,', start);
  if (start < 0 || end < 0) throw new Error('Native menu portal implementation changed');
  let menu = source.slice(start, end);
  menu = replace(menu, 'container:n??p', 'container:globalThis.axhubBridge?document.body:n??p');
  menu = replace(menu, 'container:c,children:', 'container:globalThis.axhubBridge?document.body:c,children:');
  menu = replace(menu, 'className:gl(m3.MenuList,t)', 'className:gl(m3.MenuList,t,globalThis.axhubBridge&&`axhub-menu-content`)');
  menu = replace(menu, 'className:m3.MenuList,', 'className:gl(m3.MenuList,globalThis.axhubBridge&&`axhub-menu-content`),');
  return source.slice(0, start) + menu + source.slice(end);
}

export function patchNativeEdit(source) {
  const start = source.indexOf('async function xin(');
  if (start < 0) throw new Error('Native edit handler is missing');
  const node = parseExpressionAt(source, start, { ecmaVersion: 'latest', sourceType: 'module' });
  let handler = source.slice(node.start, node.end);
  handler = replace(handler,
    'd=c.historyMode===`paginated`&&CM(e.requestClient.getAppServerVersion(),`threadRevert`)',
    'd=Boolean(globalThis.axhubBridge)&&e.hostId===`local`||c.historyMode===`paginated`&&CM(e.requestClient.getAppServerVersion(),`threadRevert`)',
  );
  handler = replace(handler,
    'o.turnId==null||p===-1||m.slice(1).some(({params:e})=>e.input.length>0)',
    'o.turnId==null||p===-1||!(globalThis.axhubBridge&&e.hostId===`local`)&&m.slice(1).some(({params:e})=>e.input.length>0)',
  );
  handler = replace(handler,
    'if(m.some(({status:e})=>e===`inProgress`))throw Error(`Cannot edit a message while a turn is in progress.`);',
    'if(m.some(({status:e})=>e===`inProgress`)){if(globalThis.axhubBridge&&e.hostId===`local`)await e.interruptConversation(t);else throw Error(`Cannot edit a message while a turn is in progress.`);}',
  );
  handler = replace(handler, 'u=l===-1?o.params.input:o.params.input.map',
    'u=l===-1?[...o.params.input,{type:`text`,text:n.message,text_elements:[]}]:o.params.input.map');
  return source.slice(0, node.start) + handler + source.slice(node.end);
}

export function patchNativeDraftBindings(source) {
  if (!source.includes('await globalThis.__axhubEnsureModel?.()')) source = replace(source,
    'async sendRequest(e,t,n){if(this.dispatchMessage==null)throw Error(`AppServerRequestClient is missing a message dispatcher`);return e===`config/read`?this.sendConfigReadRequest(t,n):this.enqueueRequest(e,t,e===`plugin/list`&&n?.timeoutMs==null?{...n,timeoutMs:Afn}:n)}',
    'async sendRequest(e,t,n){if(this.dispatchMessage==null)throw Error(`AppServerRequestClient is missing a message dispatcher`);if(globalThis.axhubBridge&&this.hostId===`local`&&e===`turn/start`)await globalThis.axhubBridge.invoke(`claim-draft`,{thread_id:t.threadId,model_id:t.model??t.collaborationMode?.settings?.model});let r=await(e===`config/read`?this.sendConfigReadRequest(t,n):this.enqueueRequest(e,t,e===`plugin/list`&&n?.timeoutMs==null?{...n,timeoutMs:Afn}:n));if(globalThis.axhubBridge&&this.hostId===`local`&&e===`thread/start`)await globalThis.axhubBridge.invoke(`register-draft`,{thread_id:r.thread.id});return r}',
  );
  source = replace(source,
    'if(globalThis.axhubBridge&&this.hostId===`local`&&e===`turn/start`)await globalThis.axhubBridge.invoke(`claim-draft`,{thread_id:t.threadId,model_id:t.model??t.collaborationMode?.settings?.model});',
    'if(globalThis.axhubBridge&&this.hostId===`local`&&e===`turn/start`){if(await globalThis.__axhubEnsureModel?.()===!1)throw Error(globalThis.__axhubSetupMessage?.()??`Add a provider and model in Settings → AXHub before sending a message.`);await globalThis.axhubBridge.invoke(`claim-draft`,{thread_id:t.threadId,model_id:t.model??t.collaborationMode?.settings?.model});}',
  );
  source = replace(source,
    'if(globalThis.axhubBridge&&this.hostId===`local`&&e===`thread/start`)await globalThis.axhubBridge.invoke(`register-draft`,{thread_id:r.thread.id});return r}',
    'if(globalThis.axhubBridge&&this.hostId===`local`&&e===`model/list`){let label=globalThis.__axhubSetupLabel?.();if(label)for(let model of r.data??[])if(model.id===`axhub-setup`)model.displayName=label;if(Array.isArray(r.data))r.data=globalThis.__axhubDisplayModels?.(r.data)??r.data}if(globalThis.axhubBridge&&this.hostId===`local`&&e===`thread/start`)await globalThis.axhubBridge.invoke(`register-draft`,{thread_id:r.thread.id});return r}',
  );
  return replace(source,
    'return i?.finish(),a}catch(e){throw i?.finish(e),e}}emitRequestStartedEvent(e)',
    'if(globalThis.axhubBridge&&this.hostId===`local`)await globalThis.axhubBridge.invoke(`register-draft`,{thread_id:a.thread.id});return i?.finish(),a}catch(e){throw i?.finish(e),e}}emitRequestStartedEvent(e)')
    .replaceAll('model_id:t.model??t.collaborationMode?.settings?.model}',
      'model_id:t.model??t.collaborationMode?.settings?.model,effort:t.effort??t.collaborationMode?.settings?.reasoning_effort}');
}

export function patchNativeActivity(source) {
  source = replace(source,
    'onNotification(e,t,n=null,r,i=Date.now()){if(this.assertActive(),this.threadExecution==null)',
    'onNotification(e,t,n=null,r,i=Date.now()){if(this.hostId===`local`)globalThis.__axhubActivity?.(e,t,i);if(this.assertActive(),this.threadExecution==null)',
  );
  source = replace(source,
    'let r=await(e===`config/read`?this.sendConfigReadRequest',
    'let axActivity=this.hostId===`local`&&e===`turn/start`?globalThis.__axhubActivity:void 0,axParams={threadId:t?.threadId};axActivity?.(`axhub/turn-sent`,axParams);let r;try{r=await(e===`config/read`?this.sendConfigReadRequest');
  return replace(source,
    'timeoutMs:Afn}:n));if(globalThis.axhubBridge&&this.hostId===`local`&&e===`model/list`)',
    'timeoutMs:Afn}:n))}catch(error){axActivity?.(`axhub/turn-send-failed`,axParams);throw error}if(globalThis.axhubBridge&&this.hostId===`local`&&e===`model/list`)');
}

export function patchSettingsRegistry(source) {
  source = replace(source, 'P=e&&owe(N??void 0)!==!1&&(y===void 0||b)',
    'P=e&&owe(N??void 0)!==!1&&(y===void 0||b)&&!(globalThis.axhubBridge&&r===`local`)');
  source = replace(source, 'I=y?.guardian_approval===!0,L;',
    'I=y?.guardian_approval===!0||Boolean(globalThis.axhubBridge&&r===`local`),L;');
  source = replace(source, 'u=owe(n??void 0)??!0,d=a||r||o,f=l.filter',
    'u=owe(n??void 0)??!0,d=a||r||o||Boolean(globalThis.axhubBridge),f=l.filter');
  source = replace(source, 'cMa=`general-settings.notifications.', 'cMa=`general-settings.axhub.notifications.');
  source = replace(source, 'fMa=[{slug:`general-settings`}', 'fMa=[{slug:`axhub`},{slug:`general-settings`}');
  source = replace(source, 'fBa={billing:gz(ECi),',
    'fBa={axhub:gz(async()=>(await import(`./axhub-settings.js`)).AxhubSettings),billing:gz(ECi),');
  source = replace(source, 'personalization:gz(', 'personalization:globalThis.axhubBridge?gz(async()=>(await import(`./axhub-local-rules.js`)).LocalRules):gz(');
  source = replace(source, 'function M6(e,t=!1,n=!1){',
    'function M6(e,t=!1,n=!1){if(e===`axhub`)return{id:`settings.section.axhub`,defaultMessage:`AXHub`};');
  source = replace(source, 'case`general-settings`:{let e;return t[17]',
    'case`axhub`:return `AXHub`;case`general-settings`:{let e;return t[17]');
  source = replace(source, 'function Csi(e,{removeXHigh:t=!1,sliderModelsConfig:n,stripGptPrefix:r=!0}={}){',
    'function Csi(e,{removeXHigh:t=!1,sliderModelsConfig:n,stripGptPrefix:r=!0}={}){if(globalThis.axhubBridge)return Asi(Esi(e,{stripGptPrefix:r}),e,r);');
  source = replace(source, 'i=e==null?`Custom`:xsi(e,{stripGptPrefix:t})',
    'i=globalThis.axhubBridge?xsi(e||n,{stripGptPrefix:t}):e==null?`Custom`:xsi(e,{stripGptPrefix:t})');
  source = replace(source, 'modelLabel:xsi(i.displayName,{stripGptPrefix:n})',
    'modelLabel:xsi(i.displayName||(globalThis.axhubBridge?i.model:i.displayName),{stripGptPrefix:n})');
  source = replace(source, 'd=a&&!u&&c!=null&&c?.requirements?.featureRequirements?.fast_mode!==!1',
    'd=Boolean(globalThis.axhubBridge&&r===`local`)||a&&!u&&c!=null&&c?.requirements?.featureRequirements?.fast_mode!==!1');
  return source;
}

export function patchLocalConfiguration(source) {
  source = replace(source, 'let ae=S==null?null:`${S}/config.toml`,oe=ne==null?ae:Qe(ne.name)',
    'let ae=S==null?null:`${S}/${globalThis.axhubBridge?`axhub.config.toml`:`config.toml`}`,oe=ne==null?ae:Qe(ne.name)');
  source = replace(source, 'o=B(x),s=m(Cn),c=m(`2106641128`),u=m(`3693343337`),d;',
    'o=B(x)||Boolean(globalThis.axhubBridge&&r===`local`),s=m(Cn)||Boolean(globalThis.axhubBridge&&r===`local`),c=m(`2106641128`)||Boolean(globalThis.axhubBridge&&r===`local`),u=m(`3693343337`)||Boolean(globalThis.axhubBridge&&r===`local`),d;');
  return source;
}

export const localSettings = [
  'axhub', 'general-settings', 'notifications', 'import', 'appearance', 'agent', 'personalization',
  'keyboard-shortcuts', 'git-settings', 'hooks-settings', 'mcp-settings', 'plugins-settings',
  'skills-settings', 'file-type-handlers', 'local-environments', 'worktrees', 'connections',
  'computer-use', 'browser-use', 'chronicle', 'appshots', 'voice', 'debug', 'archived-chats',
  'data-controls',
];

export function patchLocalSettings(source) {
  source = replace(source, 'function la(e,t){return ',
    'function la(e,t){if(e===`axhub`)return ua[`mcp-settings`];return ');
  source = replace(source, 'Dt=kr.map(e=>{let t=',
    `Dt=kr.map(e=>{if(globalThis.axhubBridge&&a&&${JSON.stringify(localSettings)}.includes(e.slug))return{section:e,visible:!0,pending:!1,error:!1};let t=`);
  source = replace(source, '!(e.slug===`mcp-settings`&&ce)',
    '!(e.slug===`mcp-settings`&&ce&&!globalThis.axhubBridge)');
  return source;
}

export function patchSettingsNavigation(source) {
  return replace(source, 'slugs:`general-settings.notifications.import.',
    'slugs:`general-settings.axhub.notifications.import.');
}

export function patchAppearanceSettings(source) {
  source = replace(source,
    'import{n as u,o as d}from"./general-settings-c429ae79df7c.js";',
    'import{n as u,o as d}from"./general-settings-c429ae79df7c.js";import{BackgroundSettings as AxhubBackgroundSettings}from"./axhub-appearance.js";');
  return replace(source,
    'children:(0,h.jsx)(u,{defaultAdvancedExpanded:a},r)',
    'children:(0,h.jsxs)(`div`,{children:[(0,h.jsx)(u,{defaultAdvancedExpanded:a},r),(0,h.jsx)(AxhubBackgroundSettings,{})]})');
}

export function patchBackgroundCsp(source) {
  let count = 0;
  const patched = source.replace(/(<meta\b[^>]*http-equiv="Content-Security-Policy"[^>]*content=")([^"]*)(")/gi, (_match, before, policy, after) => {
    count++;
    const decoded = policy.replace(/&(?:#39|#x27|apos);/gi, "'");
    const next = decoded.replace(/((?:^|;)\s*(?:img-src|media-src))\s+([^;]*)/g, (_directive, name, sources) =>
      `${name} ${sources.includes('http://127.0.0.1:*') ? sources : `${sources.trim()} http://127.0.0.1:*`}`);
    return before + next + after;
  });
  if (count !== 1) throw new Error('Expected one native webview CSP');
  return patched;
}

export function patchBackgroundResponseHeaders(source) {
  return replace(source,
    'let e=new Headers(i.headers);e.set(`Document-Policy`,`include-js-call-stacks-in-crash-reports`)',
    'let e=globalThis[Symbol.for(`org.axhub.desktop.media-headers`)]?.(i.headers)??new Headers(i.headers);e.set(`Document-Policy`,`include-js-call-stacks-in-crash-reports`)');
}

export function patchEffortPicker(source) {
  source = replace(source, 'IH=Cm({none:{id:`composer.mode.local.reasoning.none.label`',
    'IH=Cm({auto:{id:`composer.mode.local.reasoning.auto.label`,defaultMessage:`Auto`},none:{id:`composer.mode.local.reasoning.none.label`');
  source = replace(source, 'Zt=!he&&!de&&at&&nt.availableOptions.length>1',
    'Zt=Boolean(globalThis.axhubBridge)||!he&&!de&&at&&nt.availableOptions.length>1');
  source = replace(source, 'F=p&&!l?.isLocked&&l?.reasoningEffort===`ultra`',
    'F=!globalThis.axhubBridge&&p&&!l?.isLocked&&l?.reasoningEffort===`ultra`');
  source = replace(source, 'ae=N&&!j?', 'ae=!globalThis.axhubBridge&&N&&!j?');
  source = replace(source, ':ie=t[56];let ae;',
    ':ie=t[56];if(globalThis.axhubBridge&&o!=null){let axSpeed=u===`ultrafast`?{id:`serviceTier.ultrafast.label`,defaultMessage:`UltraFast`}:u!=null?{id:`serviceTier.fast.label`,defaultMessage:`Fast`}:{id:`serviceTier.standard.label`,defaultMessage:`Standard`};ie=(0,dU.jsx)(Ud.Item,{"aria-label":m.formatMessage(axSpeed),className:UH.FastModeToggle,"data-fast-mode-enabled":u!=null,"data-max-power-selection":u===`ultrafast`,"data-axhub-speed":u??`off`,onSelect:e=>{e.preventDefault(),o(u==null?`priority`:u===`ultrafast`?null:`ultrafast`)},tooltipSide:`top`,tooltipText:(0,dU.jsx)(q,{...axSpeed}),variant:`unstyled`,children:(0,dU.jsx)(`span`,{className:UH.FastModeToggleContent,children:u===`ultrafast`?(0,dU.jsx)(JH,{"aria-hidden":!0,className:UH.UltrafastIcon}):u!=null?(0,dU.jsx)(Te,{}):(0,dU.jsx)(wc,{})})})}let ae;');
  source = replace(source, 'function tU(e){let t=',
    'function tU(e){if(globalThis.axhubBridge&&!(typeof e.displayName===`string`&&e.displayName.trim()))e={...e,displayName:e.model||e.slug||``};let t=');
  source = replace(source, 'xt=Xx(je,Ae),St=',
    'xt=Xx(je,Ae),axhubModelName=globalThis.axhubBridge?xt?.displayName:ke?.displayName,St=');
  source = replace(source,
    'modelLabel:u.formatMessage({id:`composer.mode.local.model.custom`,defaultMessage:`Custom`,description:`Custom model from config`})',
    'modelLabel:globalThis.axhubBridge?Ae:u.formatMessage({id:`composer.mode.local.model.custom`,defaultMessage:`Custom`,description:`Custom model from config`})');
  source = replace(source, 't[163]!==ke?.displayName', 't[163]!==axhubModelName');
  source = replace(source, 't[163]=ke?.displayName', 't[163]=axhubModelName');
  source = replace(source, '(jt===`model`||ue?.isModelLocked===!0)&&(Mt=Ct.filter',
    '(globalThis.axhubBridge||jt===`model`||ue?.isModelLocked===!0)&&(Mt=Ct.filter');
  source = replace(source, 'skipExperimentExposure:he||jt===`model`',
    'skipExperimentExposure:Boolean(globalThis.axhubBridge)||he||jt===`model`');
  const descriptor = '{id:`composer.modelPicker.selectEffort.label`,defaultMessage:`Select effort`,description:`Placeholder shown in the Codex model picker trigger while adjusting the reasoning effort of an explicitly selected model.`}';
  const originalOpen = `openLabel:jt===\`model\`&&!he?(0,hW.jsx)(q,${descriptor}):void 0`;
  const legacyOpen = 'openLabel:jt===`model`&&!he?(0,hW.jsx)(q,{...IH[wt]}):void 0';
  if (source.includes(legacyOpen)) source = source.replace(legacyOpen, originalOpen);
  const previousLabel = '(0,hW.jsxs)(`span`,{className:`flex min-w-0 items-center gap-1`,children:[(0,hW.jsx)(tU,{model:Ae,displayName:ke?.displayName,stripGptPrefix:!0}),(0,hW.jsx)(cV,{collapse:`none`,children:(0,hW.jsx)(q,{...IH[wt]})})]})';
  const selectionLabel = previousLabel.replace('displayName:ke?.displayName', 'displayName:axhubModelName');
  const openLabel = `openLabel:globalThis.axhubBridge?${selectionLabel}:jt===\`model\`&&!he?(0,hW.jsx)(q,{...IH[wt]}):void 0`;
  const previousOpen = `openLabel:globalThis.axhubBridge?${previousLabel}:jt===\`model\`&&!he?(0,hW.jsx)(q,{...IH[wt]}):void 0`;
  if (source.includes(previousOpen)) source = source.replace(previousOpen, openLabel);
  source = replace(source, originalOpen, openLabel);
  source = replace(source, 'selectedLabel:he?(0,hW.jsxs)(`span`,{className:`flex min-w-0 items-center gap-1`',
    'selectedLabel:(globalThis.axhubBridge||he)?(0,hW.jsxs)(`span`,{className:`flex min-w-0 items-center gap-1`');
  source = replace(source,
    'children:VAe}),(0,hW.jsx)(tU,{model:Ae,displayName:ke?.displayName,stripGptPrefix:!0})',
    'children:VAe}),(0,hW.jsx)(tU,{model:Ae,displayName:axhubModelName,stripGptPrefix:!0})');
  source = replace(source, `j.formatMessage(${descriptor})`, 'j.formatMessage(IH[Ze.reasoningEffort])');
  return source;
}

export function patchEffortLocale(source, locale) {
  const efforts = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
  const labels = reasoningLabels[localeFor(locale)];
  for (const [index, effort] of efforts.entries()) {
    const key = `composer.mode.local.reasoning.${effort}.label${effort === 'low' ? '.v2' : ''}`;
    const pattern = new RegExp(`"${key.replaceAll('.', '\\.')}":\`[^\`]*\``);
    source = source.replace(pattern, `"${key}":${JSON.stringify(labels[index])}`);
  }
  return source;
}

export function patchWindowsPipe(source) {
  source=replace(source, 'return c.join(`\\\\\\\\.\\\\pipe`,`codex-ipc`)',
    'return c.join(`\\\\\\\\.\\\\pipe`,process.env.AXHUB_IPC_NAMESPACE||`axhub-desktop-ipc`)');
  source=replace(source,'let e=c.join(br(),`ipc`);','let e=c.join(process.env.AXHUB_MODE?process.env.CODEX_ELECTRON_USER_DATA_PATH||br():br(),process.env.AXHUB_MODE?`axhub-ipc`:`ipc`);');
  return replace(source,'return c.join(m.tmpdir(),`codex-ipc`,e?`ipc-${e}.sock`:`ipc.sock`)',
    'return c.join(m.tmpdir(),process.env.AXHUB_IPC_NAMESPACE||`codex-ipc`,e?`ipc-${e}.sock`:`ipc.sock`)');
}

export function patchWindowsDatabase(source) {
  source=source.replace('if(process.platform===`win32`&&process.env.AXHUB_MODE)return `axhub-desktop.db`;','if(process.env.AXHUB_MODE)return `axhub-desktop.db`;');
  if(source.includes('if(process.env.AXHUB_MODE)return `axhub-desktop.db`;'))return source;
  return replace(source, 'function sc(){let e=process.env.BUILD_FLAVOR;',
    'function sc(){if(process.env.AXHUB_MODE)return `axhub-desktop.db`;let e=process.env.BUILD_FLAVOR;');
}

export function patchWindowsTray(source) {
  source=source.replace('if(process.platform===`win32`&&process.env.AXHUB_MODE)return null;','if(process.env.AXHUB_MODE)return null;');
  if(source.includes('async function P$e(e){if(process.env.AXHUB_MODE)return null;'))return source;
  return replace(source, 'async function P$e(e){return ',
    'async function P$e(e){if(process.env.AXHUB_MODE)return null;return ');
}

export function patchLocalPlugins(source) {
  source = replace(source, 'let B=Zt(ae),V=Wt(Ei,z)',
    'let B=Zt(ae)||Boolean(globalThis.axhubBridge)&&z===`local`,V=Wt(Ei,z)||Boolean(globalThis.axhubBridge)&&z===`local`');
  source = replace(source, 'c=Wt(Ei,Gt),[l,u]=',
    'c=Wt(Ei,Gt)||Boolean(globalThis.axhubBridge)&&a===`local`,[l,u]=');
  source = replace(source, 'U=y(`1269116100`),yt=',
    'U=y(`1269116100`)&&!(globalThis.axhubBridge&&z===`local`),yt=');
  source = replace(source, '):nn==null?(0,$.jsx)(Ma,',
    '):globalThis.axhubBridge&&z===`local`?(0,$.jsx)(`p`,{className:`text-sm text-secondary`,role:`status`,children:globalThis.__axhubCloudUnavailable?.()??`OpenAI cloud connections require an OpenAI account. Local plugins, skills and MCP servers are available in their tabs.`}):nn==null?(0,$.jsx)(Ma,');
  return source;
}

export function patchLocalPluginSwitch(source) {
  return replace(source, 'if(!o?.some(b))return null;',
    'if(!o?.some(b)&&!(globalThis.axhubBridge&&i===`local`))return null;');
}

export function patchLocalFeatureSwitches(source) {
  return replace(source, 'function i(e){return e.stage===`beta`',
    'function i(e){if(globalThis.axhubBridge&&[`memories`,`multi_agent`,`plugins`,`plugin`,`workspace_dependencies`,`chronicle`].includes(e.name))return e.stage!==`removed`&&e.stage!==`deprecated`;return e.stage===`beta`');
}
