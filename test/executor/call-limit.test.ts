// The limit of `http.maxCallsPerMinute` (specs/219-call-limit): the window
// itself, and what counts as a call to an API.
import { afterEach, describe, expect, it } from "vitest";
import {
  ApiExecutor,
  CallLimiter,
  type CallSlot,
  type CredentialProvider,
  type ExecutionLogEntry,
} from "../../src/executor/index.js";
import {
  httpSettings,
  operation,
  startServer,
  type TestServer,
} from "./helpers.js";

/** A limiter on a clock the test moves. */
function limiter(limit: number) {
  const clock = { ms: 5_000 };
  const it = new CallLimiter(limit, () => clock.ms);
  return {
    clock,
    limiter: it,
    room: (): CallSlot => {
      const taken = it.take();
      if ("refused" in taken) throw new Error(taken.refused);
      return taken;
    },
    refused: () => {
      const taken = it.take();
      return "refused" in taken ? taken.refused : undefined;
    },
  };
}

describe("CallLimiter", () => {
  it("has no 60 seconds with more calls than the limit, also around a full minute", () => {
    const { clock, limiter: calls } = limiter(5);
    const sent: number[] = [];
    for (; clock.ms < 400_000; clock.ms += 700) {
      const taken = calls.take();
      if ("refused" in taken) continue;
      taken.use();
      sent.push(clock.ms);
    }
    expect(sent.length).toBeGreaterThan(25);
    for (const from of sent)
      expect(
        sent.filter((at) => at >= from && at < from + 60_000).length,
      ).toBeLessThanOrEqual(5);
  });

  it("says when there is room, and there is room then and not before", () => {
    const { clock, room, refused } = limiter(2);
    room().use();
    clock.ms += 20_500;
    room().use();
    expect(refused()).toBe(
      "the limit of 2 calls per minute (http.maxCallsPerMinute) is reached; try again in 40 seconds",
    );
    clock.ms += 39_499;
    expect(refused()).toContain("try again in 1 second");
    clock.ms += 1;
    room().use();
    expect(refused()).toContain("try again in 21 seconds");
  });

  it("holds the room of a call that waits, and counts it from when it is sent", () => {
    const { clock, room, refused } = limiter(1);
    const slot = room();
    expect(refused()).toBe(
      "the limit of 1 call per minute (http.maxCallsPerMinute) is reached; try again in 60 seconds",
    );
    clock.ms += 10_000;
    slot.use();
    slot.use();
    slot.release();
    clock.ms += 59_999;
    expect(refused()).toBeDefined();
    clock.ms += 1;
    expect(refused()).toBeUndefined();
  });

  it("gives back the room of a call that sent nothing", () => {
    const { room, refused } = limiter(1);
    const slot = room();
    slot.release();
    slot.release();
    room().use();
    expect(refused()).toBeDefined();
  });
});

describe("calls to an API", () => {
  const servers: TestServer[] = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => s.close()));
  });

  const read = operation({ operationId: "read", pathTemplate: "/items" });
  const write = operation({
    operationId: "write",
    pathTemplate: "/items",
    method: "POST",
    isWrite: true,
  });

  async function setup(
    limit: number,
    handler: Parameters<typeof startServer>[0],
    credentialProvider?: CredentialProvider,
  ) {
    const api = await startServer(handler);
    servers.push(api);
    const log: ExecutionLogEntry[] = [];
    const executor = new ApiExecutor({
      baseUrl: api.origin,
      http: httpSettings(),
      callLimiter: new CallLimiter(limit),
      logger: { log: (entry) => log.push(entry) },
      ...(credentialProvider !== undefined && { credentialProvider }),
    });
    return { api, executor, log };
  }

  /** A provider that always has another token after a 401. */
  const renewing = (): CredentialProvider & { asked: number } => ({
    asked: 0,
    resolve() {
      this.asked++;
      return Promise.resolve({ headers: { authorization: "Bearer t0ken-1" } });
    },
    invalidate: () => Promise.resolve(true),
    secrets: () => [],
  });

  it("counts an error status, a write, and a redirect once", async () => {
    const { api, executor } = await setup(2, (req, res) => {
      const first = req.method === "GET" && req.url === "/items";
      res.writeHead(first ? 302 : 500, first ? { location: "/items/1" } : {});
      res.end();
    });
    expect((await executor.execute(read, {})).status).toBe(500);
    expect((await executor.execute(write, {})).status).toBe(500);
    expect((await executor.execute(read, {})).errorCode).toBe("call-limit");
    expect(api.requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      "GET /items",
      "GET /items/1",
      "POST /items",
    ]);
  });

  it("counts the repeat after a 401, and does not send it without room", async () => {
    const refuse: Parameters<typeof startServer>[0] = (_req, res) => {
      res.writeHead(401);
      res.end();
    };
    const two = await setup(2, refuse, renewing());
    expect((await two.executor.execute(read, {})).status).toBe(401);
    expect((await two.executor.execute(read, {})).errorCode).toBe("call-limit");
    expect(two.api.requests).toHaveLength(2);

    const one = await setup(1, refuse, renewing());
    const result = await one.executor.execute(read, {});
    expect(result.errorCode).toBe("call-limit");
    expect(one.api.requests).toHaveLength(1);
    expect(one.log).toHaveLength(1);
  });

  it("asks for no credential above the limit, and does not count a call without one", async () => {
    let available = false;
    const provider = renewing();
    const { api, executor } = await setup(1, (_req, res) => res.end(), {
      ...provider,
      resolve: () =>
        available
          ? provider.resolve({ signal: new AbortController().signal })
          : Promise.resolve({ unavailable: "not-obtained" }),
    });
    for (let i = 0; i < 3; i++)
      expect((await executor.execute(read, {})).errorCode).toBe(
        "credential-unavailable",
      );
    available = true;
    expect((await executor.execute(read, {})).ok).toBe(true);
    expect((await executor.execute(read, {})).errorCode).toBe("call-limit");
    expect(provider.asked).toBe(1);
    expect(api.requests).toHaveLength(1);
  });
});
