// Runs the exact AppFactory consumer and a pinned Storage checkout in workerd.
// Isolated loopback; no remote credentials or production bindings.
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtemp,writeFile,rm,realpath} from "node:fs/promises";
import {createServer} from "node:net";
import {fileURLToPath} from "node:url";
import path from "node:path";
import {setTimeout as delay} from "node:timers/promises";
const root=fileURLToPath(new URL("../",import.meta.url));
const storage=await realpath(path.join(root,".qualification-storage","backend"));
const tmp=await mkdtemp(path.join(root,".binding-test-"));
const env={CI:"true",WRANGLER_SEND_METRICS:"false"};
for(const k of ["PATH","HOME","TMPDIR","LANG","LC_ALL"])if(process.env[k])env[k]=process.env[k];
let child,tail="";
async function port(){
 const s=createServer();await new Promise((r,j)=>{s.once("error",j);s.listen(0,"127.0.0.1",r);});
 const p=s.address().port;await new Promise(r=>s.close(r));return p;
}
try{
 const primary=path.join(tmp,"appfactory.json"),secondary=path.join(tmp,"storage.json");
 await writeFile(primary,JSON.stringify({name:"appfactory-qualification",main:path.join(root,"test/fixtures/backup-ops-consumer.ts"),
 compatibility_date:"2026-10-01",workers_dev:false,services:[
 {binding:"OBS",service:"storage-qualification",entrypoint:"BackupGrantObserver"},{binding:"DEFAULT_STORAGE",service:"storage-qualification"}]}),{mode:0o600});
 await writeFile(secondary,JSON.stringify({name:"storage-qualification",main:path.join(storage,"src/backup-grant-entrypoint.mjs"),
 compatibility_date:"2026-10-01",workers_dev:false,d1_databases:[{binding:"DB",database_name:"qualification",database_id:"00000000-0000-4000-8000-000000000002"}],
 r2_buckets:[{binding:"MEDIA_BUCKET",bucket_name:"qualification"}]}),{mode:0o600});
 const p=await port(),origin="http://127.0.0.1:"+p;
 child=spawn(path.join(root,"node_modules/.bin/wrangler"),["dev","--local","--config",primary,"--config",secondary,"--persist-to",path.join(tmp,"state"),"--ip","127.0.0.1","--port",String(p)],{cwd:root,env,detached:true,stdio:["ignore","pipe","pipe"]});
 let failed=false;child.once("error",()=>{failed=true;});
 for(const stream of [child.stdout,child.stderr])stream.on("data",x=>{tail=(tail+x.toString()).slice(-6000);});
 let ready=false;
 for(let i=0;i<60;i++){
  if(failed||child.exitCode!==null)break;
  try{const r=await fetch(origin+"/ready",{signal:AbortSignal.timeout(1000)});if(r.ok){await r.text();ready=true;break;}}catch{}
  await delay(500);
 }
 assert.ok(ready,"local binding not ready");
 const r=await fetch(origin+"/observe",{signal:AbortSignal.timeout(8000)});
 assert.equal(r.status,200);
 const j=await r.json();
 assert.deepEqual(j.observation.grant,{status:"unknown"});
 assert.equal(j.observation.version,null);
 assert.deepEqual(j.decision,{status:"BLOCKED",blockers:["GRANT_REVIEW_REQUIRED"],next:"REVIEW_GRANT"});
 const pub=await fetch(origin+"/public",{signal:AbortSignal.timeout(8000)});assert.equal(pub.status,404);await pub.text();
 console.log("PASS exact AppFactory adapter -> actual Storage named entrypoint -> readiness gate; public route denied; authority unknown and blocked");
}catch(e){console.error(tail);throw e;}
finally{
 if(child?.pid&&child.exitCode===null&&child.signalCode===null){
  const exited=new Promise(r=>child.once("exit",r));
  try{process.kill(-child.pid,"SIGKILL");}catch{}
  await Promise.race([exited,delay(2000)]);
 }
 await rm(tmp,{recursive:true,force:true,maxRetries:3});
}
