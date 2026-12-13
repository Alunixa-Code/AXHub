import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { assertDiffPerformance } from './lib/performance-evidence.mjs';

const root = path.resolve(import.meta.dirname, '..');
const read = file => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const release = read('.artifacts/release-manifest.json');
const smoke = read('.artifacts/smoke-report.json');
const packaged = read('.artifacts/packaged-verification.json');
const diffPerformance = read('.artifacts/diff-performance-report.json');
assertDiffPerformance(diffPerformance, release, release.version);
const releaseNotes = path.join(root, '.artifacts/releases', `AXHub-${release.version}-RELEASE-NOTES.md`);
assert(fs.existsSync(releaseNotes) && fs.readFileSync(releaseNotes, 'utf8').startsWith(`# AXHub ${release.version}\n`),
  'Release notes must describe this exact version before recording verification');
assert(smoke.ok && packaged.ok && packaged.cleanup, 'Run full desktop and packaged verification first');
assert.deepEqual(smoke.backend.claudeLocalTools,{ls:true,notebookRead:true,notebookEdit:true},
  'Real Claude-compatible local tooling integration gates must pass');
assert(smoke.proxyManagement?.ok && smoke.proxyManagement.managementAuth.validKeyAccepted
  && smoke.proxyManagement.managementKeyStoredInEncryptedCredentialVault
  && smoke.proxyManagement.managementKeyAbsentFromGatewayConfigAndRendererState);
assert(smoke.credentials?.backend==='windows_dpapi'&&smoke.credentials.encryptedAtRest,
  'The gateway management key must use the application credential store backed by OS protection');
assert(smoke.desktop.oauthAccountsUI && smoke.desktop.oauthAccountsGateway && smoke.desktop.oauthGatewayProvider
  && smoke.desktop.oauthGatewayModelSelection,
  'The localized account-pool panel and connected model-provider selector must work with the real gateway running');
assert(smoke.backend.crossProtocolRoundtrip && smoke.desktop.sharedSession && smoke.desktop.sessionSwitcher);
assert(smoke.backend.compaction?.ok && smoke.backend.compaction.manual && smoke.backend.compaction.automatic,
  'The native manual and automatic compact RPC paths must pass');
