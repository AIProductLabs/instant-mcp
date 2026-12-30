// A signed token exchanged for an access token (specs/314-signed-tokens):
// `private_key_jwt` in place of a client secret, against oidc-provider, and
// the JWT bearer grant, against an endpoint that checks with jose. The cache
// and the renewal are those of client-credentials.test.ts.
import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeJwt, decodeProtectedHeader } from "jose";
import { afterEach, describe, expect, it } from "vitest";
import type {
  OAuthClientCredentialsRef,
  OAuthJwtBearerCredentialsRef,
  SignedTokenRef,
} from "../../src/config/index.js";
import {
  ApiExecutor,
  credentialProviderFor,
  OAuthClientCredentialsProvider,
  unavailableMessage,
  type ExecutionLogEntry,
} from "../../src/executor/index.js";
import { MemoryKeychain } from "../helpers/keychain.js";
import {
  JWT_BEARER,
  jwtBearerServer,
  privateKeyJwtServer,
  type TokenEndpoint,
} from "../helpers/token-endpoints.js";
import {
  httpSettings,
  operation,
  startServer,
  textOf,
  type TestServer,
} from "./helpers.js";

const good = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = (key: KeyObject) =>
  key.export({ type: "pkcs8", format: "pem" }) as string;
const ENV = {
  ID: "client-1",
  KEY: pem(good.privateKey),
  OTHER: pem(other.privateKey),
};
const CHECK =
  "; check the audience, the issuer, the key and this machine's clock";

const open: { close(): Promise<void> }[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((s) => s.close()));
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});
function opened<T extends { close(): Promise<void> }>(server: T): T {
  open.push(server);
  return server;
}

const token = (more: Partial<SignedTokenRef>): SignedTokenRef => ({
  key: { env: "KEY" },
  claims: {},
  lifetimeSeconds: 300,
  type: "JWT",
  ...more,
});

type Ref = OAuthClientCredentialsRef | OAuthJwtBearerCredentialsRef;
interface Way {
  readonly name: string;
  readonly refusal: string;
  start(): Promise<TokenEndpoint>;
  ref(endpoint: TokenEndpoint, more?: Partial<SignedTokenRef>): Ref;
  assertion(form: URLSearchParams | undefined): string;
}
const WAYS: Way[] = [
  {
    name: "private_key_jwt",
    refusal: `the token endpoint answered 401 (invalid_client)${CHECK}`,
    start: async () =>
      opened(await privateKeyJwtServer("client-1", good.publicKey)),
    ref: (endpoint, more) => ({
      type: "oauth2-client-credentials",
      tokenUrl: endpoint.url,
      clientIdEnv: "ID",
      scopes: ["read:pets"],
      jwt: token({ audience: endpoint.issuer, ...more }),
    }),
    assertion: (form) => form?.get("client_assertion") ?? "",
  },
  {
    name: "oauth2-jwt-bearer",
    refusal: `the token endpoint answered 400 (invalid_grant)${CHECK}`,
    start: async () =>
      opened(await jwtBearerServer("service-1", good.publicKey)),
    ref: (endpoint, more) => ({
      type: "oauth2-jwt-bearer",
      tokenUrl: endpoint.url,
      scopes: [],
      jwt: token({
        issuer: "service-1",
        audience: endpoint.url,
        claims: { scope: "read:pets" },
        ...more,
      }),
    }),
    assertion: (form) => form?.get("assertion") ?? "",
  },
];

function clock(at = Date.now()) {
  return { now: () => at, advance: (ms: number) => (at += ms) };
}
function providerFor(
  ref: Ref,
  options: { now?: () => number; env?: Record<string, string> } = {},
) {
  return new OAuthClientCredentialsProvider(ref, options.env ?? ENV, {
    http: httpSettings(),
    ...(options.now !== undefined && { now: options.now }),
  });
}
type Provider = ReturnType<typeof providerFor>;
async function bearer(provider: Provider): Promise<string> {
  const answer = await provider.resolve();
  if ("unavailable" in answer) throw new Error(unavailableMessage(answer));
  return (answer.headers["authorization"] ?? "").replace("Bearer ", "");
}
async function failure(provider: Provider): Promise<string> {
  const answer = await provider.resolve();
  if (!("unavailable" in answer)) throw new Error("expected no credential");
  return unavailableMessage(answer);
}
function executorFor(api: TestServer, provider: Provider) {
  const logs: ExecutionLogEntry[] = [];
  const executor = new ApiExecutor({
    baseUrl: api.origin,
    http: httpSettings({ maxResponseBytes: 100_000 }),
    logger: { log: (entry) => logs.push(entry) },
    credentialProvider: provider,
  });
  return { executor, logs };
}
const read = operation({ operationId: "listItems" });
const write = operation({ operationId: "createItem", method: "POST" });

