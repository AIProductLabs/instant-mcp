// The credential boundary of the executor (specs/134-credential-provider):
// the credential is asked for once per upstream request, for the caller the
// request is made for; its secrets are redacted from that request's log line
// and result; a 401 is retried once, for a read only; and a credential that
// cannot be provided is a fixed tool error.
import { afterEach, describe, expect, it } from "vitest";
import {
  ApiExecutor,
  credentialProviderFor,
  EnvCredentialProvider,
  type ApiExecutorOptions,
  type CredentialContext,
  type CredentialProvider,
  type ExecutionLogEntry,
} from "../../src/executor/index.js";
import {
  httpSettings,
  operation,
  startServer,
  textOf,
  type TestServer,
} from "./helpers.js";

const servers: TestServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

async function server(...args: Parameters<typeof startServer>) {
  const s = await startServer(...args);
  servers.push(s);
  return s;
}

function setup(baseUrl: string, more: Partial<ApiExecutorOptions> = {}) {
  const logs: ExecutionLogEntry[] = [];
  const executor = new ApiExecutor({
    baseUrl,
    http: httpSettings(),
    logger: { log: (entry) => logs.push(entry) },
    ...more,
  });
  return { executor, logs };
}

const read = operation({ operationId: "listItems" });
const write = operation({
  operationId: "createItem",
  method: "POST",
  requestBody: { required: true, contentType: "application/json", schema: {} },
});

const TOKENS: Readonly<Record<string, string>> = {
  alice: "token-of-alice-1111",
  bob: "token-of-bob-2222",
};

/** A different token for each caller, and none for a caller it does not know. */
const perSubject: CredentialProvider = {
  resolve: ({ subject }) => {
    const token = subject === undefined ? undefined : TOKENS[subject];
    return Promise.resolve(
      token === undefined
        ? { unavailable: "not-obtained" }
        : { headers: { authorization: `Bearer ${token}` } },
    );
  },
  secrets: ({ subject }) => {
    const token = subject === undefined ? undefined : TOKENS[subject];
    return token === undefined ? [] : [token];
  },
};

describe("ApiExecutor: a credential per caller", () => {
  it("sends each caller's own credential, and redacts it from that caller's log line and result", async () => {
    // The upstream leaks the token it was sent twice: in the path it
    // redirects to, which is logged, and in the body, which is returned.
    const s = await server((req, res) => {
      const token = (req.headers.authorization ?? "").replace("Bearer ", "");
      if (req.url === "/items") {
        res.writeHead(302, { location: `/items/${token}` });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ token, header: req.headers.authorization }));
    });
    const { executor, logs } = setup(s.origin, {
      credentialProvider: perSubject,
    });

    const results = new Map<string, string>();
    for (const subject of ["alice", "bob"]) {
      const result = await executor.execute(read, {}, { subject });
      expect(result.ok).toBe(true);
      results.set(subject, textOf(result));
    }

    const sent = s.requests
      .filter((r) => r.url === "/items")
      .map((r) => r.headers.authorization);
    expect(sent).toEqual([`Bearer ${TOKENS.alice}`, `Bearer ${TOKENS.bob}`]);

    expect(logs).toHaveLength(2);
    for (const [index, subject] of ["alice", "bob"].entries()) {
      const token = TOKENS[subject] ?? "";
      expect(results.get(subject)).not.toContain(token);
      expect(results.get(subject)).toContain(
        '{"token":"[REDACTED]","header":"[REDACTED]"}',
      );
      expect(JSON.stringify(logs[index])).not.toContain(token);
      expect(logs[index]?.path).toBe("/items/[REDACTED]");
    }
  });

  it("redacts what the provider lists as secret, though it is not a header value", async () => {
    const raw = "client-secret-9999";
    const s = await server((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(`you are ${raw}`);
    });
    const { executor } = setup(s.origin, {
      credentialProvider: {
        resolve: () => Promise.resolve({ headers: { "x-signature": "abc" } }),
        secrets: () => [raw],
      },
    });
    const text = textOf(await executor.execute(read, {}));
    expect(text).toContain("you are [REDACTED]");
    expect(text).not.toContain(raw);
  });

  it("passes no subject when the caller has none, and sends nothing without a credential", async () => {
    const s = await server((_req, res) => res.end());
    const seen: Parameters<CredentialProvider["resolve"]>[0][] = [];
    const { executor } = setup(s.origin, {
      credentialProvider: {
        resolve: (context) => {
          seen.push(context);
          return perSubject.resolve(context);
        },
        secrets: () => [],
      },
    });
    const result = await executor.execute(read, {});
    expect(seen).toHaveLength(1);
    expect(seen[0]).not.toHaveProperty("subject");
    expect(seen[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(textOf(result)).toBe(
      "Error (credential-unavailable): the upstream credential could not be obtained",
    );
    expect(s.requests).toHaveLength(0);
  });

  it("sets a credential header whatever the case of its name, over a header parameter", async () => {
    const s = await server((_req, res) => res.end());
    const { executor } = setup(s.origin, {
      credentialProvider: {
        resolve: () =>
          Promise.resolve({ headers: { "X-Api-Key": "k-123456" } }),
        secrets: () => [],
      },
    });
    await executor.execute(read, {});
    expect(s.requests[0]?.headers["x-api-key"]).toBe("k-123456");
  });

  it("sends no credential without a provider", async () => {
    const s = await server((_req, res) => res.end());
    const { executor } = setup(s.origin);
    await executor.execute(read, {});
    expect(s.requests[0]?.headers.authorization).toBeUndefined();
  });
});

