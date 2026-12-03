/// <reference types="@cloudflare/workers-types" />
import { WorkerEntrypoint } from "cloudflare:workers";
import { createGitHubAppJwt } from "./github";
import { inspectWorkflowInstallation, dispatchWorkflow, readWorkflowRun, resolveWorkflowContract, scopedWorkflowToken, workflowPreflight, WorkflowDispatchError } from "./workflow-dispatch";
import { coordinateWorkflowDispatch, recordedWorkflowRun } from "./workflow-dispatch-coordinator";
import type { Env } from "./types";

/** Private named RPC only. Studio must enforce global administrator RBAC
 * and pass the authenticated actor ID, never accept it from the agent.
 * Same-account Workers are a trusted infrastructure boundary. Keep disabled
 * until the D1 migration, exact caller binding and permissions are qualified.
 */
export class WorkflowBroker extends WorkerEntrypoint<Env> {
  #requireEnabled(){
    if(this.env.WORKFLOW_DISPATCH_ENABLED!=="true"||!this.env.COMMAND_CENTER_DB)
      throw new WorkflowDispatchError("WORKFLOW_BROKER_DISABLED");
    return this.env.COMMAND_CENTER_DB;
  }
  /** Non-mutating qualification of exact installation scope and workflow.
   * No D1 claim or dispatch, even while the broker is disabled.
   */
  async probeApprovedWorkflow(contract:unknown){
    try{
      resolveWorkflowContract(contract);
      const jwt=await createGitHubAppJwt(this.env);
      await inspectWorkflowInstallation(contract,this.env.GITHUB_INSTALLATION_ID,this.env.GITHUB_APP_ID,jwt,fetch);
      const token=await scopedWorkflowToken(contract,this.env.GITHUB_INSTALLATION_ID,jwt,fetch);
      await workflowPreflight(contract,token,fetch);
      return {status:"QUALIFIED",contract,actions:"write",workflowActive:true};
    }catch(error){
      return {status:"BLOCKED",code:error instanceof WorkflowDispatchError?error.code:"WORKFLOW_BROKER_UNAVAILABLE"};
    }
  }
  async dispatchApprovedWorkflow(contract:unknown,actorId:unknown){
    try{
      resolveWorkflowContract(contract);
      const db=this.#requireEnabled();
      if(typeof actorId!=="string"||!(/^[a-zA-Z0-9_-]{1,128}$/).test(actorId))
        throw new WorkflowDispatchError("WORKFLOW_ACTOR_INVALID");
      const token=await scopedWorkflowToken(contract,this.env.GITHUB_INSTALLATION_ID,await createGitHubAppJwt(this.env),fetch);
      await workflowPreflight(contract,token,fetch);
      const receipt=await coordinateWorkflowDispatch(db,contract,actorId,()=>dispatchWorkflow(contract,token,fetch));
      return {...receipt,contract};
    }catch(error){
      return {status:"BLOCKED",code:error instanceof WorkflowDispatchError?error.code:"WORKFLOW_BROKER_UNAVAILABLE"};
    }
  }
  async getApprovedWorkflowRun(contract:unknown){
    try{
      resolveWorkflowContract(contract);
      const db=this.#requireEnabled();
      const runId=await recordedWorkflowRun(db,contract);
      const token=await scopedWorkflowToken(contract,this.env.GITHUB_INSTALLATION_ID,await createGitHubAppJwt(this.env),fetch,"read");
      return {status:"AVAILABLE",contract,run:await readWorkflowRun(contract,runId,token,fetch)};
    }catch(error){
      return {status:"BLOCKED",code:error instanceof WorkflowDispatchError?error.code:"WORKFLOW_BROKER_UNAVAILABLE"};
    }
  }
}
