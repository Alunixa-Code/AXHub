import { translator, localeFor } from './i18n.js';
import { activeLocalThread } from './thread-route.js';

export function mountComposerRoute() {
  let state, pending = false, revision = 0;
  const bar = document.createElement('div');
  bar.className = 'axhub-composer-route';
  const model = document.createElement('select');
  const kernel = document.createElement('select');
  model.name = 'axhub_composer_model'; kernel.name = 'axhub_composer_kernel';
  const status = document.createElement('span'); status.className = 'axhub-composer-status'; status.setAttribute('role', 'status');
  bar.append(model, kernel, status);
  const thread = () => activeLocalThread(document.documentElement.dataset.axhubThread, location);
  const tr = key => translator(localeFor(document.documentElement.lang || navigator.language))(key);
  function place() {
    const editor = document.querySelector('#root [contenteditable="true"][role="textbox"], #root [contenteditable="true"], #root textarea');
    const host = editor?.closest('form') ?? editor?.parentElement?.parentElement;
    if (host && !host.contains(bar)) host.appendChild(bar);
    bar.hidden = !editor || /^\/remote\//.test(location.pathname);
  }
  function render() {
    if (!state) return;
    const selected = state.sessions?.[thread()];
    const selectedId = selected?.model_id ?? state.default_model;
    model.replaceChildren();
    for (const item of state.models) {
      const option = document.createElement('option');
      const provider = state.providers.find(p => p.id === item.provider_id);
      option.value = item.id;
      option.textContent = `${item.name} · ${provider?.name ?? item.provider_id} · ${item.kernel === 'codex' ? 'Codex' : item.kernel === 'claude' ? 'Claude' : item.kernel.toUpperCase()}`;
      model.appendChild(option);
    }
    if (!state.models.length) { const option = document.createElement('option'); option.textContent = tr('noModels'); model.appendChild(option); }
    model.value = selectedId;
    model.setAttribute('aria-label', tr('selectModel'));
    kernel.setAttribute('aria-label', tr('kernel'));
    kernel.replaceChildren();
    for (const [id, title] of [['',tr('modelDefault')],['codex','Codex'],['claude','Claude'],['dsh','DSH Minimal'],['custom','Custom']]) {
      const option = document.createElement('option'); option.value = id; option.textContent = title; kernel.appendChild(option);
    }
    kernel.value = selected?.kernel ?? '';
    model.disabled = kernel.disabled = pending || !state.models.length;
    place();
  }
  async function refresh() {
    const current = ++revision;
    try { const next = await window.axhubBridge.invoke('state'); if (current !== revision) return; state = next; render(); }
    catch (error) { status.textContent = error.message; }
  }
  async function save(resetKernel) {
    if (pending) return;
    pending = true;
    const modelId = model.value, kernelId = resetKernel ? null : kernel.value || null;
    model.disabled = kernel.disabled = true;
    try {
      await window.axhubBridge.invoke('select', { thread_id: thread(), model_id: modelId, kernel: kernelId });
      if(resetKernel) {
        const host = globalThis.__axhubNativeModels?.get(thread());
        if(host && host.model !== modelId && await host.select(modelId) === false) throw new Error(tr('modelSelectionFailed'));
      }
      status.textContent = '';
      // Invalidate the host's model query as well as this lightweight control.
      window.dispatchEvent(new Event('axhub:models-changed'));
    } catch (error) { status.textContent = error.message; }
    finally { pending = false; await refresh(); }
  }
  model.addEventListener('change', () => save(true));
  kernel.addEventListener('change', () => save(false));
  let scheduled = false;
  const observer = new MutationObserver(() => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => { scheduled = false; place(); });
  });
  observer.observe(document.getElementById('root') ?? document.body, { childList: true, subtree: true });
  const attributes = new MutationObserver(refresh);
  attributes.observe(document.documentElement, { attributes: true, attributeFilter: ['lang','data-axhub-thread'] });
  const unsubscribe = window.axhubBridge.subscribe(() => {
    window.dispatchEvent(new Event('axhub:models-changed'));
    refresh();
  });
  window.addEventListener('popstate', refresh);
  window.addEventListener('hashchange', refresh);
  window.addEventListener('pagehide', () => {
    observer.disconnect(); attributes.disconnect(); unsubscribe(); bar.remove();
    window.removeEventListener('popstate', refresh); window.removeEventListener('hashchange', refresh);
  }, { once: true });
  refresh();
}
