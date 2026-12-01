import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, lstatSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, relative, isAbsolute, dirname, join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
const lock=JSON.parse(readFileSync(new URL('./scanner-lock.json',import.meta.url),'utf8'));
const rules=fileURLToPath(new URL('./semgrep-rules.yml',import.meta.url));
const extensions=new Set(['.js','.jsx','.mjs','.cjs','.ts','.tsx','.mts','.cts']);
const outcome=(status,findings=0,files=0)=>({status,findings,files});
const normalizedPath=p=>typeof p==='string'?p.replace(/^\/src\//,'').replace(/^\.\//,''):null;
export function sastResult(exit,data,expected) {
  if(![0,1].includes(exit)||!Array.isArray(data?.results)||!Array.isArray(data.errors)||
    data.errors.length||!Array.isArray(data.paths?.scanned)||!Array.isArray(expected))return outcome('ERROR');
  if(!expected.length)return outcome('NO_COVERAGE');
  const scanned=new Set(data.paths.scanned.map(normalizedPath));
  if(scanned.size!==expected.length||expected.some(p=>!scanned.has(p)))return outcome('NO_COVERAGE',data.results.length,scanned.size);
  if(!data.results.every(r=>typeof r?.check_id==='string'&&r.check_id.length&&scanned.has(normalizedPath(r.path))))return outcome('ERROR');
  if((exit===0)!==(data.results.length===0))return outcome('ERROR');
  return outcome(data.results.length?'FINDINGS':'CLEAN',data.results.length,scanned.size);
}
export function runSast(root,tracked,tmp,env) {
  const expected=tracked.filter(p=>extensions.has(extname(p)));
  if(!expected.length||expected.length>2000)return outcome('NO_COVERAGE');
  const snapshot=join(tmp,'sast-source');mkdirSync(snapshot,{mode:0o700});
  let total=0;
  try {
    for(const p of expected){
      const src=resolve(root,p), rel=relative(root,realpathSync(src)), info=lstatSync(src);
      if(rel!==p||rel.startsWith('..')||isAbsolute(rel)||!info.isFile()||info.size>1000000)return outcome('NO_COVERAGE');
      total+=info.size;if(total>50*1024*1024)return outcome('NO_COVERAGE');
      const dst=join(snapshot,p);mkdirSync(dirname(dst),{recursive:true,mode:0o700});writeFileSync(dst,readFileSync(src),{mode:0o600});
    }
    const image=lock.tools.semgrep.image;
    const pull=spawnSync('docker',['pull','--platform','linux/amd64',image],{stdio:'ignore',timeout:240000,env});
    if(pull.status!==0||pull.error)return outcome('ERROR');
    const r=spawnSync('docker',['run','--rm','--pull=never','--platform','linux/amd64','--network','none','--read-only',
      '--cap-drop','ALL','--security-opt','no-new-privileges','--pids-limit','256','--memory','2g','--cpus','2',
      '--user',process.getuid()+':'+process.getgid(),'--tmpfs','/tmp:rw,nosuid,nodev,size=256m','-e','HOME=/tmp','-e','SEMGREP_LOG_FILE=/tmp/semgrep.log',
      '--mount','type=bind,src='+snapshot+',dst=/src,readonly','--mount','type=bind,src='+rules+',dst=/appfactory-rules.yml,readonly',
      '--workdir','/src','--entrypoint','semgrep',image,'scan','--oss-only','--config','/appfactory-rules.yml','--metrics=off',
      '--disable-version-check','--disable-nosem','--no-git-ignore','--strict','--error','--json','--jobs=2','--max-target-bytes=1000000','/src'],
      {encoding:'utf8',maxBuffer:32*1024*1024,timeout:240000,env,stdio:['ignore','pipe','ignore']});
    if(r.error||r.signal)return outcome('ERROR');
    return sastResult(r.status,JSON.parse(r.stdout),expected);
  }catch{return outcome('ERROR')}
}
// Inventory-only CycloneDX 1.5 from existing OSV all-packages output. No invented graph.
export function componentBom(revision,reports) {
  if(!/^[a-f0-9]{40}$/.test(revision)||!Array.isArray(reports)||!reports.length)throw Error('missing inventory');
  const components=new Map();
  for(const report of reports){
    if(!Array.isArray(report?.results)||!report.results.length)throw Error('missing results');
    let packages=0;
    for(const s of report.results){
      if(!Array.isArray(s?.packages))throw Error('missing packages');
      for(const item of s.packages){
        const p=item?.package;
        if(!p||p.ecosystem!=='npm'||typeof p.name!=='string'||!p.name||typeof p.version!=='string'||!p.version)throw Error('unsupported package');
        const key=JSON.stringify([p.ecosystem,p.name,p.version]);const id=createHash('sha256').update(key).digest('hex');
        components.set(key,{type:'library',name:p.name,version:p.version,'bom-ref':'urn:appfactory:component:'+id});
        packages++;
      }
    }
    if(!packages)throw Error('empty lockfile inventory');
  }
  return {bomFormat:'CycloneDX',specVersion:'1.5',version:1,metadata:{component:{type:'application',name:'source-candidate',version:revision},
    properties:[{name:'appfactory:scope',value:'OSV npm lockfile component inventory; dependency graph and deployment completeness not verified'}]},
    components:[...components.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([,v])=>v)};
}
export function bomSummary(revision,reports,dependencyStatus,destination) {
  if(!['CLEAN','FINDINGS'].includes(dependencyStatus))return {status:'NO_COVERAGE',components:0};
  try{
    const bom=componentBom(revision,reports),bytes=JSON.stringify(bom,null,2)+'\n';
    if(destination)writeFileSync(destination,bytes,{flag:'wx',mode:0o600});
    return {status:'GENERATED',components:bom.components.length,sha256:createHash('sha256').update(bytes).digest('hex'),specVersion:bom.specVersion};
  }catch{return {status:'ERROR',components:0}}
}
