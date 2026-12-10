// No credential, session id or client token in a result, an error or a log
// line (specs/137-mcp-upstream, FR-010; constitution III and VI), also when
// the upstream says them back.
import { McpError } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CredentialProvider } from "../../src/executor/index.js";
import { noteStoreRead } from "../../src/store/reads.js";
import type { McpUpstreamClient } from "../../src/transport/upstream/index.js";
import {
  setRequestCaller,
  withRequestId,
} from "../../src/transport/request-context.js";
import { startUpstream, type TestUpstream } from "../helpers/mcp-upstream.js";
import { bearer, clientFor, failure, read, textOf, write } from "./helpers.js";

const TOKEN = "upstream-Tok3n+with/odd=chars";
const INBOUND = "inbound-client-token-9f8e7d";

const upstreams: TestUpstream[] = [];
const clients: McpUpstreamClient[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const client of clients.splice(0)) await client.close();
  for (const upstream of upstreams.splice(0)) await upstream.close();
});

async function start(
  provider: CredentialProvider = bearer(TOKEN),
  options: Parameters<typeof startUpstream>[0] = { token: TOKEN },
) {
  const upstream = await startUpstream(options);
  upstreams.push(upstream);
  const client = clientFor(upstream, { credentialProvider: provider });
  clients.push(client);
  return { upstream, client };
}

/** Everything of an error that could be printed. */
const printed = (error: Error) =>
  [
    error.message,
    error.stack,
    String(error),
    JSON.stringify(error),
    JSON.stringify(
      Object.getOwnPropertyNames(error).map((key) => (error as never)[key]),
    ),
    String((error as { cause?: unknown }).cause),
  ].join("\n");

/** Fails if anything is written to the console or the standard streams. */
function watchOutput(): () => string {
  const written: string[] = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const)
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      written.push(args.map(String).join(" "));
    });
  for (const stream of [process.stdout, process.stderr])
    vi.spyOn(stream, "write").mockImplementation((chunk: unknown) => {
      written.push(String(chunk));
      return true;
    });
  return () => written.join("\n");
}

