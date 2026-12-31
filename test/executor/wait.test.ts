// The loop of `wait` (specs/313-finish-later) on a clock that does not wait.
import { describe, expect, it } from "vitest";
import type { WaitSettings } from "../../src/config/index.js";
import {
  readState,
  retryAfterMs,
  waitForEnd,
  type Checked,
  type WaitClock,
} from "../../src/executor/wait.js";

/** Time passes only when a check takes some, or when something waits for it. */
class FakeClock implements WaitClock {
  time = 0;
  #timers: { at: number; fn: () => void }[] = [];
  now = () => this.time;
  after(ms: number, fn: () => void) {
    const timer = { at: this.time + ms, fn };
    this.#timers.push(timer);
    // A pause is waited for by nothing else, so the time comes by itself.
    setImmediate(() => {
      if (this.#timers.includes(timer) && !this.held) this.advance(timer.at);
    });
    return () => {
      this.#timers = this.#timers.filter((other) => other !== timer);
    };
  }
  /** While a check runs, only the check moves the time. */
  held = false;
  advance(to: number) {
    this.time = Math.max(this.time, to);
    for (const timer of this.#timers.filter((one) => one.at <= this.time)) {
      this.#timers = this.#timers.filter((other) => other !== timer);
      timer.fn();
    }
  }
}

const rule = (more: Partial<WaitSettings> = {}): WaitSettings => ({
  state: "status",
  finished: ["succeeded"],
  failed: ["failed"],
  whenMissing: "finished",
  everySeconds: 5,
  maxSeconds: 45,
  ...more,
});

type Step = Partial<Extract<Checked<string>, { kind: "answer" }>> & {
  says?: unknown;
  takesMs?: number;
  refused?: string;
};

/** Runs a wait whose checks give `steps`, the last one again and again. */
async function run(
  steps: Step[],
  settings: Partial<WaitSettings> = {},
  more: {
    remainingMs?: number;
    signal?: AbortSignal;
    onCheck?: (n: number) => void;
    redact?: (text: string) => string;
  } = {},
) {
  const clock = new FakeClock();
  const at: number[] = [];
  const { onCheck, ...options } = more;
  const result = await waitForEnd<string>({
    rule: rule(settings),
    signal: undefined,
    tool: "getExport",
    clock,
    ...options,
    check: (stop) => {
      const step = steps[Math.min(at.length, steps.length - 1)] ?? {};
      at.push(clock.time);
      clock.held = true;
      clock.advance(clock.time + (step.takesMs ?? 0));
      clock.held = false;
      onCheck?.(at.length);
      const value = `check ${at.length}`;
      if (step.refused !== undefined || stop?.aborted)
        return Promise.resolve({
          kind: "refused",
          value,
          code: step.refused ?? "cancelled",
          message: "the reason",
        });
      return Promise.resolve({
        kind: "answer",
        value,
        status: step.status ?? 200,
        redirected: step.redirected ?? false,
        retryAfter: step.retryAfter,
        state:
          "says" in step ? { found: true, value: step.says } : { found: false },
      });
    },
  });
  return { result, at, clock };
}

describe("how a wait ends", () => {
  it("ends at a finished state, with that answer and no note", async () => {
    const { result, at } = await run([
      { says: "queued" },
      { says: "running" },
      { says: "succeeded" },
    ]);
    expect(at).toEqual([0, 5000, 10_000]);
    expect(result).toMatchObject({ end: "done", checks: 3 });
    expect(result.last.value).toBe("check 3");
    expect(result.note).toBeUndefined();
  });

  it("ends at a failed state", async () => {
    const { result } = await run([{ says: "failed" }]);
    expect(result).toMatchObject({
      end: "failed",
      checks: 1,
      note: '[The work failed: status is "failed".]',
    });
  });

  it("ends at a redirect that was followed, unless the state is failed", async () => {
    expect((await run([{ redirected: true }])).result.end).toBe("done");
    expect(
      (await run([{ redirected: true }], { whenMissing: "running" })).result,
    ).toMatchObject({ end: "done", checks: 1 });
    expect((await run([{ redirected: true, says: "failed" }])).result.end).toBe(
      "failed",
    );
  });

  it("returns before maxSeconds when no other check would begin in it", async () => {
    const { result, at, clock } = await run([{ says: "running" }]);
    expect(at).toHaveLength(9);
    expect(clock.time).toBe(40_000);
    expect(result).toMatchObject({
      end: "unfinished",
      note: '[Not finished after 40 seconds and 9 checks: status is "running". Call getExport again with the same arguments.]',
    });
  });

  it("drops a check that is on its way at the end, and keeps the answer before", async () => {
    const { result, clock } = await run([
      { says: "running" },
      { says: "succeeded", takesMs: 60_000 },
    ]);
    expect(result).toMatchObject({ end: "unfinished", checks: 2 });
    expect(result.last.value).toBe("check 1");
    expect(clock.time).toBe(65_000);
  });

  it("gives the first check all its time", async () => {
    const { result } = await run([{ says: "succeeded", takesMs: 100_000 }]);
    expect(result).toMatchObject({ end: "done", checks: 1 });
    const late = await run([{ says: "running", takesMs: 100_000 }]);
    expect(late.result).toMatchObject({ end: "unfinished", checks: 1 });
  });

  it("ends two seconds before the transport gives up", async () => {
    const { at } = await run(
      [{ says: "running" }],
      {},
      { remainingMs: 13_000 },
    );
    expect(at).toEqual([0, 5000, 10_000]);
    const none = await run([{ says: "running" }], {}, { remainingMs: 1000 });
    expect(none.at).toEqual([0]);
  });

  it("ends when the call limit has no room, with the answer before", async () => {
    const { result } = await run([
      { says: "running" },
      { refused: "call-limit" },
    ]);
    expect(result).toMatchObject({ end: "unfinished", checks: 1 });
    expect(result.last.value).toBe("check 1");
    expect(result.note).toContain("No further check was made: the reason.");
    // The first check refused is a refusal, as for any call.
    const first = await run([{ refused: "call-limit" }]);
    expect(first.result).toMatchObject({ end: "done" });
    expect(first.result.last.kind).toBe("refused");
  });

  it.each([
    { status: 500 },
    { status: 404 },
    { status: 500, retryAfter: "1" },
    { status: 429 },
    { status: 429, retryAfter: "600" },
    { refused: "network" },
  ])("ends at the error %j", async (error) => {
    const { result } = await run([{ says: "running" }, error]);
    expect(result).toMatchObject({ end: "done", checks: 2 });
    expect(result.last.value).toBe("check 2");
    expect(result.note).toBeUndefined();
  });

  it.each([429, 503])("goes on after a %d with Retry-After", async (status) => {
    const { result, at } = await run([
      { status, retryAfter: "7" },
      { says: "succeeded" },
    ]);
    expect(at).toEqual([0, 7000]);
    expect(result).toMatchObject({ end: "done", checks: 2 });
  });

  it("says so when such an answer is the last", async () => {
    const { result } = await run([
      { status: 429, retryAfter: "7" },
      { refused: "call-limit" },
    ]);
    expect(result.note).toContain("the last answer was HTTP 429.");
  });

  it("makes no check after the client gave up in a pause", async () => {
    const client = new AbortController();
    const { result, at } = await run(
      [{ says: "running" }],
      {},
      { signal: client.signal, onCheck: () => client.abort() },
    );
    expect(at).toHaveLength(1);
    expect(result).toMatchObject({ end: "cancelled", checks: 1 });
  });
});

describe("the time between checks", () => {
  it("is Retry-After when that is longer, and everySeconds otherwise", async () => {
    const steps = (retryAfter: string) => [
      { says: "running", retryAfter },
      { says: "succeeded" },
    ];
    expect((await run(steps("9"))).at).toEqual([0, 9000]);
    expect((await run(steps("1"))).at).toEqual([0, 5000]);
    expect((await run(steps("soon"))).at).toEqual([0, 5000]);
  });

  it("ends the wait at once when Retry-After is beyond its end", async () => {
    const { result, clock } = await run([
      { says: "running", retryAfter: "600" },
    ]);
    expect(clock.time).toBe(0);
    expect(result.note).toBe(
      '[Not finished after 0 seconds and 1 check: status is "running". The API asks to wait 600 seconds before the next check. Call getExport again with the same arguments.]',
    );
  });

  it("reads both forms of Retry-After", () => {
    const now = Date.parse("2026-12-30T10:00:00Z");
    expect(retryAfterMs(" 120 ", now)).toBe(120_000);
    expect(retryAfterMs("Wed, 30 Dec 2026 10:00:30 GMT", now)).toBe(30_000);
    expect(retryAfterMs("Wed, 30 Dec 2026 09:00:00 GMT", now)).toBe(0);
    for (const bad of [undefined, "", "-5", "1.5", "soon"])
      expect(retryAfterMs(bad, now)).toBeUndefined();
  });
});

describe("the state", () => {
  it("goes on for a value in neither list, and names it", async () => {
    for (const [says, shown] of [
      ["Succeeded", '"Succeeded"'],
      [3, "3"],
      [null, "null"],
      [["succeeded"], "a list"],
      [{}, "an object"],
    ] as const) {
      const { result } = await run([{ says }], { maxSeconds: 1 });
      expect(result.note).toContain(`status is ${shown}.`);
    }
  });

  it("compares numbers and true or false", async () => {
    for (const value of [1, true])
      expect(
        (await run([{ says: value }], { finished: [value] })).result.end,
      ).toBe("done");
    expect(
      (await run([{ says: "1" }], { finished: [1], maxSeconds: 1 })).result.end,
    ).toBe("unfinished");
  });

  it("takes a missing field as whenMissing says", async () => {
    expect((await run([{}])).result.end).toBe("done");
    const { result } = await run([{}], {
      whenMissing: "running",
      maxSeconds: 1,
    });
    expect(result.note).toContain("status is not in the answer.");
  });

  it("reads runningStatus in place of a field", async () => {
    const statusOnly: WaitSettings = {
      finished: [],
      failed: [],
      whenMissing: "finished",
      runningStatus: [202],
      everySeconds: 5,
      maxSeconds: 45,
    };
    const clock = new FakeClock();
    const statuses = [202, 202, 200];
    const wait = (list: number[]) =>
      waitForEnd<number>({
        rule: statusOnly,
        signal: undefined,
        tool: undefined,
        clock,
        check: () => {
          const status = list.length > 1 ? (list.shift() ?? 0) : (list[0] ?? 0);
          return Promise.resolve({
            kind: "answer",
            value: status,
            status,
            redirected: false,
            retryAfter: undefined,
            state: { found: false },
          });
        },
      });
    expect(await wait(statuses)).toMatchObject({ end: "done", checks: 3 });
    expect((await wait([202])).note).toMatch(
      /the last answer was HTTP 202\. Call this tool again/,
    );
  });

  it("is one line, redacted before it is cut", async () => {
    const secret = "s3cret-value";
    const { result } = await run(
      [{ says: `a\n${"x".repeat(190)}${secret}` }],
      { maxSeconds: 1 },
      { redact: (text) => text.replaceAll(secret, "[REDACTED]") },
    );
    expect(result.note).not.toContain("\n");
    expect(result.note).not.toContain("s3c");
  });

  it.each([
    ["an unfinished state", { says: 123456 }],
    ["a failed state", { says: 123456 }, { failed: [123456] }],
    ["Retry-After", { says: "running", retryAfter: "123456" }],
  ] as [string, Step, Partial<WaitSettings>?][])(
    "does not show a secret that is a number: %s",
    async (_name, step, settings) => {
      const { result } = await run(
        [step],
        { maxSeconds: 1, ...settings },
        { redact: (text) => text.replaceAll("123456", "[REDACTED]") },
      );
      expect(result.note).toContain("[REDACTED]");
      expect(result.note).not.toContain("123456");
    },
  );

  it("does not show a number that was rounded when it was read", async () => {
    const long = "12345678901234567890";
    const state = await run([{ says: Number(long) }], { maxSeconds: 1 });
    expect(state.result.note).toContain("status is a long number.");
    const power = await run([{ says: 1.2345e30 }], { maxSeconds: 1 });
    expect(power.result.note).toContain("status is a long number.");
    const asked = await run([{ says: "running", retryAfter: long }]);
    expect(asked.result.note).toContain("to wait a long time before");
  });

  it("is found by object keys only", () => {
    expect(readState({ a: { b: 1 } }, "a.b")).toEqual({
      found: true,
      value: 1,
    });
    for (const [answer, path] of [
      [{ a: [1] }, "a.length"],
      [{}, "toString"],
      [null, "a"],
      ["text", "length"],
      [[1], "[]"],
      [{}, ""],
    ] as const)
      expect(readState(answer, path)).toEqual({ found: false });
  });
});
