import {test} from 'node:test';
import assert from 'node:assert/strict';
import {patchWindowsSandboxSource} from '../scripts/lib/windows-sandbox-patches.mjs';

test('AXHub sandbox resources cannot collide with installed Codex Core ownership', () => {
  const source = String.raw`
const OFFLINE = "CodexSandboxOffline";
const ONLINE = "CodexSandboxOnline";
const GROUP = "CodexSandboxUsers";
const OWNER = r"SOFTWARE\OpenAI\Codex\WindowsSandboxService\RegisteredCore";
const LOCK = r"Global\CodexSandboxSetup";
const READ_LOCK = "Local\\CodexSandboxReadAcl";
const PIPE = r"\\.\pipe\OpenAI.CodexSandbox";
const SERVICE = "CodexSandboxService";
const RULE = "codex_sandbox_offline_block_outbound";
home.join(".sandbox"); home.join(".sandbox-bin"); home.join(".sandbox-secrets"); home.join("cap_sid");
ensure!(record.runtime.is_none(), "registered Core owns these sandbox accounts; helper provisioning is not permitted");
`;
  const patched = patchWindowsSandboxSource(source);
  for (const key of ['AXHubSandboxOffline', 'AXHubSandboxOnline', 'AXHubSandboxUsers',
    'SOFTWARE\\Alunixa\\AXHub\\WindowsSandboxService\\RegisteredCore', 'Global\\AXHubSandboxSetup',
    'Local\\\\AXHubSandboxReadAcl', 'Alunixa.AXHubSandbox', 'AXHubSandboxService',
    'axhub_sandbox_offline_block_outbound', '".axhub-sandbox"', '".axhub-sandbox-bin"',
    '".axhub-sandbox-secrets"', '"axhub_cap_sid"'])
    assert(patched.includes(key), `Missing isolated resource: ${key}`);
  assert(patched.includes('ensure!(record.runtime.is_none()'), 'Ownership guard must remain in force');
  assert.equal(patchWindowsSandboxSource(patched), patched);
});

test('persistent WFP provider, sublayer and filter keys have stable independent identities', () => {
  const source = `GUID::from_u128(0x2e31d31c_3948_4753_9117_e5d1a6496f41);
GUID::from_u128(0xe65054fd_4d32_4c7c_95ef_621f0cf6431a);
GUID::from_u128(0x9f5f3812_79f0_4fe9_9615_4c2c92d2f0ff);`;
  const patched = patchWindowsSandboxSource(source, {wfp: true});
  assert.equal(patched, patchWindowsSandboxSource(source, {wfp: true}));
  assert(patched.includes('0xe0a166cb55dbd70d3cc4040255e072aa'), 'Keep the installed AXHub provider identity stable');
  const keys = [...patched.matchAll(/0x([0-9a-f]+)/g)].map(match => match[1]);
  assert.equal(new Set(keys).size, 3);
  assert(keys.every(key => key.length === 32 && !source.replaceAll('_', '').includes(key)));
  assert.equal(patchWindowsSandboxSource(source), source, 'Unrelated GUIDs must not change');
});
