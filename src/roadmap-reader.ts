import { validateStudioStagingMigrationIntent } from "./auth";

// Fixed, reviewed repositories only. No caller-selected URLs, refs or permissions.
export const ROADMAP_SOURCES = {
  schoolos: { repository: "EagleFox31/CamerSchool", branch: "main" },
  "virtual-learn": { repository: "Trigenys/Virtual-Learn", branch: "main" },
  statecraft: { repository: "Trigenys/statecraft", branch: "main" },
} as const;
type AppCredentials = { GITHUB_APP_ID: string; GITHUB_PRIVATE_KEY?: string; GITHUB_PRIVATE_KEY_PKCS8?: string };
type RoadmapCredentials = AppCredentials & { SCHOOLOS_GITHUB_APP_ID?: string; SCHOOLOS_GITHUB_PRIVATE_KEY?: string };

// Credential routing is fixed to the reviewed project registry, not caller-supplied owners.
// Never fall back to the privileged organization app for a personal repository.
export function roadmapAppCredentials(projectId: string, env: RoadmapCredentials): AppCredentials {
  if (projectId === "schoolos") {
    const id = env.SCHOOLOS_GITHUB_APP_ID?.trim();
    const key = env.SCHOOLOS_GITHUB_PRIVATE_KEY;
    if (!id || !/^[0-9]+$/.test(id) || !key?.trim() || id === env.GITHUB_APP_ID.trim()) {
      throw new Error("SchoolOS roadmap identity unavailable");
    }
    return { GITHUB_APP_ID: id, GITHUB_PRIVATE_KEY: key };
  }
  if (projectId === "virtual-learn" || projectId === "statecraft") return {
    GITHUB_APP_ID: env.GITHUB_APP_ID,
    GITHUB_PRIVATE_KEY: env.GITHUB_PRIVATE_KEY,
    GITHUB_PRIVATE_KEY_PKCS8: env.GITHUB_PRIVATE_KEY_PKCS8,
  };
  throw new Error("Unknown roadmap project");
}
type Source = (typeof ROADMAP_SOURCES)[keyof typeof ROADMAP_SOURCES];
const API = "https://api.github.com";
const SHA = /^[a-f0-9]{40}$/;
const MAX_JSON = 2_000_000;
const MAX_PAGES = 3;
type Stage = "jwt" | "installation" | "token" | "ref" | "manifest" | "config" | "planning" | "empiricalPlanning" | "issues" | "pagination";
type Diagnostic = { stage: Stage; status: "denied" | "unavailable" | "invalid"; httpStatus?: number };
type Reporter = (event: Diagnostic) => void;


class ReadError extends Error {
  constructor(readonly code: "denied" | "unavailable" | "invalid", readonly httpStatus?: number) {
    super("ROADMAP_" + code.toUpperCase());
  }
}

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new ReadError("invalid");
  return value as Record<string, unknown>;
}
function valueString(value: unknown, max = 250): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new ReadError("invalid");
  return value;
}
function optionalString(value: unknown): string | null {
  return typeof value === "string" && value.trim() && value.length <= 100 ? value.trim() : null;
}
async function request(fetcher: typeof fetch, token: string, path: string, body?: unknown, optionalFile = false): Promise<{ data: unknown; next: boolean }> {
  const response = await fetcher(API + path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      Authorization: "Bearer " + token,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "Trigenys-AppFactory-Roadmaps",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: "manual",
    signal: AbortSignal.timeout(12_000),
  });
  if (optionalFile && response.status === 404) return { data: null, next: false };
  // A definite permission denial or missing source cannot authorize serving an old private snapshot.
  if (response.status === 401 || response.status === 404 ||
      (response.status === 403 && response.headers.get("x-ratelimit-remaining") !== "0" && !response.headers.has("retry-after"))) {
    throw new ReadError("denied", response.status);
  }
  if (!response.ok) throw new ReadError("unavailable", response.status);
  const declared = Number(response.headers.get("content-length"));
  if (declared > MAX_JSON || !response.body) throw new ReadError("invalid");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0, json = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > MAX_JSON) {
        await reader.cancel();
        throw new ReadError("invalid");
      }
      json += decoder.decode(chunk.value, { stream: true });
    }
    json += decoder.decode();
  } finally { reader.releaseLock(); }
  try {
    return { data: JSON.parse(json), next: /rel="next"/.test(response.headers.get("link") ?? "") };
  } catch { throw new ReadError("invalid"); }
}
function contentFile(value: unknown): unknown {
  const file = object(value);
  if (file.type !== "file" || file.encoding !== "base64" || typeof file.content !== "string" || file.content.length > 180_000) {
    throw new ReadError("invalid");
  }
  try {
    const decoded = Uint8Array.from(atob(file.content.replace(/\s/g, "")), c => c.charCodeAt(0));
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(decoded));
  } catch { throw new ReadError("invalid"); }
}
export type RoadmapIssue = { number: number; title: string; state: "open" | "closed"; priority: string | null; phase: string | null; kind: "epic" | "story" | "issue" };
type RoadmapSuccess = {
  status: "ok"; repository: string; commit: string; observedAt: string;
  manifest: unknown; projectName: string | null; issues: RoadmapIssue[];
  planning?: unknown; planningState?: "missing" | "available" | "invalid" | "unavailable";
  empiricalPlanning?: unknown; empiricalPlanningState?: "missing" | "available" | "invalid" | "unavailable";
};
export type RoadmapReadResult = RoadmapSuccess | { status: "denied" | "unavailable" | "invalid" };

