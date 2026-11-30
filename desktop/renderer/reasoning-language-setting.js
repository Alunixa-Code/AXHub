import { React, h, Row, Switch } from './axhub-native-ui.js';
import { readEnglishEfforts, subscribeLanguage, saveEnglishEfforts } from './language-preferences.js';
import { localeFor, translator } from './i18n.js';

export function ReasoningLanguageSetting() {
  const checked = React.useSyncExternalStore(subscribeLanguage, readEnglishEfforts, readEnglishEfforts);
  const [locale, setLocale] = React.useState(() => document.documentElement.lang || navigator.language);
  const [pending, setPending] = React.useState(false), [error, setError] = React.useState('');
  React.useEffect(() => {
    const observer = new MutationObserver(() => setLocale(document.documentElement.lang || navigator.language));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
    return () => observer.disconnect();
  }, []);
  if (!globalThis.axhubBridge) return null;
  const tr = translator(localeFor(locale));
  return h(Row, {
    label: tr('englishEffortLabels'),
    description: error ? h('span', { role: 'alert', className: 'text-danger' }, error) : tr('englishEffortLabelsHint'),
    control: accessibility => h(Switch, {
      ...accessibility, checked, disabled: pending,
      onChange: async value => {
        setPending(true); setError('');
        try { await saveEnglishEfforts(value); }
        catch { setError(tr('interfaceSaveFailed')); }
        finally { setPending(false); }
      },
    }),
  });
}
