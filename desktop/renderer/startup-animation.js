import { applyFraming } from './media-framing.js';
import { translator, localeFor } from './i18n.js';
export function mountStartupAnimation(previewConfig) {
  let disposed = false, stopping = false, layer, video, timeout, fade, resize;
  const stop = () => {
    clearTimeout(timeout);
    if (!layer || stopping) return;
    stopping = true;
    video?.pause(); layer.style.opacity = '0';
    fade = setTimeout(() => { layer?.remove(); layer = null; resize?.disconnect(); }, 180);
    window.removeEventListener('keydown', key);
  };
  const key = event => { if (event.key === 'Escape') stop(); };
  (previewConfig ? Promise.resolve({ startup_animation: { ...previewConfig, enabled: true } }) : window.axhubBridge.invoke('state')).then(state => {
    const config = state.startup_animation;
    if (disposed || !config?.enabled || !config.media_url) return;
    layer = document.createElement('div');
    layer.className = 'axhub-startup-animation'; layer.tabIndex = 0; layer.setAttribute('role', 'button');
    layer.setAttribute('aria-label', translator(localeFor(document.documentElement.lang || navigator.language))('cancel'));
    video = document.createElement('video'); video.src = config.media_url;
    video.muted = config.muted !== false; video.playsInline = true;
    video.addEventListener('loadedmetadata', () => { applyFraming(video, layer, config); });
    video.addEventListener('ended', stop, { once: true }); video.addEventListener('error', stop, { once: true });
    video.addEventListener('playing', () => { clearTimeout(timeout); timeout = setTimeout(stop, Math.min(120000, (Number.isFinite(video.duration) ? video.duration + 2 : 60) * 1000)); }, { once: true });
    layer.append(video); document.body.append(layer);
    layer.addEventListener('click', stop); window.addEventListener('keydown', key);
    resize = new ResizeObserver(() => { if (layer) applyFraming(video, layer, config); }); resize.observe(layer);
    timeout = setTimeout(stop, 5000);
    video.play().catch(stop);
  }).catch(() => {});
  return () => { disposed = true; stop(); clearTimeout(fade); resize?.disconnect(); window.removeEventListener('keydown', key); layer?.remove(); };
}
