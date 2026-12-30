// `credentials.type: oauth2-refresh-token` with a given token
// (specs/316-account-refresh-token): what the configuration accepts, what
// `validate` checks and warns about, tool calls through `serve`, and where
// the type is refused. The renewal itself is tested in test/auth-server/.
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Ajv } from "ajv";
import { afterEach, describe, expect, it } from "vitest";
import { AccountStore } from "../src/auth-server/account-store.js";
import { openAccount } from "../src/auth-server/account.js";
import { UpstreamClient } from "../src/auth-server/upstream.js";
import { checkAccount } from "../src/cli/account.js";
import { run, type CliIo } from "../src/cli/run.js";
import {
  ConfigError,
  configJsonSchema,
  credentialEnvNames,
  parseConfig,
  type AccountCredentialsRef,
} from "../src/config/index.js";
import { createRuntime, loadConfig } from "../src/index.js";
import {
  FileSecretStore,
  generateStoreKey,
  readStoreKeys,
} from "../src/store/index.js";
import type { TransportAdapter } from "../src/transport/index.js";
import { startGraphqlUpstream } from "./helpers/graphql-upstream.js";
import { startUpstream } from "./helpers/mcp-upstream.js";
import {
  startUpstreamProvider,
  type TestUpstreamProvider,
  type UpstreamProviderOptions,
} from "./helpers/upstream-provider.js";

const PETSTORE = resolve(__dirname, "openapi/fixtures/petstore.yaml");
const SOURCE = "/etc/instant-mcp/config.yaml";
const posix = process.platform !== "win32";

const closing: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

