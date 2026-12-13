import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import * as asar from '@electron/asar';
import { assertDiffPerformance } from './lib/performance-evidence.mjs';

const require = createRequire(import.meta.url);
const { flipFuses, getCurrentFuseWire, FuseV1Options, FuseVersion } = require('@electron/fuses');
const root = path.resolve(import.meta.dirname, '..');
const artifactsDir = path.join(root, '.artifacts');
const manifestFile = path.join(artifactsDir, 'stage-manifest.json');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const meta = readJson(path.join(root, 'package.json'));
const { platform, arch } = process;
const suffix = platform === 'win32' ? '.exe' : '';
const stageOnly = process.argv.includes('--stage-only');
const useStage = process.argv.includes('--use-stage');
const refreshStage = process.argv.includes('--refresh-stage');
if (refreshStage && (useStage || !stageOnly)) throw new Error('--refresh-stage requires --stage-only and cannot use --use-stage');
if (!['win32', 'darwin', 'linux'].includes(platform) || !['x64', 'arm64'].includes(arch)) {
  throw new Error(`Unsupported desktop host ${platform}/${arch}`);
}

async function sha256(file) {
  const digest = createHash('sha256');
  await pipeline(fs.createReadStream(file), digest);
  return digest.digest('hex');
}

function verifyNative(file) {
  if (!fs.statSync(file).isFile()) throw new Error(`Expected native file: ${file}`);
  const fd = fs.openSync(file, 'r');
  const header = Buffer.alloc(4096);
  let count;
  try { count = fs.readSync(fd, header, 0, header.length, 0); }
  finally { fs.closeSync(fd); }
  if (platform === 'win32') {
    const pe = header.readUInt32LE(0x3c);
    const machine = arch === 'arm64' ? 0xaa64 : 0x8664;
    if (header.toString('ascii', 0, 2) !== 'MZ' || pe + 6 > count || header.readUInt32LE(pe) !== 0x4550 || header.readUInt16LE(pe + 4) !== machine) {
      throw new Error(`Not a ${arch} Windows PE: ${file}`);
    }
  } else if (platform === 'linux') {
    const machine = arch === 'arm64' ? 183 : 62;
    if (header.readUInt32BE(0) !== 0x7f454c46 || header[4] !== 2 || header[5] !== 1 || header.readUInt16LE(18) !== machine) {
      throw new Error(`Not a ${arch} Linux ELF: ${file}`);
    }
  } else {
    const slices = execFileSync('/usr/bin/lipo', ['-archs', file], { encoding: 'utf8' }).trim().split(/\s+/);
    if (!slices.includes(arch === 'arm64' ? 'arm64' : 'x86_64')) throw new Error(`Mach-O lacks the ${arch} slice: ${file}`);
  }
}

function changeMacMetadata(bundle) {
  const plist = path.join(bundle, 'Contents/Info.plist');
  for (const [key, value] of Object.entries({
    CFBundleIdentifier: 'org.axhub.desktop',
    CFBundleName: 'AXHub',
    CFBundleDisplayName: 'AXHub',
    CFBundleShortVersionString: meta.version,
    CFBundleVersion: meta.version,
    CFBundleIconFile: 'axhub.icns',
  })) {
    execFileSync('/usr/bin/plutil', ['-replace', key, '-string', value, plist]);
  }
  execFileSync('/usr/bin/plutil',['-replace','CFBundleURLTypes','-json',
    JSON.stringify([{CFBundleURLName:'AXHub',CFBundleURLSchemes:['axhub']}]),plist]);
  const file = execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleExecutable', 'raw', '-o', '-', plist], { encoding: 'utf8' }).trim();
  if (path.basename(file) !== file) throw new Error('Invalid CFBundleExecutable');
  return path.join(bundle, 'Contents/MacOS', file);
}