describe.each(WAYS)("$name", (way) => {
  it("gets a token that the server issued, for one assertion however many calls wait", async () => {
    const endpoint = await way.start();
    const api = opened(
      await startServer((_req, res) => res.writeHead(200).end("ok")),
    );
    const { executor } = executorFor(api, providerFor(way.ref(endpoint)));
    const results = await Promise.all(
      [1, 2, 3].map(() => executor.execute(read, {})),
    );
    expect(results.map((r) => r.ok)).toEqual([true, true, true]);
    expect(endpoint.forms).toHaveLength(1);
    const sent = new Set(api.requests.map((r) => r.headers.authorization));
    expect(sent.size).toBe(1);
    const [authorization = ""] = sent;
    expect(await endpoint.issued(authorization.replace("Bearer ", ""))).toBe(
      true,
    );
    // The assertion goes in the body, and nothing else says who asks.
    expect(endpoint.headers[0]).not.toHaveProperty("authorization");
  });

  it("signs a new assertion for each token request", async () => {
    const endpoint = await way.start();
    const time = clock();
    const provider = providerFor(way.ref(endpoint), { now: time.now });
    await bearer(provider);
    time.advance(6_000);
    // As after a 401. Both servers accept a jti only once.
    expect(await provider.invalidate()).toBe(true);
    const made = endpoint.forms.map((form) => decodeJwt(way.assertion(form)));
    expect(made).toHaveLength(2);
    expect(made[0]?.jti).toMatch(/^[0-9a-f-]{36}$/);
    expect(made[0]?.jti).not.toBe(made[1]?.jti);
  });

  it("dates the assertion 30 seconds back, with nbf", async () => {
    const endpoint = await way.start();
    const time = clock();
    await bearer(providerFor(way.ref(endpoint), { now: time.now }));
    const claims = decodeJwt(way.assertion(endpoint.forms[0]));
    const seconds = Math.floor(time.now() / 1000);
    expect(claims).toMatchObject({
      iat: seconds - 30,
      nbf: seconds - 30,
      exp: seconds + 270,
    });
  });

  it.each([
    ["a wrong key", { key: { env: "OTHER" } }, 0],
    ["a wrong audience", { audience: "https://elsewhere.example.com" }, 0],
    ["an assertion that has expired", {}, -600_000],
  ] as const)("fails with %s, and calls no API", async (_, more, late) => {
    const endpoint = await way.start();
    const api = opened(
      await startServer((_req, res) => res.writeHead(200).end()),
    );
    const provider = providerFor(way.ref(endpoint, more), {
      now: () => Date.now() + late,
    });
    const { executor, logs } = executorFor(api, provider);
    const result = await executor.execute(read, {});
    expect(textOf(result)).toBe(
      `Error (credential-unavailable): the upstream credential could not be obtained: ${way.refusal}`,
    );
    expect(api.requests).toHaveLength(0);
    // The local endpoint puts the assertion in its answer.
    expect(textOf(result) + JSON.stringify(logs)).not.toContain("eyJ");
  });

  it("sends a read again with a new token after a 401, and a write never", async () => {
    const endpoint = await way.start();
    const time = clock();
    const api = opened(
      await startServer((_req, res) => res.writeHead(401).end()),
    );
    const provider = providerFor(way.ref(endpoint), { now: time.now });
    const { executor } = executorFor(api, provider);
    await bearer(provider);
    time.advance(6_000);
    await executor.execute(read, {});
    expect(api.requests).toHaveLength(2);
    expect(endpoint.forms).toHaveLength(2);
    time.advance(6_000);
    await executor.execute(write, {});
    expect(api.requests).toHaveLength(3);
  });

  it("shows neither key, assertion nor token when the API repeats them", async () => {
    const endpoint = await way.start();
    const { d = "" } = good.privateKey.export({ format: "jwk" });
    const api = opened(
      await startServer((req, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            sent: req.headers.authorization,
            assertion: way.assertion(endpoint.forms[0]),
            d,
            key: ENV.KEY,
          }),
        );
      }),
    );
    const provider = providerFor(way.ref(endpoint));
    const { executor, logs } = executorFor(api, provider);
    const text = textOf(await executor.execute(read, {}));
    const shown = text + JSON.stringify(logs);
    expect(text).toContain("[REDACTED]");
    for (const secret of [
      await bearer(provider),
      way.assertion(endpoint.forms[0]),
      d,
      ENV.KEY.split("\n")[1] ?? "?",
    ]) {
      expect(secret.length).toBeGreaterThan(10);
      expect(shown).not.toContain(secret);
    }
  });

  it("uses a key that was replaced from the next token on, and finds one that was gone", async () => {
    const endpoint = await way.start();
    const dir = mkdtempSync(join(tmpdir(), "instant-mcp-assertion-"));
    dirs.push(dir);
    const file = join(dir, "key.pem");
    const provider = providerFor(way.ref(endpoint, { key: { file } }));
    // No request was made, so nothing holds the next call back.
    expect(await failure(provider)).toBe(
      "the upstream credential is not available (the file named by credentials.jwt.key.file is not there)",
    );
    expect(endpoint.forms).toHaveLength(0);
    writeFileSync(file, ENV.KEY, { mode: 0o600 });
    expect(await endpoint.issued(await bearer(provider))).toBe(true);

    const replaced = providerFor(way.ref(endpoint, { key: { file } }));
    writeFileSync(file, ENV.OTHER);
    expect(await failure(replaced)).toContain(way.refusal);
  });

  it("follows no redirect of the token endpoint", async () => {
    const endpoint = await way.start();
    const from = opened(
      await startServer((_req, res) =>
        res.writeHead(307, { location: endpoint.url }).end(),
      ),
    );
    const ref = { ...way.ref(endpoint), tokenUrl: `${from.origin}/token` };
    expect(await failure(providerFor(ref))).toContain(
      "the token endpoint answered 307",
    );
    expect(endpoint.forms).toHaveLength(0);
  });
});

