/** Exact step of the one-shot upload. Fixed names only: no provider value. */
export type StudioFirstVersionStep="GATE"|"INPUTS"|"ASSEMBLY"|"BEFORE_CLAIM"|"CLAIM"|"AFTER_CLAIM"|"TARGET"|
  "BEFORE_ASSETS"|"ASSETS"|"TARGET_RECHECK"|"BEFORE_VERSION"|"VERSION"|"UPLOADED_TARGET"|"AFTER_VERSION"|"RECORD";
/** First failure wins: later recovery handling must not hide the cause. */
export type StudioFirstVersionTrace={step:StudioFirstVersionStep;reason?:string};

const ROUTE_CODES=new Set(["STUDIO_FIRST_VERSION_UPLOAD_DISABLED","STUDIO_FIRST_VERSION_APPROVAL_EXPIRED",
  "STUDIO_FIRST_VERSION_APPROVAL_UNQUALIFIED","STUDIO_STAGING_REVISION_STALE",
  "STUDIO_VERSION_RECOVERY_REQUIRED","STUDIO_VERSION_INTENT_CONFLICT",
  "STUDIO_VERSION_COORDINATION_UNAVAILABLE","STUDIO_DB_RECEIPT_UNQUALIFIED"]);
const CONSTANT=/^(?:STUDIO|STAGING|HYPERDRIVE|R2|CLOUDFLARE|ROADMAP)_[A-Z0-9_]{3,100}$/;

/** Broker error constants only. Any free text (provider, network, runtime) is
 * replaced, so a response body, URL or credential can never reach a receipt. */
export function safeStudioReason(error:unknown):string{
  // Raised by AbortSignal.timeout, also while a response body is being read.
  if((error as {name?:unknown}|null)?.name==="TimeoutError")return "STUDIO_REQUEST_TIMEOUT";
  if(!(error instanceof Error))return "UNCLASSIFIED";
  const {check,failure}=error as Error&{check?:unknown;failure?:unknown};
  if(typeof check==="string"&&typeof failure==="string"){
    const code="STUDIO_TARGET_"+check+"_"+failure;
    if(CONSTANT.test(code))return code;
  }
  if(/too many subrequests/i.test(error.message))return "STUDIO_REQUEST_BUDGET_EXCEEDED";
  return CONSTANT.test(error.message)?error.message:"UNCLASSIFIED";
}
export async function atStep<T>(trace:StudioFirstVersionTrace,step:StudioFirstVersionStep,work:()=>Promise<T>):Promise<T>{
  trace.step=step;
  try{return await work();}
  catch(error){trace.reason??=safeStudioReason(error);throw error;}
}
export class StudioFirstVersionRefusal extends Error{
  readonly step:StudioFirstVersionStep;
  readonly reason:string;
  constructor(error:unknown,trace:StudioFirstVersionTrace){
    const code=error instanceof Error?error.message:"";
    super(ROUTE_CODES.has(code)?code:"STUDIO_FIRST_VERSION_UPLOAD_UNQUALIFIED");
    this.name="StudioFirstVersionRefusal";
    this.step=trace.step;this.reason=trace.reason??safeStudioReason(error);
  }
}