// Align with appfactory-project-automation issueMetadata: explicit config override
// followed by embedded comment. Only priority and phase are needed for the view.
// No body, comments, assignees, tokens or arbitrary links leave this reader.
export function roadmapIssue(raw: unknown, config: Record<string, unknown>): RoadmapIssue | null {
  const i = object(raw);
  if ("pull_request" in i) return null;
  if (typeof i.number !== "number" || !Number.isSafeInteger(i.number) || i.number < 1 ||
    (i.state !== "open" && i.state !== "closed")) throw new ReadError("invalid");
  const title = valueString(i.title, 300);
  const overrides = config.issueOverrides && typeof config.issueOverrides === "object" && !Array.isArray(config.issueOverrides)
    ? (config.issueOverrides as Record<string, unknown>)[String(i.number)] : undefined;
  const override = overrides && typeof overrides === "object" && !Array.isArray(overrides) ? overrides as Record<string, unknown> : {};
  let priority = optionalString(override.priority), phase = optionalString(override.phase);
  const marker = optionalString(config.metadataCommentKey) ?? "appfactory-project";
  const escaped = marker.replace(/[.*+?^\x24{}()|[\]\\]/g, "\\$&");
  const match = typeof i.body === "string" ? i.body.match(new RegExp("<!--\\s*" + escaped + "\\s*([\\s\\S]*?)-->", "i")) : null;
  for (const line of (match?.[1] ?? "").split("\n")) {
    const colon = line.indexOf(":");
    if (colon < 1) continue;
    const key = line.slice(0, colon).trim(), val = optionalString(line.slice(colon + 1));
    if (!val) continue;
    if (key === "priority") priority = val;
    if (key === "phase") phase = val;
  }
  return { number: i.number, title, state: i.state, priority, phase,
    kind: /^\[epic(?:\s|\])/i.test(title) ? "epic" : /^\[story(?:\s|\])/i.test(title) ? "story" : "issue" };
}
export async function readRoadmap(
  projectId: string, mintAppJwt: () => Promise<string>, fetcher: typeof fetch = (...a) => fetch(...a),
  report: Reporter = () => {},
): Promise<RoadmapReadResult> {
  if (!Object.hasOwn(ROADMAP_SOURCES, projectId)) return { status: "denied" };
  const source: Source = ROADMAP_SOURCES[projectId as keyof typeof ROADMAP_SOURCES];
  const path = "/repos/" + source.repository;
  let stage: Stage = "jwt";
  const diagnose = (error: unknown) => {
    const status = error instanceof ReadError ? error.code : "unavailable";
    // Never report request URL, response body, exception text or credentials.
    try { report({stage,status,...(error instanceof ReadError && error.httpStatus !== undefined ? {httpStatus:error.httpStatus} : {})}); } catch { /* logging cannot change authorization */ }
    return status;
  };
  try {
    // Find the installation for the exact repo, not the global installation id.
    // The broker supplies the dedicated identity for this allowlisted repository.
    const jwt = await mintAppJwt();
    stage = "installation";
    const installation = object((await request(fetcher, jwt, path + "/installation")).data);
    if (typeof installation.id !== "number" || !Number.isSafeInteger(installation.id) || installation.id < 1) throw new ReadError("invalid");
    stage = "token";
    const tokenResponse = object((await request(fetcher, jwt, "/app/installations/" + installation.id + "/access_tokens", {
      repositories: [source.repository.split("/")[1]],
      permissions: { contents: "read", issues: "read" },
    })).data);
    const token = valueString(tokenResponse.token, 1024);
    stage = "ref";
    const ref = object((await request(fetcher, token, path + "/git/ref/heads/" + source.branch)).data);
    const commit = valueString(object(ref.object).sha, 40);
    if (!SHA.test(commit)) throw new ReadError("invalid");
    stage = "manifest";
    const manifest = object(contentFile((await request(fetcher, token, path + "/contents/.appfactory/roadmap.json?ref=" + commit)).data));
    if (manifest.schemaVersion !== 1 || manifest.id !== projectId) throw new ReadError("invalid");
    stage = "config";
    const config = object(contentFile((await request(fetcher, token, path + "/contents/.github/project-config.json?ref=" + commit)).data));
    const project = object(config.project);
    // Optional planning is read with the same restricted token and exact ref.
    // Only its absence is nonfatal; explicit authorization denial fails closed.
    stage = "planning";
    let planning: unknown;
    let planningState: NonNullable<RoadmapSuccess["planningState"]> = "missing";
    try {
      const file = await request(fetcher, token, path + "/contents/.appfactory/project-planning.json?ref=" + commit, undefined, true);
      if (file.data !== null) {
        const plan = object(contentFile(file.data));
        if (plan.version !== 1 || plan.projectId !== projectId) throw new ReadError("invalid");
        planning = plan; planningState = "available";
      }
    } catch (error) {
      if (error instanceof ReadError && error.code === "denied") throw error;
      planningState = diagnose(error) === "invalid" ? "invalid" : "unavailable";
    }
    // Optional empirical plan uses the same allowlisted repository, pinned commit and read-only token.
    // Keep the legacy effort-hour plan independent; never substitute it for missing empirical data.
    stage = "empiricalPlanning";
    let empiricalPlanning: unknown;
    let empiricalPlanningState: NonNullable<RoadmapSuccess["empiricalPlanningState"]> = "missing";
    try {
      const file = await request(fetcher, token, path + "/contents/.appfactory/project-planning-empirical.json?ref=" + commit, undefined, true);
      if (file.data !== null) {
        const plan = object(contentFile(file.data));
        if (plan.version !== 1 || plan.projectId !== projectId ||
            plan.model !== "ai-assisted-empirical-delivery" || plan.canonicalForForecast !== true ||
            !Array.isArray(plan.packages) || plan.packages.length > 200) throw new ReadError("invalid");
        empiricalPlanning = plan; empiricalPlanningState = "available";
      }
    } catch (error) {
      if (error instanceof ReadError && error.code === "denied") throw error;
      empiricalPlanningState = diagnose(error) === "invalid" ? "invalid" : "unavailable";
    }
    stage = "issues";
    const issues: RoadmapIssue[] = [];
    const seen = new Set<number>();
    for (let page = 1; page <= MAX_PAGES; page++) {
      const result = await request(fetcher, token, path + "/issues?state=all&sort=created&direction=asc&per_page=100&page=" + page);
      if (!Array.isArray(result.data)) throw new ReadError("invalid");
      for (const item of result.data) {
        const issue = roadmapIssue(item, config);
        if (!issue) continue;
        if (seen.has(issue.number)) throw new ReadError("unavailable");
        seen.add(issue.number);
        issues.push(issue);
      }
      if (!result.next) return { status: "ok", repository: source.repository, commit,
        observedAt: new Date().toISOString(), manifest, projectName: optionalString(project.title), issues,
        planningState, ...(planningState === "available" ? { planning } : {}),
        empiricalPlanningState, ...(empiricalPlanningState === "available" ? { empiricalPlanning } : {}) };
    }
    // Never silently present a truncated issue list as complete.
    stage = "pagination";
    throw new ReadError("unavailable");
  } catch (error) {
    return { status: diagnose(error) };
  }
}


// Fixed pilot source; never accept caller-provided repository, URL or token scope.
// Metadata-only discovery or validated read through the same fixed pilot.
const RECONCILIATION_PILOT = "Trigenys/trigenys-seo-monitor";
const RECONCILIATION_ARTIFACT = "appfactory-issue-reconciliation-v1";
const RECONCILIATION_WORKFLOW = ".github/workflows/project-automation.yml";
const positiveId = (x: unknown): x is number => typeof x === "number" && Number.isSafeInteger(x) && x > 0;
export type ReconciliationProbe =
  | {status:"metadata-only"; repository:string; runId:number; runAttempt:number; workflowRevision:string; artifactId:number; digest:string; expiresAt:string}
  | {status:"validated"; snapshot:ReturnType<typeof validateReconciliationSnapshot>; artifactId:number; expiresAt:string}
  | {status:"denied"|"unavailable"|"invalid"|"missing"|"actions-permission-missing"};

