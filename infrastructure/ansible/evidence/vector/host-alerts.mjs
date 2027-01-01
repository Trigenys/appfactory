// Outbox and silence watch of the ingestion Worker: one Durable Object per source, one alarm, one storage record.
// An alert stays in the record until Notify returns its confirmed receipt. Logs are fixed texts only.
import {retryDelay,sendGroup} from "./notify-receipts.mjs";

const SILENCE_MS = 10 * 60000;
const REPEAT_MS = 60 * 60000;
// At most one message per kind in this interval; what happens meanwhile is counted in the next one.
const GROUP_MS = 15 * 60000;
// Scans of a public address never stop: tell the first one at once, then sum them up hourly.
const CROWDSEC_GROUP_MS = 60 * 60000;
// A refusal (bad token, caller not enabled, rejected body) is not fixed by retrying: keep the alert, look again rarely.
const REFUSED_MS = 6 * 60 * 60000;
// Notify never resends an alert whose outcome it does not know, and reports it itself after 10 minutes.
const UNRESOLVED_MS = 30 * 60000;
const SEEN = 100;
// Agents report every five minutes (agent-health/): two reports may be lost before one is called missing.
const AGENT_SILENCE_MS = 15 * 60000;
// An agent is only missing while its host is heard from (a heartbeat a minute): a silent host is said once, by "silent".
const HEARTBEAT_FRESH_MS = 3 * 60000;
export const AGENTS = ["auditd", "crowdsec", "bouncer", "vector", "falco"];
const KINDS = {
  ssh_success: ["warning", "successful SSH authentication(s)"],
  change: ["warning", "change(s) on watched accounts, keys, tasks, services or binaries"],
  tamper: ["critical", "change(s) of the audit rules or audit service"],
  falco: ["critical", "Falco runtime alert(s)"],
  crowdsec: ["warning", "CrowdSec detection(s)", CROWDSEC_GROUP_MS],
  silent: ["critical", "silence period(s): no heartbeat from the monitored host for 10 minutes"],
  ...Object.fromEntries(AGENTS.flatMap(agent => [
    ["agent_" + agent, ["critical", agent + " failure(s): stopped, neutralised or no report"]],
    ["agent_" + agent + "_restored", ["warning", agent + " recovery(ies)"]]
  ]))
};

// Agent alerts live apart: a previous version of this class, restored by a rollback, must not meet an unknown kind.
const outbox = (state, kind) => kind.startsWith("agent_") ? state.agentAlerts : state.kinds;

function add(state, kind, occurrences, now, reason) {
  const k = outbox(state, kind)[kind] ??= { pending: null, sealed: null, attempts: 0, due: 0, unconfirmed: 0 };
  k.pending ??= { count: 0, since: now };
  k.pending.count += occurrences;
  if (reason) k.pending.reason = reason;
}

/** One report of one agent: the first bad one is told, then the first good one after it. */
function judge(state, [agent, status, at], now) {
  const known = state.agents[agent] ??= { at: 0, due: 0, down: false };
  const sentAt = Math.min(at, now);
  if (sentAt < known.at) return; // an older report delivered late says nothing about now
  known.at = sentAt;
  if (status === "ok") {
    if (known.down) add(state, "agent_" + agent + "_restored", 1, now);
    known.down = false;
    known.due = now + AGENT_SILENCE_MS;
  } else {
    if (!known.down) add(state, "agent_" + agent, 1, now, status);
    known.down = true;
    known.due = 0; // already told: its silence adds nothing
  }
}

/** Freezes what is pending into one message with its own idempotency key, kept identical across retries. */
function seal(kind, k, source) {
  const [severity, label] = KINDS[kind];
  const id = crypto.randomUUID();
  const { count, since, reason } = k.pending;
  const parts = [];
  if (count) parts.push(count + " " + label + " since " + new Date(since).toISOString() + ".");
  if (count && reason) parts.push("Last state: " + reason + ".");
  if (k.unconfirmed) parts.push(k.unconfirmed + " earlier " + label + " without confirmed delivery.");
  k.sealed = {
    key: "host." + kind + ":" + source + ":" + id,
    ref: id.replaceAll("-", "").slice(0, 12).match(/.{4}/g).join("-"),
    severity, summary: parts.join(" "), count, carried: k.unconfirmed, unresolvedSince: null
  };
  k.pending = null;
  k.attempts = 0;
}

/** Never throws: every failure is a decision to keep or to release the sealed message. */
async function send(env, kind, sealed) {
  if (!/^[!-~]{32,256}$/.test(env.NOTIFY_CALLER_TOKEN ?? "")) return { outcome: "refused" };
  try {
    const { states, wait } = await sendGroup({
      url: "https://notify/v1/alerts",
      token: env.NOTIFY_CALLER_TOKEN,
      requestId: "host-alert:" + crypto.randomUUID(),
      request: (url, init) => env.NOTIFY.fetch(url, init),
      message: { severity: sealed.severity, code: "host." + kind, summary: sealed.summary,
        events: [{ dedup_key: sealed.key, ref: sealed.ref }] }
    });
    return { outcome: states.get(sealed.key), wait };
  } catch (error) {
    if (error.status >= 400 && error.status < 500 && error.status !== 429) return { outcome: "refused" };
    return { outcome: "retry", wait: error.retryAfter };
  }
}