function capture(): CliIo & { out: string; err: string } {
  const io = {
    out: "",
    err: "",
    stdout: (text: string) => void (io.out += text),
    stderr: (text: string) => void (io.err += text),
  };
  return io;
}

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-rt-"));
  closing.push(() => {
    if (posix) chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

const CREDENTIALS = {
  type: "oauth2-refresh-token",
  provider: {
    name: "Example",
    tokenEndpoint: "https://auth.example.com/token",
    clientId: "client-1",
    scopes: [],
    authorizationParams: {},
  },
  refreshTokenEnv: "EXAMPLE_REFRESH_TOKEN",
};
const ENV = { EXAMPLE_REFRESH_TOKEN: "given-1", EXAMPLE_SECRET: "secret-1" };

function document(
  provider: Record<string, unknown> = {},
  more: Record<string, unknown> = {},
) {
  return {
    version: 1,
    api: { openapi: "./petstore.yaml", baseUrl: "https://api.example.com" },
    operations: { listPets: null },
    credentials: {
      ...CREDENTIALS,
      provider: { ...CREDENTIALS.provider, ...provider },
    },
    store: { path: "./store.db", keyEnv: "STORE_KEY" },
    ...more,
  };
}

const parse = (doc: unknown, env: Record<string, string> = ENV) =>
  parseConfig(doc, { source: SOURCE, env });

function issuesOf(fn: () => unknown) {
  try {
    fn();
  } catch (error) {
    if (error instanceof ConfigError) return error.issues;
    throw error;
  }
  throw new Error("expected ConfigError");
}

describe("configuration: credentials of type oauth2-refresh-token", () => {
  it("is accepted for a client without a secret, and for one with it", () => {
    const plain = parse(document()).credentials;
    expect(plain).toEqual(CREDENTIALS);
    expect(plain && credentialEnvNames(plain)).toEqual([
      "EXAMPLE_REFRESH_TOKEN",
    ]);
    const more = {
      revocationEndpoint: "https://auth.example.com/revoke",
      clientSecretEnv: "EXAMPLE_SECRET",
      clientAuthentication: "basic",
    };
    const secret = parse(document(more)).credentials;
    expect(secret).toEqual({
      ...CREDENTIALS,
      provider: { ...CREDENTIALS.provider, ...more },
    });
    expect(secret && credentialEnvNames(secret)).toEqual([
      "EXAMPLE_SECRET",
      "EXAMPLE_REFRESH_TOKEN",
    ]);
  });

  it("matches the published JSON Schema", () => {
    const matches = new Ajv({ strict: true }).compile(configJsonSchema());
    expect(matches(document())).toBe(true);
    expect(matches(document({ clientSecret: "x" }))).toBe(false);
  });

  it("names each variable that is not set", () => {
    expect(
      issuesOf(() =>
        parse(document({ clientSecretEnv: "EXAMPLE_SECRET" }), {}),
      ),
    ).toEqual([
      {
        path: "credentials.provider.clientSecretEnv",
        message: "environment variable EXAMPLE_SECRET is not set",
      },
      {
        path: "credentials.refreshTokenEnv",
        message: "environment variable EXAMPLE_REFRESH_TOKEN is not set",
      },
    ]);
  });

  it("needs an address to sign in at without refreshTokenEnv", () => {
    const signingIn = (provider: Record<string, unknown>) => {
      const doc = document(provider);
      const credentials: Partial<typeof doc.credentials> = {
        ...doc.credentials,
      };
      delete credentials.refreshTokenEnv;
      return { ...doc, credentials };
    };
    expect(issuesOf(() => parse(signingIn({}), {}))).toEqual([
      {
        path: "credentials.provider.authorizationEndpoint",
        message:
          "is required without refreshTokenEnv: instant-mcp auth login opens it to sign in",
      },
    ]);
    const more = {
      authorizationEndpoint: "https://auth.example.com/authorize",
      scopes: ["read", "offline_access"],
      authorizationParams: { prompt: "consent" },
      identity: { endpoint: "https://api.example.com/me", subject: "id" },
      redirectUri: "http://localhost:8765/callback",
    };
    const { credentials } = parse(signingIn(more), {});
    expect(credentials).toEqual({
      type: CREDENTIALS.type,
      provider: { ...CREDENTIALS.provider, ...more },
    });
    expect(credentials && credentialEnvNames(credentials)).toEqual([]);
    const issuer = { issuer: "https://auth.example.com" };
    expect(
      parse(signingIn({ ...issuer, tokenEndpoint: undefined }), {}).credentials,
    ).toMatchObject({ provider: issuer });
    // Each address is held to https.
    expect(
      issuesOf(() =>
        parse(
          signingIn({
            authorizationEndpoint: "http://auth.example.com/authorize",
            identity: { endpoint: "http://api.example.com/me", subject: "id" },
          }),
          {},
        ),
      ).map(({ path }) => path),
    ).toEqual([
      "credentials.provider.authorizationEndpoint",
      "credentials.provider.identity.endpoint",
    ]);
  });

  it("requires a store (FR-001)", () => {
    const issues = issuesOf(() => parse(document({}, { store: undefined })));
    expect(issues.map(({ path }) => path)).toEqual(["store"]);
    expect(issues[0]?.message).toMatch(/^is required with/);
  });

  it("accepts plain http only with http.allowPrivateNetwork", () => {
    const local = {
      tokenEndpoint: "http://127.0.0.1:9000/token",
      revocationEndpoint: "http://127.0.0.1:9000/revoke",
    };
    expect(
      issuesOf(() => parse(document(local))).map(({ path }) => path),
    ).toEqual([
      "credentials.provider.tokenEndpoint",
      "credentials.provider.revocationEndpoint",
    ]);
    const http = { allowPrivateNetwork: true };
    expect(parse(document(local, { http })).credentials).toMatchObject({
      provider: local,
    });
  });

  const PROVIDER = "credentials.provider";
  it.each<[string, Record<string, unknown>, string]>([
    [
      "both an issuer and an endpoint",
      { issuer: "https://auth.example.com" },
      PROVIDER,
    ],
    [
      "neither",
      { tokenEndpoint: undefined },
      "credentials.provider.tokenEndpoint",
    ],
    [
      "an issuer and one of the endpoints",
      {
        issuer: "https://auth.example.com",
        tokenEndpoint: undefined,
        authorizationEndpoint: "https://auth.example.com/authorize",
      },
      PROVIDER,
    ],
    [
      "an ID token without the issuer whose keys verify it",
      { identity: { idToken: true, subject: "sub" } },
      "credentials.provider.identity.idToken",
    ],
    [
      "a parameter that is set here",
      { authorizationParams: { state: "x" } },
      "credentials.provider.authorizationParams.state",
    ],
    ...[
      "https://127.0.0.1:8765/callback",
      "http://127.0.0.1/callback",
      "http://localhost:0/callback",
      "http://localhost:65536/callback",
      "http://192.168.1.2:8765/callback",
      "http://localhost.example.com:8765/callback",
      "http://localhost:8765@example.com/callback",
      "http://localhost:8765/callback?x=1",
    ].map((redirectUri): [string, Record<string, unknown>, string] => [
      `the redirect URI ${redirectUri}`,
      { redirectUri },
      "credentials.provider.redirectUri",
    ]),
    [
      "a way to send a secret that there is not",
      { clientAuthentication: "basic" },
      "credentials.provider.clientAuthentication",
    ],
    [
      "another way to send it",
      { clientAuthentication: "jwt", clientSecretEnv: "EXAMPLE_SECRET" },
      "credentials.provider.clientAuthentication",
    ],
    ["the secret itself", { clientSecret: "hunter2" }, PROVIDER],
    [
      "a URL with a password",
      { tokenEndpoint: "https://a:hunter2@auth.example.com/t" },
      "credentials.provider.tokenEndpoint",
    ],
  ])("refuses %s, without quoting it", (_, provider, path) => {
    const issues = issuesOf(() => parse(document(provider)));
    expect(issues.map((issue) => issue.path)).toEqual([path]);
    expect(JSON.stringify(issues)).not.toContain("hunter2");
  });
});

/** A person signs in elsewhere, and hands the operator the refresh token. */
async function obtain(
  provider: TestUpstreamProvider,
  how?: UpstreamProviderOptions["clientAuthentication"],
): Promise<string> {
  const auth = provider.auth();
  const { clientSecretEnv, ...rest } = auth.provider;
  const client = new UpstreamClient(
    {
      ...auth,
      provider: {
        ...rest,
        ...(how !== "none" && { clientSecretEnv }),
        ...(how === "basic" && { clientAuthentication: how }),
      },
    },
    provider.env,
  );
  const start = await client.begin();
  if ("problem" in start) throw new Error(start.problem);
  const got = await client.exchange(await provider.authorize(start.url), start);
  if ("problem" in got || got.refreshToken === undefined)
    throw new Error("no refresh token");
  return got.refreshToken;
}

async function deployment(
  options: UpstreamProviderOptions = {},
  more: Record<string, unknown> = {},
) {
  const provider = await startUpstreamProvider(options);
  closing.push(() => provider.close());
  const dir = tempDir();
  const config = join(dir, "instant-mcp.json");
  const { origin, clientId } = provider;
  const secret = options.clientAuthentication !== "none";
  writeFileSync(
    config,
    JSON.stringify({
      version: 1,
      api: { openapi: PETSTORE, baseUrl: provider.apiUrl },
      operations: { listPets: {} },
      http: { allowPrivateNetwork: true },
      credentials: {
        type: "oauth2-refresh-token",
        provider: {
          name: "Example",
          ...(options.oidc === true
            ? { issuer: origin }
            : { tokenEndpoint: `${origin}/token` }),
          clientId,
          ...(secret && { clientSecretEnv: "UPSTREAM_CLIENT_SECRET" }),
          ...(options.clientAuthentication === "basic" && {
            clientAuthentication: "basic",
          }),
        },
        refreshTokenEnv: "EXAMPLE_REFRESH_TOKEN",
      },
      store: { path: "./store.db", keyEnv: "STORE_KEY" },
      ...more,
    }),
  );
  const env: Record<string, string> = {
    ...(secret && provider.env),
    STORE_KEY: generateStoreKey(),
    EXAMPLE_REFRESH_TOKEN: await obtain(provider, options.clientAuthentication),
  };
  return {
    provider,
    dir,
    config,
    env,
    store: join(dir, "store.db"),
    renewals: () => provider.tokenRequests("refresh_token").length,
    /** Nothing obtained or secret is in a text. */
    clean: (text: string) =>
      expect(text).not.toMatch(
        new RegExp(
          `upstream-(access|refresh)-\\d|${provider.clientSecret}|${env["STORE_KEY"]}`,
        ),
      ),
  };
}
type Deployment = Awaited<ReturnType<typeof deployment>>;

/** `serve` over stdio: the texts of `calls` calls of listPets, and stderr. */
async function served(
  d: Deployment,
  calls = 1,
  beforeStop: () => void = () => undefined,
) {
  const texts: { readonly failed: boolean; readonly text: string }[] = [];
  const transport: TransportAdapter = {
    serve: async (mcp) => {
      const client = new Client({ name: "test", version: "0" });
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      await mcp.connect(serverSide);
      await client.connect(clientSide);
      for (let i = 0; i < calls; i += 1) {
        const result = await client.callTool({
          name: "listPets",
          arguments: {},
        });
        texts.push({
          failed: result.isError === true,
          text: JSON.stringify(result.content),
        });
      }
      beforeStop();
      await client.close();
    },
    close: () => Promise.resolve(),
  };
  const io = capture();
  const code = await run(["serve", "--config", d.config], io, {
    env: d.env,
    transport: () => transport,
  });
  expect(code, io.err).toBe(0);
  d.clean(io.out + io.err + JSON.stringify(texts));
  return { texts, err: io.err };
}

async function cli(d: Deployment, ...args: string[]) {
  const io = capture();
  const [command = "", ...rest] = args;
  const code = await run([command, "--config", d.config, ...rest], io, {
    env: d.env,
  });
  d.clean(io.out + io.err);
  return { code, out: io.out, err: io.err };
}

describe("serve with oauth2-refresh-token", () => {
  it.each([
    ["the secret in the body", {}],
    ["the secret in HTTP Basic", { clientAuthentication: "basic" }],
    ["no secret", { clientAuthentication: "none" }],
    ["an issuer", { oidc: true }],
  ] as const)(
    "calls the API as the account, with %s, and asks for nothing after a restart",
    async (_, options) => {
      const d = await deployment(options);
      const first = await served(d, 2);
      expect(first.texts.map(({ failed }) => failed)).toEqual([false, false]);
      expect(first.err).not.toContain("warning");
      expect(d.renewals()).toBe(1);
      // The given token was replaced: only the stored one still works.
      expect((await served(d)).texts[0]?.failed).toBe(false);
      expect(d.renewals()).toBe(1);
      expect(readFileSync(d.store, "utf8")).not.toMatch(/upstream-/);
    },
  );

  it("lets two servers use one store at the same time, with one renewal", async () => {
    const d = await deployment();
    const both = await Promise.all([served(d), served(d)]);
    expect(both.map(({ texts }) => texts[0]?.failed)).toEqual([false, false]);
    expect(d.renewals()).toBe(1);
  });

  it("says what to do when the sign-in ended, starts all the same, and works with a new token", async () => {
    const d = await deployment();
    d.provider.endGrant(583231);
    const todo =
      "the sign-in at Example has ended. Put a new refresh token in the environment variable EXAMPLE_REFRESH_TOKEN and restart the server";
    const ended = await served(d, 2);
    for (const { failed, text } of ended.texts) {
      expect(failed).toBe(true);
      expect(text).toContain(`credential-unavailable`);
      expect(text).toContain(todo);
    }
    expect(d.renewals()).toBe(1);
    // Known from the store now, so it is said when the server starts.
    const again = await served(d);
    expect(again.err).toContain(`warning: ${todo}`);
    expect(again.texts[0]?.text).toContain(todo);
    expect(d.renewals()).toBe(1);

    d.env["EXAMPLE_REFRESH_TOKEN"] = await obtain(d.provider);
    const repaired = await served(d);
    expect(repaired.err).not.toContain("warning");
    expect(repaired.texts[0]?.failed).toBe(false);
  });

  it("does not take a failure of the provider for the end of the sign-in", async () => {
    const d = await deployment();
    d.provider.failNext("invalid_client", 401);
    const failed = await served(d);
    expect(failed.texts[0]?.text).toContain("the token endpoint answered 401");
    expect((await served(d)).texts[0]?.failed).toBe(false);
  });

  it.skipIf(!posix || process.getuid?.() === 0)(
    "stores tokens it could not store before, when it stops",
    async () => {
      const d = await deployment();
      const answer = d.provider.hold();
      const first = served(d, 1, () => chmodSync(d.dir, 0o700));
      await expect.poll(() => d.renewals()).toBe(1);
      chmodSync(d.dir, 0o500);
      answer();
      expect((await first).texts[0]?.failed).toBe(false);
      // The given token was replaced, so only what was stored works now.
      expect((await served(d)).texts[0]?.failed).toBe(false);
      expect(d.renewals()).toBe(1);
    },
  );

  it("replaces the given refresh token in a result the API repeats it in", async () => {
    let body = "";
    const api = http.createServer((_, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(body);
    });
    await new Promise<void>((done) => api.listen(0, "127.0.0.1", done));
    closing.push(() => new Promise((done) => api.close(done)));
    const { port } = api.address() as AddressInfo;
    const d = await deployment(
      {},
      { api: { openapi: PETSTORE, baseUrl: `http://127.0.0.1:${port}` } },
    );
    body = JSON.stringify({ seen: d.env["EXAMPLE_REFRESH_TOKEN"] });
    // `served` fails when a token is in the result.
    const { texts } = await served(d);
    expect(texts[0]?.text).toContain("[REDACTED]");
  });

  it("lists every refresh token in use for redaction, also one from a renewal", async () => {
    const d = await deployment();
    const read = await loadConfig(d.config, { env: d.env });
    if (!read.ok) throw new Error("the configuration does not load");
    const ref = read.config.credentials as AccountCredentialsRef;
    const store = await FileSecretStore.open({
      path: d.store,
      keys: readStoreKeys(["STORE_KEY"], d.env),
      shared: true,
    });
    closing.push(() => store.close());
    const { credentials } = openAccount({
      ref,
      allowPrivateNetwork: true,
      store,
      env: d.env,
      notify: () => undefined,
    });
    closing.push(() => credentials.close());
    await credentials.resolve({ signal: new AbortController().signal });
    const given = d.env["EXAMPLE_REFRESH_TOKEN"];
    const stored = await new AccountStore(store, {
      provider: ref.provider,
      givenToken: () => given,
    }).grant();
    expect(stored?.refreshToken).not.toBe(given);
    expect(credentials.secrets({})).toEqual(
      expect.arrayContaining([
        given,
        stored?.refreshToken,
        stored?.accessToken,
        d.provider.clientSecret,
      ]),
    );
  });

  it("does not start without the store's key", async () => {
    const d = await deployment();
    delete d.env["STORE_KEY"];
    const { code, err } = await cli(d, "serve");
    expect(code).toBe(1);
    expect(err).toContain("STORE_KEY");
    expect(d.renewals()).toBe(0);
  });
});

const SHARED =
  "every caller acts as the one account that signed in at Example. For each person's own access use server.auth.type: upstream";

describe("a server that others use (User Story 4)", () => {
  it("is warned about by validate, in --json too, with the number of writes", async () => {
    const http = { server: { transport: "http", port: 0 } };
    const d = await deployment({}, http);
    const { code, out, err } = await cli(d, "validate", "--json");
    expect(code).toBe(0);
    expect(err).toContain(`warning: ${SHARED}`);
    expect(JSON.parse(out)).toMatchObject({
      warnings: [{ code: "shared-account", message: SHARED }],
    });
    // It makes no request, and leaves no store behind.
    expect(d.renewals()).toBe(0);
    expect(existsSync(d.store)).toBe(false);

    const writes = await deployment(
      {},
      {
        ...http,
        operations: { listPets: {}, createPet: { allowWrite: true } },
      },
    );
    expect((await cli(writes, "validate")).err).toContain(
      "also in the 1 write operation(s) that are allowed",
    );
    const stdio = await deployment();
    expect((await cli(stdio, "validate")).err).toBe("");
  });

  it("is warned about by serve, also when only the command line says http", async () => {
    const d = await deployment();
    const io = capture();
    const stop = new AbortController();
    const exit = run(
      ["serve", "--config", d.config, "--transport", "http", "--port", "0"],
      io,
      { env: d.env, signal: stop.signal },
    );
    try {
      await expect.poll(() => io.err).toContain("over http at");
    } finally {
      stop.abort();
    }
    expect(await exit).toBe(0);
    expect(io.err).toContain(`warning: ${SHARED}`);
  });
});

describe("validate --check-credentials (FR-010)", () => {
  it("renews once and stores the result, so that the sign-in goes on", async () => {
    const d = await deployment();
    const { code, out } = await cli(
      d,
      "validate",
      "--check-credentials",
      "--json",
    );
    expect(code).toBe(0);
    expect(JSON.parse(out)).toMatchObject({
      credentials: {
        type: "oauth2-refresh-token",
        checked: true,
        provider: "Example",
      },
    });
    // Again: with the token that the first one was given.
    expect((await cli(d, "validate", "--check-credentials")).out).toContain(
      "Credentials: the sign-in at Example was renewed, and the new tokens are in the store",
    );
    expect(d.renewals()).toBe(2);
    expect((await served(d)).texts[0]?.failed).toBe(false);
    expect(d.renewals()).toBe(2);
  });

  it("fails with the reason, and asks once with a token that ended", async () => {
    const d = await deployment();
    d.provider.endGrant(583231);
    for (let i = 0; i < 2; i += 1) {
      const { code, err } = await cli(d, "validate", "--check-credentials");
      expect(code).toBe(1);
      expect(err).toContain("the sign-in at Example has ended");
    }
    expect(d.renewals()).toBe(1);
  });

  it("fails when the new token has already expired, as a call does, and keeps the new tokens", async () => {
    const d = await deployment({ expiresIn: 0 });
    for (const renewals of [1, 2]) {
      const { code, err } = await cli(d, "validate", "--check-credentials");
      expect(code).toBe(1);
      expect(err).toContain("expired");
      // The second is sent with what the first one stored.
      expect(err).not.toContain("has ended");
      expect(d.renewals()).toBe(renewals);
    }
    const call = await served(d);
    expect(call.texts[0]?.failed).toBe(true);
    expect(call.texts[0]?.text).toContain("expired");
  });

  it("asks for nothing without the store's key, or with another one", async () => {
    const d = await deployment();
    await served(d);
    d.env["STORE_KEY"] = generateStoreKey();
    const other = await cli(d, "validate", "--check-credentials");
    expect(other.code).toBe(1);
    expect(other.err).toContain("so nothing was requested");
    delete d.env["STORE_KEY"];
    const none = await cli(d, "validate", "--check-credentials");
    expect(none.code).toBe(1);
    expect(none.err).toContain("STORE_KEY is not set");
    expect(d.renewals()).toBe(1);
  });

  it.skipIf(!posix || process.getuid?.() === 0)(
    "says that the sign-in may be lost when the answer cannot be stored, and stores it when it can",
    async () => {
      for (const repaired of [false, true]) {
        const d = await deployment();
        const read = await loadConfig(d.config, { env: d.env });
        if (!read.ok) throw new Error("the configuration does not load");
        const answer = d.provider.hold();
        const lines: string[] = [];
        const checked = checkAccount(
          read.config.credentials as AccountCredentialsRef,
          read.config,
          d.env,
          (line) => lines.push(line),
          repaired ? 10_000 : 1,
        );
        await expect.poll(() => d.renewals()).toBe(1);
        chmodSync(d.dir, 0o500);
        answer();
        await expect.poll(() => lines.length).toBeGreaterThan(0);
        if (repaired) chmodSync(d.dir, 0o700);
        const result = await checked;
        if (repaired) expect(result).toBeUndefined();
        else expect(result).toContain("the sign-in may be lost");
        d.clean(lines.join() + (result ?? ""));
      }
    },
  );
});

describe("refresh with oauth2-refresh-token", () => {
  it("asks an MCP server and a GraphQL endpoint with the account's token", async () => {
    const mcp = await startUpstream({});
    const graphql = await startGraphqlUpstream({
      sdl: "type Query { a: Int }",
    });
    closing.push(
      () => mcp.close(),
      () => graphql.close(),
    );
    for (const [flag, url] of [
      ["--mcp", mcp.url],
      ["--graphql", graphql.url],
    ] as const) {
      const d = await deployment();
      const made = capture();
      const out = join(d.dir, "made");
      const args = ["init", flag, url, "--allow-private-network", "--out", out];
      expect(await run(args, made, { env: {} }), made.err).toBe(0);
      const path = join(out, "instant-mcp.yaml");
      const { credentials } = JSON.parse(readFileSync(d.config, "utf8")) as {
        credentials: unknown;
      };
      writeFileSync(
        path,
        `${readFileSync(path, "utf8")
          .replace(/^credentials:\n(?: .*\n)*/m, "")
          .replace(
            /^operations:.*\n/m,
            flag === "--mcp"
              ? "operations:\n  get_item: { access: read }\n"
              : "operations:\n  A: {}\n",
          )}\ncredentials: ${JSON.stringify(credentials)}\nstore: { path: ../store.db, keyEnv: STORE_KEY }\n`,
      );
      const io = capture();
      const deps = { env: { ...d.env } };
      const code = await run(["refresh", "--config", path], io, deps);
      expect(code, io.err).toBe(0);
      expect(d.renewals()).toBe(1);
      d.clean(io.out + io.err);

      const without = { ...d.env };
      delete without["STORE_KEY"];
      const refused = capture();
      expect(
        await run(["refresh", "--config", path], refused, { env: without }),
      ).toBe(1);
      expect(refused.err).toContain("STORE_KEY is not set");
    }
  });
});

describe("where the type does not work", () => {
  it("is refused by serve --manage, env and the library, with the reason", async () => {
    const d = await deployment();
    const manage = await cli(d, "serve", "--manage");
    expect(manage.code).toBe(1);
    expect(manage.err).toContain("cannot be served with --manage");

    const env = await cli(d, "env");
    expect(env.code).toBe(1);
    expect(env.err).toContain(
      "credentials.type: oauth2-refresh-token: no variable states the provider",
    );

    const read = await loadConfig(d.config, { env: d.env });
    if (!read.ok) throw new Error("the configuration does not load");
    await expect(createRuntime(read.config, { env: d.env })).rejects.toThrow(
      /oauth2-refresh-token is served by `instant-mcp serve` only/,
    );
    expect(d.renewals()).toBe(0);
  });
});