describe("what is sent", () => {
  it("is the client id as issuer and subject, with private_key_jwt", async () => {
    const [way] = WAYS as [Way];
    const endpoint = await way.start();
    await bearer(
      providerFor(
        way.ref(endpoint, {
          key: { env: "KEY", id: "k1" },
          claims: { extra: "x" },
        }),
      ),
    );
    const form = Object.fromEntries(endpoint.forms[0] ?? []);
    const { client_assertion: made = "", ...rest } = form;
    expect(rest).toEqual({
      grant_type: "client_credentials",
      client_id: "client-1",
      client_assertion_type:
        "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
      scope: "read:pets",
    });
    expect(decodeJwt(made)).toMatchObject({
      iss: "client-1",
      sub: "client-1",
      aud: endpoint.issuer,
      extra: "x",
    });
    expect(decodeProtectedHeader(made)).toEqual({
      alg: "RS256",
      typ: "JWT",
      kid: "k1",
    });
  });

  it("is the assertion with the grant type, and no subject that was not given", async () => {
    const way = WAYS[1] as Way;
    const endpoint = await way.start();
    await bearer(
      providerFor({
        ...way.ref(endpoint),
        scopes: ["a", "b"],
      }),
    );
    const { assertion = "", ...rest } = Object.fromEntries(
      endpoint.forms[0] ?? [],
    );
    expect(rest).toEqual({ grant_type: JWT_BEARER, scope: "a b" });
    const claims = decodeJwt(assertion);
    expect(claims).toMatchObject({ iss: "service-1", scope: "read:pets" });
    expect(claims).not.toHaveProperty("sub");
  });

  it("goes to tokenUrl, and not to the token_uri of a Google key file", async () => {
    const way = WAYS[1] as Way;
    const endpoint = await way.start();
    const named = opened(
      await startServer((_req, res) => res.writeHead(500).end()),
    );
    const env = {
      KEY: JSON.stringify({
        type: "service_account",
        client_email: "someone-else",
        private_key_id: "google-1",
        private_key: ENV.KEY,
        token_uri: `${named.origin}/token`,
      }),
    };
    await bearer(providerFor(way.ref(endpoint), { env }));
    expect(named.requests).toHaveLength(0);
    const made = way.assertion(endpoint.forms[0]);
    expect(decodeProtectedHeader(made).kid).toBe("google-1");
    expect(decodeJwt(made).iss).toBe("service-1");
  });

  it("is signed with a key from the keychain", async () => {
    const way = WAYS[1] as Way;
    const endpoint = await way.start();
    const line = good.privateKey
      .export({ type: "pkcs8", format: "der" })
      .toString("base64");
    const provider = credentialProviderFor(
      way.ref(endpoint, { key: { keychain: "instant-mcp/key" } }),
      {},
      new MemoryKeychain({ "instant-mcp/key": line }),
      { http: httpSettings() },
    );
    expect(
      await provider.resolve({ signal: new AbortController().signal }),
    ).toHaveProperty("headers");
  });

  it("leaves no call waiting when signing fails", async () => {
    const way = WAYS[1] as Way;
    const endpoint = await way.start();
    // No configuration gives this: jose refuses a claim it cannot write.
    const claims = { bad: 1n } as unknown as SignedTokenRef["claims"];
    const provider = providerFor(way.ref(endpoint, { claims }));
    for (let i = 0; i < 2; i++)
      expect(await failure(provider)).toBe(
        "the upstream credential could not be obtained",
      );
    expect(endpoint.forms).toHaveLength(0);
  });

  it("needs the client id", async () => {
    const [way] = WAYS as [Way];
    const endpoint = await way.start();
    const provider = providerFor(way.ref(endpoint), { env: { KEY: ENV.KEY } });
    expect(await failure(provider)).toContain(
      "environment variable ID is unset",
    );
  });

  it("names the clock only for a refusal that it can explain", () => {
    const message = (
      error: "invalid_scope" | "invalid_grant",
      signed: boolean,
    ) =>
      unavailableMessage({
        unavailable: "token-endpoint",
        problem: {
          kind: "status",
          status: 400,
          error,
          ...(signed && { signed: true }),
        },
      });
    expect(message("invalid_grant", true)).toContain(CHECK);
    expect(message("invalid_scope", true)).not.toContain("clock");
    expect(message("invalid_grant", false)).not.toContain("clock");
  });
});
