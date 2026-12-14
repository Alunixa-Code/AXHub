import { reasoningLabels } from './effort-labels.js';

const listeners = new Set();
let english = false, unsubscribe, generation = 0;
const effortNames = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
const messageCache = new WeakMap();
const emptyMessages = {};

function update(state) {
  const next = state?.ui_preferences?.reasoning_labels_english === true;
  if (next === english) return;
  english = next;
  for (const callback of listeners) callback();
}

async function refresh() {
  const current = ++generation;
  const state = await globalThis.axhubBridge?.invoke('state');
  if (current === generation && listeners.size) update(state);
}

export const readEnglishEfforts = () => english;
export function normalizeLocale(locale) {
  if (typeof locale !== 'string') return locale;
  const tag = locale.trim().replaceAll('_', '-');
  const fields = tag.toLowerCase().split('-');
  if (fields[0] !== 'zh') return tag;
  if (fields.includes('hans')) return 'zh-CN';
  if (fields.includes('hk')) return 'zh-HK';
  if (fields.some(field => ['hant','tw','mo'].includes(field))) return 'zh-TW';
  return 'zh-CN';
}
export function subscribeLanguage(callback) {
  listeners.add(callback);
  if (listeners.size === 1 && globalThis.axhubBridge) {
    unsubscribe = globalThis.axhubBridge.subscribe(() => { refresh().catch(() => {}); });
    refresh().catch(() => {});
  }
  return () => {
    listeners.delete(callback);
    if (!listeners.size) { generation++; unsubscribe?.(); unsubscribe = undefined; }
  };
}

export async function saveEnglishEfforts(value) {
  const state = await globalThis.axhubBridge.invoke('save-ui-preferences', { reasoning_labels_english: Boolean(value) });
  generation++;
  update(state);
}

export function effortMessages(messages, locale, useEnglish) {
  // Keep all other host translations and actual effort IDs untouched.
  const key = String(locale).toLowerCase().replaceAll('_', '-');
  const selected = key.startsWith('zh') ? (/hant|tw|hk/.test(key) ? 'zh-TW' : 'zh-CN') : key.split('-')[0];
  const labels = useEnglish ? ['None','Minimal','Light','Medium','High','Extra high','Max','Ultra','Persistent'] : reasoningLabels[selected];
  if (!labels) return messages;
  const original = messages ?? emptyMessages;
  let variants = messageCache.get(original);
  if (!variants) { variants = new Map(); messageCache.set(original, variants); }
  const variant = `${key}:${Boolean(useEnglish)}`;
  if (variants.has(variant)) return variants.get(variant);
  const result = { ...original };
  result['composer.mode.local.reasoning.auto.label'] = useEnglish ? 'Auto' :
    ({'zh-CN':'自动','zh-TW':'自動',ja:'自動',ko:'자동',es:'Automático',fr:'Automatique',de:'Automatisch',en:'Auto'}[selected] ?? 'Auto');
  effortNames.forEach((effort, index) => {
    result[`composer.mode.local.reasoning.${effort}.label`] = labels[index];
    if (effort === 'low') result['composer.mode.local.reasoning.low.label.v2'] = labels[index];
  });
  variants.set(variant, result);
  return result;
}