async function stageApp() {
  const provenance = readJson(path.join(root, '.build/upstream/provenance.json'));
  const patches = readJson(path.join(root, '.build/desktop-patches.json'));
  const source = fs.realpathSync(provenance.source);
  const archive = path.join(source, platform === 'darwin' ? 'Contents/Resources/app.asar' : 'resources/app.asar');
  const originalHash = await sha256(archive);
  if (originalHash !== provenance.archiveSha256 || originalHash !== patches.sourceArchiveSha256) {
    throw new Error('The source application changed after inspection; rerun preparation and patching');
  }
  const patched = patches.output;
  const patchedHash = await sha256(patched);
  if (patchedHash !== patches.patchedArchiveSha256) throw new Error('Patched ASAR checksum mismatch');
  if (Boolean(patches.webviewOutput) && !provenance.webviewArchive)
    throw new Error('Patched renderer cannot be produced without a split baseline');
  if (patches.webviewOutput && await sha256(patches.webviewOutput) !== patches.patchedWebviewArchiveSha256)
    throw new Error('Patched webview archive checksum mismatch');
  if(patches.webviewOutput!==path.join(root,'.build/desktop-bundle/webview.asar'))
    throw new Error('Patched webview output is outside the managed desktop build directory');
  const packageJson = JSON.parse(asar.extractFile(patched, 'package.json'));
  if (packageJson.version !== meta.version || packageJson.main !== 'desktop/bootstrap.cjs') throw new Error('Patched ASAR does not match the packaging version');
  for(const directory of ['desktop','desktop/renderer'])for(const entry of fs.readdirSync(path.join(root,directory),{withFileTypes:true})){
    if(!entry.isFile()||!/\.(?:js|cjs|css|json)$/.test(entry.name))continue;
    if(directory==='desktop/renderer'&&provenance.webviewArchive)continue;
    if(directory==='desktop/renderer'&&provenance.webviewArchive)continue;
    // This extension is merged into the host preload rather than copied as a module.
    if(directory==='desktop'&&entry.name==='preload-extension.cjs')continue;
    const embeddedPath=directory==='desktop'?path.join('desktop',entry.name):path.join('webview','assets',entry.name);
    if(!asar.extractFile(patched,embeddedPath).equals(fs.readFileSync(path.join(root,directory,entry.name)))) {
      throw new Error(`Patched desktop source is stale: ${directory}/${entry.name}; rerun patch-desktop.mjs`);
    }
  }

  const backend = path.join(root, '.build/bin', `codex${suffix}`);
  const proxy = path.join(root, '.build/bin', `CLIProxyAPI${suffix}`);
  const vault = platform === 'win32' ? path.join(root,'.build/bin/axhub-vault.exe') : null;
  const binaries = [backend,proxy,...(vault ? [vault] : [])];
  for (const file of binaries) verifyNative(file);
  const stageParent = path.join(artifactsDir, 'stage');
  fs.mkdirSync(stageParent, { recursive: true });
  const stage = fs.mkdtempSync(path.join(stageParent, `${platform}-${arch}-`));
  const bundle = platform === 'darwin' ? path.join(stage, 'AXHub.app') : stage;
  fs.cpSync(source, bundle, { recursive: true, verbatimSymlinks: true });
  const resources = path.join(bundle, platform === 'darwin' ? 'Contents/Resources' : 'resources');
  if(platform==='win32'&&patches.webviewOutput&&resources!==path.join(fs.realpathSync(source),'resources'))
    fs.copyFileSync(patches.webviewOutput,path.join(resources,'webview.asar'));
  if(platform==='win32'&&patches.webviewOutput&&resources===path.join(fs.realpathSync(source),'resources'))
    fs.copyFileSync(patches.webviewOutput,path.join(resources,'webview.asar'));
  for(const name of ['app.asar.bak','app.asar.next']) {
    const leftover=path.join(resources,name);
    if(fs.existsSync(leftover)&&fs.lstatSync(leftover).isFile())fs.unlinkSync(leftover);
  }
  fs.copyFileSync(patched, path.join(resources, 'app.asar'));
  if (patches.webviewOutput) fs.copyFileSync(patches.webviewOutput, path.join(resources, 'webview.asar'));
  else fs.rmSync(path.join(resources,'webview.asar'),{force:true});
  if (fs.existsSync(`${patched}.unpacked`)) {
    fs.cpSync(`${patched}.unpacked`, path.join(resources, 'app.asar.unpacked'), { recursive: true, verbatimSymlinks: true });
  }
  const binDir = path.join(resources, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  for (const input of binaries) {
    const destination = path.join(binDir, path.basename(input));
    fs.copyFileSync(input, destination);
    if (platform !== 'win32') fs.chmodSync(destination, 0o755);
  }
  const licenses = path.join(resources, 'licenses');
  fs.mkdirSync(licenses, { recursive: true });
  const lock = readJson(path.join(root, 'upstream.lock.json'));
  for (const [repository, commit, sourceFile, name] of [
    ['codex', lock.codex.commit, 'LICENSE', 'codex-LICENSE.txt'],
    ['codex', lock.codex.commit, 'NOTICE', 'codex-NOTICE.txt'],
    ['proxy', lock.proxy.commit, 'LICENSE', 'CLIProxyAPI-LICENSE.txt'],
    ['codex/axhub-v8', lock.v8.commit, 'LICENSE', 'rusty-v8-LICENSE.txt'],
  ]) {
    const repositoryPath=path.join(root,'.references',repository);
    const cachedLicense=path.join(source,platform==='darwin'?'Contents/Resources/licenses':'resources/licenses',name);
    const content=fs.existsSync(path.join(repositoryPath,'.git'))
      ? execFileSync('git',['-C',repositoryPath,'show',`${commit}:${sourceFile}`])
      : fs.readFileSync(cachedLicense);
    fs.writeFileSync(path.join(licenses, name), content);
  }
  fs.copyFileSync(path.join(root, 'THIRD_PARTY_NOTICES.md'), path.join(licenses, 'AXHub-NOTICES.md'));
  // Do not silently fall back to the original bundled core. Preserve other
  // platform helpers and native modules required by the copied desktop.
  for (const name of ['codex', 'codex.exe']) {
    const redundant = path.join(resources, name);
    if (fs.existsSync(redundant) && fs.lstatSync(redundant).isFile()) fs.unlinkSync(redundant);
  }
  const ini = path.join(resources, 'owl-app.ini');
  if (fs.existsSync(ini)) {
    const value = fs.readFileSync(ini, 'utf8').replace(/^UserDataDirectoryName=.*$/m, 'UserDataDirectoryName=AXHub');
    fs.writeFileSync(ini, value);
  }

  let executable;
  const hostMetadata=path.join(resources,'owl-electron-app.json');
  if(fs.existsSync(hostMetadata))fs.writeFileSync(hostMetadata,JSON.stringify({runtimeName:'owl'}));
  if(platform==='darwin')fs.copyFileSync(path.join(root,'desktop/assets/axhub.icns'),path.join(resources,'axhub.icns'));
  if(platform!=='win32'){
    const helper=path.join(resources,'app.asar.unpacked/node_modules/node-pty/build/Release/spawn-helper');
    if(platform==='darwin'&&!fs.existsSync(helper))throw Error('Native PTY spawn-helper is missing from unpacked payload');
    if(fs.existsSync(helper))fs.chmodSync(helper,0o755);
  }
  let fuseCandidates;
  if (platform === 'darwin') {
    executable = changeMacMetadata(bundle);
    const frameworks=path.join(bundle,'Contents/Frameworks');
    const nativeFramework=fs.readdirSync(frameworks).filter(name=>name.endsWith('.framework'))
      .map(name=>path.join(frameworks,name,name.slice(0,-10))).filter(file=>fs.existsSync(file));
    fuseCandidates = [executable,...nativeFramework];
  } else {
    const names = platform === 'win32' ? ['ChatGPT.exe', 'electron.exe', 'AXHub.exe'] : ['ChatGPT', 'chatgpt', 'codex-desktop', 'codex', 'electron'];
    const sourceName = names.find(name => fs.existsSync(path.join(stage, name)));
    if (!sourceName) throw new Error(`No supported Electron executable in ${source}`);
    executable = path.join(stage, `AXHub${suffix}`);
    if(path.join(stage, sourceName)!==executable)fs.renameSync(path.join(stage, sourceName), executable);
    if (platform === 'win32' && fs.existsSync(path.join(stage, 'Codex.exe'))) fs.unlinkSync(path.join(stage, 'Codex.exe'));
    fuseCandidates = [executable, path.join(stage, 'chrome.dll')];
  }
  verifyNative(executable);
  let fuseTarget, originalFuses;
  for (const candidate of fuseCandidates) {
    if (!fs.existsSync(candidate)) continue;
    try {
      if(platform==='darwin'){
        // @electron/fuses rewrites every path containing .app to a stock
        // framework path. Work on a temporary plain file for renamed Owl shells.
        const temporary=path.join(stage,'fuse-binary');
        fs.copyFileSync(candidate,temporary);
        try { originalFuses=await getCurrentFuseWire(temporary); }
        finally { fs.unlinkSync(temporary); }
      }else originalFuses = await getCurrentFuseWire(candidate);
      fuseTarget = candidate; break;
    }
    catch (error) { if (!/Could not find sentinel/.test(error.message)) throw error; }
  }
  if (!fuseTarget) throw new Error('No Electron fuse wire was found in the staged application');
  const integrity = FuseV1Options.EnableEmbeddedAsarIntegrityValidation;
  let fuses;
  if(platform==='darwin'){
    const temporary=path.join(stage,'fuse-binary');
    fs.copyFileSync(fuseTarget,temporary);
    try {
      await flipFuses(temporary,{version:FuseVersion.V1,[integrity]:false});
      fuses=await getCurrentFuseWire(temporary);
      fs.copyFileSync(temporary,fuseTarget);
    }finally{fs.unlinkSync(temporary);}
  }else{
    await flipFuses(fuseTarget, { version: FuseVersion.V1, [integrity]: false });
    fuses = await getCurrentFuseWire(fuseTarget);
  }
  for (const [key, state] of Object.entries(originalFuses)) {
    if (key === String(integrity) ? fuses[key] !== 48 : fuses[key] !== state) {
      throw new Error(`Unexpected change to Electron fuse ${key}`);
    }
  }
  if (platform === 'darwin') {
    // Vendor restricted entitlements and application identifiers cannot be
    // carried into an ad-hoc application with an independent Bundle ID.
    const entitlements=path.join(stage,'entitlements.plist');
    fs.writeFileSync(entitlements,`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>com.apple.security.cs.allow-jit</key><true/>
<key>com.apple.security.cs.allow-unsigned-executable-memory</key><true/>
<key>com.apple.security.cs.disable-library-validation</key><true/>
</dict></plist>`);
    execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', process.env.AXHUB_MAC_SIGN_IDENTITY ?? '-',
      '--entitlements',entitlements, bundle]);
    fs.unlinkSync(entitlements);
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle]);
  }
  return {
    sourceRevision: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    platform, arch, stage, bundle, executable, resources, fuseTarget, originalFuses, fuses,
    source, sourceVersion: provenance.version, sourceArchiveSha256: originalHash,
    patchedArchiveSha256: patchedHash, backendSha256: await sha256(backend), proxySha256: await sha256(proxy),
    ...(patches.webviewOutput ? { sourceWebviewArchiveSha256: provenance.webviewSha256,
      patchedWebviewArchiveSha256: patches.patchedWebviewArchiveSha256 } : {}),
    ...(vault ? { vaultSha256:await sha256(vault) } : {}),
  };
}

