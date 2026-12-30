// Prototype for specs/313: the wait in front of an unchanged runtime.
// It reads the state from the result's body, so it works without `select`.
import { setTimeout as sleep } from "node:timers/promises";

const at = (value, path) =>
  path
    .split(".")
    .reduce((v, k) => (v && Object.hasOwn(v, k) ? v[k] : undefined), value);

/** Arguments for `template` out of an address, or undefined. Nothing is requested. */
export function argumentsFrom(address, baseUrl, template, queryNames = []) {
  const base = new URL(baseUrl.replace(/\/?$/, "/"));
  let url;
  try {
    url = new URL(address, base);
  } catch {
    return undefined;
  }
  if (url.origin !== base.origin || url.username || url.password)
    return undefined;
  const names = [];
  const pattern = (base.pathname.replace(/\/$/, "") + template)
    .split(/(\{[^}]+\})/)
    .map((part) =>
      part.startsWith("{")
        ? (names.push(part.slice(1, -1)), "([^/]+)")
        : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    )
    .join("");
  const match = new RegExp(`^${pattern}/?$`).exec(url.pathname);
  if (!match) return undefined;
  const args = {};
  try {
    names.forEach((n, i) => (args[n] = decodeURIComponent(match[i + 1])));
  } catch {
    return undefined;
  }
  for (const q of queryNames)
    if (url.searchParams.has(q)) args[q] = url.searchParams.get(q);
  return args;
}

/** One tool call that checks until the state is final or the time is over. */
export async function waitCall(call, rule, signal) {
  const end = performance.now() + rule.maxMs;
  let checks = 0;
  for (;;) {
    const result = await call(signal);
    checks++;
    let state;
    try {
      state = at(JSON.parse(result.body), rule.state);
    } catch {
      /* not JSON */
    }
    const done = (why) => ({ result, why, state, checks });
    const busy = result.status === 429 || result.status === 503;
    if (!result.ok && !busy) return done("error");
    if (result.ok && state === undefined) return done("no-state");
    if (rule.finished.includes(state)) return done("finished");
    if (rule.failed.includes(state)) return done("failed");
    const after = result.headers?.["Retry-After"];
    const asked =
      after === undefined
        ? 0
        : /^\d+$/.test(after)
          ? after * 1000
          : Date.parse(after) - Date.now();
    const pause = Math.max(rule.everyMs, asked || 0);
    if (performance.now() + pause >= end) return done("time");
    await sleep(pause, undefined, { signal }).catch(() => {});
    if (signal?.aborted) return done("cancelled");
  }
}