export async function probeReconciliationPilot(mintAppJwt:()=>Promise<string>, fetcher:typeof fetch=(...a)=>fetch(...a), now=Date.now(), download=false):Promise<ReconciliationProbe> {
  const path="/repos/"+RECONCILIATION_PILOT;
  try {
    const jwt=await mintAppJwt();
    const installation=object((await request(fetcher,jwt,path+"/installation")).data);
    if(!positiveId(installation.id))throw new ReadError("invalid");
    const permissions=object(installation.permissions??{});
    // Observe existing grants only. Never request or grant an additional App permission.
    if(permissions.actions!=="read"&&permissions.actions!=="write")return {status:"actions-permission-missing"};
    const issued=object((await request(fetcher,jwt,"/app/installations/"+installation.id+"/access_tokens",{
      repositories:["trigenys-seo-monitor"], permissions:{actions:"read"}
    })).data);
    const token=valueString(issued.token,1024);
    const scoped=object(issued.permissions??{});
    if(scoped.actions!=="read"||Object.values(scoped).some(p=>p==="write"))throw new ReadError("denied");
    // Read both allowed trigger classes separately: issue/PR sync runs must
    // never crowd out scheduled reports. Bound the search to ten run records.
    const runs: Record<string,unknown>[]=[];
    const seenRuns=new Set<number>();
    for(const event of ["workflow_dispatch","schedule"]){
      const list=object((await request(fetcher,token,path+"/actions/workflows/project-automation.yml/runs?branch=main&event="+event+"&status=success&per_page=5")).data);
      if(!Array.isArray(list.workflow_runs)||list.workflow_runs.length>5)throw new ReadError("invalid");
      for(const raw of list.workflow_runs){
        const run=object(raw);
        if(!positiveId(run.id)||seenRuns.has(run.id)||run.event!==event)throw new ReadError("invalid");
        seenRuns.add(run.id);runs.push(run);
      }
    }
    runs.sort((a,b)=>Number(b.id)-Number(a.id));
    for(const run of runs){
      if(!positiveId(run.id)||!positiveId(run.run_attempt)||run.path!==RECONCILIATION_WORKFLOW||
        (run.event!=="workflow_dispatch"&&run.event!=="schedule")||run.head_branch!=="main"||run.status!=="completed"||run.conclusion!=="success"||
        typeof run.head_sha!=="string"||!SHA.test(run.head_sha))throw new ReadError("invalid");
      const repository=object(run.repository),head=object(run.head_repository);
      if(repository.full_name!==RECONCILIATION_PILOT||head.full_name!==RECONCILIATION_PILOT||
        !positiveId(repository.id)||head.id!==repository.id)throw new ReadError("invalid");
      const artifacts=await request(fetcher,token,path+"/actions/runs/"+run.id+"/artifacts?name="+RECONCILIATION_ARTIFACT+"&per_page=10");
      const payload=object(artifacts.data);
      if(artifacts.next||!Array.isArray(payload.artifacts)||payload.artifacts.length>10||payload.total_count!==payload.artifacts.length)throw new ReadError("invalid");
      const matches=payload.artifacts.map(object).filter(a=>a.name===RECONCILIATION_ARTIFACT);
      if(matches.length>1)throw new ReadError("invalid");
      if(!matches.length)continue;
      const a=matches[0];
      if(a.expired===true)continue;
      const expiresAt=valueString(a.expires_at,40),expires=Date.parse(expiresAt);
      if(!Number.isFinite(expires))throw new ReadError("invalid");
      if(expires<=now)continue;
      const owner=object(a.workflow_run);
      if(a.expired!==false||!positiveId(a.id)||!positiveId(a.size_in_bytes)||a.size_in_bytes>512_000||
        typeof a.digest!=="string"||!/^sha256:[a-f0-9]{64}$/.test(a.digest)||
        owner.id!==run.id||owner.repository_id!==repository.id||owner.head_repository_id!==repository.id||
        owner.head_sha!==run.head_sha||owner.head_branch!=="main")throw new ReadError("invalid");
      const authority={repository:RECONCILIATION_PILOT,runId:run.id,runAttempt:run.run_attempt,
        workflowRevision:run.head_sha,artifactId:a.id,digest:a.digest,expiresAt};
      if(download){
        const snapshot=await downloadReconciliationSnapshot(fetcher,token,path,authority,now);
        return {status:"validated",snapshot,artifactId:a.id,expiresAt};
      }
      return {status:"metadata-only",...authority};
    }
    return {status:"missing"};
  }catch(error){return {status:error instanceof ReadError?error.code:"unavailable"};}
}


const APPROVED_RECONCILIATION_RUNTIME="133b6916e7411b5d6af9c28c01a6b613e6d6f7ce";
const APPROVED_RECONCILIATION_CALL="EagleFox31/appfactory-project-automation/.github/workflows/reusable-issue-reconciliation.yml@"+APPROVED_RECONCILIATION_RUNTIME;
const MAX_RECONCILIATION_ARCHIVE=512_000;
const MAX_RECONCILIATION_JSON=1_000_000;
const SNAPSHOT_FILENAME="appfactory-issue-reconciliation-v1.json";
const REASONS=new Set(["ACCEPTANCE_AUTHORITY_NOT_VERIFIED","CI_AND_DEPLOYMENT_PROOFS_NOT_COLLECTED","APPLY_DISABLED","EVIDENCE_INCOMPLETE","ISSUE_NO_LONGER_OPEN","NO_UNCHECKED_TASKS_NOT_ACCEPTANCE","ADVISORY_LINKS_ONLY","PR_REFERENCE_LIMIT","EVIDENCE_READ_FAILED"]);

async function boundedBytes(stream:ReadableStream<Uint8Array>,limit:number):Promise<Uint8Array> {
  const chunks:Uint8Array[]=[];
  const reader=stream.getReader();
  let size=0;
  try {
    for (;;) {
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>limit){await reader.cancel();throw new ReadError("invalid");}
      chunks.push(value);
    }
  }finally{reader.releaseLock();}
  const bytes=new Uint8Array(size);let offset=0;
  for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  return bytes;
}

async function decodeSingleJsonArchive(bytes:Uint8Array,expectedDigest:string,filename:string,maxArchive:number,maxJson:number,storedOnly:boolean):Promise<unknown> {
  if(bytes.length<98||bytes.length>maxArchive)throw new ReadError("invalid");
  const actual=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",Uint8Array.from(bytes).buffer)),x=>x.toString(16).padStart(2,"0")).join("");
  if(expectedDigest!=="sha256:"+actual)throw new ReadError("invalid");
  const d=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const u16=(n:number)=>d.getUint16(n,true),u32=(n:number)=>d.getUint32(n,true);
  // Restrict ZIP to one ordinary file, no archive comment, split volume,
  // ZIP64 or encrypted entries. Use the central directory lengths, never paths.
  const end=bytes.length-22;
  if(u32(end)!==0x06054b50||u16(end+4)!==0||u16(end+6)!==0||u16(end+8)!==1||u16(end+10)!==1||u16(end+20)!==0)throw new ReadError("invalid");
  const central=u32(end+16),centralSize=u32(end+12);
  if(central<30||central+46>end||central+centralSize!==end||u32(central)!==0x02014b50)throw new ReadError("invalid");
  const flags=u16(central+8),method=u16(central+10),packed=u32(central+20),unpacked=u32(central+24);
  const nameSize=u16(central+28),extra=u16(central+30),comment=u16(central+32);
  if((flags&~0x080e)!==0||!(storedOnly?[0]:[0,8]).includes(method)||packed<1||unpacked<1||unpacked>maxJson||
    central+46+nameSize+extra+comment!==end||u16(central+34)!==0||u32(central+42)!==0)throw new ReadError("invalid");
  const decode=(v:Uint8Array)=>new TextDecoder("utf-8",{fatal:true}).decode(v);
  if(decode(bytes.slice(central+46,central+46+nameSize))!==filename||
    u32(0)!==0x04034b50||u16(6)!==flags||u16(8)!==method||u16(26)!==nameSize)throw new ReadError("invalid");
  const start=30+nameSize+u16(28);
  if(start>central||start+packed>central||decode(bytes.slice(30,30+nameSize))!==filename)throw new ReadError("invalid");
  const gap=central-start-packed;
  if(flags&8){
    if(gap!==12&&gap!==16)throw new ReadError("invalid");
    const desc=start+packed+(gap===16?4:0);
    if((gap===16&&u32(start+packed)!==0x08074b50)||u32(desc+4)!==packed||u32(desc+8)!==unpacked)throw new ReadError("invalid");
  }else if(gap!==0||u32(18)!==packed||u32(22)!==unpacked)throw new ReadError("invalid");
  const compressed=bytes.slice(start,start+packed);
  const plain=method===0?compressed:await boundedBytes(new Blob([Uint8Array.from(compressed).buffer]).stream().pipeThrough(new DecompressionStream("deflate-raw")),unpacked);
  if(plain.length!==unpacked)throw new ReadError("invalid");
  return JSON.parse(decode(plain));
}

