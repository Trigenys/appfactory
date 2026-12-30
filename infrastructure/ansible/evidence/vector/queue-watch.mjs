// Cron-only watch of the alert queues. Independent of Notify: a silent or failing check alerts by itself.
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
  return dead.every(m=>m.backlogCount === 0) && live.every(m=>{
    if (m.backlogCount === 0) return true;
    const oldest = m.oldestMessageTimestamp == null ? NaN : Number(m.oldestMessageTimestamp);
    return Number.isFinite(oldest) && now - oldest <= MAX_AGE;
  });
}
export async function watch(env, {now=Date.now(), request=fetch}={}) {
  // Unreadable metrics throw before any ping: the external check then expires.
  await ping(env.QUEUE_WATCH_PING_URL, {fail:!await healthy(env, now), request});
}
export default { async scheduled(_event, env) { await watch(env); } };
