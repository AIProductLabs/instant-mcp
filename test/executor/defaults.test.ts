import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  createStreamLogger,
  NoopCacheProvider,
} from "../../src/executor/index.js";

describe("createStreamLogger", () => {
  it("writes one JSON line per call to the stream", () => {
    const stream = new PassThrough();
    const logger = createStreamLogger(stream);
    logger.log({
      operationId: "getItem",
      method: "GET",
      path: "/items/1",
      status: 200,
      outcome: "ok",
      durationMs: 3,
    });
    logger.log({ tool: "nope", outcome: "rejected", durationMs: 0 });
    const lines = (stream.read() as Buffer).toString("utf8").split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[2]).toBe("");
    expect(JSON.parse(lines[0] ?? "")).toEqual({
      event: "tool-call",
      operationId: "getItem",
      method: "GET",
      path: "/items/1",
      status: 200,
      outcome: "ok",
      durationMs: 3,
    });
    expect(JSON.parse(lines[1] ?? "")).toMatchObject({
      event: "tool-call",
      tool: "nope",
    });
  });
});

describe("NoopCacheProvider", () => {
  it("stores nothing", async () => {
    const cache = new NoopCacheProvider();
    await cache.set();
    expect(await cache.get()).toBeUndefined();
  });
});