/** A token that is replaced by the next one each time it is invalidated. */
function rotating(renew: boolean | "throw" = true) {
  let generation = 1;
  const invalidated: CredentialContext[] = [];
  const token = () => `rotating-token-${generation}`;
  const provider: CredentialProvider = {
    resolve: () =>
      Promise.resolve({ headers: { authorization: `Bearer ${token()}` } }),
    invalidate: (context) => {
      invalidated.push(context);
      if (renew === "throw") return Promise.reject(new Error(token()));
      if (renew) generation++;
      return Promise.resolve(renew);
    },
    secrets: () => [token()],
  };
  return { provider, invalidated };
}

/** Accepts only `rotating-token-2`, and echoes whatever token it was sent. */
const acceptsSecond: Parameters<typeof startServer>[0] = (req, res) => {
  const ok = req.headers.authorization === "Bearer rotating-token-2";
  res.writeHead(ok ? 200 : 401, { "content-type": "text/plain" });
  res.end(`${ok ? "welcome" : "refused"} ${req.headers.authorization ?? ""}`);
};

describe("ApiExecutor: retry after a 401", () => {
  it("retries a read once with the new credential", async () => {
    const s = await server(acceptsSecond);
    const { provider, invalidated } = rotating();
    const { executor, logs } = setup(s.origin, {
      credentialProvider: provider,
    });
    const result = await executor.execute(read, {}, { subject: "alice" });
    expect(s.requests.map((r) => r.headers.authorization)).toEqual([
      "Bearer rotating-token-1",
      "Bearer rotating-token-2",
    ]);
    // It is told who the request was for and which credential was refused.
    expect(invalidated).toEqual([
      {
        subject: "alice",
        signal: expect.any(AbortSignal) as AbortSignal,
        refused: { headers: { authorization: "Bearer rotating-token-1" } },
      },
    ]);
    expect(result.ok).toBe(true);
    expect(textOf(result)).toContain("welcome [REDACTED]");
    // One call, one log line: the answer the agent was given.
    expect(logs).toEqual([
      expect.objectContaining({ status: 200, outcome: "ok" }),
    ]);
  });

  it("does not retry a write, and still tells the provider", async () => {
    const s = await server(acceptsSecond);
    const { provider, invalidated } = rotating();
    const { executor, logs } = setup(s.origin, {
      credentialProvider: provider,
    });
    const result = await executor.execute(write, { body: { name: "x" } });
    expect(s.requests).toHaveLength(1);
    expect(invalidated).toHaveLength(1);
    expect(result.ok).toBe(false);
    expect(textOf(result)).toContain("HTTP 401");
    expect(textOf(result)).not.toContain("rotating-token-1");
    expect(logs).toEqual([
      expect.objectContaining({ status: 401, outcome: "http-error" }),
    ]);
    // The next call has the new credential.
    await executor.execute(write, { body: { name: "x" } });
    expect(s.requests[1]?.headers.authorization).toBe(
      "Bearer rotating-token-2",
    );
  });

  it("retries once only, and redacts both credentials", async () => {
    const s = await server((req, res) => {
      res.writeHead(401, { "content-type": "text/plain" });
      res.end(`refused ${req.headers.authorization ?? ""}, rotating-token-1`);
    });
    const { provider, invalidated } = rotating();
    const { executor } = setup(s.origin, { credentialProvider: provider });
    const result = await executor.execute(read, {});
    expect(s.requests).toHaveLength(2);
    expect(invalidated).toHaveLength(1);
    expect(result.ok).toBe(false);
    expect(textOf(result)).toContain("refused [REDACTED], [REDACTED]");
  });

  it.each([
    ["says a retry cannot succeed", false],
    ["fails", "throw"],
  ] as const)("does not retry when invalidate %s", async (_name, renew) => {
    const s = await server(acceptsSecond);
    const { provider } = rotating(renew);
    const { executor } = setup(s.origin, { credentialProvider: provider });
    const result = await executor.execute(read, {});
    expect(s.requests).toHaveLength(1);
    expect(textOf(result)).toContain("HTTP 401");
  });

  it("does not retry a credential that cannot be invalidated, nor another status", async () => {
    const refused = await server((_req, res) => {
      res.writeHead(401);
      res.end();
    });
    await setup(refused.origin, {
      credentialProvider: new EnvCredentialProvider(
        { type: "bearer", env: "TOKEN" },
        { TOKEN: "fixed-token-value" },
      ),
    }).executor.execute(read, {});
    expect(refused.requests).toHaveLength(1);

    const forbidden = await server((_req, res) => {
      res.writeHead(403);
      res.end();
    });
    const { provider, invalidated } = rotating();
    await setup(forbidden.origin, {
      credentialProvider: provider,
    }).executor.execute(read, {});
    expect(forbidden.requests).toHaveLength(1);
    expect(invalidated).toHaveLength(0);
  });

  it("reports the credential as unavailable when it is gone for the retry", async () => {
    const s = await server(acceptsSecond);
    let calls = 0;
    const { executor } = setup(s.origin, {
      credentialProvider: {
        resolve: () =>
          Promise.resolve(
            calls++ === 0
              ? { headers: { authorization: "Bearer rotating-token-1" } }
              : { unavailable: "not-obtained" },
          ),
        invalidate: () => Promise.resolve(true),
        secrets: () => [],
      },
    });
    const result = await executor.execute(read, {});
    expect(s.requests).toHaveLength(1);
    expect(textOf(result)).toContain("credential-unavailable");
  });
});

