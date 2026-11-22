'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { atomicWrite } = require('./store.cjs');
const ROOTS = 'electron-saved-workspace-roots';
const ORDER = 'project-order';
const HINTS = 'thread-workspace-root-hints';
const ACTIVE = 'active-workspace-roots';
const LABELS = 'electron-workspace-root-labels';
const PROJECTS = 'local-projects';
const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
const read = file => {
  try { const value = JSON.parse(fs.readFileSync(file, 'utf8')); return value && !Array.isArray(value) ? value : {}; }
  catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return {}; throw error; }
};
const canonical = value => path.resolve(value).replace(/[\\/]+$/, '').toLowerCase();
function mergeProjectMetadata(target, source) {
  source = { ...source };
  for (const key of [ROOTS, ACTIVE, HINTS, LABELS]) {
    const owned = source[`electron-owner-value:${key}:signed-out`];
    if (owned != null) source[key] = owned;
  }
  const existingProjects = isObject(target[PROJECTS]) ? target[PROJECTS] : {};
  const incomingProjects = isObject(source[PROJECTS]) ? source[PROJECTS] : {};
  target[PROJECTS] = {
    ...Object.fromEntries(Object.entries(incomingProjects).filter(([id, p]) =>
      isObject(p) && typeof p.id === 'string' && p.id === id && Array.isArray(p.rootPaths))),
    ...existingProjects,
  };
  const seen = new Set((target[ROOTS] ?? []).filter(p => typeof p === 'string').map(canonical));
  target[ROOTS] = Array.isArray(target[ROOTS]) ? target[ROOTS].filter(p => typeof p === 'string') : [];
  const incoming = [...(Array.isArray(source[ROOTS]) ? source[ROOTS] : []),
    ...Object.values(target[PROJECTS]).flatMap(project => Array.isArray(project.rootPaths) ? project.rootPaths : [])];
  for (const root of incoming) {
    if (typeof root !== 'string' || !path.isAbsolute(root) || seen.has(canonical(root))) continue;
    target[ROOTS].push(root); seen.add(canonical(root));
  }
  const roots = new Map(target[ROOTS].map(p => [canonical(p), p]));
  for (const key of [ORDER, ACTIVE]) {
    const values = [...(Array.isArray(target[key]) ? target[key] : []), ...(Array.isArray(source[key]) ? source[key] : [])];
    const used = new Set();
    target[key] = values.filter(p => typeof p === 'string'
      && (roots.has(canonical(p)) || (key === ORDER && Object.hasOwn(target[PROJECTS], p)))
      && !used.has(p.toLowerCase()) && used.add(p.toLowerCase()));
  }
  target[ORDER] = [...target[ORDER], ...target[ROOTS].filter(p => !target[ORDER].some(existing => canonical(existing) === canonical(p)))];
  for (const key of [HINTS, LABELS]) {
    const local = target[key] && typeof target[key] === 'object' && !Array.isArray(target[key]) ? target[key] : {};
    const incomingMap = source[key] && typeof source[key] === 'object' && !Array.isArray(source[key]) ? source[key] : {};
    target[key] = { ...Object.fromEntries(Object.entries(incomingMap).filter(([, v]) => typeof v === 'string')), ...local };
  }
  for (const key of ['thread-project-assignments','thread-project-membership-host-ids','sidebar-project-thread-orders',
    'project-appearances','app-server-project-id-by-legacy-project-id-by-host']) {
    const local = isObject(target[key]) ? target[key] : {};
    const incomingMap = isObject(source[key]) ? source[key] : {};
    target[key] = { ...incomingMap, ...local };
  }
  for (const key of [ROOTS, ACTIVE, HINTS, LABELS]) {
    const ownedKey = `electron-owner-value:${key}:signed-out`;
    if (Object.hasOwn(source, ownedKey) || Object.hasOwn(target, ownedKey)) {
      if (isObject(target[key])) target[ownedKey] = { ...target[key], ...(isObject(target[ownedKey]) ? target[ownedKey] : {}) };
      else target[ownedKey] = target[key];
    }
  }
  return target;
}
function importProjects(home) {
  const file = path.join(home, 'axhub.desktop-state.json');
  const target = read(file);
  const before = JSON.stringify(target);
  for (const name of ['.codex-global-state.json', '.codex-global-state.json.bak']) mergeProjectMetadata(target, read(path.join(home, name)));
  if (before !== JSON.stringify(target)) atomicWrite(file, JSON.stringify(target, null, 2) + '\n');
  return target;
}
module.exports = { importProjects, mergeProjectMetadata };
