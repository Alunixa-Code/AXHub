import { React, h, Group, Block, Row, Button, Input, Switch } from './axhub-native-ui.js';
import { localeFor, translator } from './i18n.js';
import { createBackgroundEditor, previewBackground } from './background-state.js';
import { MediaFramingDialog } from './media-framing-dialog.js';
import { mountStartupAnimation } from './startup-animation.js';

const { useState, useEffect, useRef } = React;
const invoke = (action, data = {}) => window.axhubBridge.invoke(action, data);

function action(label, onClick) {
  return h(Button, { type: 'button', color: 'secondary', size: 'toolbar', onClick: () => Promise.resolve().then(onClick).catch(() => {}) }, label);
}

export function BackgroundSettings() {
  const tr = translator(localeFor(document.documentElement.lang || navigator.language));
  const [background, setBackground] = useState(null);
  const [error, setError] = useState('');
  const [startup, setStartup] = useState(null), [framing, setFraming] = useState(null);
  const editor = useRef(null);
  const preview = useRef(null);
  useEffect(() => {
    let active = true;
    const controller = createBackgroundEditor({
      save: next => invoke('save-background', next), preview: previewBackground,
      onChange: setBackground, onError: error => setError(error.message),
    });
    editor.current = controller;
    invoke('state').then(state => { if (active) { controller.load(state.background ?? {}); setStartup(state.startup_animation ?? {}); } })
      .catch(error => { if (active) setError(error.message); });
    return () => {
      active = false;
      preview.current?.();
      void controller.dispose();
      if (editor.current === controller) editor.current = null;
    };
  }, []);
  const update = (patch, immediate = false) => {
    setError('');
    return editor.current?.change(patch, immediate);
  };
  const saveStartup = async patch => {
    try { setError(''); const state = await invoke('save-startup-animation', patch); setStartup(state.startup_animation); return state; }
    catch (error) { setError(error.message); return null; }
  };
  if (!background) return h(Group, null, h(Group.Header, { title: tr('backgroundTitle'), subtitle: tr('backgroundSub') }));
  return h(Group, null,
    h(Group.Header, { title: tr('backgroundTitle'), subtitle: tr('backgroundSub') }),
    h(Block, null,
      h(Row, { label: tr('backgroundEnabled'), control: accessibility => h(Switch, {
        ...accessibility, checked: Boolean(background.enabled), onChange: value => update({ enabled: value }, true),
      }) }),
      h(Row, { label: tr('backgroundSource'), description: background.source_path || tr('backgroundDefault'), control:
        h('div', { className: 'flex flex-wrap items-center gap-2' }, action(tr('backgroundChoose'), async () => {
          const value = await invoke('choose-file', { kind: 'background' });
          if (value) { await update({
            fit: 'cover', scale: 1, offsetX: 0, offsetY: 0,
            source_path: value, source_type: /\.(mp4|webm|mov)$/i.test(value) ? 'video' : 'image',
            media_url: '', enabled: true,
          }, true); const state = await invoke('state'); setFraming({ kind: 'background', value: state.background }); }
        }), action(tr('backgroundClear'), () => update({ enabled: false, source_path: '', source_type: '', media_url: '' }, true))) }),
    ),
    h(Block, null,
      h(Row, { label: tr('overlayColor'), control: h(Input, { type: 'color', value: background.overlay_color, onChange: event => update({ overlay_color: event.target.value }) }) }),
      h(Row, { label: `${tr('overlayOpacity')} · ${background.overlay_opacity}%`, control: h(Input, { type: 'range', min: 0, max: 95, step: 1, value: background.overlay_opacity, onChange: event => update({ overlay_opacity: Number(event.target.value) }) }) }),
      h(Row, { label: `${tr('backgroundOpacity')} · ${background.background_opacity}%`, control: h(Input, { type: 'range', min: 0, max: 100, step: 1, value: background.background_opacity, onChange: event => update({ background_opacity: Number(event.target.value) }) }) }),
      h(Row, { label: `${tr('backgroundBlur')} · ${background.blur}px`, control: h(Input, { type: 'range', min: 0, max: 40, step: 1, value: background.blur, onChange: event => update({ blur: Number(event.target.value) }) }) }),
    ),
    h(Group.Header, { title: tr('surfaceOverlayTitle'), subtitle: tr('surfaceOverlaySub') }),
    h(Block, null,
      h(Row, { label: tr('surfaceOverlayAutomatic'), control: accessibility => h(Switch, {
        ...accessibility, checked: background.surface_overlay_color === 'auto',
        onChange: value => update({ surface_overlay_color: value ? 'auto' : '#808080' }),
      }) }),
      h(Row, { label: tr('surfaceOverlayColor'), control: accessibility => h(Input, {
        ...accessibility, type: 'color', value: background.surface_overlay_color === 'auto' ? '#808080' : background.surface_overlay_color,
        disabled: background.surface_overlay_color === 'auto',
        onChange: event => update({ surface_overlay_color: event.target.value }),
      }) }),
      h(Row, { label: `${tr('surfaceOverlayOpacity')} · ${background.surface_overlay_opacity}%`, control: accessibility => h(Input, {
        ...accessibility, type: 'range', min: 0, max: 100, step: 1, value: background.surface_overlay_opacity,
        onChange: event => update({ surface_overlay_opacity: Number(event.target.value) }),
      }) }),
    ),
    h(Row, { label: tr('mediaMuted'), control: accessibility => h(Switch, { ...accessibility, checked: background.muted !== false, onChange: muted => update({ muted }, true) }) }),
    action(tr('framingTitle'), () => setFraming({ kind: 'background', value: background })),
    h('p', { className: 'text-sm text-secondary' }, background.source_type === 'video' ? tr('backgroundVideoHint') : tr('backgroundPreview')),
    h(Group.Header, { title: tr('startupTitle'), subtitle: tr('startupHint') }),
    startup ? h(Block, null,
      h(Row, { label: tr('startupEnabled'), control: accessibility => h(Switch, { ...accessibility, checked: Boolean(startup.enabled), onChange: enabled => saveStartup({ enabled }) }) }),
      h(Row, { label: tr('backgroundSource'), description: startup.source_path || tr('backgroundDefault'), control: h('div', { className: 'flex gap-2' },
        action(tr('backgroundChoose'), async () => { const file = await invoke('choose-file', { kind: 'startup' }); if (!file) return; const state = await saveStartup({ source_path: file, enabled: true, fit:'cover',scale:1,offsetX:0,offsetY:0 }); if (state) setFraming({ kind: 'startup', value: state.startup_animation }); }),
        action(tr('backgroundClear'), () => saveStartup({ enabled: false, source_path: '' }))) }),
      h(Row, { label: tr('mediaMuted'), control: accessibility => h(Switch, { ...accessibility, checked: startup.muted !== false, onChange: muted => saveStartup({ muted }) }) }),
      startup.media_url ? action(tr('mediaPreview'), () => { preview.current?.(); preview.current = mountStartupAnimation(startup); }) : null,
      action(tr('framingTitle'), () => setFraming({ kind: 'startup', value: startup }))) : null,
    framing ? h(MediaFramingDialog, { value: framing.value, tr, onClose: () => setFraming(null), onSave: async value => {
      try { if (framing.kind === 'background') await update(value, true);
        else { const state = await invoke('save-startup-animation', value); setStartup(state.startup_animation); }
        setFraming(null); } catch (error) { setError(error.message); }
    } }) : null,
    error ? h('p', { role: 'alert', className: 'text-sm text-danger' }, error) : null,
  );
}
