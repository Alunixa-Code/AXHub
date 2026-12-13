import { localeFor, translator } from './i18n.js';
import { activeLocalThread } from './thread-route.js';

const itemKinds = {
  commandExecution: 'activityCommand', fileChange: 'activityWrite',
  mcpToolCall: 'activityMcp', dynamicToolCall: 'activityTool',
  webSearch: 'activitySearch', contextCompaction: 'activityCompact',
  imageGeneration: 'activityImage',
};

// Only copy identifiers into activity state. Never retain arguments, command
// lines, paths (except the basename of a skill), request bodies, or tool output.
export function activityIdentifier(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > 72 || !/^[\p{L}\p{N}_. -]+$/u.test(text) ||
      /\b(?:gh[pousr]_|github_pat_|(?:sk|cf[au]t)[-_])|[a-z0-9_-]{24,}/i.test(text)) return '';
  return text;
}

function describe(item) {
  if (!item || !Object.hasOwn(itemKinds, item.type)) return null;
  const name = activityIdentifier(item.toolName ?? item.tool_name ?? item.tool ?? item.name);
  const namespace = activityIdentifier(item.serverName ?? item.server_name ?? item.server ?? item.namespace);
  const paths = [
    item.arguments?.file_path, item.arguments?.path, item.arguments?.notebook_path,
    item.script_path, ...(item.commandActions ?? []).map(action => action.path),
  ];
  for (const value of paths) {
    if (typeof value !== 'string') continue;
    const skill = /(?:^|[\\/])skills[\\/]([^\\/]+)[\\/]SKILL\.md$/i.exec(value)?.[1];
    if (skill && activityIdentifier(skill)) return { kind: 'activitySkill', name: activityIdentifier(skill) };
  }
  if (item.type === 'commandExecution') {
    const action = item.commandActions?.[0]?.type;
    const executable = typeof item.command?.[0] === 'string'
      ? activityIdentifier(item.command[0].split(/[\\/]/).pop()) : '';
    return {
      kind: action === 'read' ? 'activityRead' : action === 'search' ? 'activitySearch' : itemKinds[item.type],
      name: executable,
    };
  }
  return {
    kind: name === 'imagegen' ? 'activityImage' : name === 'video_gen' ? 'activityVideo' : itemKinds[item.type],
    name: [namespace, name].filter(Boolean).join(' / '),
  };
}

export function createTurnActivity() {
  const threads = new Map();
  const pending = new Map();
  const add = (turn, id, view, now) => {
    const entry = { id, started: now, updated: now, ...view, ended: null };
    turn.steps.set(id, entry);
    // Bound completed history without dropping active concurrent steps.
    if (turn.steps.size > 80) {
      const oldest = [...turn.steps.values()].find(step => step.ended != null);
      if (oldest) turn.steps.delete(oldest.id);
    }
    return entry;
  };
  function accept(method, params, now = Date.now()) {
    const { threadId, turnId, turn: data, item } = params ?? {};
    if (typeof threadId !== 'string' || !threadId) return;
    if (method === 'turn/started' || method === 'axhub/turn-sent') {
      let turn = threads.get(threadId);
      if (!turn || turn.ended != null || (data?.id && turn.id && data.id !== turn.id)) {
        turn = { started: now, ended: null, id: data?.id, steps: new Map(), inferred: 0 };
        threads.delete(threadId); threads.set(threadId, turn);
        if (threads.size > 64) threads.delete(threads.keys().next().value);
        if (pending.has(threadId)) {
          for (const event of pending.get(threadId)) add(turn,event.id,{
            kind:event.kind,phase:event.phase,name:event.name,
          },event.started);
          pending.delete(threadId);
        } else add(turn, 'request:0', { kind: 'activityRequest', name: '' }, now);
      } else if (data?.id) turn.id = data.id;
      return;
    }
    const turn = threads.get(threadId);
    if(method==='axhub/activity'&&(!turn || turn.ended != null)){
      if(params.phase==='end'){
        const events=pending.get(threadId)?.filter(event=>event.id!==params.id);
        if(events?.length)pending.set(threadId,events);else pending.delete(threadId);
      }else if(params.phase==='start'&&['activityRequest','activityImage','activityVideo'].includes(params.kind)&&typeof params.id==='string'){
        const events=pending.get(threadId)??[];
        events.push({id:params.id,kind:params.kind,phase:'start',started:now,
          name:[activityIdentifier(params.provider),activityIdentifier(params.model)].filter(Boolean).join(' / ')});
        pending.set(threadId,events.slice(-8));
        if(pending.size>64)pending.delete(pending.keys().next().value);
      }
      return;
    }
    if (!turn || turn.ended != null || ((turnId ?? data?.id) && turn.id && (turnId ?? data.id) !== turn.id)) return;
    if (method === 'turn/completed' || method === 'axhub/turn-send-failed') {
      turn.ended = now;
      for (const step of turn.steps.values()) step.ended ??= now;
      return;
    }
    if (method === 'axhub/activity') {
      if (!['activityRequest', 'activityImage', 'activityVideo'].includes(params.kind) || typeof params.id !== 'string') return;
      const current = turn.steps.get(params.id);
      if (params.phase === 'end') { if (current) current.ended ??= now; return; }
      const replaceRequest = params.phase === 'start' && current?.id.startsWith('request:');
      if (params.phase === 'polling' || !current || replaceRequest) {
        for (const step of turn.steps.values()) if (step.id.startsWith('request:')) step.ended ??= now;
        if (current && !replaceRequest) {
          current.phase = 'polling'; current.started = now; current.updated = now;
        } else add(turn, params.id, { kind: params.kind, phase: params.phase,
          name: [activityIdentifier(params.provider), activityIdentifier(params.model)].filter(Boolean).join(' / ') }, now);
      }
      return;
    }
    if (method !== 'item/started' && method !== 'item/completed') return;
    const view = describe(item);
    if (!view || typeof item.id !== 'string') return;
    let step = turn.steps.get(item.id);
    if (method === 'item/started' && !step) {
      for (const pending of turn.steps.values()) if (pending.id.startsWith('request:')) pending.ended ??= now;
      step = add(turn, item.id, view, now);
    } else if (method === 'item/completed' && step && step.ended == null) {
      step.ended = now;
      if (![...turn.steps.values()].some(entry => entry.ended == null))
        add(turn, `request:${++turn.inferred}`, { kind: 'activityRequest', name: '' }, now);
    }
  }
  return { accept, get: threadId => threads.get(threadId) };
}

