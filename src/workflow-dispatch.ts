// Fixed capability registry. Callers choose a contract, never a repo/ref/input.
export const WORKFLOW_CONTRACTS = {
  "studio-staging-r2:v1": {
    repository:"Trigenys/trigenys-studio",
    workflow:"appfactory-infrastructure-staging.yml",
    ref:"main",
    inputs:{prepare_r2:"true",prepare_hyperdrive:"false"},
  },
} as const;
export type WorkflowContractId = keyof typeof WORKFLOW_CONTRACTS;
export class WorkflowDispatchError extends Error {
  constructor(readonly code:string) {super(code);this.name="WorkflowDispatchError";}
}
export function resolveWorkflowContract(id:unknown) {
  if(typeof id!=="string"||!Object.hasOwn(WORKFLOW_CONTRACTS,id))
    throw new WorkflowDispatchError("WORKFLOW_CONTRACT_FORBIDDEN");
  return WORKFLOW_CONTRACTS[id as WorkflowContractId];
}
const API="https://api.github.com";
const headers=(token:string)=>({Authorization:"Bearer "+token,Accept:"application/vnd.github+json","Content-Type":"application/json","User-Agent":"Trigenys-AppFactory","X-GitHub-Api-Version":"2026-03-10"});
const validRunId=(id:unknown):id is number=>typeof id==="number"&&Number.isSafeInteger(id)&&id>0;
const validInstallation=(id:string)=>/^[0-9]+$/.test(id);

/** Diagnose the exact repository's installation using the existing app JWT.
 * This is a read-only metadata request, not a permission grant or token mint.
 */
export async function inspectWorkflowInstallation(id:unknown,installation:string,appId:string,jwt:string,transport:typeof fetch):Promise<void>{
  const c=resolveWorkflowContract(id);
  if(!validInstallation(installation)||!validInstallation(appId))
    throw new WorkflowDispatchError("WORKFLOW_INSTALLATION_INVALID");
  const res=await transport(API+"/repos/"+c.repository+"/installation",{
    headers:headers(jwt),redirect:"manual",signal:AbortSignal.timeout(15000)
  });
  if(!res.ok)throw new WorkflowDispatchError("WORKFLOW_INSTALLATION_HTTP_"+res.status);
  const data=await res.json() as {id?:number;app_id?:number;account?:{login?:string};suspended_at?:string|null;permissions?:{actions?:string;contents?:string}};
  if(String(data.id)!==installation||String(data.app_id)!==appId||data.account?.login!==c.repository.split("/")[0])
    throw new WorkflowDispatchError("WORKFLOW_INSTALLATION_MISMATCH");
  if(data.suspended_at!==null)throw new WorkflowDispatchError("WORKFLOW_INSTALLATION_UNAVAILABLE");
  if(data.permissions?.actions!=="write")
    throw new WorkflowDispatchError("WORKFLOW_ACTIONS_WRITE_NOT_GRANTED");
  if(!["read","write"].includes(data.permissions?.contents||""))
    throw new WorkflowDispatchError("WORKFLOW_CONTENTS_READ_NOT_GRANTED");
}
/** Reuse the GitHub App JWT issuer; mint a single-repository Actions token.
 * No wider-scope fallback, PAT, token export or repository_dispatch fallback.
 */
