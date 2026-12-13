import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';

const root=path.resolve(import.meta.dirname,'..');
const protectedValues=[Buffer.from([64,83,49,148].join('.'))];
for(const [name,value]of Object.entries(process.env))
  if(/(?:TOKEN|PASSWORD|SECRET|API_KEY|ACCESS_KEY)$/.test(name)&&value.length>=16)protectedValues.push(Buffer.from(value));
const forbiddenName=name=>/^(?:xj|yhyq)\.md$|^(?:auth|credentials)\.json$|^axhub\.(?:config\.toml|threads\.json|credentials)/i.test(name);
const issues=[];
// Pinned macOS Rust binary merges the literal project-key prefix with adjacent
// error/format strings. This exact 43-byte constant was inspected privately;
// the exception is content-addressed, not a credential-family suppression.
const nonSecretConstantHashes=new Set(['b151f5a22ad80e5b94f6d04b38bcd73daf214a3591a14d4939a29c12c1f41276',
  // Official Windows sandbox service merges FedRAMP key-format prefixes with
  // refresh-token error identifiers. This exact linker constant is not a key.
  '50e2c161098486ef7c9c4627785f99b6df0c8c432d9470b558c030cad2dcc171',
  // Current native Rust links the two FedRAMP key prefixes from api_key.rs
  // directly to the login crate label. Exact constant verified against source.
  '5045032a4c9a448e9c399db2c8f116502ee0c1bc8cff3f6c56b50cfceb653be0']);
async function scan(file,label){
  if(forbiddenName(path.basename(file)))issues.push({file:label,kind:'private-file'});
  let tail=Buffer.alloc(0);
  for await(const chunk of fs.createReadStream(file,{highWaterMark:1024*1024})){
    const data=Buffer.concat([tail,chunk]);
    if(protectedValues.some(value=>data.includes(value))){issues.push({file:label,kind:'protected-value'});break;}
    const text=data.toString('utf8');
    // Header/parser constants alone are common in TLS libraries, not keys.
    // Match complete API-key formats, not linker-merged terminfo capabilities
    // such as a short "sk-" literal adjacent to underscore-separated names.
    const credentials=text.match(/(?:\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{30,}|\bcf(?:at|ut)_[A-Za-z0-9]{24,}|\bsk-(?:(?:proj-|ant-(?:api|oat)\d+-)[A-Za-z0-9_-]{32,}|(?=[A-Za-z0-9]*\d)[A-Za-z0-9]{32,})(?![A-Za-z0-9_-])|-----BEGIN (?:RSA |OPENSSH )?PRIVATE KEY-----\r?\n[A-Za-z0-9+/]{24,})/g)??[];
    const secret=credentials.find(value=>!/(?:fixture|example|dummy|mock|sk-test)/i.test(value)
      &&!nonSecretConstantHashes.has(createHash('sha256').update(value).digest('hex')));
    if(secret){
      issues.push({file:label,kind:'credential',length:secret.length,
        shape:secret.replace(/[a-z]/g,'a').replace(/[A-Z]/g,'A').replace(/[0-9]/g,'0'),
        digest:createHash('sha256').update(secret).digest('hex')});break;
    }
    if(/(?:[A-Z]:[\\/]+Users[\\/]+Administrator[\\/]|[A-Z]:[\\/]+This_human_|\/Users\/Administrator\/)/i.test(text)){
      issues.push({file:label,kind:'personal-path'});break;
    }
    tail=data.subarray(-4096);
  }
}
let files=0;
if(process.argv.includes('--stage')){
  const stage=JSON.parse(fs.readFileSync(path.join(root,'.artifacts/stage-manifest.json')));
  async function visit(dir){
    for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
      const file=path.join(dir,entry.name);
      if(entry.isDirectory())await visit(file);
      else if(entry.isFile()){files++;await scan(file,path.relative(stage.stage,file));}
    }
  }
  await visit(stage.stage);
}else{
  const names=execFileSync('git',['ls-files','-z'],{cwd:root}).toString().split('\0').filter(Boolean);
  for(const name of names){
    const file=path.join(root,name);
    if(fs.existsSync(file)){files++;await scan(file,name);}
  }
}
console.log(JSON.stringify({files,findings:issues}));
if(issues.length)process.exitCode=1;
