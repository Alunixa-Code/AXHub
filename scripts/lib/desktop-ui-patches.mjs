import { tokenizer, parseExpressionAt } from 'acorn';
import { gunzipSync, gzipSync } from 'node:zlib';

export function patchUnifiedSearchPlaceholder(source) {
  const original = 'unifiedSearchPlaceholder:{id:"codex.commandMenu.unifiedSearchPlaceholder",defaultMessage:"Search ChatGPT"}';
  const replacement = 'unifiedSearchPlaceholder:{id:"codex.commandMenu.unifiedSearchPlaceholder",defaultMessage:"Search AXHub"}';
  if (source.includes(replacement)) return source;
  if (!source.includes(original)) {
    if (source.includes('id:"codex.commandMenu.unifiedSearchPlaceholder"'))
      throw new Error('Unified search placeholder anchor changed');
    return source;
  }
  return source.replaceAll(original, replacement);
}

export function patchGzippedSearchLocale(bytes, keys) {
  const relevant=key=>key==='codex.commandMenu.unifiedSearchPlaceholder'
    ||key.startsWith('appServerCrash.')||key.startsWith('errorBoundary.')||key.startsWith('errorPage.');
  if(!keys.some(relevant))return null;
  const messages = JSON.parse(gunzipSync(bytes).toString('utf8'));
  if (!Array.isArray(messages) || messages.length !== keys.length)
    throw new Error('Renderer locale index is invalid');
  let changed=false;
  for(const [index,key] of keys.entries()){
    if(!relevant(key))continue;
    if(typeof messages[index]!=='string')throw new Error(`Renderer locale entry is invalid: ${key}`);
    const updated=messages[index].replaceAll('ChatGPT','AXHub');
    if(updated!==messages[index]){messages[index]=updated;changed=true;}
  }
  return changed?gzipSync(JSON.stringify(messages)):null;
}

export function patchNativeAboutAndMenu(source) {
  const split=source.includes('eUY="codex.aboutDialog.title"');
  const iconAnchor=split?'async function(e){let t="darwin"===process.platform':'async function JYe(e){';
  const iconMarker='AXHub About icon is unavailable';
  if(!source.includes(iconMarker)){
    const start=source.indexOf(iconAnchor);
    if(start<0||source.indexOf(iconAnchor,start+1)>=0)throw new Error('Native About icon loader anchor changed');
    const parsed=parseExpressionAt(source,start,{ecmaVersion:'latest'});
    const expression=parsed.type==='SequenceExpression'?parsed.expressions[0]:parsed;
    const fn=expression.type==='CallExpression'?expression.callee:expression;
    if(fn.type!=='FunctionExpression')throw new Error('Native About icon loader is not a function');
    const electron=split?'tm':'m',paths=split?'td':'b';
    const body=`{const icon=${electron}.nativeImage.createFromPath((0,${paths}.join)(${electron}.app.getAppPath(),"desktop/assets/axhub.png"));if(icon.isEmpty())throw Error("${iconMarker}");return{htmlIconDataUrl:icon.toDataURL(),windowIcon:icon}}`;
    source=source.slice(0,fn.body.start)+body+source.slice(fn.body.end);
  }
  const replacements = split?[
    [
      'f=["Powered by Codex & OWL",m].join("\\n")',
      'f=["Powered by AXHub & OWL",m].join("\\n")',
      'About dialog build label',
    ],
    [
      String.raw`\xa9 OpenAI`,
      String.raw`\xa9 Alunixa`,
      'About dialog copyright',
    ],
    [
      '...l?[eV]:[],et,{type:"separator"}',
      '...l?[eV]:[],{type:"separator"}',
      'Unused log-out menu item',
    ],
    [
      'e7.append(new tm.MenuItem(et)),',
      '',
      'Windows/Linux log-out menu insertion',
    ],
  ]:[
    ['Powered by Codex & OWL','Powered by AXHub & OWL','About dialog build label'],
    ['© OpenAI','© Alunixa','About dialog copyright'],
    ['...c?[Tt]:[],ce,{type:`separator`}','...c?[Tt]:[],{type:`separator`}','Unused log-out menu item'],
    ['Ht.append(new m.MenuItem(ce)),','','Windows/Linux log-out menu insertion'],
  ];
  for (const [original, replacement, label] of replacements) {
    if (replacement&&source.includes(replacement)) continue;
    if(!replacement&&!source.includes(original))continue;
    if (source.split(original).length !== 2)
      throw new Error(`${label} anchor changed`);
    source = source.replace(original, replacement);
  }
  return source;
}

