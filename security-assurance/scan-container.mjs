import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {readFileSync,writeFileSync,lstatSync,mkdtempSync,rmSync,realpathSync,statSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {trivyResult} from './runtime-results.mjs';
const lock=JSON.parse(readFileSync(new URL('./runtime-lock.json',import.meta.url),'utf8'));
const shaFile=async file=>{const h=createHash('sha256');for await(const b of createReadStream(file))h.update(b);return h.digest('hex')};
const env={PATH:process.env.PATH,HOME:process.env.HOME,LANG:'C.UTF-8'};
export async function scanArchive({binary,archive,confirmed=false}){
  if(!confirmed)throw Error('explicit database download and archive scan approval required');
  const input=realpathSync(archive), info=lstatSync(archive);
  if(!info.isFile()||info.size<=0||info.size>2*1024**3)throw Error('regular archive <=2GiB required');
  const digest=await shaFile(input),tmp=mkdtempSync(join(tmpdir(),'appfactory-trivy-'));
  try{
    const raw=join(tmp,'report.json'), ignore=join(tmp,'ignore'), conf=join(tmp,'config.yaml');
    writeFileSync(ignore,'');writeFileSync(conf,'{}\n');
    const run=spawnSync(realpathSync(binary),['--config',conf,'image','--input',input,'--cache-dir',join(tmp,'cache'),
      '--scanners','vuln','--pkg-types','os,library','--list-all-pkgs','--ignorefile',ignore,
      '--offline-scan','--format','json','--output',raw,'--exit-code','42','--timeout','5m'],
      {cwd:tmp,env,stdio:'ignore',timeout:360000});
    let result={status:'ERROR',packages:0,findings:0};
    if(!run.error&&!run.signal&&run.status!==null){
      try{if(statSync(raw).size<=32*1024*1024)result=trivyResult(run.status,JSON.parse(readFileSync(raw,'utf8')))}catch{}
    }
    if(digest!==await shaFile(input))throw Error('archive mutated during scan');
    return {schemaVersion:1,tool:lock.tools.trivy,archiveSha256:digest,generatedAt:new Date().toISOString(),
      scope:'Local image archive; OS/library known vulnerabilities; no execution, secret or configuration scan',...result,releaseEligible:false};
  }finally{rmSync(tmp,{recursive:true,force:true})}
}
if(process.argv[1]&&resolve(process.argv[1])===new URL(import.meta.url).pathname){
  try{
    const [binary,archive,output,confirmed]=process.argv.slice(2);
    const r=await scanArchive({binary,archive,confirmed:confirmed==='true'});
    writeFileSync(output,JSON.stringify(r,null,2)+'\n',{flag:'wx',mode:0o600});
    console.log(JSON.stringify({status:r.status,packages:r.packages,findings:r.findings,releaseEligible:false}));
    if(r.status!=='CLEAN')process.exitCode=2;
  }catch{console.error('Container scan failed or approval missing; no conclusion.');process.exitCode=1}
}
