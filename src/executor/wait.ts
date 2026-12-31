// The wait for work that finishes later (specs/313-finish-later): one call of
// a status operation is several requests of it, until the work is done. This
// is the loop alone. It is given a function that makes one check and a clock,
// and keeps nothing after the call.
import type { WaitSettings } from "../config/index.js";
import { sanitizeLine } from "../openapi/sanitize.js";
import { parsePath } from "../response/index.js";

/** The wait ends this long before the transport gives the request up. */
export const WAIT_MARGIN_MS = 2_000;

/** Most characters of a state that a note repeats. */
const MAX_STATE_LENGTH = 200;

export interface WaitClock {
  /** Milliseconds that never go back. */
  now(): number;
  /** Calls `fn` once, `ms` from now, unless the returned function is called. */
  after(ms: number, fn: () => void): () => void;
}

export const systemClock: WaitClock = {
  now: () => performance.now(),
  after(ms, fn) {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};

/** What the field `state` names holds, when the answer has the field. */
export type StateRead =
  { readonly found: false } | { readonly found: true; readonly value: unknown };

/** What one check gave. `value` is the caller's, and is given back. */
export type Checked<T> =
  | {
      readonly kind: "answer";
      readonly value: T;
      readonly status: number;
      /** The answer was reached through a redirect. */
      readonly redirected: boolean;
      readonly retryAfter: string | undefined;
      readonly state: StateRead;
    }
  /** No answer, for the reason `code`. */
  | {
      readonly kind: "refused";
      readonly value: T;
      readonly code: string;
      readonly message: string;
    };

/** How a wait ended. `last` is what the agent is given. */
export interface WaitEnd<T> {
  /**
   * - `done`: finished, or an error that ends the wait as it is.
   * - `failed`: the work failed, though its status could be read.
   * - `unfinished`: no time or no room for another check.
   * - `cancelled`: the client gave up during a pause.
   */
  readonly end: "done" | "failed" | "unfinished" | "cancelled";
  readonly last: Checked<T>;
  /** Requests of the status operation, a dropped one included. */
  readonly checks: number;
  /** For `failed` and `unfinished`: a line for the agent, redacted. */
  readonly note?: string;
}

/** The field at `path` (object keys only) of a parsed answer. */
export function readState(answer: unknown, path: string): StateRead {
  const parsed = parsePath(path);
  if (!parsed.ok) return { found: false };
  let value = answer;
  for (const step of parsed.steps) {
    if (
      step.kind !== "key" ||
      typeof value !== "object" ||
      value === null ||
      Array.isArray(value) ||
      !Object.hasOwn(value, step.key)
    )
      return { found: false };
    value = (value as Record<string, unknown>)[step.key];
  }
  return { found: true, value };
}

/** `Retry-After` in milliseconds from `now`, in either of its two forms. */
export function retryAfterMs(
  value: string | undefined,
  now: number = Date.now(),
): number | undefined {
  const text = value?.trim() ?? "";
  if (/^\d+$/.test(text)) return Number(text) * 1000;
  // A date has a day's or a month's name; `Date.parse` alone would take "-5".
  if (!/^[A-Za-z]{3}/.test(text)) return undefined;
  const at = Date.parse(text);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

const plural = (count: number, unit: string) =>
  `${count} ${unit}${count === 1 ? "" : "s"}`;

/**
 * A number of the API's as a note writes it. One with more digits than a
 * double holds was rounded when it was read: a secret in it would no longer
 * be found, and most of its digits would be shown.
 */
const numberText = (value: number): string => {
  const text = String(value);
  return text.length <= 15 && !text.includes("e") ? text : "a long number";
};

const secondsText = (ms: number): string => {
  const text = numberText(Math.ceil(ms / 1000));
  return /^\d+$/.test(text) ? plural(Number(text), "second") : "a long time";
};

/** The state as the notes write it, such as `status is "running"`. */
function stateText<T>(
  rule: WaitSettings,
  last: Checked<T>,
  redact: (text: string) => string,
): string {
  if (last.kind === "refused") return last.message;
  if (last.status < 200 || last.status > 299 || rule.state === undefined)
    return `the last answer was HTTP ${last.status}`;
  if (!last.state.found) return `${rule.state} is not in the answer`;
  const { value } = last.state;
  const shown =
    typeof value === "string"
      ? // Redacted before it is cut, so that no part of a secret is left at
        // the end, and again once hidden characters are gone from it.
        JSON.stringify(
          sanitizeLine(
            redact(sanitizeLine(redact(value), Infinity) ?? ""),
            MAX_STATE_LENGTH,
          ) ?? "",
        )
      : typeof value === "object" && value !== null
        ? Array.isArray(value)
          ? "a list"
          : "an object"
        : typeof value === "number"
          ? numberText(value)
          : String(value);
  return `${rule.state} is ${shown}`;
}

/** What an answer says of the work. */
function judge<T>(
  rule: WaitSettings,
  answer: Extract<Checked<T>, { kind: "answer" }>,
): "finished" | "failed" | "running" {
  const { state } = answer;
  const among = (values: readonly unknown[]) =>
    state.found && values.includes(state.value);
  if (among(rule.failed)) return "failed";
  // A finished job may answer with a redirect to its result, which has no
  // state of its own.
  if (answer.redirected) return "finished";
  if (rule.runningStatus !== undefined)
    return rule.runningStatus.includes(answer.status) ? "running" : "finished";
  if (!state.found)
    return rule.whenMissing === "running" ? "running" : "finished";
  return among(rule.finished) ? "finished" : "running";
}

export interface WaitOptions<T> {
  readonly rule: WaitSettings;
  /**
   * Makes one check. Only a check after the first is given a signal of the
   * wait's own, which is aborted when the time is over.
   */
  readonly check: (signal: AbortSignal | undefined) => Promise<Checked<T>>;
  /** Aborted when the client gave up. */
  readonly signal: AbortSignal | undefined;
  /** How long the transport still has for this call, when it said so. */
  readonly remainingMs?: number;
  /** The tool as the agent called it, to name in the note. */
  readonly tool: string | undefined;
  /** Replaces the secrets of the call in a text of the API's. */
  readonly redact?: (text: string) => string;
  readonly clock?: WaitClock;
}

/**
 * Checks until the work is done, for no longer than `maxSeconds` or, if that
 * is longer, than the first check takes.
 */
export async function waitForEnd<T>(
  options: WaitOptions<T>,
): Promise<WaitEnd<T>> {
  const { rule, check, signal, tool, clock = systemClock } = options;
  const redact = options.redact ?? ((text: string) => text);
  const started = clock.now();
  const over =
    started +
    Math.min(
      rule.maxSeconds * 1000,
      (options.remainingMs ?? Infinity) - WAIT_MARGIN_MS,
    );
  const everyMs = rule.everySeconds * 1000;
  let checks = 0;
  let last: Checked<T> | undefined;

  const unfinished = (answer: Checked<T>, why = ""): WaitEnd<T> => {
    const seconds = Math.round((clock.now() - started) / 1000);
    return {
      end: "unfinished",
      last: answer,
      checks,
      // The whole note: a number of the API's can be a secret too.
      note: redact(
        `[Not finished after ${plural(seconds, "second")} and ${plural(checks, "check")}: ${stateText(rule, answer, redact)}.${why} Call ${tool ?? "this tool"} again with the same arguments.]`,
      ),
    };
  };

  for (;;) {
    const drop = new AbortController();
    const stop =
      last === undefined
        ? undefined
        : clock.after(Math.max(0, over - clock.now()), () => drop.abort());
    let got: Checked<T>;
    try {
      got = await check(last === undefined ? undefined : drop.signal);
    } finally {
      stop?.();
    }
    if (got.kind === "refused") {
      // Nothing was sent, or the wait dropped it: the answer before it holds.
      if (last !== undefined && got.code === "call-limit")
        return unfinished(last, ` No further check was made: ${got.message}.`);
      checks++;
      if (last !== undefined && drop.signal.aborted && !signal?.aborted)
        return unfinished(last);
      return { end: "done", last: got, checks };
    }
    checks++;
    last = got;

    const asked = retryAfterMs(got.retryAfter);
    const pause = Math.max(everyMs, asked ?? 0);
    const fits = clock.now() + pause < over;
    if (got.status < 200 || got.status > 299) {
      const later = got.status === 429 || got.status === 503;
      if (!later || asked === undefined || !fits)
        return { end: "done", last, checks };
    } else {
      const work = judge(rule, got);
      if (work === "finished") return { end: "done", last, checks };
      if (work === "failed")
        return {
          end: "failed",
          last,
          checks,
          note: redact(`[The work failed: ${stateText(rule, got, redact)}.]`),
        };
      if (!fits)
        return unfinished(
          last,
          asked !== undefined && asked > everyMs
            ? ` The API asks to wait ${secondsText(asked)} before the next check.`
            : "",
        );
    }

    if (!signal?.aborted)
      await new Promise<void>((resolve) => {
        const end = () => {
          cancel();
          signal?.removeEventListener("abort", end);
          resolve();
        };
        const cancel = clock.after(pause, end);
        signal?.addEventListener("abort", end, { once: true });
      });
    if (signal?.aborted) return { end: "cancelled", last, checks };
  }
}
