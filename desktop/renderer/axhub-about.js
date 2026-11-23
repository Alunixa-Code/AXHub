import { React, h, Group, Block, Row, Button } from './axhub-native-ui.js';

const { useState, useEffect } = React;
const invoke = (action, data = {}) => window.axhubBridge.invoke(action, data);
const actions = (...children) => h('div', { className: 'flex flex-wrap items-center gap-2' }, ...children);
const message = text => h('p', { className: 'text-sm text-secondary whitespace-pre-wrap break-words', role: 'status' }, text);

export function About({ state, tr }) {
  const [info, setInfo] = useState(null), [update, setUpdate] = useState({ status: 'idle', assets: [] });
  const [feedback, setFeedback] = useState('');
  useEffect(() => {
    let alive = true;
    invoke('about-info').then(value => {
      if (alive) { setInfo(value); setUpdate(value.update); }
    }).catch(() => { if (alive) setFeedback('updateUnavailable'); });
    const unsubscribe = window.axhubBridge.subscribe(() => {
      invoke('github-update-state').then(value => { if (alive) setUpdate(value); }).catch(() => {});
    });
    return () => { alive = false; unsubscribe(); };
  }, []);
  const button = (label, action, data = {}, props = {}) => h(Button, {
    type: 'button', color: 'secondary', size: 'toolbar', ...props,
    onClick: () => invoke(action, data).then(value => {
      if (action === 'copy-contact') setFeedback('contactCopied');
      if (action === 'check-github-update' || action === 'download-github-update') setUpdate(value);
    }).catch(() => setFeedback('updateUnavailable')),
  }, label);
  const busy = update.status === 'checking' || update.status === 'downloading';
  const statusKeys = {
    idle: 'updateIdle', checking: 'updateChecking', private: 'updatePrivate', current: 'updateCurrent',
    available: 'updateAvailable', unavailable: 'updateUnavailable', downloading: 'updateDownloading',
    downloaded: 'updateDownloaded', downloadError: 'updateDownloadError',
  };
  return h(Group, null,
    h(Group.Header, { title: tr('about'), subtitle: tr('aboutDescription') }),
    h(Block, null,
      h(Row, { label: `AXHub ${info?.version ?? state.version}`, description: tr('aboutProject'),
        control: button(tr('aboutRepository'), 'open-about-link', { kind: 'repository' }) }),
    ),
    h(Group.Header, { title: tr('githubUpdates'), subtitle: tr('githubUpdatesSub') }),
    h(Block, null,
      h(Row, { label: tr('githubUpdates'), description: tr(statusKeys[update.status] ?? 'updateUnavailable'),
        control: actions(button(tr('checkUpdates'), 'check-github-update', {}, { disabled: busy }),
          button(tr('openRelease'), 'open-about-link', { kind: 'release' })) }),
      update.latest ? h(Row, { label: tr('latestVersion'), description: update.latest, control: null }) : null,
      update.notes ? h(Row, { label: tr('releaseNotes'), variant: 'stacked',
        control: h('div', { className: 'text-sm whitespace-pre-wrap break-words max-h-64 overflow-auto' }, update.notes) }) : null,
      update.status === 'downloading' ? h('div', { className: 'flex flex-col gap-2 p-3' },
        h('progress', { max: 100, value: update.progress ?? 0, 'aria-label': tr('downloadProgress'), className: 'w-full accent-current' }),
        message(`${tr('downloadProgress')} ${update.progress ?? 0}% · ${Math.floor((update.received ?? 0) / 1024 ** 2)} / ${Math.ceil((update.total ?? 0) / 1024 ** 2)} MB`)) : null,
      ...(!['current', 'private', 'unavailable'].includes(update.status) ? update.assets ?? [] : []).map(asset => h(Row, {
        key: asset.id, label: asset.name, description: `${Math.ceil(asset.size / 1024 ** 2)} MB`,
        control: actions(button(tr('downloadUpdate'), 'download-github-update', { id: asset.id }, { disabled: busy }),
          update.status === 'downloaded' && update.asset_id === asset.id ? button(tr('showDownload'), 'show-update-download', { id: asset.id }) : null,
          update.status === 'downloaded' && update.asset_id === asset.id && /\.exe$/i.test(asset.name)
            ? button(tr('installUpdate'), 'install-github-update', { id: asset.id, message: tr('installUpdateConfirm'), confirm: tr('installUpdate'), cancel: tr('cancel') }) : null),
      })),
    ),
    h(Group.Header, { title: tr('authorContact') }),
    h('p', { className: 'text-sm font-semibold text-primary' }, tr('contactPurpose')),
    h(Block, null,
      h(Row, { label: 'Discord', description: info?.discord ?? 'https://discord.gg/Ch3spfD9',
        control: button(tr('openContact'), 'open-about-link', { kind: 'discord' }) }),
      h(Row, { label: 'QQ', description: info?.qq ?? '1093394496', control: button(tr('copyContact'), 'copy-contact') }),
    ),
    feedback ? message(tr(feedback)) : null,
    h(Group.Header, { title: tr('sponsor'), subtitle: tr('sponsorDescription') }),
    h(Block, null, h('div', { className: 'axhub-sponsors' },
      ...[['wechat.png', 'wechatSponsor'], ['alipay.jpg', 'alipaySponsor']].map(([file, key]) =>
        h('figure', { key: file }, h('img', {
          src: new URL(`./axhub-sponsor/${file}`, import.meta.url).href,
          alt: tr(key), loading: 'lazy', width: 240, height: 300,
        }), h('figcaption', { className: 'text-sm text-secondary' }, tr(key)))))),
  );
}