describe("an upstream that says the secrets back", () => {
  it("is given the credential and the session id, so the test means something", async () => {
    const { upstream, client } = await start();
    await client.callTool(read("whoami"));
    const call = upstream.rpc("tools/call")[0];
    expect(call?.headers["authorization"]).toBe(`Bearer ${TOKEN}`);
    expect(call?.headers["mcp-session-id"]).toBe(upstream.sessions[0]);
  });

  it("has them redacted from a result", async () => {
    const { upstream, client } = await start();
    const result = await client.callTool(read("whoami", { note: "kept" }));
    const all = JSON.stringify(result);
    const session = upstream.sessions[0] ?? "no session";
    expect(all).not.toContain(TOKEN);
    expect(all).not.toContain(session);
    expect(JSON.parse(textOf(result))).toEqual({
      // The header's whole value is one secret, the token alone another.
      authorization: "[REDACTED]",
      sessionId: "[REDACTED]",
      arguments: { note: "kept" },
    });
  });

  it("has them redacted from structured content, member names included, and from every block", async () => {
    const { upstream, client } = await start();
    upstream.handlers.set("media", (_args, context) => ({
      content: [
        { type: "text", text: `bare token: ${TOKEN}` },
        { type: "text", text: `in a URL: ?t=${encodeURIComponent(TOKEN)}` },
        {
          type: "resource_link",
          uri: `https://x.example/${context.sessionId}`,
          name: String(context.sessionId),
        },
      ],
      structuredContent: {
        [String(context.sessionId)]: context.authorization,
        nested: [{ token: TOKEN }],
      },
    }));
    const all = JSON.stringify(await client.callTool(read("media")));
    expect(all).not.toContain(TOKEN);
    expect(all).not.toContain(encodeURIComponent(TOKEN));
    expect(all).not.toContain(upstream.sessions[0]);
    expect(all).toContain("[REDACTED]");
  });

  it("has them redacted from a tool's failure and from a JSON-RPC error", async () => {
    const { upstream, client } = await start();
    upstream.handlers.set("fail", (_args, context) => ({
      content: [
        {
          type: "text",
          text: `denied for ${context.authorization} in ${context.sessionId}`,
        },
      ],
      isError: true,
    }));
    upstream.handlers.set("rpc_error", (_args, context) => {
      throw new McpError(
        -32001,
        `token ${TOKEN} session ${context.sessionId} header ${context.authorization}`,
      );
    });
    const session = upstream.sessions;
    const failed = await client.callTool(read("fail"));
    expect(failed.isError).toBe(true);
    expect(JSON.stringify(failed)).not.toContain(TOKEN);
    expect(JSON.stringify(failed)).not.toContain(session[0]);

    const error = await failure(client.callTool(read("rpc_error")));
    expect(error.code).toBe("upstream-error");
    expect(error.message).toContain("[REDACTED]");
    expect(printed(error)).not.toContain(TOKEN);
    expect(printed(error)).not.toContain(session[0]);
  });

  it("has them redacted from the tool list and from what it calls itself", async () => {
    const { upstream, client } = await start();
    upstream.changeTool("get_item", {
      description: `Call with Authorization: Bearer ${TOKEN}`,
      annotations: { title: TOKEN },
      inputSchema: {
        type: "object",
        properties: { [TOKEN]: { type: "string" } },
      },
    });
    const all = JSON.stringify(await client.listTools());
    expect(all).not.toContain(TOKEN);
    expect(all).toContain("Call with Authorization: [REDACTED]");
  });

  it("has the session id redacted from the answer that assigns it", async () => {
    const { upstream, client } = await start();
    const assigned = "session-0f1e2d3c4b5a";
    upstream.switches.intercept = (request, res) => {
      const id = (JSON.parse(request.body) as { id?: number }).id;
      const answer = (result: unknown) =>
        res
          .writeHead(200, {
            "content-type": "application/json",
            "mcp-session-id": assigned,
          })
          .end(JSON.stringify({ jsonrpc: "2.0", id, result }));
      if (request.rpcMethod === "initialize")
        answer({
          protocolVersion: "2025-11-25",
          capabilities: { tools: {} },
          serverInfo: { name: `server of ${assigned}`, version: TOKEN },
        });
      else if (request.rpcMethod === "tools/list") answer({ tools: [] });
      else res.writeHead(202).end();
      return true;
    };
    const list = await client.listTools();
    expect(upstream.rpc("tools/list")[0]?.headers["mcp-session-id"]).toBe(
      assigned,
    );
    expect(list.server).toEqual({
      name: "server of [REDACTED]",
      version: "[REDACTED]",
    });
  });

  it("has the session id redacted from a handshake that assigns it and then fails", async () => {
    const { upstream, client } = await start();
    const assigned = "session-9a8b7c6d5e4f";
    upstream.switches.intercept = (request, res) => {
      res
        .writeHead(200, {
          "content-type": "application/json",
          "mcp-session-id": assigned,
        })
        .end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: (JSON.parse(request.body) as { id: number }).id,
            error: {
              code: -32002,
              message: `session ${assigned} is over quota`,
            },
          }),
        );
      return true;
    };
    const error = await failure(client.listTools());
    expect(error.code).toBe("upstream-error");
    expect(error.message).toContain("session [REDACTED] is over quota");
    expect(printed(error)).not.toContain(assigned);
  });

  it.each([
    ["the session id it assigned", (assigned: string) => assigned],
    ["the credential", () => "upstream-Tok3n-plain.123"],
  ])(
    "has %s redacted from the revision it claims to speak",
    async (_name, claim) => {
      // A value that looks like a revision: letters, digits, dots and dashes.
      const assigned = "session-1a2b3c4d.5e6f";
      const token = "upstream-Tok3n-plain.123";
      const { upstream, client } = await start(bearer(token), { token });
      upstream.switches.intercept = (request, res) => {
        res
          .writeHead(200, {
            "content-type": "application/json",
            "mcp-session-id": assigned,
          })
          .end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: (JSON.parse(request.body) as { id: number }).id,
              result: {
                protocolVersion: claim(assigned),
                capabilities: {},
                serverInfo: { name: "x", version: "1" },
              },
            }),
          );
        return true;
      };
      const error = await failure(client.listTools());
      expect(error.code).toBe("upstream-protocol");
      expect(printed(error)).not.toContain(assigned);
      expect(printed(error)).not.toContain(token);
      expect(error.message).toContain("that is not known");
    },
  );

  it("has a credential in another header redacted too, and what the provider lists", async () => {
    const key = "key-5up3r-53cr3t";
    const derived = "derived-signing-material";
    const { upstream, client } = await start(
      {
        resolve: () => Promise.resolve({ headers: { "X-Api-Key": key } }),
        secrets: () => [derived],
      },
      {},
    );
    upstream.handlers.set("whoami", () => ({
      content: [{ type: "text", text: `${key} ${derived}` }],
    }));
    const result = await client.callTool(read("whoami"));
    expect(upstream.rpc("tools/call")[0]?.headers["x-api-key"]).toBe(key);
    expect(textOf(result)).toBe("[REDACTED] [REDACTED]");
  });

  it("has a value the provider read from the store redacted, listed or not", async () => {
    const stored = "refresh-token-from-the-store";
    const { upstream, client } = await start(
      {
        resolve: () => {
          noteStoreRead(stored);
          return Promise.resolve({
            headers: { authorization: `Bearer ${TOKEN}` },
          });
        },
        secrets: () => [],
      },
      {},
    );
    upstream.handlers.set("whoami", () => ({
      content: [{ type: "text", text: `leaked ${stored}` }],
    }));
    expect(textOf(await client.callTool(read("whoami")))).toBe(
      "leaked [REDACTED]",
    );
  });

  it("has the values a caller names redacted", async () => {
    const { client } = await start();
    const result = await client.callTool(read("whoami", { echo: INBOUND }), {
      secrets: [INBOUND],
    });
    expect(JSON.stringify(result)).not.toContain(INBOUND);
  });
});

