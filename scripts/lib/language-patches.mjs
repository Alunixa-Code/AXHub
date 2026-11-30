import { parseExpressionAt } from 'acorn';

function once(source, from, to) {
  if (source.includes(to)) return source;
  if (source.split(from).length !== 2) throw new Error(`Native language anchor changed: ${from.slice(0, 100)}`);
  return source.replace(from, to);
}

export function patchNativeLocaleProvider(source) {
  const start = source.indexOf('function RYs(');
  if (start < 0) throw new Error('Native locale provider is missing');
  const node = parseExpressionAt(source, start, { ecmaVersion: 'latest', sourceType: 'module' });
  let provider = source.slice(node.start, node.end);
  provider = once(provider, 'let l=c,u=s?.get(`locale_source`,`IDE`)',
    'let l=globalThis.axhubBridge?!0:c,u=s?.get(`locale_source`,`IDE`)');
  provider = once(provider, 'let h=m,g;',
    'let h=globalThis.axhubBridge?axhubNormalizeLocale(m):m,g;');
  provider = once(provider, 'let M=j,N;t[26]',
    'let axhubEnglish=(0,VYs.useSyncExternalStore)(axhubSubscribeLanguage,axhubReadEnglishEfforts,axhubReadEnglishEfforts);let M=globalThis.axhubBridge?axhubEffortMessages(j,S,axhubEnglish):j,N;t[26]');
  source = source.slice(0, node.start) + provider + source.slice(node.end);
  const statement = 'import{subscribeLanguage as axhubSubscribeLanguage,readEnglishEfforts as axhubReadEnglishEfforts,effortMessages as axhubEffortMessages,normalizeLocale as axhubNormalizeLocale}from"./language-preferences.js";';
  return source.includes(statement) ? source : `${statement}\n${source}`;
}

export function patchNativeLanguageSettings(source) {
  source = once(source, 'r=d(`72216192`)?.get(`enable_i18n`,!0)',
    'r=globalThis.axhubBridge?!0:d(`72216192`)?.get(`enable_i18n`,!0)');
  const original = '(0,$.jsx)(sc,{})';
  const replacement = '(0,$.jsxs)($.Fragment,{children:[(0,$.jsx)(sc,{}),(0,$.jsx)(AxhubReasoningLanguage,{})]})';
  if (!source.includes(replacement)) {
    if (source.split(original).length !== 3) throw new Error('Expected two native language rows');
    source = source.replaceAll(original, replacement);
  }
  const statement = 'import{ReasoningLanguageSetting as AxhubReasoningLanguage}from"./reasoning-language-setting.js";';
  return source.includes(statement) ? source : `${statement}\n${source}`;
}

export function selectNativeLanguageBundle(names, read) {
  const candidates = names.filter(name => /^general-settings-.*\.js$/.test(name));
  const matches = candidates.filter(name => read(name).includes('settings.ide.language.description'));
  if (matches.length !== 1) throw new Error(`Expected one native language settings implementation; matched ${matches.length} of ${candidates.length} chunks`);
  return matches[0];
}
