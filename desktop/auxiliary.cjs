'use strict';
const TASKS = Object.freeze([
  'compaction', 'title', 'review', 'guardian', 'subagent',
  'memory_extraction', 'memory_consolidation', 'transcription', 'prediction', 'other',
]);
function normalizeTasks(value = {}, models) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !TASKS.includes(key))) throw Error('Invalid auxiliary task settings');
  return Object.fromEntries(TASKS.map(task => {
    const policy = value[task] ?? {};
    if (typeof policy !== 'object' || Array.isArray(policy) ||
        Object.keys(policy).some(key => !['enabled','model_id'].includes(key)) ||
        policy.enabled != null && typeof policy.enabled !== 'boolean' ||
        policy.model_id != null && typeof policy.model_id !== 'string')
      throw Error('Invalid auxiliary task policy');
    const enabled = policy.enabled === true, model_id = policy.model_id ?? '';
    if (models && enabled && model_id && !models.some(model => model.id === model_id))
      throw Error('Choose a configured auxiliary model');
    return [task, {enabled, model_id}];
  }));
}
module.exports = {TASKS, normalizeTasks};