export async function decodeReconciliationArchive(bytes:Uint8Array,expectedDigest:string):Promise<unknown>{
  return decodeSingleJsonArchive(bytes,expectedDigest,SNAPSHOT_FILENAME,MAX_RECONCILIATION_ARCHIVE,MAX_RECONCILIATION_JSON,false);
}
export async function decodeStudioDbReceiptArchive(bytes:Uint8Array,expectedDigest:string):Promise<unknown>{
  return decodeSingleJsonArchive(bytes,expectedDigest,"studio-staging-db-receipt.json",16*1024,8*1024,true);
}

type SnapshotAuthority={repository:string;runId:number;runAttempt:number;workflowRevision:string;artifactId:number;digest:string;expiresAt:string};
export function validateReconciliationSnapshot(raw:unknown,authority:SnapshotAuthority,now=Date.now()) {
  const x=object(raw),scan=object(x.scan),enrichment=object(x.enrichment);
  const count=(n:unknown):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=0;
  const bool=(n:unknown):n is boolean=>typeof n==="boolean";
  const started=valueString(x.startedAt,40),finished=valueString(x.finishedAt,40),start=Date.parse(started),end=Date.parse(finished);
  if(x.schemaVersion!==1||x.repository!==authority.repository||x.runId!==authority.runId||x.runAttempt!==authority.runAttempt||
    x.workflowRevision!==authority.workflowRevision||x.runtimeRevision!==APPROVED_RECONCILIATION_RUNTIME||x.mode!=="read-only"||x.applyEnabled!==false||
    !Number.isFinite(start)||!Number.isFinite(end)||end<start||end-start>600_000||end>now+60_000||end<Date.parse(authority.expiresAt)-8*86400_000||
    !count(scan.issues)||scan.issues>2000||!count(scan.mergedPullRequests)||scan.mergedPullRequests>500||!count(scan.candidateCount)||scan.candidateCount>scan.issues||
    !bool(scan.incomplete)||!Array.isArray(x.candidates)||x.candidates.length!==Math.min(100,scan.candidateCount)||
    (scan.candidateCount>100&&scan.incomplete!==true)||!bool(enrichment.incomplete)||!Array.isArray(enrichment.rows)||enrichment.rows.length>5)throw new ReadError("invalid");
  const seen=new Set<number>();
  const candidates=x.candidates.map(raw=>{
    const c=object(raw);
    if(!positiveId(c.issue)||seen.has(c.issue)||!count(c.uncheckedTasks)||!bool(c.prsTruncated)||!Array.isArray(c.prs)||c.prs.length>50||c.prs.length===0||c.prsTruncated&&scan.incomplete!==true)throw new ReadError("invalid");
    seen.add(c.issue);
    const prIds=new Set<number>();
    const prs=c.prs.map(raw=>{
      const p=object(raw);
      if(!positiveId(p.number)||prIds.has(p.number)||(p.relationship!=="text-reference"&&p.relationship!=="closing-reference"))throw new ReadError("invalid");
      prIds.add(p.number);return {number:p.number,relationship:p.relationship};
    });
    return {issue:c.issue,uncheckedTasks:c.uncheckedTasks,prs,prsTruncated:c.prsTruncated};
  });
  const rowSeen=new Set<number>();
  const rows=enrichment.rows.map(raw=>{
    const e=object(raw);
    if(!positiveId(e.issue)||!seen.has(e.issue)||rowSeen.has(e.issue)||e.decision!=="blocked"||
      !Array.isArray(e.reasons)||!e.reasons.length||e.reasons.length>10||!e.reasons.every(r=>typeof r==="string"&&REASONS.has(r))||
      !(e.revision===null||typeof e.revision==="string"&&SHA.test(e.revision))||!bool(e.stable)||
      !Array.isArray(e.facts)||e.facts.length>50||!Array.isArray(e.unavailable)||e.unavailable.length>50)throw new ReadError("invalid");
    rowSeen.add(e.issue);
    const validIds=new Set(candidates.find(c=>c.issue===e.issue)!.prs.map(p=>p.number));
    const facts=e.facts.map(raw=>{
      const f=object(raw);
      if(!positiveId(f.pr)||!validIds.has(f.pr)||!bool(f.merged)||!bool(f.defaultBranch)||!bool(f.exactRevision))throw new ReadError("invalid");
      return {pr:f.pr,merged:f.merged,defaultBranch:f.defaultBranch,exactRevision:f.exactRevision};
    });
    if(!e.unavailable.every(id=>positiveId(id)&&validIds.has(id))||new Set([...facts.map(f=>f.pr),...e.unavailable]).size!==facts.length+e.unavailable.length)throw new ReadError("invalid");
    return {issue:e.issue,decision:"blocked" as const,reasons:[...new Set(e.reasons as string[])],revision:e.revision,stable:e.stable,facts,unavailable:e.unavailable as number[]};
  });
  if(!enrichment.incomplete&&rows.length!==scan.candidateCount)throw new ReadError("invalid");
  return {schemaVersion:1 as const,repository:authority.repository,runId:authority.runId,runAttempt:authority.runAttempt,workflowRevision:authority.workflowRevision,
    runtimeRevision:APPROVED_RECONCILIATION_RUNTIME,startedAt:started,finishedAt:finished,mode:"read-only" as const,applyEnabled:false as const,
    scan:{issues:scan.issues,mergedPullRequests:scan.mergedPullRequests,candidateCount:scan.candidateCount,incomplete:scan.incomplete},candidates,enrichment:{incomplete:enrichment.incomplete,rows}};
}
async function downloadReconciliationSnapshot(fetcher:typeof fetch,token:string,path:string,authority:SnapshotAuthority,now:number) {
  // GitHub REST run detail is the independent authority for the reusable runtime.
  const run=object((await request(fetcher,token,path+"/actions/runs/"+authority.runId)).data);
  if(run.id!==authority.runId||run.run_attempt!==authority.runAttempt||run.head_sha!==authority.workflowRevision||
    run.path!==RECONCILIATION_WORKFLOW||(run.event!=="workflow_dispatch"&&run.event!=="schedule")||run.head_branch!=="main"||run.status!=="completed"||run.conclusion!=="success"||
    object(run.repository).full_name!==authority.repository||object(run.head_repository).full_name!==authority.repository||
    !Array.isArray(run.referenced_workflows)||!run.referenced_workflows.some(raw=>{const ref=object(raw);return ref.path===APPROVED_RECONCILIATION_CALL&&ref.sha===APPROVED_RECONCILIATION_RUNTIME;}))throw new ReadError("invalid");
  const bytes=await downloadApprovedArtifactBytes(fetcher,token,path,authority.artifactId,MAX_RECONCILIATION_ARCHIVE);
  return validateReconciliationSnapshot(await decodeReconciliationArchive(bytes,authority.digest),authority,now);
}