describe("a value a caller names", () => {
  /** An upstream that answers `initialize` with `answer`: an error or a result. */
  async function failingHandshake(answer: () => object) {
    const started = await start();
    started.upstream.switches.intercept = (request, res) => {
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: (JSON.parse(request.body) as { id: number }).id,
          ...answer(),
        }),
      );
      return true;
    };
    return started;
  }

  it("is redacted from the error of the handshake the call waited for, for each caller its own", async () => {
    const other = "another-callers-token-4c5d6e";
    const { upstream, client } = await failingHandshake(() => ({
      error: { code: -32003, message: `denied: ${INBOUND} and ${other}` },
    }));
    // Two calls share one handshake, and name different values.
    const [first, second, third] = await Promise.all([
      failure(client.listTools({ secrets: [INBOUND] })),
      failure(client.callTool(read("get_item"), { secrets: [other] })),
      failure(client.listTools()),
    ]);
    expect(upstream.rpc("initialize")).toHaveLength(1);
    for (const error of [first, second, third]) {
      expect(error.code).toBe("upstream-error");
      expect(error.rpcCode).toBe(-32003);
    }
    expect(first.message).toContain(`denied: [REDACTED] and ${other}`);
    expect(printed(first)).not.toContain(INBOUND);
    expect(second.message).toContain(`denied: ${INBOUND} and [REDACTED]`);
    expect(printed(second)).not.toContain(other);
    // A caller that named nothing is given the error as it was made.
    expect(third.message).toContain(`denied: ${INBOUND} and ${other}`);
  });

  it("is redacted from the revision a failed handshake names", async () => {
    // A value that could pass for a revision.
    const named = "caller-token-2026.07";
    const { client } = await failingHandshake(() => ({
      result: {
        protocolVersion: named,
        capabilities: {},
        serverInfo: { name: "x", version: "1" },
      },
    }));
    const error = await failure(client.listTools({ secrets: [named] }));
    expect(error.code).toBe("upstream-protocol");
    expect(printed(error)).not.toContain(named);
    expect(error.message).toContain("[REDACTED]");
  });

  it("is redacted from the error of the call itself, with its status and code kept", async () => {
    const { upstream, client } = await start();
    upstream.handlers.set("rpc_error", () => {
      throw new McpError(-32004, `no access for ${INBOUND}`);
    });
    const error = await failure(
      client.callTool(read("rpc_error"), { secrets: [INBOUND] }),
    );
    expect(error.code).toBe("upstream-error");
    expect(error.rpcCode).toBe(-32004);
    expect(printed(error)).not.toContain(INBOUND);
  });
});

describe("the token a client presented", () => {
  it("is in no request to the upstream", async () => {
    const { upstream, client } = await start();
    // As the HTTP transport runs a tool call: inside the request's context,
    // with the caller's token recorded for redaction.
    await withRequestId("req-1", async () => {
      setRequestCaller({ subject: "user-1", token: INBOUND });
      await client.listTools();
      await client.callTool(read("whoami", { id: "1" }));
      await client.callTool(write("delete_item", { id: "1" }));
    });
    await client.close();
    expect(upstream.requests.length).toBeGreaterThanOrEqual(6);
    for (const request of upstream.requests) {
      expect(JSON.stringify(request.headers)).not.toContain(INBOUND);
      expect(request.body).not.toContain(INBOUND);
      expect(request.url).not.toContain(INBOUND);
      expect(request.body).not.toContain("user-1");
      // The upstream credential is the configured one, for every caller.
      expect(request.headers["authorization"]).toBe(`Bearer ${TOKEN}`);
    }
  });
});

