import { ReadError, object, request } from "./roadmap-reader";

// Fixed, reviewed repositories only, all reached with the organization App.
// Adding one is a reviewed change; callers never choose URLs, refs or permissions.
export const PULL_REQUEST_CI_REPOSITORIES = [
  "Trigenys/trigenys-studio",
  "Trigenys/Virtual-Learn",
  "Trigenys/statecraft",
] as const;

export type CiState = "success" | "failure" | "pending";
export type PullRequestCiResult =
  | { status: "ok"; repository: string; number: number; headSha: string; ci: CiState }
  | { status: "denied" | "unavailable" | "invalid" };
type Stage = "jwt" | "installation" | "token" | "pull" | "checks" | "statuses";
type Diagnostic = { repository: string; stage: Stage; status: "denied" | "unavailable" | "invalid"; httpStatus?: number };

const SHA = /^[a-f0-9]{40}$/;
const MAX_PAGES = 3;
const READS = ["checks", "pull_requests", "statuses"] as const;
const FAILED = new Set(["failure", "cancelled", "timed_out", "action_required", "startup_failure"]);
const NOT_BLOCKING = new Set(["neutral", "skipped"]);
const positive = (x: unknown): x is number => typeof x === "number" && Number.isSafeInteger(x) && x > 0;

/** State of the current head commit of one pull request, from its check runs and
 * commit statuses. Green needs at least one success and nothing failed, running,
 * unknown or unread. Returns no token, name, URL or raw GitHub content. */
export async function readPullRequestCi(
  requested: unknown, number: unknown, mintAppJwt: () => Promise<string>,
  fetcher: typeof fetch = (...a) => fetch(...a), report: (event: Diagnostic) => void = () => {},
): Promise<PullRequestCiResult> {
  const repository = typeof requested === "string"
    ? PULL_REQUEST_CI_REPOSITORIES.find((r) => r.toLowerCase() === requested.toLowerCase()) : undefined;
  if (!repository || !positive(number)) return { status: "denied" };
  const path = "/repos/" + repository;
  let stage: Stage = "jwt";
  try {
    const jwt = await mintAppJwt();
    stage = "installation";
    const installation = object((await request(fetcher, jwt, path + "/installation")).data);
    if (!positive(installation.id)) throw new ReadError("invalid");
    // Ask only for reads the App already holds: requesting a missing one is refused
    // by GitHub. Public repositories need none of them; a private one without the
    // grant is refused below and stays unverified.
    const granted = object(installation.permissions ?? {});
    const permissions: Record<string, string> = { metadata: "read" };
    for (const name of READS) if (granted[name] === "read" || granted[name] === "write") permissions[name] = "read";
    stage = "token";
    const issued = object((await request(fetcher, jwt, "/app/installations/" + installation.id + "/access_tokens", {
      repositories: [repository.split("/")[1]], permissions,
    })).data);
    if (Object.values(object(issued.permissions ?? {})).some((p) => p !== "read")) throw new ReadError("denied");
    const token = issued.token;
    if (typeof token !== "string" || !token || token.length > 1024) throw new ReadError("invalid");

    stage = "pull";
    const pull = object((await request(fetcher, token, path + "/pulls/" + number)).data);
    const headSha = object(pull.head).sha;
    if (pull.number !== number || typeof headSha !== "string" || !SHA.test(headSha)) throw new ReadError("invalid");

    let failed = false, succeeded = false, unsettled = false;
    stage = "checks";
    for (let page = 1; ; page++) {
      const result = await request(fetcher, token, path + "/commits/" + headSha + "/check-runs?filter=latest&per_page=100&page=" + page);
      const runs = object(result.data).check_runs;
      if (!Array.isArray(runs)) throw new ReadError("invalid");
      for (const raw of runs) {
        const run = object(raw);
        if (run.head_sha !== headSha) throw new ReadError("invalid");
        if (run.status !== "completed") unsettled = true;
        else if (run.conclusion === "success") succeeded = true;
        else if (FAILED.has(String(run.conclusion))) failed = true;
        else if (!NOT_BLOCKING.has(String(run.conclusion))) unsettled = true;
      }
      if (!result.next) break;
      if (page === MAX_PAGES) { unsettled = true; break; }
    }
    stage = "statuses";
    const combined = object((await request(fetcher, token, path + "/commits/" + headSha + "/status")).data);
    const total = combined.total_count;
    if (combined.sha !== headSha || typeof total !== "number" || !Number.isSafeInteger(total) || total < 0) throw new ReadError("invalid");
    // Without any status GitHub still answers "pending": it then says nothing.
    if (total > 0) {
      if (combined.state === "success") succeeded = true;
      else if (combined.state === "failure" || combined.state === "error") failed = true;
      else unsettled = true;
    }
    return { status: "ok", repository, number, headSha, ci: failed ? "failure" : succeeded && !unsettled ? "success" : "pending" };
  } catch (error) {
    const known = error instanceof ReadError ? error : undefined;
    const status = known?.code ?? "unavailable";
    try { report({ repository, stage, status, ...(known?.httpStatus === undefined ? {} : { httpStatus: known.httpStatus }) }); } catch { /* logging never changes the answer */ }
    return { status };
  }
}