async function refreshStagedAssets() {
  const report = readJson(manifestFile);
  const stageParent = fs.realpathSync(path.join(artifactsDir, 'stage'));
  const actualStage = fs.realpathSync(report.stage);
  if (path.dirname(actualStage) !== stageParent || report.platform !== platform || report.arch !== arch) {
    throw new Error('Only this host architecture’s direct managed stage can be refreshed');
  }
  const expectedResources = path.join(actualStage, platform === 'darwin' ? 'AXHub.app/Contents/Resources' : 'resources');
  if (fs.realpathSync(report.resources) !== fs.realpathSync(expectedResources)) throw new Error('The staged resource directory does not match its managed root');
  if(platform==='win32'){
    const baseline=JSON.parse(fs.readFileSync(path.join(root,'.build/upstream/provenance.json'),'utf8'));
    if(baseline.webviewSha256!==report.sourceWebviewArchiveSha256||baseline.webviewSha256&&baseline.webviewArchive&&!fs.existsSync(baseline.webviewArchive))
      throw new Error('The Windows stage does not retain the exact source renderer archive');
  }
  const patches = readJson(path.join(root, '.build/desktop-patches.json'));
  if (patches.sourceArchiveSha256 !== report.sourceArchiveSha256 || patches.sourceVersion !== report.sourceVersion) {
    throw new Error('The frontend refresh must use the same pinned runtime source');
  }
  for (const [relative, hash] of [
    ['app.asar', report.patchedArchiveSha256],
    ...(report.patchedWebviewArchiveSha256 ? [['webview.asar', report.patchedWebviewArchiveSha256]] : []),
    [`bin/codex${suffix}`, report.backendSha256],
    [`bin/CLIProxyAPI${suffix}`, report.proxySha256],
    ...(report.vaultSha256 ? [['bin/axhub-vault.exe', report.vaultSha256]] : []),
  ]) if (await sha256(path.join(report.resources, relative)) !== hash) throw new Error(`Stage changed outside the packaging pipeline: ${relative}`);
  const fuses = await getCurrentFuseWire(report.fuseTarget);
  if (JSON.stringify(fuses) !== JSON.stringify(report.fuses)) throw new Error('Staged runtime fuses changed');
  if (await sha256(patches.output) !== patches.patchedArchiveSha256) throw new Error('Patched archive checksum mismatch');
  const metadata = JSON.parse(asar.extractFile(patches.output, 'package.json'));
  if (metadata.version !== meta.version || metadata.main !== 'desktop/bootstrap.cjs') throw new Error('The refreshed application metadata is not AXHub');
  const archive = path.join(report.resources, 'app.asar');
  const webviewArchive = path.join(report.resources, 'webview.asar');
  const webviewSource=path.resolve('.build/upstream/runtime/resources/webview.asar');
  const expectedSourceWebview=patches.sourceWebviewArchiveSha256??report.sourceWebviewArchiveSha256;
  if(expectedSourceWebview&&!patches.webviewOutput){
    if(await sha256(webviewSource)!==expectedSourceWebview)throw new Error('The staged source renderer archive changed');
    const webviewPending=`${webviewArchive}.next`;
    fs.copyFileSync(webviewSource,webviewPending,fs.constants.COPYFILE_EXCL);
    if(await sha256(webviewPending)!==expectedSourceWebview)throw new Error('The staged renderer baseline copy was incomplete');
    fs.renameSync(webviewPending,webviewArchive);
    report.patchedWebviewArchiveSha256=expectedSourceWebview;
  }
  if (report.patchedWebviewArchiveSha256 && await sha256(webviewArchive) !== report.patchedWebviewArchiveSha256)
    throw new Error('The staged renderer archive changed outside the packaging pipeline');
  const pending = path.join(report.resources, 'app.asar.next');
  fs.copyFileSync(patches.output, pending, fs.constants.COPYFILE_EXCL);
  if (await sha256(pending) !== patches.patchedArchiveSha256) throw new Error('The staged archive copy was incomplete');
  fs.renameSync(pending, archive);
  if (fs.existsSync(`${patches.output}.unpacked`)) fs.cpSync(`${patches.output}.unpacked`, `${archive}.unpacked`, { recursive: true, verbatimSymlinks: true });
  if(patches.webviewOutput){
    const webviewPending=`${webviewArchive}.next`;
    fs.copyFileSync(patches.webviewOutput,webviewPending,fs.constants.COPYFILE_EXCL);
    if(await sha256(webviewPending)!==patches.patchedWebviewArchiveSha256)throw new Error('The staged renderer archive copy was incomplete');
    fs.renameSync(webviewPending,webviewArchive);
  }
  return {
    ...report,
    sourceRevision: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    patchedArchiveSha256: patches.patchedArchiveSha256,
    ...(patches.patchedWebviewArchiveSha256 ? { patchedWebviewArchiveSha256: patches.patchedWebviewArchiveSha256 } : {}),
  };
}

