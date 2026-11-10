import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root=path.resolve(import.meta.dirname,'..');
const lock=JSON.parse(fs.readFileSync(path.join(root,'upstream.lock.json'),'utf8'));
const references=path.join(root,'.references');
const run=(args,cwd,options={})=>execFileSync('git',['-c','core.longpaths=true',...args],{cwd,stdio:'inherit',...options});

for(const [key,relative] of [['codex','codex'],['proxy','proxy'],['v8','codex/axhub-v8']]) {
  const {repo,commit}=lock[key];
  if(!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(repo)||!/^([0-9a-f]{40})$/.test(commit))throw new Error(`Invalid pinned source: ${key}`);
  const directory=path.join(references,relative);
  fs.mkdirSync(directory,{recursive:true});
  if(!fs.existsSync(path.join(directory,'.git')))run(['init'],directory);
  let head='';
  try {head=run(['rev-parse','--verify','HEAD'],directory,{stdio:['ignore','pipe','ignore'],encoding:'utf8'}).trim();} catch {}
  if(head&&head!==commit)throw new Error(`${directory} already contains a different revision; leave it untouched or use a clean AXHub workspace`);
  if(!head) {
    run(['fetch','--depth=1','--no-recurse-submodules',repo,commit],directory);
    run(['checkout','--detach','FETCH_HEAD'],directory);
    head=run(['rev-parse','HEAD'],directory,{encoding:'utf8',stdio:['ignore','pipe','inherit']}).trim();
  }
  if(head!==commit)throw new Error(`Source checkout mismatch for ${key}`);
  console.log(`${key}: ${head}`);
}
