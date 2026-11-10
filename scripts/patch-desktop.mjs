import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import * as asar from '@electron/asar';
const require=createRequire(import.meta.url);
const acorn=require('acorn');

const root=path.resolve(import.meta.dirname,'..');
const unpacked=path.join(root,'.build/upstream/asar');
const sourcePackage=path.join(unpacked,'package.json');
if(!fs.existsSync(sourcePackage))throw new Error('Run npm run prepare:upstream before applying the desktop patch queue');
const provenance=JSON.parse(fs.readFileSync(path.join(root,'.build/upstream/provenance.json'),'utf8'));
const locked=JSON.parse(fs.readFileSync(path.join(root,'upstream.lock.json'),'utf8')).desktop.version;
if(provenance.version!==locked)throw new Error(`Patch queue version mismatch: ${provenance.version}`);
const digest=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const patches=[];
const record=(file,id,from,to)=>{
  const data=fs.readFileSync(file);
  fs.writeFileSync(file,to);
  patches.push({file:path.relative(unpacked,file).replaceAll('\\','/'),id,sourceSha256:createHash('sha256').update(from).digest('hex'),patchedSha256:digest(file)});
};

const metadata=JSON.parse(fs.readFileSync(sourcePackage,'utf8'));
const originalPackage=fs.readFileSync(sourcePackage);
metadata.name='axhub-desktop';
metadata.productName='AXHub';
metadata.author='AXHub contributors';
metadata.version='0.1.0';
metadata.description='AXHub multi-provider engineering workspace';
metadata.main='desktop/bootstrap.cjs';
metadata.codexWindowsPackageIdentity='org.axhub.desktop';
metadata.axhubBuildFlavor='production';
record(sourcePackage,'product-metadata',originalPackage,Buffer.from(JSON.stringify(metadata,null,2)+'\n'));
// The original distribution metadata identifies the Windows Store package and updater feed.
const main=path.join(unpacked,'.vite/build');
for(const name of fs.readdirSync(main).filter(n=>n.startsWith('build-flavor-')&&n.endsWith('.js'))){
  const file=path.join(main,name),source=fs.readFileSync(file,'utf8'),ast=acorn.parse(source,{ecmaVersion:'latest',sourceType:'module'});
const methods=new Set(['shouldIncludeSparkle','shouldIncludeWindowsUpdater','shouldIncludeWindowsMsixUpdater','shouldIncludeLinuxPackageUpdater','shouldIncludeUpdater']);
  const spans=[];
  const visit=node=>{
    if(!node||typeof node!=='object')return;
    if(node.type==='Property'&&methods.has(node.key?.name??node.key?.value)&&node.value?.type==='FunctionExpression'){
      if(node.value.body?.type!=='BlockStatement'||node.value.body.body.length!==1||node.value.body.body[0].type!=='ReturnStatement')throw new Error(`Unexpected updater implementation: ${node.key.name}`);
      const returned=node.value.body.body[0];
      if(!(returned.argument?.type==='UnaryExpression'&&returned.argument.operator==='!'&&returned.argument.argument.type==='Literal'&&returned.argument.argument.value===1)){
        spans.push({id:node.key.name,start:node.value.body.start,end:node.value.body.end});
      }
    }
    for(const [key,value]of Object.entries(node)){
      if(key==='start'||key==='end')continue;
      if(Array.isArray(value)){for(const child of value)if(child?.type)visit(child);}
      else if(value?.type)visit(value);
    }
  };
  visit(ast);
  if(!methods.has('shouldIncludeUpdater'))throw new Error(`Updater implementation changed in ${name}`);
  let patched=source;
  for(const span of spans.sort((a,b)=>b.start-a.start))patched=patched.slice(0,span.start)+'{return !1}'+patched.slice(span.end);
  record(file,`updater-and-store-gates:${name}`,Buffer.from(source),Buffer.from(patched));
}
const preload=path.join(unpacked,'.vite/build/preload.js');
const preloadSource=fs.readFileSync(preload,'utf8');
if(!preloadSource.includes('electronBridge'))throw new Error('Expected Codex preload bridge is missing');
const preloadExtension=fs.readFileSync(path.join(root,'desktop/preload-extension.cjs'),'utf8');
record(preload,'axhub-owned-settings-bridge',Buffer.from(preloadSource),Buffer.from(`${preloadSource}\n;${preloadExtension}\n`));
const htmlPath=path.join(unpacked,'webview/index.html');
let html=fs.readFileSync(htmlPath,'utf8');
if(html.includes('assets/axhub-entry.js'))throw new Error('AXHub renderer patch already applied');
const closeBody=html.lastIndexOf('</body>');
if(closeBody<0)throw new Error('Codex webview document structure changed');
html=`${html.slice(0,closeBody)}\n<link rel="stylesheet" href="./assets/axhub.css">\n<script type="module" src="./assets/axhub-entry.js"></script>\n${html.slice(closeBody)}`;
record(htmlPath,'localized-settings-entry',Buffer.from(fs.readFileSync(htmlPath,'utf8')),Buffer.from(html));
const assets=path.join(unpacked,'webview/assets');
for(const file of ['axhub-entry.js','axhub.css','i18n.js'])fs.copyFileSync(path.join(root,'desktop/renderer',file),path.join(assets,file));
fs.mkdirSync(path.join(unpacked,'desktop'),{recursive:true});
for(const file of ['bootstrap.cjs','control.cjs','services.cjs','store.cjs','model-template.json'])fs.copyFileSync(path.join(root,'desktop',file),path.join(unpacked,'desktop',file));
const bundledToml=path.join(unpacked,'node_modules/smol-toml');
fs.rmSync(bundledToml,{recursive:true,force:true});
fs.cpSync(path.join(root,'node_modules/smol-toml'),bundledToml,{recursive:true});
const updated=JSON.parse(fs.readFileSync(path.join(root,'.build/upstream/provenance.json'),'utf8'));
const buildRoot=path.join(root,'.build');
const runtime=JSON.parse(fs.readFileSync(sourcePackage,'utf8'));
const runtimeVersion=runtime.version;
const archive=path.join(buildRoot,'AXHub-patched.app.asar');
if(fs.existsSync(archive))fs.unlinkSync(archive);
await asar.createPackage(unpacked,archive);
const contents={sourceVersion:runtimeVersion,sourceArchiveSha256:provenance.archiveSha256,patchedArchiveSha256:digest(archive),patches,output:archive};
fs.writeFileSync(path.join(buildRoot,'desktop-patches.json'),JSON.stringify(contents,null,2));
console.log(JSON.stringify(contents,null,2));
