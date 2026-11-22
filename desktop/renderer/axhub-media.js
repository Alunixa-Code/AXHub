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
  const scan = node => {
    if (!(node instanceof Element)) return;
    for (const element of node.matches('pre,code,p') ? [node] : [...node.querySelectorAll('pre,code,p')]) {
      if (element.dataset.axhubImagegen === '1') continue;
      const result = parseImagegen(element.textContent || '');
      if (!result?.images?.length) continue;
      element.dataset.axhubImagegen = '1';
      element.replaceWith(card(result, tr));
    }
  };
  const observer = new MutationObserver(records => records.forEach(record => record.addedNodes.forEach(scan)));
  observer.observe(root, { childList: true, subtree: true });
  scan(root);
  return () => observer.disconnect();
}
