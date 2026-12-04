import { decodeStudioReleasePackage } from "./studio-staging-release-package";
// Fixed Studio pilot. Validation only; no deployment or execution of downloaded files.
const REPOSITORY="Trigenys/trigenys-studio";
const WORKFLOW=".github/workflows/staging-build-evidence.yml";
const APPROVED_WORKFLOW_BLOB="b4667e9202095ba8276723be488d62312b2bd0be";
const WORKER="trigenys-studio-staging-api";
const SHA=/^[a-f0-9]{40}$/;
const DIGEST=/^[a-f0-9]{64}$/;
const MAX_ARCHIVE=16*1024*1024;
const MAX_MANIFEST=32*1024;
const check=(condition:unknown,code="STUDIO_BUILD_EVIDENCE_INVALID")=>{if(!condition)throw Error(code);};
function record(value:unknown):Record<string,unknown>{
  check(value!==null&&typeof value==="object"&&!Array.isArray(value));
  return value as Record<string,unknown>;
}
function id(value:unknown):value is number{return typeof value==="number"&&Number.isSafeInteger(value)&&value>0;}
const hex=(bytes:ArrayBuffer)=>Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,"0")).join("");
async function digest(bytes:Uint8Array){return hex(await crypto.subtle.digest("SHA-256",Uint8Array.from(bytes).buffer));}

export interface StudioBuildAuthority {
  revision:string;
  repositoryId:number;
  workflowBlobSha:string;
  sourceConfigSha256:string;
  lockfileSha256:string;
  run:unknown;
  artifact:unknown;
}

/** All authority fields are obtained independently from GitHub by the future read-only adapter.
 * Never use manifest assertions as the source of authority. */
export function validateStudioBuildMetadata(a:StudioBuildAuthority,now=Date.now()){
  const run=record(a.run),artifact=record(a.artifact);
  check(SHA.test(a.revision)&&id(a.repositoryId)&&a.workflowBlobSha===APPROVED_WORKFLOW_BLOB&&
    DIGEST.test(a.sourceConfigSha256)&&DIGEST.test(a.lockfileSha256),"STUDIO_BUILD_AUTHORITY_INVALID");
  const repository=record(run.repository),head=record(run.head_repository),owner=record(artifact.workflow_run);
  check(id(run.id)&&id(run.run_attempt)&&run.path===WORKFLOW&&run.head_sha===a.revision&&
    run.head_branch==="main"&&run.status==="completed"&&run.conclusion==="success"&&
    (run.event==="push"||run.event==="workflow_dispatch")&&repository.id===a.repositoryId&&
    head.id===a.repositoryId&&repository.full_name===REPOSITORY&&head.full_name===REPOSITORY,
    "STUDIO_BUILD_RUN_UNQUALIFIED");
  const expires=typeof artifact.expires_at==="string"?Date.parse(artifact.expires_at):NaN;
  check(id(artifact.id)&&id(artifact.size_in_bytes)&&artifact.size_in_bytes<=MAX_ARCHIVE&&
    artifact.name==="studio-staging-build-"+run.id+"-"+run.run_attempt&&artifact.expired===false&&
    Number.isFinite(expires)&&expires>now&&typeof artifact.digest==="string"&&/^sha256:[a-f0-9]{64}$/.test(artifact.digest)&&
    owner.id===run.id&&owner.repository_id===a.repositoryId&&owner.head_repository_id===a.repositoryId&&
    owner.head_sha===a.revision&&owner.head_branch==="main","STUDIO_BUILD_ARTIFACT_UNQUALIFIED");
  return {runId:run.id as number,runAttempt:run.run_attempt as number,event:run.event as string,
    artifactId:artifact.id as number,size:artifact.size_in_bytes as number,digest:artifact.digest as string};
}

/** Bounded strict ZIP reader: exact two filenames, stored entries only (upload-artifact compression-level 0).
 * Read in memory, never extract paths or decompress the inner tarball. Reject any other ZIP dialect.
 */
