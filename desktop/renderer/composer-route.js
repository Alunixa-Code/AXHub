import { h, Select, createRoot } from './axhub-native-ui.js';
import { translator, localeFor } from './i18n.js';
import { activeLocalThread } from './thread-route.js';

export function mountComposerRoute() {
  let state, pending = false, revision = 0, disposed = false, scheduled = false;
  const kernel = document.createElement('select');
  kernel.className = 'axhub-kernel'; kernel.name = 'axhub_composer_kernel';
  const mediaControls = document.createElement('div');
  mediaControls.className = 'axhub-media-controls';
  mediaControls.hidden = true;
  const mediaRoot = createRoot(mediaControls);
  let mediaKey, modelSignature;
  let composerHost;
  const thread = () => globalThis.__axhubActiveComposer?.threadId ??
    activeLocalThread(document.documentElement.dataset.axhubThread, location);
  const tr = key => translator(localeFor(document.documentElement.lang || navigator.language))(key);
  const displayModels = rows => {
    const models = state?.selectable_models ?? [];
    const byId = new Map(models.map((value,index) => [value.id,{value,index}]));
    return [...rows].sort((a,b)=>(byId.get(a.id)?.index??Infinity)-(byId.get(b.id)?.index??Infinity)).map(row => {
      const model = byId.get(row.id)?.value;
      const kind = model?.image_generation ? 'mediaImage' : model?.video_generation ? 'mediaVideo' : '';
      return kind ? {...row,displayName:`${tr(kind)} · ${row.displayName}`} : row;
    });
  };
  globalThis.__axhubDisplayModels = displayModels;
  function place() {
    const settings = /^\/settings(?:\/|$)/.test(location.pathname);
    const editor = settings ? null : document.querySelector('#root [data-codex-composer-root] [contenteditable="true"], #root [contenteditable="true"][role="textbox"]');
    const host = editor?.closest('form') ?? editor?.closest('[data-codex-composer-root]');
    if (host && !host.contains(kernel)) host.appendChild(kernel);
    if(host&&!host.contains(mediaControls))host.appendChild(mediaControls);
    if(host)globalThis.__axhubActivityMount?.(host);
    kernel.hidden = !host || /^\/remote\//.test(location.pathname);
    if (!host) { kernel.remove(); mediaControls.remove(); }
    return host;
  }
  function render() {
    if (!state || disposed) return;
    const selected = state.sessions?.[thread()];
    const nativeModel = globalThis.__axhubNativeModels?.get(thread())?.model;
    const orderedModels = state.selectable_models ?? [];
    const chosen = orderedModels.find(model => model.id === (nativeModel || selected?.model_id || state.default_model));
    const media = chosen?.image_generation || chosen?.video_generation;
    kernel.replaceChildren();
    for (const [id, title] of [['', tr('modelDefault')], ['codex', 'Codex'], ['claude', 'Claude Code'], ['dsh', 'DSH'], ['agy', 'AGY (Antigravity)']]) {
      const option = document.createElement('option'); option.value = id; option.textContent = title; kernel.appendChild(option);
    }
    kernel.value = selected?.kernel ?? (!thread() ? state.default_kernel : '') ?? '';
    kernel.setAttribute('aria-label', tr('kernel'));
    kernel.disabled = pending || !orderedModels.length || media;
    kernel.title = media ? tr(chosen.video_generation?'videoDirectHint':'imageDirectHint') : tr('kernel');
    const host = place();
    mediaControls.hidden = !host || !media || kernel.hidden;
    if (!media || !host || kernel.hidden) {
      if (mediaKey !== undefined) { mediaKey = undefined; mediaRoot.render(null); }
      return;
    }
    const kind = chosen.video_generation ? 'video' : 'image';
    const options = state.media_generation?.options?.[kind] ?? {};
    const locale = localeFor(document.documentElement.lang || navigator.language);
    const adapter = state.media_generation?.providers?.find(value => value.id === chosen.provider_id && value.kind === kind)?.adapter;
    const forcedAsync = kind === 'video' || adapter === 'generic_async_images';
    const key = JSON.stringify([chosen.id, locale, options, adapter]);
    if (mediaKey === key) return;
    mediaKey = key;
    const auto = ['auto', tr('mediaAuto')];
    const raw = entries => entries.map(value => [value,value]);
    const values = [
      ['aspect_ratio','mediaAspectRatio',[auto,...raw(kind==='video'&&adapter==='gemini_veo'
        ?['16:9','9:16']:['1:1','16:9','9:16','4:3','3:4','3:2','2:3'])]],
      ['resolution','mediaResolution',[auto,...raw(kind==='video'
        ?adapter==='gemini_veo'?['720p','1080p','4k']:['480p','720p','1080p']
        :['1K','2K','4K'])]],
      ['quality','mediaQuality',[auto,['standard',tr('mediaStandard')],['high',tr('mediaHigh')],['hd','HD']]],
      ['mode','mediaMode',[['base64',tr('mediaBase64')],['async',tr('mediaAsync')]]],
    ];
    if(kind==='video')values.push(['duration','mediaDuration',
      (adapter==='gemini_veo'?[4,6,8]:[5,10,15,20,30,45,60]).map(value=>[String(value),`${value} s`])]);
    mediaRoot.render(values.map(([name,label,choices]) => h(Select, {
      key:name, 'aria-label':tr(label),
      disabled:name==='mode'&&forcedAsync || name==='duration'&&adapter==='gemini_veo'&&![4,6,8].includes(Number(options.duration??8)),
      options:choices.map(([value,label])=>({value,label})),
      value:name==='mode'&&forcedAsync?'async':name==='duration'
        ?String(adapter==='gemini_veo'&&options.duration===5?8:options.duration??5)
        :name==='aspect_ratio'&&kind==='video'&&adapter==='gemini_veo'&&!['auto','16:9','9:16'].includes(options.aspect_ratio??'auto')?'auto'
        :options[name]??(name==='mode'?'base64':'auto'),
      renderLabel:value=>tr(label)+': '+(choices.find(([choice])=>choice===value)?.[1]??value),
      onChange:value=>window.axhubBridge.invoke('save-media-options',{kind,[name]:value}).then(refresh)
        .catch(error=>{mediaControls.title=error.message;}),
    })));
  }
  async function refresh() {
    const current = ++revision;
    try {
      const next = await window.axhubBridge.invoke('state');
      if (current !== revision || disposed) return;
      state = next;
      const signature = JSON.stringify(next.selectable_models?.map(model=>model.id)??[]);
      if(signature!==modelSignature){modelSignature=signature;window.dispatchEvent(new Event('axhub:models-changed'));}
      render();
    }
    catch (error) { kernel.title = error.message; }
  }
  async function save() {
    if (pending || !state) return;
    const currentThread = thread();
    const nativeModel = globalThis.__axhubNativeModels?.get(currentThread)?.model;
    const model_id = nativeModel ?? state.sessions?.[currentThread]?.model_id ?? state.default_model;
    pending = true; kernel.disabled = true;
    try { await window.axhubBridge.invoke('select', { thread_id: currentThread, model_id, kernel: kernel.value || null }); kernel.title = tr('kernel'); }
    catch (error) { kernel.title = error.message; }
    finally { pending = false; await refresh(); }
  }
  kernel.addEventListener('change', save);
  const observer = new MutationObserver(() => {
    if (scheduled || disposed) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (disposed) return;
      const host = place();
      if (host !== composerHost) { composerHost = host; render(); }
    });
  });
  observer.observe(document.getElementById('root'), { childList: true, subtree: true });
  const attributes = new MutationObserver(refresh);
  attributes.observe(document.documentElement, { attributes: true, attributeFilter: ['lang', 'data-axhub-thread'] });
  const unsubscribe = window.axhubBridge.subscribe(() => { window.dispatchEvent(new Event('axhub:models-changed')); refresh(); });
  window.addEventListener('axhub:model-selected', refresh);
  window.addEventListener('popstate', refresh); window.addEventListener('hashchange', refresh);
  refresh();
  return () => {
    disposed = true; observer.disconnect(); attributes.disconnect(); unsubscribe(); kernel.remove(); mediaRoot.unmount(); mediaControls.remove();
    window.removeEventListener('axhub:model-selected', refresh);
    window.removeEventListener('popstate', refresh); window.removeEventListener('hashchange', refresh);
    kernel.removeEventListener('change', save);
    if (globalThis.__axhubDisplayModels === displayModels) delete globalThis.__axhubDisplayModels;
  };
}