// specs/181-refused-credential. The issuer here ends a token when it issues
// the next, as GitHub does for a person's token: a refresh too many ends
// the token other calls were just given.
describe("ApiExecutor: the provider is told which credential was refused", () => {
  /** Refreshes when the refused token is the one it holds, and counts. */
  function refreshing() {
    let generation = 1;
    let refreshes = 0;
    const applied = () => ({
      headers: { authorization: `Bearer issued-token-${generation}` },
    });
    const refused: unknown[] = [];
    const provider: CredentialProvider = {
      resolve: () => Promise.resolve(applied()),
      invalidate: (context) => {
        refused.push(context.refused);
        if (
          context.refused?.headers["authorization"] ===
          applied().headers.authorization
        ) {
          generation++;
          refreshes++;
        }
        return Promise.resolve(true);
      },
      secrets: () => [],
    };
    return {
      provider,
      refused,
      current: () => applied().headers.authorization,
      refreshes: () => refreshes,
    };
  }

  it("refreshes once for three calls that met the same expired token", async () => {
    const issued = refreshing();
    const held: (() => void)[] = [];
    const s = await server((req, res) => {
      const answer = () => {
        // The token is checked when the answer is sent: only the newest is good.
        const ok = req.headers.authorization === issued.current();
        res.writeHead(ok ? 200 : 401, { "content-type": "text/plain" });
        res.end(ok ? "welcome" : "refused");
      };
      // The first three requests are answered one after the other, each
      // after the call before it has finished.
      if (held.length < 3) held.push(answer);
      else answer();
    });
    // The token every call starts with is no longer good upstream.
    const stale = "Bearer issued-token-1";
    const accepts = issued.current;
    issued.current = () =>
      accepts() === stale ? "Bearer nothing-is-good-yet" : accepts();
    const { executor } = setup(s.origin, {
      credentialProvider: issued.provider,
    });

    const calls = [1, 2, 3].map(() => executor.execute(read, {}));
    await until(() => held.length === 3);
    for (const [index, call] of calls.entries()) {
      held[index]?.();
      expect((await call).ok).toBe(true);
    }
    expect(issued.refreshes()).toBe(1);
    expect(issued.refused).toEqual([
      { headers: { authorization: stale } },
      { headers: { authorization: stale } },
      { headers: { authorization: stale } },
    ]);
    expect(s.requests.map((r) => r.headers.authorization)).toEqual([
      stale,
      stale,
      stale,
      "Bearer issued-token-2",
      "Bearer issued-token-2",
      "Bearer issued-token-2",
    ]);
  });

  it("names the refused credential for a write too, which is not sent again", async () => {
    const issued = refreshing();
    const s = await server((_req, res) => {
      res.writeHead(401);
      res.end();
    });
    const { executor } = setup(s.origin, {
      credentialProvider: issued.provider,
    });
    await executor.execute(write, { body: { name: "x" } });
    expect(s.requests).toHaveLength(1);
    expect(issued.refused).toEqual([
      { headers: { authorization: "Bearer issued-token-1" } },
    ]);
  });
});