/** Internal shared download for the two reviewed evidence repositories only. */
async function downloadApprovedArtifactBytes(fetcher:typeof fetch,token:string,path:string,artifactId:number,limit:number) {
  if(!positiveId(artifactId)||!((path==="/repos/"+RECONCILIATION_PILOT&&limit===MAX_RECONCILIATION_ARCHIVE)||
    (path==="/repos/Trigenys/trigenys-studio"&&limit<=16*1024*1024&&limit>0)))throw new ReadError("invalid");
  const response=await fetcher(API+path+"/actions/artifacts/"+artifactId+"/zip",{
    headers:{Authorization:"Bearer "+token,Accept:"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28","User-Agent":"Trigenys-AppFactory-Roadmaps"},redirect:"manual",signal:AbortSignal.timeout(12_000)
  });
  if(response.status!==302)throw new ReadError(response.status===401||response.status===403||response.status===404?"denied":"unavailable",response.status);
  const target=new URL(valueString(response.headers.get("location"),8192));
  if(target.protocol!=="https:"||target.username||target.password||target.port||
    !(target.hostname.endsWith(".blob.core.windows.net")||target.hostname.endsWith(".actions.githubusercontent.com")))throw new ReadError("invalid");
  // Do not forward the GitHub token or follow a second redirect.
  const archive=await fetcher(target.toString(),{redirect:"manual",signal:AbortSignal.timeout(12_000)});
  if(!archive.ok||!archive.body)throw new ReadError("unavailable");
  if(Number(archive.headers.get("content-length"))>limit)throw new ReadError("invalid");
  const bytes=await boundedBytes(archive.body,limit);
  return bytes;
}

const STUDIO_BUILD_REPO="Trigenys/trigenys-studio";
const STUDIO_BUILD_WORKFLOW=".github/workflows/staging-build-evidence.yml";
const STUDIO_BUILD_APPROVED_BLOB="b4667e9202095ba8276723be488d62312b2bd0be";
const STUDIO_BUILD_MAX=16*1024*1024;

function studioSourceFile(value:unknown,max:number){
  const file=object(value);
  if(file.type!=="file"||file.encoding!=="base64"||typeof file.content!=="string"||
    file.content.length>max||typeof file.sha!=="string"||!SHA.test(file.sha))throw new ReadError("invalid");
  const bytes=Uint8Array.from(atob(file.content.replace(/\s/g,"")),c=>c.charCodeAt(0));
  return {sha:file.sha,bytes};
}
async function studioDigest(bytes:Uint8Array){
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",Uint8Array.from(bytes).buffer)),x=>x.toString(16).padStart(2,"0")).join("");
}

/** Fixed read-only evidence acquisition. No caller-selected URL, repo, or artifact.
 * Only existing installation grants may be narrowed; never request a new grant.
 * Result is raw evidence for the independent verifier, not an authorization.
 */
export async function readStudioBuildEvidence(revision:string,mintAppJwt:()=>Promise<string>,fetcher:typeof fetch=(...a)=>fetch(...a),now=Date.now()){
  if(!SHA.test(revision))throw new ReadError("invalid");
  const authority=await studioReadAuthority(mintAppJwt,fetcher);
  return pinnedToMain(revision,authority,fetcher,()=>readStudioBuildEvidenceWithAuthority(revision,authority,fetcher,now));
}
/** main is read once before and once after the whole group of reads. Everything
 * in between is addressed by revision or by run id, so checking main around each
 * individual read adds requests, not evidence. */
async function pinnedToMain<T>(revision:string,authority:StudioReadAuthority,fetcher:typeof fetch,work:()=>Promise<T>):Promise<T>{
  const current=async()=>{
    const ref=object((await request(fetcher,authority.token,"/repos/"+STUDIO_BUILD_REPO+"/git/ref/heads/main")).data);
    if(object(ref.object).sha!==revision)throw new ReadError("invalid");
  };
  await current();
  const result=await work();
  await current();
  return result;
}
async function readStudioBuildEvidenceWithAuthority(revision:string,authority:StudioReadAuthority,fetcher:typeof fetch,now:number){
  const path="/repos/"+STUDIO_BUILD_REPO;
  const {token,repository}=authority;
  const readFile=async(name:string,max:number)=>studioSourceFile((await request(fetcher,token,path+"/contents/"+name+"?ref="+revision)).data,max);
  const workflow=await readFile(STUDIO_BUILD_WORKFLOW,65536);
  if(workflow.sha!==STUDIO_BUILD_APPROVED_BLOB)throw new ReadError("invalid");
  const config=await readFile("services/api/wrangler.staging.jsonc",65536);
  const lock=await readFile("package-lock.json",1_000_000);
  const runs:Record<string,unknown>[]=[];
  const seen=new Set<number>();
  for(const event of ["push","workflow_dispatch"]){
    const response=await request(fetcher,token,path+"/actions/workflows/staging-build-evidence.yml/runs?branch=main&event="+event+"&head_sha="+revision+"&status=success&per_page=5");
    const list=object(response.data);
    if(response.next||!Array.isArray(list.workflow_runs)||list.workflow_runs.length>5||list.total_count!==list.workflow_runs.length)throw new ReadError("invalid");
    for(const raw of list.workflow_runs){
      const run=object(raw);
      if(!positiveId(run.id)||seen.has(run.id)||run.event!==event||run.head_sha!==revision)throw new ReadError("invalid");
      seen.add(run.id);runs.push(run);
    }
  }
  runs.sort((a,b)=>Number(b.id)-Number(a.id));
  const selected=runs[0];
  if(!selected||!positiveId(selected.id)||!positiveId(selected.run_attempt))throw new ReadError("unavailable");
  const run=object((await request(fetcher,token,path+"/actions/runs/"+selected.id)).data);
  if(run.id!==selected.id||run.run_attempt!==selected.run_attempt||run.event!==selected.event||
    run.path!==STUDIO_BUILD_WORKFLOW||run.head_sha!==revision||run.head_branch!=="main"||
    run.status!=="completed"||run.conclusion!=="success"||
    object(run.repository).id!==repository.id||object(run.head_repository).id!==repository.id||
    object(run.repository).full_name!==STUDIO_BUILD_REPO||object(run.head_repository).full_name!==STUDIO_BUILD_REPO)throw new ReadError("invalid");
  const name="studio-staging-build-"+run.id+"-"+run.run_attempt;
  const listed=await request(fetcher,token,path+"/actions/runs/"+run.id+"/artifacts?name="+name+"&per_page=10");
  const result=object(listed.data);
  if(listed.next||!Array.isArray(result.artifacts)||result.total_count!==1||result.artifacts.length!==1)throw new ReadError("invalid");
  const artifact=object(result.artifacts[0]),owner=object(artifact.workflow_run);
  if(!positiveId(artifact.id)||!positiveId(artifact.size_in_bytes)||artifact.size_in_bytes>STUDIO_BUILD_MAX||
    artifact.name!==name||artifact.expired!==false||typeof artifact.expires_at!=="string"||
    !(Date.parse(artifact.expires_at)>now)||typeof artifact.digest!=="string"||!/^sha256:[a-f0-9]{64}$/.test(artifact.digest)||
    owner.id!==run.id||owner.repository_id!==repository.id||owner.head_repository_id!==repository.id||
    owner.head_sha!==revision||owner.head_branch!=="main")throw new ReadError("invalid");
  const bytes=await downloadApprovedArtifactBytes(fetcher,token,path,artifact.id,artifact.size_in_bytes);
  if(bytes.length!==artifact.size_in_bytes)throw new ReadError("invalid");
  const latest=object((await request(fetcher,token,path+"/actions/runs/"+run.id)).data);
  if(latest.id!==run.id||latest.run_attempt!==run.run_attempt||latest.head_sha!==revision||
    latest.status!=="completed"||latest.conclusion!=="success")throw new ReadError("invalid");
  // sourceConfig: the same immutable file, so later checks need not download it again.
  return {sourceConfig:{sha:config.sha,bytes:config.bytes},authority:{revision,repositoryId:repository.id,workflowBlobSha:workflow.sha,
    sourceConfigSha256:await studioDigest(config.bytes),lockfileSha256:await studioDigest(lock.bytes),run,artifact},bytes};
}