const report = useStage ? readJson(manifestFile) : refreshStage ? await refreshStagedAssets() : await stageApp();
if (report.platform !== platform || report.arch !== arch) throw new Error('Staging manifest does not match this host');
if (!useStage) fs.writeFileSync(manifestFile, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
if (!stageOnly) {
  assertDiffPerformance(readJson(path.join(artifactsDir, 'diff-performance-report.json')), report, meta.version);
  const verificationFile = path.join(artifactsDir, 'smoke-report.json');
  const verified = readJson(verificationFile);
  if (!verified.ok || verified.stage !== report.stage || verified.backendSha256 !== report.backendSha256 || verified.patchedArchiveSha256 !== report.patchedArchiveSha256) {
    throw new Error('Verify this exact stage with node scripts/verify.mjs before creating installers');
  }
  for (const [file, hash] of [
    [path.join(report.resources, 'app.asar'), report.patchedArchiveSha256],
    ...(report.patchedWebviewArchiveSha256 ? [[path.join(report.resources,'webview.asar'),report.patchedWebviewArchiveSha256]] : []),
    [path.join(report.resources, 'bin', `codex${suffix}`), report.backendSha256],
    [path.join(report.resources, 'bin', `CLIProxyAPI${suffix}`), report.proxySha256],
    ...(report.vaultSha256 ? [[path.join(report.resources,'bin/axhub-vault.exe'),report.vaultSha256]] : []),
  ]) if (await sha256(file) !== hash) throw new Error(`Stage changed since verification: ${file}`);
  const builder = require('electron-builder');
  const targetPlatform = { win32: builder.Platform.WINDOWS, darwin: builder.Platform.MAC, linux: builder.Platform.LINUX }[platform];
  const names = { win32: ['nsis', 'portable'], darwin: ['dmg', 'zip'], linux: ['AppImage', 'deb'] }[platform];
  const files = await builder.build({
    projectDir: root,
    prepackaged: report.stage,
    config: path.join(root, 'packaging/electron-builder.yml'),
    targets: targetPlatform.createTarget(names, arch === 'arm64' ? builder.Arch.arm64 : builder.Arch.x64),
    publish: 'never',
  });
  const built = await Promise.all(files.map(async file => ({ file, bytes: fs.statSync(file).size, sha256: await sha256(file) })));
  const changelog = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const releaseNotes = changelog.split(/^---\s*$/m, 1)[0].trim() + '\n';
  if (!releaseNotes.startsWith(`# AXHub ${meta.version}\n`)) throw new Error('CHANGELOG.md does not begin with this release version');
  fs.writeFileSync(path.join(artifactsDir, 'releases', `AXHub-${meta.version}-RELEASE-NOTES.md`), releaseNotes);
  fs.writeFileSync(path.join(artifactsDir, 'release-manifest.json'), JSON.stringify({ version: meta.version, ...report, artifacts: built }, null, 2) + '\n');
  console.log(JSON.stringify(built, null, 2));
}
