import { React, h, Group, Block, Row, Button, Input, Select, Switch } from './axhub-native-ui.js';
const { useState, useEffect, useRef } = React;
const invoke = (action, data = {}) => window.axhubBridge.invoke(action, { ...data, id: '9527code' });
export function BuiltinProviderSettings({ tr }) {
  const [state, setState] = useState(null), [user, setUser] = useState(''), [secret, setSecret] = useState('');
  const [account, setAccount] = useState(null), [tokenId, setTokenId] = useState(''), [models, setModels] = useState([]);
  const [token, setToken] = useState({ name: 'AXHub', group: '', unlimited_quota: false, remain_quota: 0, expired_time: -1 });
  const [error, setError] = useState(''), [busy, setBusy] = useState(false), [result, setResult] = useState('');
  const modelRequest = useRef(0);
  const describeError = error => {
    const status = /New API HTTP (\d{3})/.exec(error.message)?.[1];
    return status ? `${tr('builtinRequestFailed')} (HTTP ${status})` : tr('builtinRequestFailed');
  };
  async function loadModels(group) {
    const sequence = ++modelRequest.current;
    const next = await run('builtin-models', { group });
    if (next && sequence === modelRequest.current) {
      setAccount(current => ({ ...current, models: next }));
      setModels(current => current.filter(model => next.includes(model)));
    }
  }
  async function run(action, data) {
    setBusy(true); setError('');
    try { return await invoke(action, data); } catch (error) { setError(describeError(error)); return null; } finally { setBusy(false); }
  }
  useEffect(() => { let active = true;
    invoke('builtin-state').then(state => { if (active) { setState(state); setUser(state.user_id || ''); } }).catch(error => { if (active) setError(describeError(error)); });
    invoke('builtin-measure').then(state => { if (active) setState(state); }).catch(error => { if (active) setError(describeError(error)); });
    return () => { active = false; };
  }, []);
  const button = (label, onClick, disabled = false) => h(Button, { type: 'button', color: 'secondary', size: 'toolbar', disabled: busy || disabled, onClick }, label);
  const field = (label, value, onChange, type = 'text') => h(Row, { label, control: accessibility => h(Input, { ...accessibility, type, value, onChange: event => onChange(event.target.value) }) });
  const select = (label, options, value, onChange) => h(Row, { label, control: h('div', { role: 'group', 'aria-label': label }, h(Select, { value, options, renderLabel: value => options.find(option => option.value === value)?.label || value || label, onChange })) });
  const options = values => values.map(value => ({ value: String(value), label: String(value) }));
  return h(Group, null, h(Group.Header, { title: tr('builtins'), subtitle: '9527Code' }),
    h(Block, null,
      ...(state?.probes ?? []).map(probe => h(Row, { key: probe.node, label: probe.node, description: probe.ok ? `${probe.ms} ms` : tr('nodeOffline'), control: null })),
      select(tr('providerNode'), options(state?.nodes ?? []), state?.node || state?.nodes?.[0] || '', async node => {
        if (!/^\d+$/.test(user)) { setState(current => ({ ...current, node, manual: true })); return; }
        const next = await run('builtin-save', { user_id: user, node, manual: true }); if (next) setState(next);
      }),
      h(Row, { label: tr('automatic'), control: accessibility => h(Switch, { ...accessibility, checked: !state?.manual, onChange: async enabled => {
        if (!/^\d+$/.test(user)) { setState(current => ({ ...current, manual: !enabled })); return; }
        const next = await run('builtin-save', { user_id: user, node: state?.node, manual: !enabled }); if (next) setState(next);
        if (next && enabled) { const measured = await run('builtin-measure'); if (measured) setState(measured); }
      } }) }),
      button(tr('measureNodes'), async () => { const next = await run('builtin-measure'); if (next) setState(next); }),
      field(tr('providerUserId'), user, setUser), field(tr('providerAccessToken'), secret, setSecret, 'password'),
      button(tr('save'), async () => { const next = await run('builtin-save', { user_id: user, access_token: secret, node: state?.node, manual: state?.manual }); if (next) { setState(next); setSecret(''); } }, !/^\d+$/.test(user)),
      button(tr('loadAccount'), async () => { const next = await run('builtin-account'); if (next) setAccount(next); }, !state?.has_key)),
    account ? h(Block, null,
      h(Row, { label: tr('accountBalance'), description: `${account.quota ?? 0} quota`, control: null }),
      select(tr('apiToken'), account.tokens.map(item => ({ value: String(item.id), label: `${item.name} · ${item.status}` })), tokenId, id => {
        const selected = account.tokens.find(item => String(item.id) === id);
        setTokenId(id); setToken({ ...selected }); void loadModels(selected?.group || '');
      }),
      field(tr('name'), token.name || '', value => setToken(current => ({ ...current, name: value }))),
      select(tr('providerGroup'), options(Object.keys(account.groups ?? {})), token.group || '', group => { setToken(current => ({ ...current, group })); void loadModels(group); }),
      field(tr('tokenQuota'), token.remain_quota ?? 0, value => setToken(current => ({ ...current, remain_quota: Number(value) })), 'number'),
      h(Row, { label: tr('tokenUnlimited'), control: accessibility => h(Switch, { ...accessibility, checked: token.unlimited_quota === true, onChange: value => setToken(current => ({ ...current, unlimited_quota: value })) }) }),
      h(Row, { label: tr('tokenEnabled'), control: accessibility => h(Switch, { ...accessibility, checked: (token.status ?? 1) === 1, onChange: value => setToken(current => ({ ...current, status: value ? 1 : 2 })) }) }),
      button(tr('createToken'), async () => { const { id, ...newToken } = token; if (!await run('builtin-token', { token: newToken })) return; const next = await run('builtin-account'); if (next) setAccount(next); }),
      button(tr('saveToken'), async () => { if (!await run('builtin-token', { token: { ...token, id: Number(tokenId) } })) return; const next = await run('builtin-account'); if (next) setAccount(next); }, !tokenId),
      ...((Array.isArray(account.models) ? account.models : []).map(model => h(Row, { key: model, label: model,
        control: accessibility => h(Switch, { ...accessibility, checked: models.includes(model), onChange: value => setModels(current => value ? [...current, model] : current.filter(item => item !== model)) }) }))),
      button(tr('syncBuiltin'), async () => { const next = await run('builtin-sync', { token_id: tokenId, models }); if (next) setResult(tr('syncedModels').replace('{count}', next.configured)); }, !tokenId || !models.length)) : null,
    error ? h('p', { role: 'alert', className: 'text-danger' }, error) : null,
    result ? h('p', { role: 'status', className: 'text-secondary' }, result) : null);
}
