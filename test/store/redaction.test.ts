// A value read from the store while a tool call runs is redacted from that
// call's result and log line (specs/135-encrypted-store, FR-012), whether or
// not the credential provider that read it lists it as a secret.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ApiExecutor,
  type CredentialProvider,
  type ExecutionLogEntry,
} from "../../src/executor/index.js";
import {
  FileSecretStore,
  generateStoreKey,
  readStoreKeys,
} from "../../src/store/index.js";
import {
  httpSettings,
  operation,
  param,
  startServer,
  textOf,
  type TestServer,
} from "../executor/helpers.js";

const dirs: string[] = [];
const servers: TestServer[] = [];
const stores: FileSecretStore[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
  await Promise.all(stores.splice(0).map((s) => s.close()));
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

describe("a value read from the store for a request", () => {
  it("is redacted from that caller's result and log line, and not from another's", async () => {
    const dir = mkdtempSync(join(tmpdir(), "instant-mcp-store-"));
    dirs.push(dir);
    const store = await FileSecretStore.open({
      path: join(dir, "store.db"),
      keys: readStoreKeys(["K"], { K: generateStoreKey() }),
    });
    stores.push(store);
    const refresh: Record<string, string> = {
      alice: "refresh+token=of-alice",
      bob: "refresh+token=of-bob",
    };
    for (const [owner, value] of Object.entries(refresh))
      await store.put(
        { kind: "oauth-refresh-token", owner, name: "api" },
        value,
      );

    // The upstream answers with whatever it was asked for, and redirects to
    // a path that carries it: both reach the result or the log.
    const s = await startServer((req, res) => {
      if (req.url.startsWith("/items/")) {
        res.writeHead(302, {
          location: `/echo/${req.url.slice("/items/".length)}`,
        });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(`you asked for ${decodeURIComponent(req.url)}`);
    });
    servers.push(s);

    // A provider that reads the refresh token, sends something derived
    // from it, and lists no secret at all.
    const provider: CredentialProvider = {
      resolve: async ({ subject }) => {
        await store.get({
          kind: "oauth-refresh-token",
          owner: subject ?? "",
          name: "api",
        });
        return { headers: { authorization: "Bearer access-token-1" } };
      },
      secrets: () => [],
    };
    const logs: ExecutionLogEntry[] = [];
    const executor = new ApiExecutor({
      baseUrl: s.origin,
      http: httpSettings(),
      credentialProvider: provider,
      logger: { log: (entry) => logs.push(entry) },
    });
    const echo = operation({
      operationId: "getItem",
      pathTemplate: "/items/{id}",
      parameters: [param("id", "path")],
    });

    // Alice's agent sends alice's stored value as an argument: the upstream
    // echoes it, and it comes back redacted.
    const mine = textOf(
      await executor.execute(
        echo,
        { path: { id: refresh["alice"] } },
        { subject: "alice" },
      ),
    );
    expect(mine).toContain("you asked for /echo/[REDACTED]");
    expect(mine).not.toContain("alice");
    expect(JSON.stringify(logs[0])).not.toContain("alice");
    expect(logs[0]?.path).toBe("[REDACTED]");

    // Bob's call did not read alice's record, so her value is not one of
    // its secrets: redaction is per request.
    const theirs = textOf(
      await executor.execute(
        echo,
        { path: { id: refresh["alice"] } },
        { subject: "bob" },
      ),
    );
    expect(theirs).toContain(`you asked for /echo/${refresh["alice"]}`);
    // And his own is redacted for him.
    const his = textOf(
      await executor.execute(
        echo,
        { path: { id: refresh["bob"] } },
        { subject: "bob" },
      ),
    );
    expect(his).toContain("you asked for /echo/[REDACTED]");
  });
});