export function patchSplitSidebarBrand(source) {
  const original='(0,r.jsx)(J,{"aria-hidden":"true",className:h,"data-no-autosize":!0})';
  const replacement='(0,r.jsx)("span",{"aria-hidden":"true",className:h,"data-no-autosize":!0,"data-axhub-wordmark":!0,style:{display:"inline-flex",alignItems:"center",fontWeight:600,lineHeight:1},children:"AXHub"})';
  if(source.includes(replacement))return source;
  if(source.split(original).length!==2)throw new Error('Split sidebar vector wordmark anchor changed');
  return source.replace(original,replacement);
}
export function patchLegacyEffortSchema(source) {
  const validate = 'function uZr(e){return e===`none`';
  const validated = 'function uZr(e){return Boolean(globalThis.axhubBridge)&&e===`auto`||e===`none`';
  if (!source.includes(validated)) {
    if (source.split(validate).length !== 2) throw new Error('Native effort validation anchor changed');
    source = source.replace(validate, validated);
  }
  const schema = 'cMt=U([`none`,`minimal`,`low`,`medium`,`high`,`xhigh`,`max`,`ultra`,`persistent`])';
  const expanded = 'cMt=U(globalThis.axhubBridge?[`auto`,`none`,`minimal`,`low`,`medium`,`high`,`xhigh`,`max`,`ultra`,`persistent`]:[`none`,`minimal`,`low`,`medium`,`high`,`xhigh`,`max`,`ultra`,`persistent`])';
  if (!source.includes(expanded)) {
    if (source.split(schema).length !== 2) throw new Error('Native effort schema anchor changed');
    source = source.replace(schema, expanded);
  }
  return source;
}

export function patchSidebarBrand(source) {
  // The native heading is a vector wordmark, not an i18n string.
  const original = '(0,g4.jsx)(Y1o,{"aria-hidden":`true`,className:`h-[1em] w-auto overflow-visible`,"data-no-autosize":!0})';
  const replacement = '(0,g4.jsx)(`span`,{"aria-hidden":`true`,className:`h-[1em] w-auto overflow-visible`,"data-no-autosize":!0,"data-axhub-wordmark":!0,children:`AXHub`})';
  if (source.includes(replacement)) return source;
  if (source.split(original).length !== 2) throw new Error('Native sidebar vector wordmark anchor changed');
  return source.replace(original, replacement);
}