function apply(kind, k, { outcome, wait }, now) {
  const sealed = k.sealed;
  const group = KINDS[kind][2] ?? GROUP_MS;
  if (outcome === "sent") {
    k.unconfirmed -= sealed.carried;
    k.sealed = null;
    k.due = now + group;
    return;
  }
  if (outcome === "waiting" && wait) { k.due = now + wait * 1000; return; }
  if (outcome === "refused") {
    console.error("alert refused by Notify, kept");
    k.due = now + REFUSED_MS;
    return;
  }
  if (outcome === "unresolved") sealed.unresolvedSince ??= now;
  if (outcome === "conflict" || (outcome === "unresolved" && now - sealed.unresolvedSince >= UNRESOLVED_MS)) {
    // Not resent: it may have arrived. Counted, and said once in a new message.
    console.error("alert outcome unknown, not resent");
    k.unconfirmed += sealed.count;
    if (sealed.count) k.pending ??= { count: 0, since: now };
    k.sealed = null;
    k.due = now + group;
    return;
  }
  console.error("alert not delivered, will retry");
  k.attempts++;
  k.due = now + Math.max(retryDelay(k.attempts), wait || 0) * 1000;
}

export class HostAlerts {
  constructor(state, env) {
    this.storage = state.storage;
    this.env = env;
  }

  async load() {
    const state = await this.storage.get("state") ?? { silenceAt: null, seen: [], kinds: {} };
    state.agents ??= {};
    state.agentAlerts ??= {};
    return state;
  }

  async save(state) {
    await this.storage.put("state", state);
  }

  async schedule(state) {
    const times = [...Object.values(state.kinds), ...Object.values(state.agentAlerts)]
      .filter(k => k.sealed || k.pending).map(k => k.due);
    if (state.silenceAt) times.push(state.silenceAt);
    times.push(...Object.values(state.agents).map(a => a.due).filter(Boolean));
    if (times.length) await this.storage.setAlarm(Math.max(Date.now(), Math.min(...times)));
  }

  /**
   * Records one retained batch: {batch: checksum, heartbeat, alerts: {kind: occurrences},
   * agents: [[agent, state, sourceTimeMs]]}. Nothing is sent here.
   */
  async fetch(request) {
    const { batch, heartbeat, alerts, agents = [] } = await request.json();
    const now = Date.now();
    const state = await this.load();
    if (heartbeat) {
      // After a gap, each agent gets a full window again: its reports may still be queued behind the outage.
      if (now - (state.heartbeatAt ?? 0) > HEARTBEAT_FRESH_MS) {
        for (const known of Object.values(state.agents)) if (known.due) known.due = now + AGENT_SILENCE_MS;
      }
      state.heartbeatAt = now;
      state.silenceAt = now + SILENCE_MS;
    }
    for (const report of [...agents].sort((a, b) => a[2] - b[2])) judge(state, report, now);
    // A sender that lost the reply sends the same batch again: count it once.
    const entries = Object.entries(alerts);
    if (entries.length && !state.seen.includes(batch)) {
      state.seen = [...state.seen, batch].slice(-SEEN);
      for (const [kind, occurrences] of entries) add(state, kind, occurrences, now);
    }
    await this.save(state);
    await this.schedule(state);
    return new Response(null, { status: 204 });
  }

  async alarm() {
    const now = Date.now();
    let state = await this.load();
    if (this.env.NOTIFY_ALERTS !== "true") {
      // Disabled: pending alerts are kept for a later activation, the silence and agent watches are disarmed.
      state.silenceAt = null;
      state.agents = {};
      return this.save(state);
    }
    if (state.silenceAt && state.silenceAt <= now) {
      // One silence message at a time: while it is undelivered, repeats add nothing.
      if (!state.kinds.silent?.sealed && !state.kinds.silent?.pending) add(state, "silent", 1, now);
      state.silenceAt = now + REPEAT_MS;
    }
    for (const [agent, known] of Object.entries(state.agents)) {
      if (!known.due || known.due > now) continue;
      if (now - (state.heartbeatAt ?? 0) > HEARTBEAT_FRESH_MS) { known.due = now + AGENT_SILENCE_MS; continue; }
      add(state, "agent_" + agent, 1, now, "no report");
      known.down = true;
      known.due = 0;
    }
    const due = [];
    for (const [kind, k] of [...Object.entries(state.kinds), ...Object.entries(state.agentAlerts)]) {
      if (k.due > now) continue;
      if (!k.sealed && k.pending) seal(kind, k, this.env.SECOPS_SOURCE_ID);
      if (k.sealed) due.push([kind, k.sealed]);
    }
    // Stored before any request: an interrupted send is repeated with the same key, which Notify recognises.
    await this.save(state);
    for (const [kind, sealed] of due) {
      const result = await send(this.env, kind, sealed);
      // Batches may have been recorded during the request: apply to a fresh copy.
      state = await this.load();
      apply(kind, outbox(state, kind)[kind], result, Date.now());
      await this.save(state);
    }
    await this.schedule(state);
  }
}
