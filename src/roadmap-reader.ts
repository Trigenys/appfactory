// Fixed, reviewed repositories only. No caller-selected URLs, refs or permissions.
export const ROADMAP_SOURCES = {
  schoolos: { repository: "EagleFox31/CamerSchool", branch: "main" },
  "virtual-learn": { repository: "Trigenys/Virtual-Learn", branch: "main" },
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
  if (projectId === "virtual-learn") return {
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
// This probe establishes discovery metadata only. ZIP contents and approval
// provenance are not yet validated, so no snapshot is returned to Studio.
const RECONCILIATION_PILOT = "Trigenys/trigenys-seo-monitor";
const RECONCILIATION_ARTIFACT = "appfactory-issue-reconciliation-v1";
const RECONCILIATION_WORKFLOW = ".github/workflows/project-automation.yml";
const positiveId = (x: unknown): x is number => typeof x === "number" && Number.isSafeInteger(x) && x > 0;
export type ReconciliationProbe =
  | {status:"metadata-only"; repository:string; runId:number; runAttempt:number; workflowRevision:string; artifactId:number; digest:string; expiresAt:string}
  | {status:"denied"|"unavailable"|"invalid"|"missing"|"actions-permission-missing"};

export async function probeReconciliationPilot(mintAppJwt:()=>Promise<string>, fetcher:typeof fetch=(...a)=>fetch(...a), now=Date.now()):Promise<ReconciliationProbe> {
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
    const list=object((await request(fetcher,token,path+"/actions/workflows/project-automation.yml/runs?branch=main&event=workflow_dispatch&status=success&per_page=5")).data);
    if(!Array.isArray(list.workflow_runs)||list.workflow_runs.length>5)throw new ReadError("invalid");
    for(const raw of list.workflow_runs){
      const run=object(raw);
      if(!positiveId(run.id)||!positiveId(run.run_attempt)||run.path!==RECONCILIATION_WORKFLOW||
        run.event!=="workflow_dispatch"||run.head_branch!=="main"||run.status!=="completed"||run.conclusion!=="success"||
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
      return {status:"metadata-only",repository:RECONCILIATION_PILOT,runId:run.id,runAttempt:run.run_attempt,
        workflowRevision:run.head_sha,artifactId:a.id,digest:a.digest,expiresAt};
    }
    return {status:"missing"};
  }catch(error){return {status:error instanceof ReadError?error.code:"unavailable"};}
}