export async function scopedWorkflowToken(id:unknown, installation:string, jwt:string, transport:typeof fetch, actions:"read"|"write"="write"):Promise<string>{
  const contract=resolveWorkflowContract(id);
  if(!validInstallation(installation))throw new WorkflowDispatchError("WORKFLOW_INSTALLATION_INVALID");
  const res=await transport(API+"/app/installations/"+installation+"/access_tokens",{
    method:"POST",headers:headers(jwt),redirect:"manual",signal:AbortSignal.timeout(15000),
    body:JSON.stringify({repositories:[contract.repository.split("/")[1]],permissions:{actions,contents:"read"}})
  });
  if(!res.ok)throw new WorkflowDispatchError("WORKFLOW_TOKEN_HTTP_"+res.status);
  const data=await res.json() as {token?:unknown;permissions?:{actions?:string;contents?:string};repositories?:Array<{full_name?:string}>};
  if(typeof data.token!=="string"||!data.token||data.permissions?.actions!==actions||data.permissions?.contents!=="read"||
     !Array.isArray(data.repositories)||data.repositories.length!==1||data.repositories[0].full_name!==contract.repository)
    throw new WorkflowDispatchError("WORKFLOW_TOKEN_SCOPE_INVALID");
  return data.token;
}
export async function workflowPreflight(id:unknown,token:string,transport:typeof fetch):Promise<void>{
  const c=resolveWorkflowContract(id);
  const res=await transport(API+"/repos/"+c.repository+"/actions/workflows/"+c.workflow,{
    headers:headers(token),redirect:"manual",signal:AbortSignal.timeout(15000)
  });
  if(!res.ok)throw new WorkflowDispatchError("WORKFLOW_PREFLIGHT_HTTP_"+res.status);
  const data=await res.json() as {path?:string;state?:string};
  if(data.path!==".github/workflows/"+c.workflow||data.state!=="active")
    throw new WorkflowDispatchError("WORKFLOW_NOT_ACTIVE");
}
/** The 2026-03-10 API returns the run ID. Any ambiguous result is recovery,
 * not permission to retry. A 204 legacy response is not a qualified receipt.
 */
export async function dispatchWorkflow(id:unknown,token:string,transport:typeof fetch):Promise<number>{
  const c=resolveWorkflowContract(id);
  const res=await transport(API+"/repos/"+c.repository+"/actions/workflows/"+c.workflow+"/dispatches",{
    method:"POST",headers:headers(token),redirect:"manual",signal:AbortSignal.timeout(15000),
    body:JSON.stringify({ref:c.ref,inputs:c.inputs})
  });
  if(res.status!==200)throw new WorkflowDispatchError("WORKFLOW_DISPATCH_HTTP_"+res.status);
  const data=await res.json() as {workflow_run_id?:unknown;run_url?:string;html_url?:string};
  if(!validRunId(data.workflow_run_id)||
    data.run_url!==API+"/repos/"+c.repository+"/actions/runs/"+data.workflow_run_id||
    data.html_url!=="https://github.com/"+c.repository+"/actions/runs/"+data.workflow_run_id)
    throw new WorkflowDispatchError("WORKFLOW_RECEIPT_INVALID");
  return data.workflow_run_id;
}
export async function readWorkflowRun(id:unknown,runId:number,token:string,transport:typeof fetch){
  const c=resolveWorkflowContract(id);
  if(!validRunId(runId))throw new WorkflowDispatchError("WORKFLOW_RUN_INVALID");
  const res=await transport(API+"/repos/"+c.repository+"/actions/runs/"+runId,{
    headers:headers(token),redirect:"manual",signal:AbortSignal.timeout(15000)
  });
  if(!res.ok)throw new WorkflowDispatchError("WORKFLOW_STATUS_HTTP_"+res.status);
  const v=await res.json() as {id?:number;path?:string;head_branch?:string;event?:string;repository?:{full_name?:string};status?:string;conclusion?:string|null};
  const statuses=["queued","in_progress","completed","waiting","requested","pending"];
  const conclusions=["success","failure","cancelled","skipped","timed_out","action_required","neutral","stale","startup_failure"];
  if(v.id!==runId||v.repository?.full_name!==c.repository||!([".github/workflows/"+c.workflow,".github/workflows/"+c.workflow+"@"+c.ref].includes(v.path||""))||
    v.head_branch!==c.ref||v.event!=="workflow_dispatch"||!statuses.includes(v.status||"")||
    (v.conclusion!==null&&!conclusions.includes(v.conclusion||"")))
    throw new WorkflowDispatchError("WORKFLOW_RUN_SCOPE_INVALID");
  return {runId,status:v.status,conclusion:v.conclusion,url:"https://github.com/"+c.repository+"/actions/runs/"+runId};
}