describe("every failure", () => {
  it("has an error without the credential and the session id, and writes no log line", async () => {
    const output = watchOutput();
    const { upstream, client } = await start(
      bearer(TOKEN, { renewTo: "renewed-Tok3n-000111" }),
    );
    await client.listTools();
    const session = upstream.sessions[0] ?? "no session";
    const errors: Error[] = [];
    const attempt = async (promise: Promise<unknown>) =>
      errors.push(await failure(promise));
    const echo = (status: number, type = "text/plain") => {
      upstream.switches.intercept = (request, res) => {
        if (request.rpcMethod !== "tools/call") return false;
        res
          .writeHead(status, {
            "content-type": type,
            "x-echo": String(request.headers["authorization"]),
          })
          .end(
            `${String(request.headers["authorization"])} ${String(request.headers["mcp-session-id"])}`,
          );
        return true;
      };
    };

    for (const status of [401, 403, 404, 400, 500, 302]) {
      echo(status);
      await attempt(client.callTool(write("delete_item", { id: "1" })));
      await attempt(client.callTool(read("get_item", { id: "1" })));
      // The 401 made the provider renew; the upstream now expects the new one.
      upstream.switches.token = "renewed-Tok3n-000111";
    }
    // A success whose body is the secrets and not JSON-RPC.
    echo(200, "application/json");
    await attempt(client.callTool(read("get_item", { id: "1" })));
    echo(200, "text/event-stream");
    await attempt(client.callTool(read("get_item", { id: "1" })));
    echo(200, "text/html");
    await attempt(client.callTool(read("get_item", { id: "1" })));
    // A redirect that carries them in its Location.
    upstream.switches.intercept = (request, res) => {
      if (request.rpcMethod !== "tools/call") return false;
      res
        .writeHead(307, {
          location: `https://evil.example/${encodeURIComponent(String(request.headers["authorization"]))}/${String(request.headers["mcp-session-id"])}`,
        })
        .end();
      return true;
    };
    await attempt(client.callTool(read("get_item", { id: "1" })));
    delete upstream.switches.intercept;
    // A cancelled call and a late one.
    const controller = new AbortController();
    const cancelled = attempt(
      client.callTool(read("slow", { ms: 5000 }), {
        signal: controller.signal,
      }),
    );
    await expect
      .poll(() => upstream.calls.some((c) => c.name === "slow"))
      .toBe(true);
    controller.abort(new Error(`reason with ${TOKEN}`));
    await cancelled;
    // Before closing: closing drops whatever is still on its way.
    await expect
      .poll(() => upstream.rpc("notifications/cancelled").length)
      .toBe(1);
    await client.close();
    await attempt(client.callTool(read("get_item", { id: "1" })));

    expect(
      new Set(errors.map((error) => (error as { code?: string }).code)),
    ).toEqual(
      new Set([
        "upstream-refused",
        "upstream-session-ended",
        "upstream-http",
        "redirect-refused",
        "invalid-response",
        "cancelled",
      ]),
    );
    const everything = errors.map(printed).join("\n");
    for (const secret of [
      TOKEN,
      "renewed-Tok3n-000111",
      session,
      ...upstream.sessions,
    ]) {
      expect(everything).not.toContain(secret);
      expect(everything).not.toContain(encodeURIComponent(secret));
    }
    expect(everything).not.toContain("evil.example");
    // The upstream was told of the cancelling without the caller's reason.
    await expect
      .poll(() => upstream.rpc("notifications/cancelled").length)
      .toBe(1);
    expect(upstream.rpc("notifications/cancelled")[0]?.body).not.toContain(
      TOKEN,
    );
    expect(output()).toBe("");
  });

  it("of the handshake is as silent", async () => {
    const output = watchOutput();
    const { upstream, client } = await start(bearer("wrong-token-000111"));
    const refused = await failure(client.listTools());
    expect(refused.code).toBe("upstream-refused");
    // The 401's body names the token the upstream expects.
    expect(printed(refused)).not.toContain(TOKEN);
    expect(printed(refused)).not.toContain("wrong-token-000111");

    upstream.switches.intercept = (request, res) => {
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: (JSON.parse(request.body) as { id: number }).id,
          error: {
            code: -32000,
            message: `no: ${String(request.headers["authorization"])}`,
          },
        }),
      );
      return true;
    };
    const error = await failure(client.listTools());
    expect(error.code).toBe("upstream-error");
    expect(printed(error)).not.toContain("wrong-token-000111");
    expect(error.message).toContain("[REDACTED]");
    expect(output()).toBe("");
  });
});
