export const BACKGROUND_PREVIEW_EVENT = 'axhub:background-preview';

export function previewBackground(background, pending = true) {
  window.dispatchEvent(new CustomEvent(BACKGROUND_PREVIEW_EVENT, { detail: { background, pending } }));
}

export function createBackgroundEditor({ save, preview, onChange, onError, delay = 200 }) {
  let current, timer, revision = 0, dirty = false, disposed = false;
  let writes = Promise.resolve();
  const flush = () => {
    clearTimeout(timer);
    if (!dirty) return writes;
    const snapshot = { ...current }, savedRevision = revision;
    dirty = false;
    writes = writes.then(() => save(snapshot)).then(state => {
      if (savedRevision !== revision) return;
      current = state.background;
      if (!disposed) onChange(current);
      preview(current, false);
    }).catch(error => {
      if (savedRevision !== revision) return;
      preview(current, false);
      if (!disposed) onError(error);
    });
    return writes;
  };
  return {
    load(background) {
      if (disposed || revision !== 0) return;
      current = { ...background };
      onChange(current);
    },
    change(patch, immediate = false) {
      if (disposed || !current) return;
      current = { ...current, ...patch };
      revision++;
      dirty = true;
      onChange(current);
      preview(current, true);
      clearTimeout(timer);
      if (immediate) return flush();
      timer = setTimeout(flush, delay);
    },
    flush,
    dispose() {
      disposed = true;
      return flush();
    },
  };
}
