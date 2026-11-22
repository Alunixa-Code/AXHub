import { mountComposerRoute } from './composer-route.js';
import { navigateSettings } from './axhub-native-ui.js';
import { translator, localeFor } from './i18n.js';

let mounted = false;
function start() {
  if (mounted || !window.axhubBridge || !document.getElementById('root')) return false;
  mounted = true;
  globalThis.__axhubCloudUnavailable = () => translator(localeFor(document.documentElement.lang || navigator.language))('cloudUnavailable');
  const dispose = mountComposerRoute();
  const unsubscribe = window.axhubBridge.onOpenSettings(navigateSettings);
  window.addEventListener('pagehide', () => { dispose(); unsubscribe(); }, { once: true });
  return true;
}
if (!start()) {
  const observer = new MutationObserver(() => { if (start()) observer.disconnect(); });
  observer.observe(document.documentElement, { childList: true, subtree: true });
}
