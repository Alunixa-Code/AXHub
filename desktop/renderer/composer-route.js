import { translator, localeFor } from './i18n.js';
import { activeLocalThread } from './thread-route.js';

export function mountComposerRoute() {
  let state, pending = false, revision = 0, disposed = false, scheduled = false;
  const kernel = document.createElement('select');
  kernel.className = 'axhub-kernel'; kernel.name = 'axhub_composer_kernel';
  const thread = () => activeLocalThread(document.documentElement.dataset.axhubThread, location);
  const tr = key => translator(localeFor(document.documentElement.lang || navigator.language))(key);
  function place() {
    const settings = /^\/settings(?:\/|$)/.test(location.pathname);
    const editor = settings ? null : document.querySelector('#root [data-codex-composer-root] [contenteditable="true"], #root [contenteditable="true"][role="textbox"]');
    const host = editor?.closest('form') ?? editor?.closest('[data-codex-composer-root]');
    if (host && !host.contains(kernel)) host.appendChild(kernel);
    kernel.hidden = !editor || /^\/remote\//.test(location.pathname);
  }
  function render() {
    if (!state || disposed) return;
    const selected = state.sessions?.[thread()];
    const nativeModel = globalThis.__axhubNativeModels?.get(thread())?.model;
    const image = (nativeModel || selected?.model_id || state.default_model) === 'axhub-imagegen';
    kernel.replaceChildren();
    for (const [id, title] of [['', tr('modelDefault')], ['codex', 'Codex'], ['claude', 'Claude Code'], ['dsh', 'DSH'], ['agy', 'AGY (Antigravity)']]) {
      const option = document.createElement('option'); option.value = id; option.textContent = title; kernel.appendChild(option);
    }
    kernel.value = selected?.kernel ?? (!thread() ? state.default_kernel : '') ?? '';
    kernel.setAttribute('aria-label', tr('kernel'));
    kernel.disabled = pending || !(state.selectable_models ?? state.models).length || image;
    kernel.title = image ? tr('imageDirectHint') : tr('kernel');
    place();
  }
  async function refresh() {
    const current = ++revision;
    try { const next = await window.axhubBridge.invoke('state'); if (current !== revision || disposed) return; state = next; render(); }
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
    scheduled = true; queueMicrotask(() => { scheduled = false; if (!disposed) place(); });
  });
  observer.observe(document.getElementById('root'), { childList: true, subtree: true });
  const attributes = new MutationObserver(refresh);
  attributes.observe(document.documentElement, { attributes: true, attributeFilter: ['lang', 'data-axhub-thread'] });
  const unsubscribe = window.axhubBridge.subscribe(() => { window.dispatchEvent(new Event('axhub:models-changed')); refresh(); });
  window.addEventListener('popstate', refresh); window.addEventListener('hashchange', refresh);
  refresh();
  return () => {
    disposed = true; observer.disconnect(); attributes.disconnect(); unsubscribe(); kernel.remove();
    window.removeEventListener('popstate', refresh); window.removeEventListener('hashchange', refresh);
    kernel.removeEventListener('change', save);
  };
}
