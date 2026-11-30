import { localeFor, translator } from './i18n.js';

export function parseImagegen(text) {
  const start = text.indexOf('{"axhub_imagegen"');
  if (start < 0) return null;
  try { return JSON.parse(text.slice(start, text.lastIndexOf('}') + 1)); } catch { return null; }
}

function card(result, tr) {
  const wrapper = document.createElement('div');
  wrapper.className = 'axhub-imagegen-card';
  for (const image of result.images ?? []) {
    const figure = document.createElement('figure');
    const preview = document.createElement('img');
    preview.className = 'axhub-imagegen-preview';
    preview.src = image.data_url || image.url || '';
    preview.alt = result.prompt || tr('imageGenerated');
    preview.loading = 'lazy';
    preview.addEventListener('click', () => {
      const dialog = document.createElement('dialog');
      dialog.className = 'axhub-imagegen-lightbox';
      const large = document.createElement('img');
      large.src = preview.src;
      large.alt = preview.alt;
      dialog.append(large);
      dialog.addEventListener('click', () => dialog.close());
      document.body.append(dialog);
      dialog.showModal();
      dialog.addEventListener('close', () => dialog.remove(), { once: true });
    });
    const actions = document.createElement('div');
    actions.className = 'axhub-imagegen-actions';
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.textContent = tr('imageCopy');
    copy.addEventListener('click', () => window.axhubBridge.invoke('copy-image', { path: image.path })
      .catch(() => { copy.textContent = tr('imageCopyFailed'); }));
    const open = document.createElement('button');
    open.type = 'button';
    open.textContent = tr('imageOpen');
    open.addEventListener('click', () => window.axhubBridge.invoke('open-path', { path: image.path })
      .catch(() => { open.textContent = tr('imageOpenFailed'); }));
    actions.append(copy, open);
    figure.append(preview, actions);
    wrapper.append(figure);
  }
  return wrapper;
}

export function mountImagegenResults() {
  const root = document.getElementById('root');
  if (!root) return () => {};
  const tr = translator(localeFor(document.documentElement.lang || navigator.language));
  const previews = new Map();
  const scan = node => {
    if (!(node instanceof Element)) return;
    const elements = node.matches('pre,code,p') ? [node] : [...node.querySelectorAll('pre,code,p')];
    for (let element of elements) {
      if (element.closest('.axhub-imagegen-card,.axhub-imagegen-lightbox')) continue;
      if (element.matches('code') && element.closest('pre')) element = element.closest('pre');
      const text = element.textContent || '';
      const previous = previews.get(element);
      if (previous?.text === text) continue;
      const result = parseImagegen(text);
      previous?.card.remove();
      previews.delete(element);
      if (!result?.images?.length) {
        if (previous) { element.hidden = false; delete element.dataset.axhubImagegen; }
        continue;
      }
      element.dataset.axhubImagegen = '1';
      // Keep React's message node intact so streamed updates/reverts can reconcile it.
      element.hidden = true;
      const preview = card(result, tr);
      element.after(preview);
      previews.set(element, { text, card: preview });
    }
  };
  const observer = new MutationObserver(records => {
    for (const record of records) {
      record.addedNodes.forEach(scan);
      const parent = record.target instanceof Element ? record.target : record.target.parentElement;
      if (parent?.closest('pre,code,p')) scan(parent.closest('pre,code,p'));
    }
    for (const [element, preview] of previews) if (!root.contains(element)) {
      preview.card.remove(); previews.delete(element);
    }
  });
  observer.observe(root, { childList: true, characterData: true, subtree: true });
  scan(root);
  return () => {
    observer.disconnect();
    for (const [element, preview] of previews) {
      element.hidden = false; delete element.dataset.axhubImagegen; preview.card.remove();
    }
    previews.clear();
  };
}
