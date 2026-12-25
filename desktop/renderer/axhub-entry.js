import { mountComposerRoute } from './composer-route.js';
import { navigateSettings } from './axhub-native-ui.js';
import { translator, localeFor } from './i18n.js';
import { mountBackground } from './axhub-background.js';
import { mountImagegenResults } from './axhub-media.js';
import { mountStartupAnimation } from './startup-animation.js';
import { mountModelSetup } from './model-setup.js';
import { mountTurnActivity } from './turn-activity.js';
import './dictation.js';

let mounted = false;
function start() {
  if (mounted || !window.axhubBridge || !document.getElementById('root')) return false;
  mounted = true;
  if(globalThis.__axhubDesktopServices)
    globalThis.__axhubSetDesktopServices?.(globalThis.__axhubInstallMetadataServices(globalThis.__axhubDesktopServices));
  globalThis.__axhubCloudUnavailable = () => translator(localeFor(document.documentElement.lang || navigator.language))('cloudUnavailable');
  const disposeSetup = mountModelSetup();
  const disposeComposer = mountComposerRoute();
  const disposeBackground = mountBackground();
  const disposeMedia = mountImagegenResults();
  const disposeActivity = mountTurnActivity();
  const disposeStartup = mountStartupAnimation();
  const unsubscribe = window.axhubBridge.onOpenSettings(navigateSettings);
  window.addEventListener('pagehide', () => {
    disposeComposer();
    disposeSetup();
    disposeBackground();
    disposeMedia();
    disposeActivity();
    disposeStartup();
    unsubscribe();
  }, { once: true });
  return true;
}
if (!start()) {
  const observer = new MutationObserver(() => { if (start()) observer.disconnect(); });
  observer.observe(document.documentElement, { childList: true, subtree: true });
}
