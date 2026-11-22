import { React, h, Group, Block, Row, Button, Input, Switch } from './axhub-native-ui.js';
import { localeFor, translator } from './i18n.js';

const { useState, useEffect } = React;
const invoke = (action, data = {}) => window.axhubBridge.invoke(action, data);

function action(label, onClick) {
  return h(Button, { type: 'button', color: 'secondary', size: 'toolbar', onClick: () => Promise.resolve().then(onClick).catch(() => {}) }, label);
}

export function BackgroundSettings() {
  const tr = translator(localeFor(document.documentElement.lang || navigator.language));
  const [background, setBackground] = useState(null);
  const [error, setError] = useState('');
  const refresh = () => invoke('state').then(state => setBackground(state.background ?? {})).catch(error => setError(error.message));
  useEffect(() => { refresh(); }, []);
  const update = (name, value) => setBackground(current => ({ ...current, [name]: value }));
  async function save(next = background) {
    try { await invoke('save-background', next); await refresh(); }
    catch (error) { setError(error.message); }
  }
  if (!background) return h(Group, null, h(Group.Header, { title: tr('backgroundTitle'), subtitle: tr('backgroundSub') }));
  return h(Group, null,
    h(Group.Header, { title: tr('backgroundTitle'), subtitle: tr('backgroundSub') }),
    h(Block, null,
      h(Row, { label: tr('backgroundEnabled'), control: accessibility => h(Switch, {
        ...accessibility, checked: Boolean(background.enabled), onChange: value => { update('enabled', value); save({ ...background, enabled: value }); },
      }) }),
      h(Row, { label: tr('backgroundSource'), description: background.source_path || tr('backgroundDefault'), control:
        h('div', { className: 'flex flex-wrap items-center gap-2' }, action(tr('backgroundChoose'), async () => {
          const value = await invoke('choose-file', { kind: 'background' });
          if (value) { const next = { ...background, source_path: value, enabled: true }; update('source_path', value); update('enabled', true); await save(next); }
        }), action(tr('backgroundClear'), () => save({ ...background, enabled: false, source_path: '' }))) }),
    ),
    h(Block, null,
      h(Row, { label: tr('overlayColor'), control: h(Input, { type: 'color', value: background.overlay_color, onChange: event => { const value = event.target.value; update('overlay_color', value); save({ ...background, overlay_color: value }); } }) }),
      h(Row, { label: `${tr('overlayOpacity')} · ${background.overlay_opacity}%`, control: h(Input, { type: 'range', min: 0, max: 95, step: 1, value: background.overlay_opacity, onChange: event => { const value = Number(event.target.value); update('overlay_opacity', value); save({ ...background, overlay_opacity: value }); } }) }),
      h(Row, { label: `${tr('backgroundOpacity')} · ${background.background_opacity}%`, control: h(Input, { type: 'range', min: 0, max: 100, step: 1, value: background.background_opacity, onChange: event => { const value = Number(event.target.value); update('background_opacity', value); save({ ...background, background_opacity: value }); } }) }),
      h(Row, { label: `${tr('backgroundBlur')} · ${background.blur}px`, control: h(Input, { type: 'range', min: 0, max: 40, step: 1, value: background.blur, onChange: event => { const value = Number(event.target.value); update('blur', value); save({ ...background, blur: value }); } }) }),
    ),
    h('p', { className: 'text-sm text-secondary' }, background.source_type === 'video' ? tr('backgroundVideoHint') : tr('backgroundPreview')),
    error ? h('p', { role: 'alert', className: 'text-sm text-danger' }, error) : null,
  );
}