function readStoredEvidenceZip(bytes:Uint8Array){
  check(bytes.length>=22&&bytes.length<=MAX_ARCHIVE);
  const d=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const u16=(n:number)=>d.getUint16(n,true),u32=(n:number)=>d.getUint32(n,true);
  const end=bytes.length-22;
  check(u32(end)===0x06054b50&&u16(end+4)===0&&u16(end+6)===0&&u16(end+8)===2&&u16(end+10)===2&&u16(end+20)===0);
  const central=u32(end+16),length=u32(end+12);
  check(central>=30&&central+length===end);
  const entries=new Map<string,Uint8Array>(),ranges:Array<[number,number]>=[];
  const decode=(b:Uint8Array)=>new TextDecoder("utf-8",{fatal:true}).decode(b);
  let p=central;
  for(let i=0;i<2;i++){
    check(p+46<=end&&u32(p)===0x02014b50);
    const flags=u16(p+8),method=u16(p+10),crc=u32(p+16),packed=u32(p+20),plain=u32(p+24),
      n=u16(p+28),extra=u16(p+30),comment=u16(p+32),local=u32(p+42);
    const next=p+46+n+extra+comment;
    check(next<=end&&n>0&&u16(p+34)===0&&method===0&&(flags&~0x0808)===0&&packed===plain&&plain>0);
    const name=decode(bytes.subarray(p+46,p+46+n));
    check((name==="manifest.json"||name==="staging-build.tar.gz")&&!entries.has(name));
    check(plain<=(name==="manifest.json"?MAX_MANIFEST:MAX_ARCHIVE));
    check(local+30<=central&&u32(local)===0x04034b50&&u16(local+6)===flags&&u16(local+8)===method&&u16(local+26)===n);
    const start=local+30+n+u16(local+28),finish=start+packed;
    check(start<=central&&finish<=central&&decode(bytes.subarray(local+30,local+30+n))===name);
    let extent=finish;
    if(flags&8){
      check(finish+12<=central);
      const desc=u32(finish)===0x08074b50?finish+4:finish;
      check(desc+12<=central&&u32(desc)===crc&&u32(desc+4)===packed&&u32(desc+8)===plain);
      extent=desc+12;
    }else check(u32(local+14)===crc&&u32(local+18)===packed&&u32(local+22)===plain);
    ranges.push([local,extent]);entries.set(name,bytes.subarray(start,finish));p=next;
  }
  ranges.sort((a,b)=>a[0]-b[0]);
  check(p===end&&ranges[0]?.[0]===0&&ranges[0]?.[1]===ranges[1]?.[0]&&ranges[1]?.[1]===central);
  return entries;
}

export async function verifyStudioStagingBuildEvidence(authority:StudioBuildAuthority,bytes:Uint8Array,now=Date.now()){
  const metadata=validateStudioBuildMetadata(authority,now);
  check(bytes.length===metadata.size&&"sha256:"+await digest(bytes)===metadata.digest,"STUDIO_BUILD_WRAPPER_MISMATCH");
  const entries=readStoredEvidenceZip(bytes);
  const manifest=record(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(entries.get("manifest.json")!)));
  const archive=entries.get("staging-build.tar.gz")!;
  check(manifest.schemaVersion===1&&manifest.kind==="OFFLINE_STAGING_BUILD_ONLY"&&
    manifest.repository===REPOSITORY&&manifest.worker===WORKER&&manifest.revision===authority.revision&&
    manifest.event===metadata.event&&manifest.runId===String(metadata.runId)&&manifest.runAttempt===String(metadata.runAttempt)&&
    typeof manifest.nodeVersion==="string"&&/^v24\.\d+\.\d+$/.test(manifest.nodeVersion)&&
    manifest.sourceConfigSha256===authority.sourceConfigSha256&&manifest.lockfileSha256===authority.lockfileSha256&&
    manifest.syntheticHyperdrive===true&&manifest.liveBindingsVerified===false&&manifest.deployed===false,
    "STUDIO_BUILD_MANIFEST_MISMATCH");
  const archiveSha256=await digest(archive);
  check(manifest.archiveSha256===archiveSha256&&archive[0]===0x1f&&archive[1]===0x8b,"STUDIO_BUILD_ARCHIVE_MISMATCH");
  return {status:"VERIFIED_OFFLINE_BUILD_ONLY" as const,revision:authority.revision,repository:REPOSITORY,
    runId:metadata.runId,runAttempt:metadata.runAttempt,artifactId:metadata.artifactId,
    wrapperDigest:metadata.digest,archiveSha256,liveBindingsVerified:false as const,deploymentAuthorized:false as const};
}

/** Internal artifact-to-release-package boundary. The original authority, outer
 * digest and manifest must qualify before any decompression. No public route.
 */
export async function readVerifiedStudioStagingPackage(authority:StudioBuildAuthority,bytes:Uint8Array,now=Date.now()){
  const receipt=await verifyStudioStagingBuildEvidence(authority,bytes,now);
  const archive=readStoredEvidenceZip(bytes).get("staging-build.tar.gz")!;
  return {receipt,package:await decodeStudioReleasePackage(archive)};
}
