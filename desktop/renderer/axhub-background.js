import { BACKGROUND_PREVIEW_EVENT } from './background-state.js';

const LAYER_ID = 'axhub-background-layer';
const BACKGROUND_PROPERTIES = [
  '--axhub-background-opacity', '--axhub-background-blur',
  '--axhub-background-overlay-color', '--axhub-background-overlay-opacity',
  '--axhub-surface-overlay-color', '--axhub-surface-overlay-opacity',
  '--axhub-surface-text', '--axhub-surface-text-secondary',
];

function ensureLayer() {
  let layer = document.getElementById(LAYER_ID);
  if (layer) return layer;
  layer = document.createElement('div');
  layer.id = LAYER_ID;
  layer.hidden = true;
  layer.setAttribute('aria-hidden', 'true');
  const media = document.createElement('div');
  media.className = 'axhub-background-media';
  const overlay = document.createElement('div');
  overlay.className = 'axhub-background-overlay';
  layer.append(media, overlay);
  document.body.prepend(layer);
  return layer;
}

export function mountBackground() {
  if (!window.axhubBridge) return () => {};
  const layer = ensureLayer();
  const media = layer.querySelector('.axhub-background-media');
  let currentVideo = null;
  let currentImage = null;
  let focused = document.hasFocus();
  let revision = 0, previewPending = false, disposed = false;
  const clearMedia = () => {
    if (currentVideo) {
      currentVideo.pause();
      currentVideo.removeAttribute('src');
      currentVideo.load();
    }
    media.replaceChildren();
    currentVideo = null;
    currentImage = null;
  };
  const apply = state => {
    const background = state?.background ?? {};
    const active = Boolean(background.enabled && background.media_url);
    document.documentElement.classList.toggle('axhub-custom-background', active);
    layer.hidden = !active;
    if (!active) {
      clearMedia();
      for (const name of BACKGROUND_PROPERTIES) document.documentElement.style.removeProperty(name);
      return;
    }
    document.documentElement.style.setProperty('--axhub-background-opacity', `${Number(background.background_opacity ?? 100) / 100}`);
    document.documentElement.style.setProperty('--axhub-background-blur', `${Number(background.blur ?? 0)}px`);
    document.documentElement.style.setProperty('--axhub-background-overlay-color', background.overlay_color || '#000000');
    document.documentElement.style.setProperty('--axhub-background-overlay-opacity', `${Number(background.overlay_opacity ?? 42) / 100}`);
    const surfaceColor = background.surface_overlay_color;
    const customColor = /^#[\da-f]{6}$/i.test(surfaceColor ?? '');
    const rootStyle = document.documentElement.style;
    rootStyle.setProperty('--axhub-surface-overlay-opacity', `${Number(background.surface_overlay_opacity ?? 82) / 100}`);
    if (customColor) {
      rootStyle.setProperty('--axhub-surface-overlay-color', surfaceColor);
      const [r, g, b] = surfaceColor.slice(1).match(/../g).map(value => parseInt(value, 16) / 255)
        .map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
      const dark = .2126 * r + .7152 * g + .0722 * b < .179;
      rootStyle.setProperty('--axhub-surface-text', `var(--gray-fixed-${dark ? '50' : '950'})`);
      rootStyle.setProperty('--axhub-surface-text-secondary', `var(--gray-fixed-${dark ? '250' : '700'})`);
    } else {
      for (const name of ['--axhub-surface-overlay-color', '--axhub-surface-text', '--axhub-surface-text-secondary'])
        rootStyle.removeProperty(name);
    }
    if (background.source_type === 'video') {
      if (!(currentVideo instanceof HTMLVideoElement) || currentVideo.src !== background.media_url) {
        clearMedia();
        const video = document.createElement('video');
        video.className = 'axhub-background-video';
        video.src = background.media_url;
        video.autoplay = true;
        video.loop = true;
        video.muted = true;
        video.playsInline = true;
        video.setAttribute('aria-hidden', 'true');
        media.replaceChildren(video);
        currentVideo = video;
      }
      currentImage = null;
      if (document.hidden || !focused) currentVideo.pause();
      else currentVideo.play().catch(() => {});
    } else {
      if (!(currentImage instanceof HTMLImageElement) || currentImage.src !== background.media_url) {
        clearMedia();
        const image = document.createElement('img');
        image.className = 'axhub-background-image';
        image.src = background.media_url;
        image.alt = '';
        image.setAttribute('aria-hidden', 'true');
        media.replaceChildren(image);
        currentImage = image;
      }
    }
  };
  const refresh = () => {
    const requestedRevision = revision;
    return window.axhubBridge.invoke('state').then(state => {
      if (!disposed && !previewPending && requestedRevision === revision) apply(state);
    }).catch(() => {});
  };
  const onPreview = event => {
    revision++;
    previewPending = Boolean(event.detail.pending);
    apply({ background: event.detail.background });
  };
  const unsubscribe = window.axhubBridge.subscribe(() => refresh());
  const onVisibility = () => {
    if (currentVideo) {
      if (document.hidden || !focused) currentVideo.pause();
      else currentVideo.play().catch(() => {});
    }
  };
  const onFocus = () => { focused = true; onVisibility(); };
  const onBlur = () => { focused = false; onVisibility(); };
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('focus', onFocus);
  window.addEventListener('blur', onBlur);
  window.addEventListener(BACKGROUND_PREVIEW_EVENT, onPreview);
  refresh();
  return () => {
    disposed = true;
    unsubscribe();
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('focus', onFocus);
    window.removeEventListener('blur', onBlur);
    window.removeEventListener(BACKGROUND_PREVIEW_EVENT, onPreview);
    clearMedia();
    document.documentElement.classList.remove('axhub-custom-background');
    for (const name of BACKGROUND_PROPERTIES) document.documentElement.style.removeProperty(name);
    layer.remove();
  };
}