// Reuse the same restricted identity for migration continuity and live resource readback.
async function studioReadAuthority(mintAppJwt:()=>Promise<string>,fetcher:typeof fetch){
  const path="/repos/"+STUDIO_BUILD_REPO;
  const jwt=await mintAppJwt();
  const installation=object((await request(fetcher,jwt,path+"/installation")).data);
  if(!positiveId(installation.id))throw new ReadError("invalid");
  const grants=object(installation.permissions??{});
  if(!["read","write"].includes(String(grants.actions))||!["read","write"].includes(String(grants.contents)))
    throw new ReadError("denied");
  const issued=object((await request(fetcher,jwt,"/app/installations/"+installation.id+"/access_tokens",{
    repositories:["trigenys-studio"],permissions:{actions:"read",contents:"read"}
  })).data);
  const permissions=object(issued.permissions??{});
  if(permissions.actions!=="read"||permissions.contents!=="read"||Object.values(permissions).some(p=>p==="write"))throw new ReadError("denied");
  const token=valueString(issued.token,1024);
  const repository=object((await request(fetcher,token,path)).data);
  if(repository.full_name!==STUDIO_BUILD_REPO||repository.default_branch!=="main"||!positiveId(repository.id))throw new ReadError("invalid");
  // Return the narrowed identity, not the untyped provider record.
  return {token,repository:{id:repository.id,name:"trigenys-studio",full_name:STUDIO_BUILD_REPO,
    html_url:"https://github.com/"+STUDIO_BUILD_REPO,default_branch:"main" as const}};
}

const STUDIO_MIGRATION_BASELINE="cb9251c6221d9aa482429bda5684ffb6a46822b4";
const STUDIO_MIGRATION_RUN=50013515349;
const STUDIO_MIGRATION_JOB=154168891151;
const STUDIO_MIGRATION_WORKFLOW=".github/workflows/appfactory-infrastructure-staging.yml";
const STUDIO_MIGRATION_PATHS=[
  "package.json","package-lock.json","services/api/package.json","services/api/drizzle.config.ts",
  "services/api/drizzle","services/api/src/db","services/api/scripts/migrate-staging.ts",
  "services/api/scripts/staging-db-readiness.ts","services/api/scripts/verify-staging-db.ts",
  STUDIO_MIGRATION_WORKFLOW,".appfactory/staging-migration-request.json"
] as const;

/** Evidence of continuity from the actual qualified migration run, not a fresh database read.
 * Exact directory inventories include child tree SHAs, not just file counts.
 */
export async function readStudioMigrationContinuity(revision:string,mintAppJwt:()=>Promise<string>,fetcher:typeof fetch=(...args)=>fetch(...args)){
  if(!SHA.test(revision))throw new ReadError("invalid");
  const authority=await studioReadAuthority(mintAppJwt,fetcher);
  return pinnedToMain(revision,authority,fetcher,()=>readStudioMigrationContinuityWithAuthority(revision,authority,fetcher));
}
type StudioReadAuthority=Awaited<ReturnType<typeof studioReadAuthority>>;
async function readStudioMigrationContinuityWithAuthority(revision:string,authority:StudioReadAuthority,fetcher:typeof fetch){
  if(!SHA.test(revision))throw new ReadError("invalid");
  const path="/repos/"+STUDIO_BUILD_REPO;
  const {token,repository}=authority;
  const run=object((await request(fetcher,token,path+"/actions/runs/"+STUDIO_MIGRATION_RUN+"/attempts/1")).data);
  if(run.id!==STUDIO_MIGRATION_RUN||run.run_attempt!==1||run.head_sha!==STUDIO_MIGRATION_BASELINE||
    run.path!==STUDIO_MIGRATION_WORKFLOW||run.event!=="push"||run.head_branch!=="main"||
    run.status!=="completed"||run.conclusion!=="success"||object(run.repository).id!==repository.id||
    object(run.head_repository).id!==repository.id||object(run.repository).full_name!==STUDIO_BUILD_REPO||
    object(run.head_repository).full_name!==STUDIO_BUILD_REPO)throw new ReadError("invalid");
  const job=object((await request(fetcher,token,path+"/actions/jobs/"+STUDIO_MIGRATION_JOB)).data);
  if(job.id!==STUDIO_MIGRATION_JOB||job.run_id!==STUDIO_MIGRATION_RUN||job.head_sha!==STUDIO_MIGRATION_BASELINE||
    job.name!=="Apply reviewed staging-only schema migrations"||job.status!=="completed"||job.conclusion!=="success"||
    !Array.isArray(job.steps)||!job.steps.some(raw=>{const step=object(raw);return step.name==="Lease, validate, migrate, verify journal and runtime grant metadata"&&step.status==="completed"&&step.conclusion==="success";}))throw new ReadError("invalid");

  const inventory=async(sha:string)=>{
    const commit=object((await request(fetcher,token,path+"/git/commits/"+sha)).data);
    const treeSha=object(commit.tree).sha;
    if(commit.sha!==sha||typeof treeSha!=="string"||!SHA.test(treeSha))throw new ReadError("invalid");
    const treeResponse=await request(fetcher,token,path+"/git/trees/"+treeSha+"?recursive=1");
    const tree=object(treeResponse.data);
    if(treeResponse.next||tree.sha!==treeSha||tree.truncated!==false||!Array.isArray(tree.tree))throw new ReadError("invalid");
    const entries=new Map<string,string>();
    for(const raw of tree.tree){
      const item=object(raw);
      if(!STUDIO_MIGRATION_PATHS.includes(item.path as typeof STUDIO_MIGRATION_PATHS[number]))continue;
      const name=item.path as string;
      const directory=name==="services/api/drizzle"||name==="services/api/src/db";
      if(entries.has(name)||item.type!==(directory?"tree":"blob")||item.mode!==(directory?"040000":"100644")||
        typeof item.sha!=="string"||!SHA.test(item.sha))throw new ReadError("invalid");
      entries.set(name,item.sha);
    }
    if(entries.size!==STUDIO_MIGRATION_PATHS.length)throw new ReadError("invalid");
    return entries;
  };
  const baseline=await inventory(STUDIO_MIGRATION_BASELINE),candidate=await inventory(revision);
  for(const name of STUDIO_MIGRATION_PATHS){
    if(baseline.get(name)===candidate.get(name))continue;
    // The intent is an authorization contract, not executable migration code.
    // Accept only semantically identical, individually validated declarations.
    if(name!==".appfactory/staging-migration-request.json")throw Error("STUDIO_MIGRATION_SOURCE_CHANGED");
    for(const [sha,expectedBlob] of [[STUDIO_MIGRATION_BASELINE,baseline.get(name)],[revision,candidate.get(name)]] as const){
      const file=studioSourceFile((await request(fetcher,token,path+"/contents/"+name+"?ref="+sha)).data,4096);
      if(file.sha!==expectedBlob)throw new ReadError("invalid");
      try { validateStudioStagingMigrationIntent(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(file.bytes))); }
      catch {throw Error("STUDIO_MIGRATION_SOURCE_CHANGED");}
    }
  }
  return {status:"MIGRATION_SOURCE_CONTINUITY_ONLY" as const,revision,baseline:STUDIO_MIGRATION_BASELINE,
    runId:STUDIO_MIGRATION_RUN,jobId:STUDIO_MIGRATION_JOB,pathsChecked:STUDIO_MIGRATION_PATHS.length,
    liveDatabaseVerified:false as const};
}

