// NodeHttpClient.open: the body handed over as it arrives (#177), under the
// same destination checks and limits as `send`.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  HttpClientError,
  NodeHttpClient,
  type HttpRequest,
} from "../../src/executor/index.js";

const servers: http.Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
});

async function serve(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const request = (
  url: string,
  more: Partial<HttpRequest> = {},
): HttpRequest => ({
  method: "POST",
  url: new URL(url),
  headers: { "content-type": "application/json" },
  body: new TextEncoder().encode("{}"),
  timeoutMs: 2000,
  maxResponseBytes: 1024,
  ...more,
});

const open = new NodeHttpClient({ allowPrivateNetwork: true });
const text = (chunk: Uint8Array) => Buffer.from(chunk).toString("utf8");

async function readAll(body: AsyncIterable<Uint8Array>): Promise<string> {
  let out = "";
  for await (const chunk of body) out += text(chunk);
  return out;
}

const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => "no error",
    (error: unknown) =>
      error instanceof HttpClientError ? error.code : `other: ${String(error)}`,
  );

describe("NodeHttpClient.open", () => {
  it("hands over a piece before the body has ended, and drops the connection on close", async () => {
    let closed: () => void = () => undefined;
    const dropped = new Promise<void>((resolve) => (closed = resolve));
    const origin = await serve((req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream", "x-a": "1" });
      res.write("first");
      // Never ended: an event stream the server keeps open.
      res.on("close", closed);
    });
    const response = await open.open(request(origin));
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toBe("text/event-stream");
    expect(Object.getPrototypeOf(response.headers)).toBeNull();
    const reader = response.body[Symbol.asyncIterator]();
    const first = await reader.next();
    expect(text(first.value as Uint8Array)).toBe("first");
    response.close();
    response.close();
    await dropped;
    expect((await reader.next()).done).toBe(true);
    expect(response.truncated).toBe(false);
  });

  it("drops the connection when the reader leaves its loop", async () => {
    let closed: () => void = () => undefined;
    const dropped = new Promise<void>((resolve) => (closed = resolve));
    const origin = await serve((_req, res) => {
      res.writeHead(200);
      res.write("one");
      res.on("close", closed);
    });
    const response = await open.open(request(origin));
    for await (const chunk of response.body) {
      expect(text(chunk)).toBe("one");
      break;
    }
    await dropped;
  });

  it("sends the method, the headers and the body, and reads a whole answer", async () => {
    const origin = await serve((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () =>
        res.end(
          `${req.method} ${req.headers["content-type"]} ${req.headers["content-length"]} ${Buffer.concat(chunks).toString()}`,
        ),
      );
    });
    const response = await open.open(request(origin));
    expect(await readAll(response.body)).toBe("POST application/json 2 {}");
    expect(response.truncated).toBe(false);
  });

  it("hands over no more than the limit, and says the body was cut", async () => {
    const origin = await serve((_req, res) => res.end("x".repeat(100)));
    const cut = await open.open(request(origin, { maxResponseBytes: 10 }));
    expect(await readAll(cut.body)).toBe("x".repeat(10));
    expect(cut.truncated).toBe(true);

    const exact = await open.open(request(origin, { maxResponseBytes: 100 }));
    expect((await readAll(exact.body)).length).toBe(100);
    expect(exact.truncated).toBe(false);

    const none = await open.open(request(origin, { maxResponseBytes: 0 }));
    expect(await readAll(none.body)).toBe("");
    expect(none.truncated).toBe(true);
  });

  it("ends with a timeout when the headers do not come in time", async () => {
    const origin = await serve(() => undefined);
    expect(await codeOf(open.open(request(origin, { timeoutMs: 50 })))).toBe(
      "timeout",
    );
  });

  it("ends the body with a timeout: the limit covers the reading", async () => {
    const origin = await serve((_req, res) => {
      res.writeHead(200);
      res.write("begun");
    });
    const response = await open.open(request(origin, { timeoutMs: 80 }));
    // What arrived is handed over first, then the failure.
    expect(await codeOf(readAll(response.body))).toBe("timeout");
  });

  it("is cancelled before it is sent, and while the body is read", async () => {
    let hits = 0;
    const origin = await serve((_req, res) => {
      hits++;
      res.writeHead(200);
      res.write("begun");
    });
    const before = new AbortController();
    before.abort();
    expect(
      await codeOf(open.open(request(origin, { signal: before.signal }))),
    ).toBe("cancelled");
    expect(hits).toBe(0);

    const during = new AbortController();
    const response = await open.open(
      request(origin, { signal: during.signal }),
    );
    const reading = codeOf(readAll(response.body));
    during.abort();
    expect(await reading).toBe("cancelled");
  });

  it("fails the body when the connection closes before the answer ends", async () => {
    const origin = await serve((_req, res) => {
      res.writeHead(200, { "content-length": "100" });
      res.write("part");
      setTimeout(() => res.destroy(), 20);
    });
    const response = await open.open(request(origin));
    expect(await codeOf(readAll(response.body))).toBe("network");
  });

  it("fails when nothing listens", async () => {
    const origin = await serve((_req, res) => res.end());
    const server = servers.pop();
    await new Promise((done) => server?.close(done));
    expect(await codeOf(open.open(request(origin)))).toBe("network");
  });

  it("returns a redirect as it is", async () => {
    let hits = 0;
    const origin = await serve((_req, res) => {
      hits++;
      res.writeHead(307, { location: "/elsewhere" }).end();
    });
    const response = await open.open(request(origin));
    expect(response.status).toBe(307);
    expect(response.headers["location"]).toBe("/elsewhere");
    response.close();
    expect(hits).toBe(1);
  });

  describe("a private address", () => {
    const strict = new NodeHttpClient();

    it("is refused before a connection is made, by literal and by name", async () => {
      let hits = 0;
      const origin = await serve((_req, res) => {
        hits++;
        res.end();
      });
      const port = new URL(origin).port;
      for (const host of [
        "127.0.0.1",
        "[::1]",
        "localhost",
        "169.254.169.254",
      ]) {
        expect(
          await codeOf(strict.open(request(`http://${host}:${port}/`))),
          host,
        ).toBe("blocked-destination");
      }
      expect(hits).toBe(0);
    });

    it("is reached when the operator allows it", async () => {
      const origin = await serve((_req, res) => res.end("ok"));
      const response = await open.open(request(origin));
      expect(await readAll(response.body)).toBe("ok");
    });
  });
});