for (const gate of ['nativeCipherReplay','allProtocolRecovery','otherResponsesProviderRecovery','repeatedCompaction','multipleCheckpointWindow',
  'restartRecovery','invalidResponseRollback','missingCheckpointRejected','storageFailureRollback','tokenBudgetRouteDispatch','manualTokenBudgetRouteDispatch']) {
  assert(smoke.backend.compaction[gate], `Compaction regression gate is missing: ${gate}`);
}
if(smoke.backend.officialReadBack)assert(smoke.backend.compaction.officialReadBack,'Official backend must also read compacted AXHub sessions');
assert(smoke.desktop.streamedConversation, 'The actual desktop composer must render a native provider response');
assert(packaged.installer.uninstalled && packaged.installer.shortcutsRemoved && packaged.installer.payloadHashes);
assert.equal(release.stage, smoke.stage);
assert.equal(release.backendSha256, smoke.backendSha256);
assert.equal(release.patchedArchiveSha256, smoke.patchedArchiveSha256);
for (const item of release.artifacts) {
  const hash = createHash('sha256');
  await pipeline(fs.createReadStream(item.file), hash);
  assert.equal(hash.digest('hex'), item.sha256, `Changed release artifact: ${path.basename(item.file)}`);
  assert.equal(fs.statSync(item.file).size, item.bytes);
}
for (const [name, evidence] of [['portable', packaged.portable], ['Setup', packaged.installer]]) {
  assert(release.artifacts.some(item => item.file === evidence.file && item.sha256 === evidence.sha256),
    `Packaged ${name} evidence does not match this release`);
}
const options = { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024 };
const nodeTests = fs.readdirSync(path.join(root, 'tests')).filter(name => name.endsWith('.test.mjs')).map(name => path.join('tests', name));
const nodeOutput = execFileSync(process.execPath, ['--test', '--test-reporter=tap', ...nodeTests], options);
const rustOutput = execFileSync('cargo', ['+1.99.1', 'test', '-j', '4', '--locked', '--manifest-path', 'backend/native/Cargo.toml'], options);
execFileSync('cargo', ['+1.99.1', 'fmt', '--manifest-path', 'backend/native/Cargo.toml', '--', '--check'], options);
execFileSync('git', ['diff', '--check'], options);
const nodePassed = Number(nodeOutput.match(/# pass (\d+)/)?.[1]);
const rustPassed = [...rustOutput.matchAll(/test result: ok\. (\d+) passed/g)].reduce((sum, match) => sum + Number(match[1]), 0);
assert(nodePassed > 0 && rustPassed > 0, 'Test runners did not produce a passing summary');
const report = {
  product: 'AXHub',
  version: release.version,
  platform: release.platform,
  architecture: release.arch,
  applicationSourceRevision: release.sourceRevision,
  verificationSourceRevision: execFileSync('git', ['rev-parse', 'HEAD'], options).trim(),
  verifiedAt: new Date().toISOString(),
  upstreamVersion: release.sourceVersion,
  checksums: {
    appAsar: release.patchedArchiveSha256,
    backend: release.backendSha256,
    gateway: release.proxySha256,
    credentialHelper: release.vaultSha256,
  },
  tests: { node: nodePassed, rust: rustPassed, rustFormatting: true, gitWhitespace: true },
  nativeProtocols: smoke.backend.protocols,
  verified: {
    protocolRoundtrip: smoke.backend.crossProtocolRoundtrip,
    claudeLocalTools: smoke.backend.claudeLocalTools,
    responsesCompaction: smoke.backend.compaction,
    bindingPrecedence: smoke.backend.bindingPrecedence,
    persistedTranscript: smoke.backend.persistence,
    officialBackendReadback: smoke.backend.officialReadBack,
    isolatedConfiguration: smoke.backend.isolatedConfig,
    isolatedInstructions: smoke.backend.isolatedInstructions,
    controlCapabilityIsolation: smoke.backend.controlCapabilityIsolated,
    accountFreeWorkspace: smoke.backend.accountFree && smoke.desktop.workspace,
    desktopSharedSession: smoke.desktop.sharedSession,
    desktopSessionSwitcher: smoke.desktop.sessionSwitcher,
    desktopNativeStreaming: smoke.desktop.streamedConversation,
    localization: smoke.desktop.localized,
    credentialEncryption: smoke.credentials,
    gpuCompositing: smoke.desktop.gpu.gpu_compositing,
    massiveDiff: {
      fixtureSource: diffPerformance.fixtureSource,
      gpuCompositing: diffPerformance.gpu.gpu_compositing,
      cases: diffPerformance.cases.map(sample => ({
        id: sample.id, files: sample.files, changedLines: sample.changedLines, diffBytes: sample.diffBytes,
        gitDiffSha256: sample.gitDiffSha256,
        routeReadyMs: sample.routeReadyMs, expandReadyMs: sample.expandReadyMs,
        scroll: sample.scroll, budgets: sample.budgets,
        coveredFiles: sample.fileCoverage.length, contentReachable: sample.contentReachable,
        interactions: sample.interactions,
      })),
    },
    gatewayLifecycle: smoke.desktop.gateway,
    embeddedOAuthManagement: smoke.proxyManagement,
    localizedOAuthAccountsUI: smoke.desktop.oauthAccountsUI,
    liveOAuthAccountPoolUI: smoke.desktop.oauthAccountsGateway,
    embeddedGatewayModelProvider: smoke.desktop.oauthGatewayProvider,
    embeddedGatewayModelSelection: smoke.desktop.oauthGatewayModelSelection,
    installedPayloadHashes: packaged.installer.payloadHashes,
    installerStartup: packaged.installer.ok,
    portableStartup: packaged.portable.ok,
    uninstall: packaged.installer.uninstalled,
    shortcutCleanup: packaged.installer.shortcutsRemoved,
    temporaryCleanup: packaged.cleanup,
  },
  artifacts: release.artifacts.map(({ file, ...item }) => ({ name: path.basename(file), ...item })),
  boundaries: [
    'Windows x64 is the verified delivery target; macOS/Linux have target-native pipelines but no execution evidence.',
    'Native provider integration was verified against local HTTP/SSE fixtures, not paid provider accounts.',
    'Claude-compatible is an independently implemented ten-tool local harness, not the proprietary Claude Code distribution.',
    'Claude-compatible and DSH local tools require explicit full-access and Never-approval conversation settings.',
    'Responses compaction is verified using local native JSON fixtures, not a paid provider account.',
    'Hosted account entitlements and the entire upstream extension matrix are not verified.',
  ],
};
fs.mkdirSync(path.join(root, 'verification'), { recursive: true });
fs.writeFileSync(path.join(root, 'verification/windows-x64.json'), JSON.stringify(report, null, 2) + '\n');
fs.writeFileSync(path.join(root, '.artifacts/releases/SHA256SUMS.txt'),
  report.artifacts.map(item => `${item.sha256}  ${item.name}`).join('\n') + '\n');
console.log(JSON.stringify({ tests: report.tests, verified: report.verified, artifacts: report.artifacts }, null, 2));
