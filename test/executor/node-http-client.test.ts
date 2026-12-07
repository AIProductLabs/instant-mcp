import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { NodeHttpClient } from "../../src/executor/index.js";

const servers: ReturnType<typeof createServer>[] = [];
afterEach(async () => {
  for (const server of servers.splice(0))
    await new Promise((done) => server.close(done));
});

describe("NodeHttpClient response headers", () => {
  it("keeps a header named hasOwnProperty as an ordinary key", async () => {
    const server = createServer((_req, res) => {
      res.setHeader("hasOwnProperty", "x");
      res.setHeader("content-type", "text/plain");
      res.end("ok");
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address() as AddressInfo;

    const response = await new NodeHttpClient({
      allowPrivateNetwork: true,
    }).send({
      method: "GET",
      url: new URL(`http://127.0.0.1:${port}/`),
      headers: {},
      timeoutMs: 5000,
      maxResponseBytes: 1024,
    });

    expect(Object.getPrototypeOf(response.headers)).toBeNull();
    expect(response.headers["hasownproperty"]).toBe("x");
    expect(response.headers["content-type"]).toBe("text/plain");
    expect("hasOwnProperty" in response.headers).toBe(false);
  });
});
