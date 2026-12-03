import { WorkflowDispatchError, resolveWorkflowContract } from "./workflow-dispatch";
type Row={state:string;run_id:number|null};
type Receipt={status:"DISPATCHED"|"ALREADY_DISPATCHED";runId:number};
const read="SELECT state, run_id FROM appfactory_workflow_dispatch WHERE contract_id = ?";
const finish="UPDATE appfactory_workflow_dispatch SET state=?, finished_at=?, run_id=? WHERE contract_id=? AND operation_id=? AND state='running'";
const validRunId=(id:unknown):id is number=>typeof id==="number"&&Number.isSafeInteger(id)&&id>0;
export async function recordedWorkflowRun(db:D1Database,contract:unknown):Promise<number>{
  resolveWorkflowContract(contract);
  const row=await db.prepare(read).bind(contract).first<Row>();
  if(row?.state!=="dispatched"||!validRunId(row.run_id))
    throw new WorkflowDispatchError("WORKFLOW_RECEIPT_UNAVAILABLE");
  return row.run_id;
}
/** Reuse AppFactory's durable fenced-claim pattern. No retries after an
 * ambiguous provider outcome; no arbitrary SQL, reset or deletion API.
 */
export async function coordinateWorkflowDispatch(
  db:D1Database,contract:unknown,actorId:unknown,send:()=>Promise<number>
):Promise<Receipt>{
  resolveWorkflowContract(contract);
  if(typeof actorId!=="string"||!(/^[a-zA-Z0-9_-]{1,128}$/).test(actorId))
    throw new WorkflowDispatchError("WORKFLOW_ACTOR_INVALID");
  const op=crypto.randomUUID(), now=()=>new Date().toISOString();
  const result=await db.prepare("INSERT INTO appfactory_workflow_dispatch (contract_id, operation_id, actor_id, state, started_at) VALUES (?, ?, ?, 'running', ?) ON CONFLICT(contract_id) DO NOTHING")
    .bind(contract,op,actorId,now()).run();
  if(!result.success||![0,1].includes(result.meta.changes))
    throw new WorkflowDispatchError("WORKFLOW_COORDINATION_UNAVAILABLE");
  if(result.meta.changes===0){
    const row=await db.prepare(read).bind(contract).first<Row>();
    if(row?.state==="dispatched"&&validRunId(row.run_id))return {status:"ALREADY_DISPATCHED",runId:row.run_id};
    throw new WorkflowDispatchError("WORKFLOW_RECOVERY_REQUIRED");
  }
  try{
    const runId=await send();
    if(!validRunId(runId))throw new WorkflowDispatchError("WORKFLOW_RECEIPT_INVALID");
    const updated=await db.prepare(finish).bind("dispatched",now(),runId,contract,op).run();
    if(!updated.success||updated.meta.changes!==1)throw new WorkflowDispatchError("WORKFLOW_RECOVERY_REQUIRED");
    return {status:"DISPATCHED",runId};
  }catch{
    try{await db.prepare(finish).bind("recovery_required",now(),null,contract,op).run();}catch{/* preserve running claim */}
    throw new WorkflowDispatchError("WORKFLOW_RECOVERY_REQUIRED");
  }
}