/** Internal scoped credential use only; no token leaves AppFactory or is accepted from a caller.
 * The repository handed over is the one just verified: callers must not read it again. */
export async function withStudioReadAuthority<T>(mintAppJwt:()=>Promise<string>,use:(token:string,repository:StudioReadAuthority["repository"])=>Promise<T>,fetcher:typeof fetch=(...args)=>fetch(...args)){
  const {token,repository}=await studioReadAuthority(mintAppJwt,fetcher);
  return use(token,repository);
}


/** Independent authority supplied by the internal read-only GitHub reader.
 * This verifier does not select a workflow, issue a lease, or authorize a release.
 * The workflow blob must be the reviewed candidate with DB receipt publication.
 */
export interface StudioDbReceiptAuthority {
  revision:string;
  repositoryId:number;
  workflowBlobSha:string;
  expectedJournalSha256:string;
  expectedMigrations:number;
  run:unknown;
  job:unknown;
  artifact:unknown;
}
const STUDIO_DB_RECEIPT_WORKFLOW_BLOB="5f895a5be6f722032f433608fe16a54d73495ab0";
const STUDIO_DB_RECEIPT_MAX_AGE_MS=15*60*1000;
// Independently checked on the actual reviewed migration baseline. The exact
// source-tree continuity gate below prevents reusing this digest after changes.
const STUDIO_DB_BASELINE_JOURNAL_SHA256="bc74c49e94a182e3d9796d1df1c051b7bb0604a098dd1889a11812c018f00e76";
const STUDIO_DB_BASELINE_MIGRATIONS=21;
const STUDIO_DB_RECEIPT_KEYS=["schemaVersion","kind","repository","database","revision","runId","runAttempt","migrations","tables","journalSha256","checkedAt","readOnly","isolation","clientTlsPolicy","runtimeGrants","auditAcl","deploymentAuthorized"];
export async function verifyStudioDbReceiptEvidence(authority:StudioDbReceiptAuthority,bytes:Uint8Array,now=Date.now()){
  const run=object(authority.run),job=object(authority.job),artifact=object(authority.artifact);
  const owner=object(artifact.workflow_run),repository=object(run.repository),head=object(run.head_repository);
  const fail=()=>{throw Error("STUDIO_DB_RECEIPT_UNQUALIFIED");};
  if(!SHA.test(authority.revision)||!positiveId(authority.repositoryId)||
    authority.workflowBlobSha!==STUDIO_DB_RECEIPT_WORKFLOW_BLOB||
    !/^[a-f0-9]{64}$/.test(authority.expectedJournalSha256)||!positiveId(authority.expectedMigrations)||
    !positiveId(run.id)||!positiveId(run.run_attempt)||run.path!==STUDIO_MIGRATION_WORKFLOW||
    run.event!=="push"||run.head_branch!=="main"||run.head_sha!==authority.revision||
    run.status!=="completed"||run.conclusion!=="success"||repository.id!==authority.repositoryId||
    head.id!==authority.repositoryId||repository.full_name!==STUDIO_BUILD_REPO||head.full_name!==STUDIO_BUILD_REPO)fail();
  if(!positiveId(job.id)||job.run_id!==run.id||job.head_sha!==authority.revision||
    job.name!=="Apply reviewed staging-only schema migrations"||job.status!=="completed"||job.conclusion!=="success"||
    !Array.isArray(job.steps)||!["Lease, validate, migrate, verify journal and runtime grant metadata","Publish bounded database qualification receipt"].every(name=>Array.isArray(job.steps)&&job.steps.some(raw=>{
      const step=object(raw);return step.name===name&&step.status==="completed"&&step.conclusion==="success";
    })))fail();
  if(!positiveId(artifact.id)||!positiveId(artifact.size_in_bytes)||artifact.size_in_bytes>16*1024||
    artifact.size_in_bytes!==bytes.length||artifact.name!=="studio-staging-db-"+run.id+"-"+run.run_attempt||
    artifact.expired!==false||typeof artifact.expires_at!=="string"||!(Date.parse(artifact.expires_at)>now)||
    typeof artifact.digest!=="string"||!/^sha256:[a-f0-9]{64}$/.test(artifact.digest)||
    owner.id!==run.id||owner.repository_id!==authority.repositoryId||owner.head_repository_id!==authority.repositoryId||
    owner.head_sha!==authority.revision||owner.head_branch!=="main")fail();
  const raw=object(await decodeStudioDbReceiptArchive(bytes,String(artifact.digest)));
  const checked=typeof raw.checkedAt==="string"?Date.parse(raw.checkedAt):NaN;
  const started=typeof job.started_at==="string"?Date.parse(job.started_at):NaN;
  const completed=typeof job.completed_at==="string"?Date.parse(job.completed_at):NaN;
  if(Object.keys(raw).length!==STUDIO_DB_RECEIPT_KEYS.length||!STUDIO_DB_RECEIPT_KEYS.every(k=>Object.hasOwn(raw,k))||
    raw.schemaVersion!==1||raw.kind!=="STUDIO_STAGING_DB_READ_ONLY"||raw.repository!==STUDIO_BUILD_REPO||
    raw.database!=="trigenys_studio_staging"||raw.revision!==authority.revision||
    raw.runId!==String(run.id)||raw.runAttempt!==String(run.run_attempt)||
    raw.migrations!==authority.expectedMigrations||!positiveId(raw.tables)||raw.journalSha256!==authority.expectedJournalSha256||
    !Number.isFinite(checked)||!Number.isFinite(started)||!Number.isFinite(completed)||
    checked<started||checked>completed||checked>now||checked<now-STUDIO_DB_RECEIPT_MAX_AGE_MS||
    raw.readOnly!==true||raw.isolation!=="repeatable read"||raw.clientTlsPolicy!=="verify-full"||
    raw.runtimeGrants!==true||raw.auditAcl!==true||raw.deploymentAuthorized!==false)fail();
  return {status:"VERIFIED_FRESH_STAGING_DB_RECEIPT" as const,revision:authority.revision,
    runId:run.id,runAttempt:run.run_attempt,jobId:job.id,artifactId:artifact.id,
    checkedAt:raw.checkedAt,journalSha256:authority.expectedJournalSha256,
    migrations:authority.expectedMigrations,tables:raw.tables,
    liveDatabaseVerifiedAtReceipt:true as const,deploymentAuthorized:false as const};
}


