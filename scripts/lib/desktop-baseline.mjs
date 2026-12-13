import fs from 'node:fs';
import path from 'node:path';

const json = file => JSON.parse(fs.readFileSync(file, 'utf8'));
export function latestWindowsApp(windowsApps) {
  if (!fs.existsSync(windowsApps)) return null;
  const candidates=fs.readdirSync(windowsApps, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^OpenAI\.Codex_\d/.test(entry.name))
    .map(entry => ({ name: entry.name, version: entry.name.match(/_(\d+(?:\.\d+){3})_/)[1].split('.').map(Number) }))
    .sort((a, b) => {
      for (let i = 0; i < 4; i++) if (a.version[i] !== b.version[i]) return b.version[i] - a.version[i];
      return a.name.localeCompare(b.name);
    })
    .map(entry => path.join(windowsApps, entry.name, 'app'));
  return candidates.find(app=>{
    const resources=path.join(app,'resources');
    const appArchive=path.join(resources,'app.asar'),webviewArchive=path.join(resources,'webview.asar');
    if(!fs.existsSync(appArchive))return false;
    if(!fs.existsSync(webviewArchive))return true;
    try{return JSON.parse(fs.readFileSync(path.join(resources,'app.asar','package.json'),'utf8')).version!==undefined}
    catch{return false}
  })??null;
}
export function resolveDesktopBaseline(root, windowsApps = 'C:\\Program Files\\WindowsApps') {
  const cache = path.join(root, '.build/upstream');
  const provenanceFile = path.join(cache, 'provenance.json');
  const previous = fs.existsSync(provenanceFile) ? json(provenanceFile) : {};
  if(previous.archive&&fs.existsSync(previous.archive)&&previous.source&&fs.existsSync(previous.source)){
    const newer=latestWindowsApp(windowsApps);
    if(!newer||fs.realpathSync(previous.source)===fs.realpathSync(newer))return previous;
    const cachedVersion=previous.version??'0.0.0';
    const installedVersion=json(path.join(newer,'resources/app.asar/package.json')).version??'0.0.0';
    if(installedVersion===cachedVersion)return previous;
  }
  if (process.platform !== 'win32' && previous.platform === process.platform && previous.archive && fs.existsSync(previous.archive) && previous.source && fs.existsSync(previous.source)) return previous;
  const runtime = path.join(cache, 'runtime');
  const cachedSource = process.platform === 'darwin' ? path.join(runtime, 'Electron.app') : runtime;
  const cachedArchive = path.join(cachedSource, process.platform === 'darwin' ? 'Contents/Resources/app.asar' : 'resources/app.asar');
  if (fs.existsSync(cachedArchive) && (process.platform === 'win32' || previous.platform === process.platform)) {
    return { ...previous, source: cachedSource, archive: cachedArchive, cached: true };
  }
  // Earlier AXHub builds cached the unpacked ASAR and managed stage separately.
  // Recover that exact pinned runtime without depending on an expired Store path.
  const extracted = path.join(cache, 'asar');
  const stageManifest = path.join(root, '.artifacts/stage-manifest.json');
  if (fs.existsSync(path.join(extracted, 'package.json')) && fs.existsSync(stageManifest)) {
    const stage = json(stageManifest);
    if (stage.platform === 'win32' && fs.existsSync(stage.executable) && fs.existsSync(path.join(stage.resources, 'app.asar'))) {
      fs.mkdirSync(runtime, { recursive: true });
      fs.cpSync(stage.stage, runtime, { recursive: true });
      // The staged archive is the latest cached baseline and includes the native
      // unpacked entries; the static queue accepts previously applied patches.
      return { ...previous, source: runtime, archive: path.join(runtime, 'resources/app.asar'), cached: true, patchedBaseline: true };
    }
  }
  if (previous.archive && fs.existsSync(previous.archive) && previous.source && fs.existsSync(previous.source)) return previous;
  const source = process.env.AXHUB_UPSTREAM_APP || latestWindowsApp(windowsApps);
  if (!source) throw new Error('No cached desktop baseline or installed OpenAI.Codex package was found');
  const archive = path.join(source, 'resources/app.asar');
  if (!fs.existsSync(archive)) throw new Error(`Desktop archive is missing: ${archive}`);
  return { ...previous, source, archive, cached: false, discovered: true };
}
export function upstreamMain(metadata) {
  if (metadata.axhubUpstreamMain) return metadata.axhubUpstreamMain;
  if (metadata.main !== 'desktop/bootstrap.cjs') return metadata.main;
  // First AXHub caches predate axhubUpstreamMain.
  return '.vite/build/early-bootstrap.js';
}