export function patchNativeModels(source) {
  const projection='models:l,useHiddenModels:u}){let d=[]';
  const projectionPatched='models:l,useHiddenModels:u,axhubAllEfforts:axhubAllEfforts=!1}){if(axhubAllEfforts){s=!0;a=new Set(l.flatMap(model=>model.supportedReasoningEfforts.map(option=>option.reasoningEffort)))}let d=[]';
  if(!source.includes(projectionPatched)){
    if(source.split(projection).length!==2)throw new Error('Native reasoning catalogue projection anchor changed');
    source=source.replace(projection,projectionPatched);
  }
  const localProjection='includeUltraReasoningEffort:y,isCustomModelProvider:o,models:n,useHiddenModels:v.useHiddenModels';
  const localProjectionPatched='includeUltraReasoningEffort:y,isCustomModelProvider:o,models:n,useHiddenModels:v.useHiddenModels,axhubAllEfforts:Boolean(globalThis.axhubBridge)&&i===`local`';
  if(!source.includes(localProjectionPatched)){
    if(source.split(localProjection).length!==2)throw new Error('Native local reasoning catalogue anchor changed');
    source=source.replace(localProjection,localProjectionPatched);
  }
  const anchor='queryFn:({queryKey:e})=>{let t=d.getQueryData(e)==null?`interactive`:`background`;return o&&d.removeQueries({exact:!0,queryKey:g}),fp(f,i).sendRequest(`model/list`';
  const replacement='queryFn:({queryKey:e})=>{globalThis.__axhubModelClients??=new WeakSet;if(!globalThis.__axhubModelClients.has(d)){globalThis.__axhubModelClients.add(d);window.addEventListener(`axhub:models-changed`,()=>d.invalidateQueries({queryKey:g}))}let t=d.getQueryData(e)==null?`interactive`:`background`;return o&&d.removeQueries({exact:!0,queryKey:g}),fp(f,i).sendRequest(`model/list`';
  if(!source.includes(replacement)){
    if(source.split(anchor).length!==2)throw new Error('Native model query anchor changed');
    source=source.replace(anchor,replacement);
  }
  const selection='C=async(e,t,n)=>{Sli(l,r,e);';
  const legacySelection='C=async(e,t,n)=>{if(h.hostId===`local`&&window.axhubBridge)await window.axhubBridge.invoke(`select`,{thread_id:r??``,model_id:e,kernel:null});Sli(l,r,e);';
  const selectionPatched='C=async(e,t,n)=>{if(h.hostId===`local`&&window.axhubBridge&&e!==x.model)await window.axhubBridge.invoke(`select`,{thread_id:r??``,model_id:e,kernel:null});Sli(l,r,e);if(h.hostId===`local`)window.dispatchEvent(new Event(`axhub:model-selected`));';
  if(source.includes(legacySelection))source=source.replace(legacySelection,selectionPatched);
  if(!source.includes(selectionPatched)){
    if(source.split(selection).length!==2)throw new Error('Native model selection anchor changed');
    source=source.replace(selection,selectionPatched);
  }
  const expose='let w=C,T;n[20]!==S||n[21]!==g||n[22]!==h?';
  const exposed='let w=C;globalThis.__axhubNativeModels??=new Map;if(h.hostId===`local`)globalThis.__axhubNativeModels.set(r??``,{model:x.model,select:e=>w(e,x.reasoningEffort)});let T;n[20]!==S||n[21]!==g||n[22]!==h?';
  if(!source.includes(exposed)){
    if(source.split(expose).length!==2)throw new Error('Native composer model binding anchor changed');
    source=source.replace(expose,exposed);
  }
  const legacyEffort='kee(e)&&e!==`persistent`?[e]:[]';
  const localEffort='kee(e)&&(globalThis.axhubBridge||e!==`persistent`)?[e]:[]';
  if(!source.includes(localEffort)){
    if(source.split(legacyEffort).length!==2)throw new Error('Native persistent effort selection anchor changed');
    source=source.replace(legacyEffort,localEffort);
  }
  return source;
}
function brand(value) {
  value = value.replace(/\bChatGPT Work\b/g,'AXHub Work');
  if (/ChatGPT.{0,24}(?:problem|wrong|error|issue|遇到|问题)|(?:problem|wrong|error).{0,24}ChatGPT/i.test(value))
    value=value.replaceAll('ChatGPT','AXHub');
  if (/approval|approv|批准|审查|審查|承認|승인|aprob|autoriser|autorisation|genehmig|bestätig/i.test(value)) value = value.replace(/ChatGPT/g, 'AXHub');
  if (!value.includes('Codex') || /Codex\s+(?:Kernel|Built-in)|\b(?:kernel|harness)\b/i.test(value)) return value;
  if (/^(?:https?:\/\/|codex:\/\/|\.codex|CODEX_|\/[\w.]|[A-Z]:\\|--[a-z])/.test(value) || /^Codex\.(?:exe|app|json|toml)$/i.test(value)) return value;
  if (!/\bCodex\b/.test(value)) return value;
  return value.replace(/\bOpenAI Codex\b/g,'AXHub').replace(/\bCodex\b/g,'AXHub');
}
export function patchBrandStrings(source, json = false) {
  if(!source.includes('Codex')&&!source.includes('ChatGPT'))return source;
  if (json) {
    const value=JSON.parse(source);
    const visit=node=>{
      if(typeof node==='string')return brand(node);
      if(Array.isArray(node))return node.map(visit);
      if(node&&typeof node==='object')return Object.fromEntries(Object.entries(node).map(([key,v])=>[key,visit(v)]));
      return node;
    };
    const result=visit(value);
    return JSON.stringify(result)===JSON.stringify(value)?source:JSON.stringify(result);
  }
  const edits=[];
  for(const token of tokenizer(source,{ecmaVersion:'latest',sourceType:'module'})){
    if(token.type.label==='string'){
      const result=brand(token.value);
      if(result!==token.value)edits.push({start:token.start,end:token.end,text:JSON.stringify(result)});
    }else if(token.type.label==='template'){
      const raw=source.slice(token.start,token.end);
      const result=brand(raw);
      if(result!==raw)edits.push({start:token.start,end:token.end,text:result});
    }
  }
  for(const edit of edits.reverse())source=source.slice(0,edit.start)+edit.text+source.slice(edit.end);
  return source;
}