/** Waits until `done` holds. */
async function until(done: () => boolean): Promise<void> {
  while (!done()) await new Promise((resolve) => setTimeout(resolve, 5));
}

describe("ApiExecutor: a credential that cannot be provided", () => {
  const SECRET = "leaked-by-the-provider-7777";

  it("never shows what a provider throws", async () => {
    const s = await server((_req, res) => res.end());
    const { executor, logs } = setup(s.origin, {
      credentialProvider: {
        resolve: () => Promise.reject(new Error(`token endpoint: ${SECRET}`)),
        secrets: () => [],
      },
    });
    const result = await executor.execute(read, {});
    expect(result.ok).toBe(false);
    expect(textOf(result)).toBe(
      "Error (credential-unavailable): the upstream credential could not be obtained",
    );
    expect(JSON.stringify(logs)).not.toContain(SECRET);
    expect(logs).toEqual([
      expect.objectContaining({
        outcome: "failed",
        errorCode: "credential-unavailable",
      }),
    ]);
    expect(s.requests).toHaveLength(0);
  });

  it("names the variable of an environment credential, as before", async () => {
    const { executor } = setup("http://127.0.0.1:9", {
      credentialProvider: credentialProviderFor(
        { type: "header", env: "API_KEY", header: "X-Api-Key" },
        {},
      ),
    });
    expect(textOf(await executor.execute(read, {}))).toBe(
      "Error (credential-unavailable): the upstream credential is not available (environment variable API_KEY is unset or empty)",
    );
  });

  it("stops waiting for the credential when the call is cancelled", async () => {
    const s = await server((_req, res) => res.end());
    const controller = new AbortController();
    const { executor } = setup(s.origin, {
      credentialProvider: {
        resolve: ({ signal }) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(new Error("abort")));
            controller.abort();
          }),
        secrets: () => [],
      },
    });
    const result = await executor.execute(
      read,
      {},
      { signal: controller.signal },
    );
    expect(textOf(result)).toBe("Error (cancelled): the request was cancelled");
    expect(s.requests).toHaveLength(0);
  });

  it("counts the wait for the credential in the time budget", async () => {
    const s = await server((_req, res) => res.end());
    const { executor } = setup(s.origin, {
      http: httpSettings({ timeoutMs: 50 }),
      credentialProvider: {
        resolve: ({ signal }) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(new Error("late")));
          }),
        secrets: () => [],
      },
    });
    const result = await executor.execute(read, {});
    expect(textOf(result)).toBe(
      "Error (timeout): no complete response within 50 ms",
    );
    expect(s.requests).toHaveLength(0);
  });
});

