// Entry point: one object queue for the presence signal and the login alerts, then the queue watch. No cron trigger.
import {verifyStoredBatch,signal} from "./heartbeat-observer.mjs";
import {fanout,retryDelay} from "./login-observer.mjs";
import {watch} from "./queue-watch.mjs";
const EVERY = 240000;
const LIMIT = 10000;
async function within(work, limit) {
  let timer;
  try {
    return await Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => reject(Error("timeout")), limit); })]);
  } finally { clearTimeout(timer); }
}
/**
 * Each object is read and verified once, then the two actions run side by side: neither waits for nor cancels the other.
 * Only unreadable evidence or an unsent alert is retried. A refused ping is not: the next heartbeat follows within a
 * minute, and retries during a monitor outage would use up the daily queue operations that the alerts need.
 */
export async function observe(batch, env, {clock=Date.now, request=fetch, limit=LIMIT}={}) {
  for (const msg of batch.messages) {
    try {
      const stored = await within(verifyStoredBatch(msg.body, env), limit);
      const [presence, alerts] = await Promise.allSettled([
        within(signal(stored, env, {clock, request}), limit), within(fanout(stored, env), limit)]);
      // Fixed text: no object key, event, URL, queue name or exception is ever logged.
      if (presence.status === "rejected") console.error("presence ping failed");
      if (alerts.status === "rejected") throw Error("alerts not queued");
      msg.ack();
    } catch { msg.retry({delaySeconds:retryDelay(msg.attempts)}); }
  }
}
/**
 * The watch runs after every object message is settled, bounded in time, and its failures are swallowed:
 * it can neither block nor replay them. The interval is per isolate, so extra runs are possible
 * and harmless. A failed run is tried again on the next batch.
 */
export function createHandler({settle=observe, check=watch, clock=Date.now, limit=LIMIT}={}) {
  let last = -Infinity;
  return async function queue(batch, env) {
    await settle(batch, env);
    const started = clock();
    if (started - last < EVERY) return;
    last = started;
    try {
      // A shared check would let a healthy watch hide a lost presence signal.
      if (env.QUEUE_WATCH_PING_URL === env.HEARTBEAT_PING_URL) throw Error("checks must be distinct");
      await within(check(env), limit);
    } catch {
      last = -Infinity;
      console.error("queue watch failed");
    }
  };
}
export default { queue: createHandler() };
