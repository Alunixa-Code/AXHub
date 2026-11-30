import { h, createRoot, Dialog, DialogPortal, DialogContent, DialogTitle, DialogDescription, Button, navigateSettings } from './axhub-native-ui.js';
import { translator, localeFor } from './i18n.js';

export function mountModelSetup() {
  let state, disposed = false, open = false, revision = 0;
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const tr = key => translator(localeFor(document.documentElement.lang || navigator.language))(key);
  const models = value => value?.selectable_models ?? value?.models ?? [];
  const local = () => !/^\/(?:remote|settings)(?:\/|$)/.test(location.hash.startsWith('#/') ? location.hash.slice(1) : location.pathname);
  function render() {
    if (disposed) return;
    root.render(h(Dialog, { open, onOpenChange: value => { open = value; render(); } },
      h(DialogPortal, { container: document.body }, h(DialogContent, { className: 'max-w-md', 'aria-describedby': 'axhub-model-setup-description' },
        h(DialogTitle, null, tr('setupRequiredTitle')),
        h(DialogDescription, { id: 'axhub-model-setup-description' }, tr('setupRequiredMessage')),
        h('div', { className: 'flex justify-end gap-2' },
          h(Button, { color: 'secondary', onClick: () => { open = false; render(); } }, tr('cancel')),
          h(Button, { color: 'primary', onClick: () => { open = false; render(); navigateSettings(); } }, tr('setupOpenSettings')))))));
  }
  function update(next) {
    state = next;
    if (models(state).length && open) { open = false; render(); }
  }
  async function refresh() {
    const current = ++revision;
    const next = await window.axhubBridge.invoke('state');
    if (!disposed && current === revision) update(next);
    return next;
  }
  function show() { if (!disposed) { open = true; render(); } }
  const ensure = async () => {
    const next = await refresh();
    if (models(next).length) return true;
    show(); return false;
  };
  const message = () => tr('setupRequiredMessage');
  const label = () => state && models(state).length === 0 ? tr('setupPlaceholder') : null;
  globalThis.__axhubEnsureModel = ensure;
  globalThis.__axhubSetupMessage = message;
  globalThis.__axhubSetupLabel = label;
  function block(event) {
    if (!local() || !state || models(state).length) return;
    const target = event.target instanceof Element ? event.target : null;
    const composer = target?.closest('[data-codex-composer-root],form');
    if (!composer?.querySelector('[contenteditable="true"][role="textbox"],[contenteditable="true"]')) return;
    const enter = event.type === 'keydown' && event.key === 'Enter' && !event.shiftKey && !event.isComposing;
    const send = event.type === 'click' && target.closest('button[type="submit"],button[data-testid="send-button"]');
    if (event.type !== 'submit' && !enter && !send) return;
    event.preventDefault(); event.stopImmediatePropagation(); show();
  }
  for (const type of ['submit', 'click', 'keydown']) document.addEventListener(type, block, true);
  const unsubscribe = window.axhubBridge.subscribe(() => { refresh().catch(() => {}); });
  const locale = new MutationObserver(() => {
    if (open) render();
    window.dispatchEvent(new Event('axhub:models-changed'));
  });
  locale.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  refresh().then(() => window.dispatchEvent(new Event('axhub:models-changed'))).catch(() => {});
  return () => {
    disposed = true; revision++; unsubscribe(); locale.disconnect(); root.unmount(); container.remove();
    for (const type of ['submit', 'click', 'keydown']) document.removeEventListener(type, block, true);
    for (const [key, value] of [['__axhubEnsureModel', ensure], ['__axhubSetupMessage', message], ['__axhubSetupLabel', label]])
      if (globalThis[key] === value) delete globalThis[key];
  };
}