// A provider is given a signal, and may ignore it. The call ends on time
// either way: no wait for a provider is longer than the call may last.
describe("ApiExecutor: a provider that does not answer", () => {
  const never = () => new Promise<never>(() => undefined);
  const refuses: Parameters<typeof startServer>[0] = (_req, res) => {
    res.writeHead(401, { "content-type": "text/plain" });
    res.end("refused");
  };
  const stalledInvalidate: CredentialProvider = {
    resolve: () =>
      Promise.resolve({ headers: { authorization: "Bearer stalled-token-1" } }),
    invalidate: never,
    secrets: () => [],
  };

  it.each([
    ["a read", read, {}],
    ["a write", write, { body: { name: "x" } }],
  ] as const)(
    "gives %s its 401 when invalidate outlasts the time budget",
    async (_name, op, args) => {
      const s = await server(refuses);
      const { executor, logs } = setup(s.origin, {
        http: httpSettings({ timeoutMs: 300 }),
        credentialProvider: stalledInvalidate,
      });
      const started = Date.now();
      const result = await executor.execute(op, args);
      expect(Date.now() - started).toBeLessThan(1_500);
      expect(result.ok).toBe(false);
      expect(textOf(result)).toContain("HTTP 401");
      expect(s.requests).toHaveLength(1);
      expect(logs).toEqual([
        expect.objectContaining({ status: 401, outcome: "http-error" }),
      ]);
    },
  );

  it.each([
    ["a read", read, {}],
    ["a write", write, { body: { name: "x" } }],
  ] as const)(
    "ends %s when it is cancelled while invalidate is pending",
    async (_name, op, args) => {
      const s = await server(refuses);
      const controller = new AbortController();
      const { executor } = setup(s.origin, {
        http: httpSettings({ timeoutMs: 60_000 }),
        credentialProvider: {
          ...stalledInvalidate,
          invalidate: () => {
            setTimeout(() => controller.abort(), 10);
            return never();
          },
        },
      });
      const result = await executor.execute(op, args, {
        signal: controller.signal,
      });
      expect(textOf(result)).toContain("HTTP 401");
      expect(s.requests).toHaveLength(1);
    },
  );

  it("does not retry once the time budget is spent, though invalidate then answers", async () => {
    const s = await server(refuses);
    const { executor } = setup(s.origin, {
      http: httpSettings({ timeoutMs: 300 }),
      credentialProvider: {
        ...stalledInvalidate,
        invalidate: ({ signal }) =>
          new Promise((done) => {
            signal.addEventListener("abort", () => done(true));
          }),
      },
    });
    const result = await executor.execute(read, {});
    expect(textOf(result)).toContain("HTTP 401");
    expect(s.requests).toHaveLength(1);
  });

  it("times out when resolve ignores its signal", async () => {
    const s = await server((_req, res) => res.end());
    const { executor, logs } = setup(s.origin, {
      http: httpSettings({ timeoutMs: 50 }),
      credentialProvider: { resolve: never, secrets: () => [] },
    });
    const result = await executor.execute(read, {});
    expect(textOf(result)).toBe(
      "Error (timeout): no complete response within 50 ms",
    );
    expect(logs).toEqual([
      expect.objectContaining({ outcome: "failed", errorCode: "timeout" }),
    ]);
    expect(s.requests).toHaveLength(0);
  });

  it("ends when it is cancelled while resolve ignores its signal", async () => {
    const s = await server((_req, res) => res.end());
    const controller = new AbortController();
    const { executor } = setup(s.origin, {
      http: httpSettings({ timeoutMs: 60_000 }),
      credentialProvider: {
        resolve: () => {
          setTimeout(() => controller.abort(), 10);
          return never();
        },
        secrets: () => [],
      },
    });
    const result = await executor.execute(
      read,
      {},
      { signal: controller.signal },
    );
    expect(textOf(result)).toBe("Error (cancelled): the request was cancelled");
    expect(s.requests).toHaveLength(0);
  });

  it("asks for no credential when the call is already cancelled", async () => {
    const s = await server((_req, res) => res.end());
    let asked = 0;
    const { executor } = setup(s.origin, {
      credentialProvider: {
        resolve: () => {
          asked++;
          return Promise.resolve({ headers: {} });
        },
        secrets: () => [],
      },
    });
    const result = await executor.execute(
      read,
      {},
      { signal: AbortSignal.abort() },
    );
    expect(textOf(result)).toBe("Error (cancelled): the request was cancelled");
    expect(asked).toBe(0);
    expect(s.requests).toHaveLength(0);
  });

  it("treats a provider that throws instead of rejecting as one that failed", async () => {
    const s = await server((_req, res) => res.end());
    const { executor } = setup(s.origin, {
      credentialProvider: {
        resolve: () => {
          throw new Error("secret-in-a-throw");
        },
        secrets: () => [],
      },
    });
    expect(textOf(await executor.execute(read, {}))).toBe(
      "Error (credential-unavailable): the upstream credential could not be obtained",
    );
  });
});

describe("EnvCredentialProvider", () => {
  it("lists the value as secret while it is set, for either type", () => {
    const env: Record<string, string | undefined> = { TOKEN: "abc-123456" };
    for (const ref of [
      { type: "bearer", env: "TOKEN" },
      { type: "header", env: "TOKEN", header: "X-Api-Key" },
    ] as const) {
      expect(new EnvCredentialProvider(ref, env).secrets()).toEqual([
        "abc-123456",
      ]);
      expect(new EnvCredentialProvider(ref, {}).secrets()).toEqual([]);
    }
  });

  it("offers no invalidate: a refused value stays refused", () => {
    const provider: CredentialProvider = new EnvCredentialProvider(
      { type: "bearer", env: "TOKEN" },
      {},
    );
    expect(provider.invalidate).toBeUndefined();
  });
});
