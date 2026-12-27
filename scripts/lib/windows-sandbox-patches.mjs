import {createHash} from 'node:crypto';

// AXHub and Codex can share history, but must never provision each other's
// accounts, secrets, named kernel objects or persistent network filters.
const replacements = [
  ['SOFTWARE\\OpenAI\\Codex\\WindowsSandboxService', 'SOFTWARE\\Alunixa\\AXHub\\WindowsSandboxService'],
  ['OpenAI.CodexSandbox', 'Alunixa.AXHubSandbox'],
  ['CodexSandbox', 'AXHubSandbox'],
  ['CodexLastStop', 'AXHubLastStop'],
  ['codex_sandbox_offline_', 'axhub_sandbox_offline_'],
  ['Codex Sandbox Offline', 'AXHub Sandbox Offline'],
  ['Codex sandbox internal group', 'AXHub sandbox internal group'],
  ['Codex Windows Sandbox WFP', 'AXHub Windows Sandbox WFP'],
  ['for Codex Windows sandbox filters', 'for AXHub Windows sandbox filters'],
  ['codex_wfp_', 'axhub_wfp_'],
  ['".sandbox', '".axhub-sandbox'],
  ['\\.sandbox', '\\.axhub-sandbox'],
  ['"cap_sid"', '"axhub_cap_sid"'],
  ['.join("OpenAI").join("Codex")', '.join("Alunixa").join("AXHub")'],
];

export function patchWindowsSandboxSource(source, {wfp = false} = {}) {
  for (const [from, to] of replacements) source = source.replaceAll(from, to);
  if (wfp) source = source.replace(/GUID::from_u128\(0x([0-9a-f_]+)\)/g, (_, original) => {
    // Fixed versioned domain gives each upstream WFP object a stable independent
    // identity. Keep this derivation unchanged across AXHub upgrades/uninstall.
    const hex = createHash('sha256').update(`AXHub.WindowsSandbox.v1:${original.replaceAll('_', '')}`)
      .digest('hex').slice(0, 32);
    return `GUID::from_u128(0x${hex})`;
  });
  return source;
}

export function patchWindowsSandbox({patch, files}) {
  for (const file of files) {
    const wfp = file === 'wfp.rs' || file === 'wfp/filter_specs.rs';
    patch(`windows-sandbox-rs/src/${file}`, source => patchWindowsSandboxSource(source, {wfp}));
  }
}
