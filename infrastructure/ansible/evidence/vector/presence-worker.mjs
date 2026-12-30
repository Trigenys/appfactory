// Entry point: presence signal first, then the queue watch. Wakes on the presence queue, needs no cron trigger.
import {consume} from "./heartbeat-observer.mjs";
import {watch} from "./queue-watch.mjs";
const EVERY = 240000;
const LIMIT = 10000;
/**
 * The watch runs after every presence message is settled, bounded in time, and its failures are swallowed:
 * it can neither block nor replay a presence signal. The interval is per isolate, so extra runs are possible
 * and harmless. A failed run is tried again on the next batch.
 */
export function createHandler({observe=consume, check=watch, clock=Date.now, limit=LIMIT}={}) {
  let last = -Infinity;
  return async function queue(batch, env) {
    await observe(batch, env);
    const started = clock();
    if (started - last < EVERY) return;
    last = started;
    let timer;
    try {
      // A shared check would let a healthy watch hide a lost presence signal.
      if (env.QUEUE_WATCH_PING_URL === env.HEARTBEAT_PING_URL) throw Error("checks must be distinct");
      await Promise.race([check(env), new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error("queue watch timeout")), limit);
      })]);
    } catch {
      last = -Infinity;
      // Fixed text: no URL, queue name or exception is logged.
      console.error("queue watch failed");
    } finally { clearTimeout(timer); }
  };
}
export default { queue: createHandler() };
