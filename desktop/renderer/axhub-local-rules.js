import { React, h, Section, Group, Block, Row, Textarea, Button, Select } from './axhub-native-ui.js';
import { translator, localeFor } from './i18n.js';
const { useState, useEffect } = React;
export function LocalRules() {
  const tr = translator(localeFor(document.documentElement.lang || navigator.language));
  const [scope,setScope] = useState('global'), [content,setContent] = useState(''), [saved,setSaved] = useState(''), [pending,setPending] = useState(false), [error,setError] = useState('');
  useEffect(() => { let active = true; setPending(true);
    window.axhubBridge.invoke('read-instructions',{scope}).then(result=>{if(active){setContent(result.content);setSaved(result.content);}})
      .catch(error=>{if(active)setError(error.message);}).finally(()=>{if(active)setPending(false);}); return()=>{active=false;}; },[scope]);
  const options = ['global','codex','claude','dsh','agy'].map(value=>({value,label:value==='global'?tr('global'):value==='agy'?tr('agy'):value==='claude'?'Claude Code':value.toUpperCase()}));
  return h(Section,{title:tr('instructions'),subtitle:tr('instructionsSub')},h(Group,null,h(Block,null,
    h(Row,{label:tr('scope'),control:h(Select,{value:scope,options,disabled:pending,renderLabel:value=>options.find(option=>option.value===value)?.label,onChange:async next=>{
      if(content!==saved&&!await window.axhubBridge.invoke('confirm',{message:tr('unsavedConfirm'),confirm:tr('confirmAction'),cancel:tr('cancel')}))return;setScope(next);
    }})}),
    h(Row,{label:tr('markdown'),variant:'stacked',control:accessibility=>h(Textarea,{...accessibility,value:content,rows:14,disabled:pending,onChange:event=>setContent(event.target.value)})})),
    h(Button,{color:'primary',disabled:pending||content===saved,onClick:async()=>{setPending(true);setError('');try{await window.axhubBridge.invoke('save-instructions',{scope,content});setSaved(content);}catch(error){setError(error.message);}finally{setPending(false);}}},tr('save')),
    error?h('p',{role:'alert',className:'text-danger'},error):null));
}
