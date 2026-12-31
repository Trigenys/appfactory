// Watch of the alert queues, run by presence-worker.mjs or alone on a cron trigger. Independent of Notify: a silent or failing check alerts by itself.
import {ping} from "./heartbeat-observer.mjs";
const NAMES = /^[A-Z][A-Z0-9_]*(?:,[A-Z][A-Z0-9_]*)*$/;
const MAX_AGE = 1800000;
function bindings(env, list) {
  if (typeof list !== "string" || !NAMES.test(list)) throw Error("invalid queue list");
  return list.split(",").map(name=>{
    if (typeof env[name]?.metrics !== "function") throw Error("missing queue binding");
    return env[name];
  });
}
/** Healthy = every dead-letter queue empty and no live message older than 30 minutes. */
export async function healthy(env, now = Date.now()) {
  const dead = await Promise.all(bindings(env, env.QUEUE_WATCH_DEAD).map(q=>q.metrics()));
  const live = await Promise.all(bindings(env, env.QUEUE_WATCH_LIVE).map(q=>q.metrics()));
  if (![...dead,...live].every(m=>Number.isInteger(m?.backlogCount) && m.backlogCount >= 0)) throw Error("invalid queue metrics");
  const waiting = live.filter(m=>m.backlogCount > 0).map(m=>m.oldestMessageTimestamp == null ? NaN : Number(m.oldestMessageTimestamp));
  if (dead.some(m=>m.backlogCount > 0) || waiting.some(oldest=>now - oldest > MAX_AGE)) return false;
  // Just after a send, the provider counts the messages before it knows their age: that is neither healthy nor a failure.
  if (!waiting.every(Number.isFinite)) throw Error("message age unknown");
  return true;
}
export async function watch(env, {now=Date.now(), request=fetch}={}) {
  // Unreadable metrics throw before any ping: the external check then expires.
  await ping(env.QUEUE_WATCH_PING_URL, {fail:!await healthy(env, now), request});
}
export default { async scheduled(_event, env) { await watch(env); } };
