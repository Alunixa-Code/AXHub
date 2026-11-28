import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Rpc } from '../scripts/verify-backend.mjs';
import { verifyCompaction } from '../scripts/verify-compaction.mjs';

const binary = process.env.AXHUB_TEST_BACKEND || path.resolve('.build/bin/codex.exe');
test('actual app-server preserves Compact checkpoints and falls back after relay HTTP 400/404/405', {
  skip: !fs.existsSync(binary), timeout: 180000,
}, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'axhub-compact-rpc-'));
  t.after(async () => {
    const target = fs.realpathSync(directory);
    assert.equal(path.dirname(target), fs.realpathSync(os.tmpdir()));
    assert(path.basename(target).startsWith('axhub-compact-rpc-'));
    await fs.promises.rm(target, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(error => {
      if (!['EBUSY','EPERM','EACCES'].includes(error.code)) throw error;
      t.diagnostic('Windows retained the isolated temporary fixture directory after backend exit.');
    });
  });
  const official = process.env.AXHUB_TEST_OFFICIAL_BACKEND || 'C:/Program Files/WindowsApps/OpenAI.Codex_26.1117.4957.0_x64__2p2nqsd0c76g0/app/resources/codex.exe';
  const report = await verifyCompaction(binary, directory, Rpc, fs.existsSync(official) ? official : null);
  assert.equal(report.ok, true);
  assert.deepEqual(report.relaySummaryFallback, [400, 404, 405]);
  for (const name of ['backend.stderr.log','resume.stderr.log'])
    assert(!fs.readFileSync(path.join(directory,name),'utf8').includes('failed to record rollout items'),'Compacted history failed to persist');
});