export function mountTurnActivity() {
  const state = createTurnActivity();
  const bars = new Map();
  const elapsed = (start, end) => Math.floor(Math.max(0, end - start) / 1000);
  let timer;
  function refresh() {
    const now = Date.now();
    const thread = activeLocalThread(document.documentElement.dataset.axhubThread, location);
    const turn = state.get(thread);
    const tr = translator(localeFor(document.documentElement.lang || navigator.language));
    const seconds = value => tr('activitySeconds').replace('{seconds}', String(value));
    for (const [host, bar] of bars) {
      if (!host.isConnected) { bars.delete(host); continue; }
      const visible = Boolean(turn && turn.ended == null);
      bar.details.hidden = !visible;
      host.classList.toggle('axhub-activity-active', visible);
      if (!visible) continue;
      if (bar.turn !== turn) { bar.details.open = false; bar.turn = turn; }
      const steps = [...turn.steps.values()];
      const current = steps.filter(step => step.ended == null).sort((a, b) => b.updated - a.updated)[0];
      const stage = current?.phase === 'polling' ? tr('activityPolling') : tr(current?.kind || 'activityRequest');
      const summary = `${tr('activityThinking')} · ${stage} ${seconds(elapsed(current?.updated ?? turn.started, now))} · ${tr('activityTotal').replace('{time}', seconds(elapsed(turn.started, now)))}`;
      if (bar.summary.textContent !== summary) bar.summary.textContent = summary;
      if (bar.details.open) {
        const history = steps.map(step => {
          const name = step.name ? `: ${step.name}` : '';
          const status = step.ended != null ? ` · ${tr('activityDone')}` : step.phase === 'polling' ? ` · ${tr('activityPolling')}` : '';
          return `${tr(step.kind)}${name} · ${seconds(elapsed(step.started, step.ended ?? now))}${status}`;
        });
        const key = history.join('\n');
        if (bar.key !== key) {
          bar.key = key;
          bar.list.replaceChildren(...history.map(line => {
            const li = document.createElement('li'); li.textContent = line; return li;
          }));
        }
      }
    }
    if (bars.size && turn && turn.ended == null && !document.hidden) timer ??= setInterval(refresh, 1000);
    else { clearInterval(timer); timer = undefined; }
  }
  const receive = (method, params, stamp) => { state.accept(method, params, stamp); refresh(); };
  globalThis.__axhubActivity = receive;
  globalThis.__axhubActivityMount = host => {
    if (!host) return;
    if (bars.has(host)) {
      const existing = bars.get(host);
      if (!existing.details.isConnected) host.append(existing.details);
      queueMicrotask(refresh);
      return;
    }
    const details = document.createElement('details'); details.hidden = true;
    details.className = 'axhub-activity';
    const summary = document.createElement('summary');
    const list = document.createElement('ul');
    details.append(summary, list); host.append(details);
    details.addEventListener('toggle', refresh);
    bars.set(host, { details, summary, list });
    queueMicrotask(refresh);
  };
  const routing = new MutationObserver(refresh);
  routing.observe(document.documentElement, { attributes: true, attributeFilter: ['lang', 'data-axhub-thread'] });
  const unsubscribe = window.axhubBridge.onActivity?.(event => receive('axhub/activity', event));
  document.addEventListener('visibilitychange', refresh);
  return () => {
    for (const { details } of bars.values()) details.remove();
    bars.clear(); routing.disconnect(); unsubscribe?.(); clearInterval(timer);
    document.removeEventListener('visibilitychange', refresh);
    delete globalThis.__axhubActivity;
    delete globalThis.__axhubActivityMount;
  };
}
