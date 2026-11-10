const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function activeLocalThread(route, location) {
  // An observed router value (including an explicitly empty one) takes
  // precedence over the URL: some Codex windows use an in-memory router.
  if (typeof route === 'string') return uuid.test(route) ? route : '';
  const visible = location.hash?.startsWith('#/') ? location.hash.slice(1) : location.pathname;
  const match = /^\/local\/([^/?#]+)(?:[/?#]|$)/.exec(visible ?? '');
  return match && uuid.test(match[1]) ? match[1] : '';
}
