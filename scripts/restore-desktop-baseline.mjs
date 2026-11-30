import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {sha256} from './lib/build-inputs.mjs';
const build=path.resolve('.build'),directory=path.join(build,'baseline-download');
fs.mkdirSync(directory,{recursive:true});
execFileSync('gh',['release','download','windows-build-inputs-0.1.14','--repo',process.env.GITHUB_REPOSITORY,'--pattern','*windows-build-inputs.zip','--dir',directory],{stdio:'inherit'});
const archive=path.join(directory,fs.readdirSync(directory).find(name=>name.endsWith('.zip')));
if(await sha256(archive)!=='4efa027509a730ab04ddeecfb64264cc1d2908fdd17a2c60c9c50d36b5ac69fb')throw Error('Immutable desktop input checksum mismatch');
if(process.platform==='win32'){
  execFileSync(path.join(process.env.SystemRoot,'System32','tar.exe'),['-xf',archive,'-C',build],{stdio:'inherit'});
  // Only reuse the pinned desktop shell; current native binaries are built below.
  execFileSync(process.execPath,['scripts/restore-windows-build-inputs.mjs','--runtime-only'],{stdio:'inherit'});
}else{
  const script=`
import hashlib,json,pathlib,sys,zipfile
root=pathlib.Path(sys.argv[1])
with zipfile.ZipFile(sys.argv[2]) as z:
    manifest=json.loads(z.read('input-manifest.json'))
    for name in z.namelist():
        if name in ('input-manifest.json','upstream/provenance.json') or name.startswith('upstream/runtime/resources/app.asar'):
            target=(root/name).resolve()
            assert target.is_relative_to(root.resolve())
            z.extract(name,root)
    source=root/'upstream/runtime/resources/app.asar'
    assert hashlib.file_digest(source.open('rb'),'sha256').hexdigest()==manifest['hashes']['upstream/runtime/resources/app.asar']
`;
  execFileSync('python3',['-c',script,build,archive],{stdio:'inherit'});
}
fs.unlinkSync(archive);
