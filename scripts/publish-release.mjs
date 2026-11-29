import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {sha256} from './lib/build-inputs.mjs';
const directory=path.resolve(process.argv[2]??'release-assets');
const version=JSON.parse(fs.readFileSync('package.json')).version;
const tag=`v${version}`,repository=process.env.GITHUB_REPOSITORY;
const source=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
const target=execFileSync('git',['rev-parse',`${tag}^{commit}`],{encoding:'utf8'}).trim();
if(target!==source)throw Error('Release tag and tested source differ');
const manifests=fs.readdirSync(directory).filter(name=>name.endsWith('-manifest.json'));
const platforms=new Set(),files=[],sums=[];
for(const name of manifests){
  const manifest=JSON.parse(fs.readFileSync(path.join(directory,name)));
  if(manifest.version!==version||manifest.sourceRevision!==source)throw Error('Artifact source mismatch');
  platforms.add(`${manifest.platform}-${manifest.arch}`);files.push(path.join(directory,name));
  for(const item of manifest.artifacts){
    if(path.basename(item.name)!==item.name)throw Error('Invalid release artifact name');
    const file=path.join(directory,item.name);
    if(fs.statSync(file).size!==item.bytes||await sha256(file)!==item.sha256)throw Error('Artifact integrity mismatch');
    files.push(file);sums.push(`${item.sha256}  ${item.name}`);
  }
}
for(const platform of ['win32-x64','darwin-arm64','linux-x64'])
  if(!platforms.has(platform))throw Error(`Missing tested platform: ${platform}`);
for(const expression of [/Setup-x64\.exe$/,/portable-x64\.exe$/,/arm64\.dmg$/,/x64\.AppImage$/,/x64\.deb$/])
  if(!files.some(file=>expression.test(file)))throw Error(`Missing required installer: ${expression}`);
const checksum=path.join(directory,'SHA256SUMS.txt');
fs.writeFileSync(checksum,sums.sort().join('\n')+'\n');files.push(checksum);
const notes=fs.readFileSync('CHANGELOG.md','utf8').split(/^---\s*$/m,1)[0].trim();
fs.writeFileSync('release-notes.md',notes);
const gh=args=>execFileSync('gh',args,{stdio:'inherit'});
gh(['release','create',tag,...files,'--repo',repository,'--target',source,'--title',`AXHub ${version}`,'--notes-file','release-notes.md','--draft']);
gh(['release','edit',tag,'--repo',repository,'--draft=false','--latest']);
