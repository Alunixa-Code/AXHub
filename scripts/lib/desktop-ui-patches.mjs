import { tokenizer } from 'acorn';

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