/** Read the newest exact-revision migration attempt. No fallback to a previous
 * success when a newer run is pending/failed. Historical source continuity
 * and current receipt freshness are deliberately separate checks.
 */
export async function readStudioFreshDbReceipt(revision:string,mintAppJwt:()=>Promise<string>,fetcher:typeof fetch=(...args)=>fetch(...args),now=Date.now()){
  return withStudioDbEvidenceReader(revision,mintAppJwt,reader=>reader.fresh(now),fetcher);
}
async function readStudioFreshDbReceiptWithAuthority(revision:string,authority:StudioReadAuthority,fetcher:typeof fetch,now:number){
  const path="/repos/"+STUDIO_BUILD_REPO;
  const {token,repository}=authority;
  const workflow=studioSourceFile((await request(fetcher,token,path+"/contents/"+STUDIO_MIGRATION_WORKFLOW+"?ref="+revision)).data,65536);
  if(workflow.sha!==STUDIO_DB_RECEIPT_WORKFLOW_BLOB)throw new ReadError("invalid");
  const selectLatest=async()=>{
    const listed=await request(fetcher,token,path+"/actions/workflows/appfactory-infrastructure-staging.yml/runs?branch=main&event=push&head_sha="+revision+"&per_page=5");
    const list=object(listed.data);
    if(listed.next||!Array.isArray(list.workflow_runs)||list.workflow_runs.length>5||list.total_count!==list.workflow_runs.length)throw new ReadError("invalid");
    const runs=list.workflow_runs.map(raw=>object(raw));
    if(!runs.length)throw new ReadError("unavailable");
    if(runs.some(r=>!positiveId(r.id)||r.head_sha!==revision||r.head_branch!=="main"||r.event!=="push")||
      new Set(runs.map(r=>r.id)).size!==runs.length)throw new ReadError("invalid");
    runs.sort((a,b)=>Number(b.id)-Number(a.id));
    const selected=runs[0]!;
    if(!positiveId(selected.id)||!positiveId(selected.run_attempt)||selected.status!=="completed"||selected.conclusion!=="success")throw new ReadError("unavailable");
    return selected;
  };
  const selected=await selectLatest();
  const run=object((await request(fetcher,token,path+"/actions/runs/"+selected.id)).data);
  if(run.id!==selected.id||run.run_attempt!==selected.run_attempt||run.path!==STUDIO_MIGRATION_WORKFLOW||
    run.head_sha!==revision||run.head_branch!=="main"||run.event!=="push"||
    run.status!=="completed"||run.conclusion!=="success"||
    object(run.repository).id!==repository.id||object(run.head_repository).id!==repository.id||
    object(run.repository).full_name!==STUDIO_BUILD_REPO||object(run.head_repository).full_name!==STUDIO_BUILD_REPO)throw new ReadError("invalid");
  const jobsResponse=await request(fetcher,token,path+"/actions/runs/"+run.id+"/attempts/"+run.run_attempt+"/jobs?per_page=20");
  const jobs=object(jobsResponse.data);
  if(jobsResponse.next||!Array.isArray(jobs.jobs)||jobs.jobs.length>20||jobs.total_count!==jobs.jobs.length)throw new ReadError("invalid");
  const matching=jobs.jobs.map(raw=>object(raw)).filter(j=>j.name==="Apply reviewed staging-only schema migrations");
  if(matching.length!==1||!positiveId(matching[0]!.id))throw new ReadError("invalid");
  // The attempt's job list already holds the complete job record.
  const job=matching[0]!;
  if(job.run_id!==run.id||job.head_sha!==revision||job.status!=="completed"||job.conclusion!=="success")throw new ReadError("invalid");
  const name="studio-staging-db-"+run.id+"-"+run.run_attempt;
  const artifactResponse=await request(fetcher,token,path+"/actions/runs/"+run.id+"/artifacts?name="+name+"&per_page=10");
  const result=object(artifactResponse.data);
  if(artifactResponse.next||!Array.isArray(result.artifacts)||result.total_count!==1||result.artifacts.length!==1)throw new ReadError("invalid");
  const artifact=object(result.artifacts[0]),owner=object(artifact.workflow_run);
  if(!positiveId(artifact.id)||!positiveId(artifact.size_in_bytes)||artifact.size_in_bytes>16*1024||
    artifact.name!==name||artifact.expired!==false||typeof artifact.expires_at!=="string"||
    !(Date.parse(artifact.expires_at)>now)||typeof artifact.digest!=="string"||!/^sha256:[a-f0-9]{64}$/.test(artifact.digest)||
    owner.id!==run.id||owner.repository_id!==repository.id||owner.head_repository_id!==repository.id||
    owner.head_sha!==revision||owner.head_branch!=="main")throw new ReadError("invalid");
  const bytes=await downloadApprovedArtifactBytes(fetcher,token,path,artifact.id,artifact.size_in_bytes);
  const receipt=await verifyStudioDbReceiptEvidence({revision,repositoryId:repository.id,workflowBlobSha:workflow.sha,
    expectedJournalSha256:STUDIO_DB_BASELINE_JOURNAL_SHA256,expectedMigrations:STUDIO_DB_BASELINE_MIGRATIONS,run,job,artifact},bytes,now);
  // Second listing after the download: refuses a rerun and a newer run alike.
  const newest=await selectLatest();
  if(newest.id!==run.id||newest.run_attempt!==run.run_attempt)throw new ReadError("invalid");
  return receipt;
}


/** One request-local scoped authority and one historical continuity proof.
 * No global cache or reuse across requests, revisions or repositories.
 * Fresh evidence always follows the independent continuity check.
 * main is checked once before and once after `use`, covering every read in it.
 */
export async function withStudioDbEvidenceReader<T>(revision:string,mintAppJwt:()=>Promise<string>,use:(reader:{
  build:(now?:number)=>ReturnType<typeof readStudioBuildEvidenceWithAuthority>;
  continuity:()=>ReturnType<typeof readStudioMigrationContinuityWithAuthority>;
  fresh:(now?:number)=>ReturnType<typeof readStudioFreshDbReceiptWithAuthority>;
  inputs:<R>(read:(token:string,repository:StudioReadAuthority["repository"])=>Promise<R>)=>Promise<R>;
})=>Promise<T>,fetcher:typeof fetch=(...args)=>fetch(...args)){
  if(!SHA.test(revision))throw new ReadError("invalid");
  const authority=await studioReadAuthority(mintAppJwt,fetcher);
  let checked:ReturnType<typeof readStudioMigrationContinuityWithAuthority>|undefined;
  const continuity=()=>checked??=readStudioMigrationContinuityWithAuthority(revision,authority,fetcher);
  return pinnedToMain(revision,authority,fetcher,()=>use({
    build:(now=Date.now())=>readStudioBuildEvidenceWithAuthority(revision,authority,fetcher,now),
    continuity,
    fresh:async(now=Date.now())=>{await continuity();return readStudioFreshDbReceiptWithAuthority(revision,authority,fetcher,now);},
    inputs:read=>read(authority.token,authority.repository)
  }));
}
