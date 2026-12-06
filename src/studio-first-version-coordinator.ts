// Internal one-shot coordination for the reserved Studio staging Worker.
// Reuses the durable claim / compare-and-set / recovery pattern in
// access-preparation-coordinator.ts. The claim is not authorization.
// No public route, automatic retries, deployment or provider operations here.
const WORKER_ID="12cc1954c77c42a6abba85783de7922a";
const SHA=/^[a-f0-9]{40}$/;
const DIGEST=/^[a-f0-9]{64}$/;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const INSERT="INSERT INTO appfactory_studio_first_version (worker_id, operation_id, revision, archive_sha256, config_sha256, state, started_at) VALUES (?, ?, ?, ?, ?, 'running', ?) ON CONFLICT(worker_id) DO NOTHING";
const READ="SELECT revision, archive_sha256, config_sha256, state, version_id FROM appfactory_studio_first_version WHERE worker_id = ?";
const FINISH="UPDATE appfactory_studio_first_version SET state = ?, finished_at = ?, version_id = ? WHERE worker_id = ? AND operation_id = ? AND state = 'running'";

export class StudioFirstVersionError extends Error {
  constructor(readonly code:string){super(code);this.name="StudioFirstVersionError";}
}
type Intent={workerId:string;revision:string;archiveSha256:string;configSha256:string};
type VersionReceipt={
  workerId:string;revision:string;archiveSha256:string;configSha256:string;versionId:string;
};
type Row={revision:string;archive_sha256:string;config_sha256:string;state:string;version_id:string|null};
function validIntent(i:Intent){
  return i.workerId===WORKER_ID&&typeof i.revision==="string"&&SHA.test(i.revision)&&
    typeof i.archiveSha256==="string"&&DIGEST.test(i.archiveSha256)&&
    typeof i.configSha256==="string"&&DIGEST.test(i.configSha256);
}
function versionId(v:unknown):v is string{return typeof v==="string"&&UUID.test(v);}
function sameIntent(row:Row,i:Intent){
  return row.revision===i.revision&&row.archive_sha256===i.archiveSha256&&row.config_sha256===i.configSha256;
}
const fail=(code:string):never=>{throw new StudioFirstVersionError(code);};

/** Caller must independently authorize the fixed operation and qualify current
 * evidence and isolation. Callback must recheck preconditions after claim,
 * then upload only the exact approved version, never activate traffic.
 * Provider effect + ledger write are not one atomic transaction. A lost
 * response leaves a permanent claim; only separate reviewed reconciliation
 * can resolve it. A replay receipt is historical, not live readback.
 */
export async function coordinateStudioFirstVersion(db:D1Database|undefined,input:Intent,
  upload:()=>Promise<VersionReceipt>){
  if(!db)return fail("STUDIO_VERSION_COORDINATION_UNAVAILABLE");
  if(!validIntent(input))return fail("STUDIO_VERSION_INTENT_INVALID");
  const intent={workerId:input.workerId,revision:input.revision,
    archiveSha256:input.archiveSha256,configSha256:input.configSha256};
  const operation=crypto.randomUUID();
  const now=()=>new Date().toISOString();
  let claimed=false;
  try{
    const inserted=await db.prepare(INSERT).bind(WORKER_ID,operation,intent.revision,
      intent.archiveSha256,intent.configSha256,now()).run();
    if(!inserted.success||![0,1].includes(inserted.meta.changes))
      return fail("STUDIO_VERSION_COORDINATION_UNAVAILABLE");
    if(inserted.meta.changes===0){
      const row=await db.prepare(READ).bind(WORKER_ID).first<Row>();
      if(!row)return fail("STUDIO_VERSION_RECOVERY_REQUIRED");
      if(!sameIntent(row,intent))return fail("STUDIO_VERSION_INTENT_CONFLICT");
      if(row.state==="version_uploaded"&&versionId(row.version_id))
        return {status:"ALREADY_RECORDED_VERSION" as const,...intent,versionId:row.version_id,
          deploymentAuthorized:false as const,liveBindingsVerified:false as const};
      return fail("STUDIO_VERSION_RECOVERY_REQUIRED");
    }
    claimed=true;
    const receipt=await upload();
    if(!receipt||receipt.workerId!==intent.workerId||receipt.revision!==intent.revision||
      receipt.archiveSha256!==intent.archiveSha256||receipt.configSha256!==intent.configSha256||
      !versionId(receipt.versionId))return fail("STUDIO_VERSION_RECOVERY_REQUIRED");
    const finished=await db.prepare(FINISH).bind("version_uploaded",now(),receipt.versionId,
      WORKER_ID,operation).run();
    if(!finished.success||finished.meta.changes!==1)return fail("STUDIO_VERSION_RECOVERY_REQUIRED");
    return {status:"VERSION_UPLOAD_RECORDED" as const,...intent,versionId:receipt.versionId,
      deploymentAuthorized:false as const,liveBindingsVerified:false as const};
  }catch(error){
    if(claimed){
      try{await db.prepare(FINISH).bind("recovery_required",now(),null,WORKER_ID,operation).run();}
      catch{/* Preserve durable running claim. */}
      return fail("STUDIO_VERSION_RECOVERY_REQUIRED");
    }
    if(error instanceof StudioFirstVersionError)throw error;
    return fail("STUDIO_VERSION_COORDINATION_UNAVAILABLE");
  }
}
