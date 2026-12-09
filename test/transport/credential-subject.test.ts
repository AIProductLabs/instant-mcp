// The caller's subject, from inbound authentication to the upstream
// credential provider (specs/134-credential-provider): two callers of one
// HTTP server reach the upstream API with different credentials, and over a
// connection that identifies nobody the provider is given no subject.
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it } from "vitest";
import type { RuntimeConfig } from "../../src/config/index.js";
import type {
  CredentialContext,
  CredentialProvider,
} from "../../src/executor/index.js";
import { createRuntime } from "../../src/runtime/index.js";
import { bearerToken } from "../../src/transport/auth.js";
import {
  createMcpServer,
  HttpTransportAdapter,
  OAuthTokenAuth,
  type InboundAuthenticator,
} from "../../src/transport/index.js";
import { startAuthServer, TEST_AUDIENCE } from "../helpers/auth-server.js";
import {
  httpSettings,
  startServer,
  textOf,
  type TestServer,
} from "../executor/helpers.js";

const PETSTORE = resolve(__dirname, "../openapi/fixtures/petstore.yaml");
const VERSION = "9.9.9-test";

/** Inbound tokens, and who each one identifies. */
const CALLERS: Readonly<Record<string, string>> = {
  "inbound-alice": "alice",
  "inbound-bob": "bob",
};

const auth: InboundAuthenticator = {
  authenticate(header) {
    const token = bearerToken(header);
    const subject = token === undefined ? undefined : CALLERS[token];
    return subject === undefined || token === undefined
      ? { ok: false, status: 401, challenge: "Bearer" }
      : { ok: true, subject, token };
  },
};

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

async function setup() {
  const upstream: TestServer = await startServer((req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(`sent ${req.headers.authorization ?? "nothing"}`);
  });
  closers.push(() => upstream.close());
  const contexts: CredentialContext[] = [];
  const credentialProvider: CredentialProvider = {
    resolve: ({ subject }) => {
      contexts.push(subject === undefined ? {} : { subject });
      return Promise.resolve({
        headers: { authorization: `Bearer upstream-${subject ?? "shared"}` },
      });
    },
    secrets: ({ subject }) => [`upstream-${subject ?? "shared"}`],
  };
  const config: RuntimeConfig = {
    version: 1,
    source: "/test/config.yaml",
    api: { openapi: PETSTORE, baseUrl: upstream.origin },
    operations: new Map([["listPets", { allowWrite: false }]]),
    http: httpSettings(),
    server: { transport: "http", host: "127.0.0.1", port: 0 },
  };
  const runtime = await createRuntime({ config, credentialProvider });
  return { upstream, contexts, runtime };
}

describe("the caller's subject reaches the credential provider", () => {
  it("gives two callers of one HTTP server different upstream credentials", async () => {
    const { upstream, contexts, runtime } = await setup();
    const adapter = new HttpTransportAdapter({
      createServer: () => createMcpServer(runtime, { version: VERSION }),
      info: { version: VERSION, toolCount: runtime.tools.length },
      port: 0,
      shutdownGraceMs: 200,
      auth,
    });
    closers.push(async () => {
      await adapter.close();
    });
    const url = new URL(await adapter.listen());

    for (const [token, subject] of Object.entries(CALLERS)) {
      const client = new Client({ name: "test", version: "0" });
      await client.connect(
        new StreamableHTTPClientTransport(url, {
          requestInit: { headers: { authorization: `Bearer ${token}` } },
        }),
      );
      try {
        const result = await client.callTool({ name: "listPets" });
        const text = textOf(result as { content: unknown[] });
        expect(text).toContain("sent [REDACTED]");
        expect(text).not.toContain(`upstream-${subject}`);
      } finally {
        await client.close();
      }
    }

    expect(contexts).toEqual([{ subject: "alice" }, { subject: "bob" }]);
    // The upstream credential, never the token the caller presented.
    expect(upstream.requests.map((r) => r.headers.authorization)).toEqual([
      "Bearer upstream-alice",
      "Bearer upstream-bob",
    ]);
  });

  // With the built-in OAuth check, end to end: subjects that a log line
  // would show the same way are still different callers.
  it("keeps look-alike OAuth subjects apart", async () => {
    const { contexts, runtime } = await setup();
    const issuer = await startAuthServer();
    closers.push(() => issuer.close());
    const oauth = new OAuthTokenAuth({
      issuer: issuer.issuer,
      audience: TEST_AUDIENCE,
      allowPrivateNetwork: true,
    });
    await oauth.start();
    const adapter = new HttpTransportAdapter({
      createServer: () => createMcpServer(runtime, { version: VERSION }),
      info: { version: VERSION, toolCount: runtime.tools.length },
      port: 0,
      shutdownGraceMs: 200,
      auth: oauth,
    });
    closers.push(async () => {
      await adapter.close();
    });
    const url = new URL(await adapter.listen());

    const long = "u".repeat(300);
    const subjects = ["alice", "alice ", `${long}1`, `${long}2`];
    for (const sub of subjects) {
      const client = new Client({ name: "test", version: "0" });
      await client.connect(
        new StreamableHTTPClientTransport(url, {
          requestInit: {
            headers: { authorization: `Bearer ${await issuer.sign({ sub })}` },
          },
        }),
      );
      try {
        await client.callTool({ name: "listPets" });
      } finally {
        await client.close();
      }
    }
    expect(contexts.map((c) => c.subject)).toEqual(subjects);
  });

  it("gives no subject outside an authenticated HTTP request", async () => {
    const { upstream, contexts, runtime } = await setup();
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const server = createMcpServer(runtime, { version: VERSION });
    await server.connect(serverSide);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(clientSide);
    closers.push(() => client.close());

    await client.callTool({ name: "listPets" });
    expect(contexts).toEqual([{}]);
    expect(upstream.requests[0]?.headers.authorization).toBe(
      "Bearer upstream-shared",
    );
  });
});
