// The configuration of per-person sign-in: `server.auth.type: upstream` and
// `credentials.type: person` (specs/182-per-person-config). This version
// checks the configuration and serves nothing in the mode, so the tests are
// of the loader, of what refuses to start, and of the commands that read a
// configuration.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { run, type CliIo } from "../src/cli/run.js";
import {
  ConfigError,
  parseConfig,
  redirectUriProblem,
  type UpstreamAuthRef,
} from "../src/config/index.js";
import { credentialProviderFor } from "../src/executor/index.js";
import { createHttpHandler, createRuntime } from "../src/index.js";
import { InboundAuthError } from "../src/transport/auth.js";
import {
  requireUpstreamSecrets,
  resolveInboundAuth,
} from "../src/transport/inbound.js";

const SOURCE = "/etc/instant-mcp/config.yaml";
const PETSTORE = resolve(__dirname, "openapi/fixtures/petstore.yaml");

type Doc = Record<string, unknown>;

const github = (): Doc => ({
  name: "GitHub",
  authorizationEndpoint: "https://github.com/login/oauth/authorize",
  tokenEndpoint: "https://github.com/login/oauth/access_token",
  clientId: "Iv23liEXAMPLE",
  clientSecretEnv: "GITHUB_CLIENT_SECRET",
  identity: { endpoint: "https://api.github.com/user", subject: "id" },
});

const google = (): Doc => ({
  name: "Google",
  issuer: "https://accounts.google.com",
  clientId: "1234567890-example.apps.googleusercontent.com",
  clientSecretEnv: "GOOGLE_CLIENT_SECRET",
  scopes: [
    "openid",
    "email",
    "https://www.googleapis.com/auth/calendar.events.readonly",
  ],
  authorizationParams: { access_type: "offline", prompt: "consent" },
  identity: { idToken: true, subject: "sub" },
  revocationEndpoint: "https://oauth2.googleapis.com/revoke",
});

const auth = (more: Doc = {}): Doc => ({
  type: "upstream",
  publicUrl: "https://mcp.example.com/mcp",
  provider: github(),
  allow: { subjects: ["583231", "1024025"] },
  ...more,
});

/** A whole document in the mode; each argument replaces one section. */
function doc(
  sections: {
    auth?: unknown;
    server?: Doc;
    credentials?: unknown;
    store?: unknown;
  } = {},
): Doc {
  const has = (key: string) => Object.hasOwn(sections, key);
  const credentials = has("credentials")
    ? sections.credentials
    : { type: "person" };
  const store = has("store")
    ? sections.store
    : { path: "./store.db", keyEnv: "INSTANT_MCP_STORE_KEY" };
  return {
    version: 1,
    api: { openapi: "./petstore.yaml", baseUrl: "https://api.example.com" },
    operations: { listPets: null },
    ...(credentials !== undefined && { credentials }),
    server: {
      transport: "http",
      ...(has("auth") ? { auth: sections.auth } : { auth: auth() }),
      ...sections.server,
    },
    ...(store !== undefined && { store }),
  };
}

const load = (document: unknown) =>
  parseConfig(document, { source: SOURCE, env: {} });

function upstream(document: unknown): UpstreamAuthRef {
  const ref = load(document).server.auth;
  if (ref?.type !== "upstream") throw new Error("not the upstream mode");
  return ref;
}

/** The loader's messages, one per problem, as `path: message`. */
function problems(document: unknown): string[] {
  try {
    load(document);
  } catch (error) {
    if (error instanceof ConfigError)
      return error.issues.map((issue) => `${issue.path}: ${issue.message}`);
    throw error;
  }
  return [];
}

describe("server.auth.type: upstream", () => {
  it("loads a provider whose endpoints are written out (GitHub)", () => {
    expect(upstream(doc())).toEqual({
      type: "upstream",
      publicUrl: "https://mcp.example.com/mcp",
      provider: {
        name: "GitHub",
        authorizationEndpoint: "https://github.com/login/oauth/authorize",
        tokenEndpoint: "https://github.com/login/oauth/access_token",
        clientId: "Iv23liEXAMPLE",
        clientSecretEnv: "GITHUB_CLIENT_SECRET",
        scopes: [],
        authorizationParams: {},
        identity: { endpoint: "https://api.github.com/user", subject: "id" },
      },
      allow: { subjects: ["583231", "1024025"] },
      clients: { registered: [] },
      tokens: { accessTokenMinutes: 15, refreshTokenDays: 30 },
      allowPrivateNetwork: false,
    });
  });

  it("loads an OpenID provider by its issuer (Google)", () => {
    const ref = upstream(
      doc({
        auth: auth({
          provider: google(),
          allow: { claims: { hd: "example.com", email_verified: true } },
        }),
      }),
    );
    expect(ref.provider).toEqual({
      name: "Google",
      issuer: "https://accounts.google.com",
      revocationEndpoint: "https://oauth2.googleapis.com/revoke",
      clientId: "1234567890-example.apps.googleusercontent.com",
      clientSecretEnv: "GOOGLE_CLIENT_SECRET",
      scopes: [
        "openid",
        "email",
        "https://www.googleapis.com/auth/calendar.events.readonly",
      ],
      authorizationParams: { access_type: "offline", prompt: "consent" },
      identity: { idToken: true, subject: "sub" },
    });
    expect(ref.allow).toEqual({
      claims: { hd: "example.com", email_verified: true },
    });
  });

  it("holds the name of the variable with the client secret, and no secret", () => {
    const text = JSON.stringify(load(doc()));
    expect(text).toContain("GITHUB_CLIENT_SECRET");
    expect(problems(doc({ auth: auth({ clientSecret: "s3cret" }) }))).toEqual([
      "server.auth: unknown field 'clientSecret'",
    ]);
    expect(
      problems(
        doc({ auth: auth({ provider: { ...github(), clientSecret: "x" } }) }),
      ),
    ).toEqual(["server.auth.provider: unknown field 'clientSecret'"]);
  });

  it("resolves the store's path like any other store", () => {
    expect(load(doc()).store).toMatchObject({
      // Resolved from the directory of the file, as the platform writes paths.
      path: resolve(dirname(SOURCE), "store.db"),
      keyEnv: ["INSTANT_MCP_STORE_KEY"],
    });
  });
});

describe("who may sign in", () => {
  const allowing = (allow: unknown) =>
    doc({ auth: { ...auth(), allow } as Doc });

  it("is required: nobody is admitted by default", () => {
    expect(problems(doc({ auth: auth({ allow: undefined }) }))).toEqual([
      "server.auth.allow: is required",
    ]);
  });

  it("refuses a section that admits nobody", () => {
    expect(problems(allowing({}))).toEqual([
      "server.auth.allow: must say who may sign in: subjects, claims, or anyone: true. Nobody is admitted by default",
    ]);
    expect(problems(allowing(null))).toEqual([
      "server.auth.allow: must be a mapping with subjects, claims, or anyone: true",
    ]);
    expect(problems(allowing({ subjects: [] }))).toEqual([
      "server.auth.allow.subjects: must list at least one account id",
    ]);
    expect(problems(allowing({ claims: {} }))).toEqual([
      "server.auth.allow.claims: must name at least one claim",
    ]);
  });

  it("admits everyone only when that is written out", () => {
    expect(upstream(allowing({ anyone: true })).allow).toEqual({
      anyone: true,
    });
    for (const anyone of [false, "true", 1, null])
      expect(problems(allowing({ anyone }))).toEqual([
        "server.auth.allow.anyone: must be true; leave the field out to limit who may sign in",
      ]);
  });

  it("refuses anyone beside a limit, whichever way it would be read", () => {
    const message =
      "server.auth.allow.anyone: cannot be combined with subjects or claims: remove it to limit who may sign in, or remove them to admit everyone";
    expect(problems(allowing({ anyone: true, subjects: ["583231"] }))).toEqual([
      message,
    ]);
    expect(
      problems(allowing({ anyone: true, claims: { hd: "example.com" } })),
    ).toEqual([message]);
  });

  it("takes subjects and claims together", () => {
    expect(
      upstream(allowing({ subjects: ["42"], claims: { hd: "example.com" } }))
        .allow,
    ).toEqual({ subjects: ["42"], claims: { hd: "example.com" } });
  });

  it("takes an account id as a string only, and never twice", () => {
    expect(problems(allowing({ subjects: [583231] }))).toEqual([
      "server.auth.allow.subjects[0]: must be the provider's id for an account, written as a string (in quotes when it is a number)",
    ]);
    expect(problems(allowing({ subjects: [""] }))).toEqual([
      "server.auth.allow.subjects[0]: must not be empty",
    ]);
    expect(problems(allowing({ subjects: ["1", "1"] }))).toEqual([
      "server.auth.allow.subjects: must not name the same account id twice",
    ]);
  });

  it("takes a claim's value as a string, a number or a boolean", () => {
    expect(
      upstream(allowing({ claims: { hd: "example.com", level: 3, ok: false } }))
        .allow.claims,
    ).toEqual({ hd: "example.com", level: 3, ok: false });
    for (const value of [null, ["example.com"], { a: 1 }])
      expect(problems(allowing({ claims: { hd: value } }))).toEqual([
        "server.auth.allow.claims.hd: must be a string, a number, or true or false",
      ]);
  });

  it("does not drop a claim named __proto__ without a word", () => {
    const claims = JSON.parse(
      '{"hd":"example.com","__proto__":"x"}',
    ) as unknown;
    expect(problems(allowing({ claims }))).toContain(
      'server.auth.allow.claims["__proto__"]: is not a valid name',
    );
  });
});

describe("the two halves name each other", () => {
  it("refuses sign-in with a shared credential, or with none", () => {
    const message =
      "must be person with server.auth.type: upstream: each person calls the API with their own token, never with a shared credential";
    expect(problems(doc({ credentials: undefined }))).toEqual([
      `credentials: ${message}`,
    ]);
    expect(
      parseProblems(doc({ credentials: { type: "bearer", env: "API_TOKEN" } })),
    ).toEqual([`credentials.type: ${message}`]);
  });

  it.each([
    ["no server.auth", undefined],
    ["a shared token", { type: "bearer", env: "SERVER_TOKEN" }],
    [
      "an external identity provider",
      {
        type: "oauth",
        issuer: "https://login.example.com/",
        audience: "https://mcp.example.com/mcp",
      },
    ],
  ])("refuses a person's credential with %s", (_name, inbound) => {
    expect(problems(doc({ auth: inbound, store: undefined }))).toEqual([
      "credentials.type: person needs server.auth.type: upstream, which signs each person in and keeps their token; without it there is no person to call the API as",
    ]);
  });

  it("refuses the mode over stdio, where nobody signs in", () => {
    const message =
      "server.transport: must be http with server.auth.type: upstream: over stdio nobody signs in";
    expect(problems(doc({ server: { transport: "stdio" } }))).toEqual([
      message,
    ]);
    // stdio is also what a server section that names no transport means.
    expect(problems(doc({ server: { transport: undefined } }))).toEqual([
      message,
    ]);
  });

  it("refuses the mode without a store to keep each person's tokens in", () => {
    expect(problems(doc({ store: undefined }))).toEqual([
      "store: is required with server.auth.type: upstream: each person's tokens are kept there, encrypted",
    ]);
  });

  it("reports every missing half at once", () => {
    expect(
      problems(
        doc({
          credentials: undefined,
          store: undefined,
          server: { transport: "stdio" },
        }),
      ),
    ).toHaveLength(3);
  });

  // With a credential that names a variable, the loader checks the variable
  // is set; the pairing is reported first, so the answer does not depend on
  // the environment.
  function parseProblems(document: unknown): string[] {
    try {
      parseConfig(document, {
        source: SOURCE,
        env: { API_TOKEN: "an-upstream-token" },
      });
    } catch (error) {
      if (error instanceof ConfigError)
        return error.issues.map((issue) => `${issue.path}: ${issue.message}`);
      throw error;
    }
    return [];
  }
});

describe("the provider", () => {
  const providing = (provider: Doc, more: Doc = {}) =>
    doc({ auth: auth({ provider, ...more }) });
  const without = (source: Doc, ...keys: string[]) =>
    Object.fromEntries(
      Object.entries(source).filter(([key]) => !keys.includes(key)),
    );

  it("has an issuer, or both endpoints, and not both forms", () => {
    expect(
      problems(providing({ ...github(), issuer: "https://github.com" })),
    ).toEqual([
      "server.auth.provider: must have issuer, or authorizationEndpoint and tokenEndpoint, not both",
    ]);
    expect(problems(providing(without(github(), "tokenEndpoint")))).toEqual([
      "server.auth.provider.tokenEndpoint: is required, unless issuer is given",
    ]);
    expect(
      problems(
        providing(without(github(), "tokenEndpoint", "authorizationEndpoint")),
      ),
    ).toEqual([
      "server.auth.provider.authorizationEndpoint: is required, unless issuer is given",
      "server.auth.provider.tokenEndpoint: is required, unless issuer is given",
    ]);
  });

  it("reads the identity from an ID token or from an endpoint, one of them", () => {
    expect(
      problems(
        providing({
          ...google(),
          identity: {
            idToken: true,
            endpoint: "https://openidconnect.googleapis.com/v1/userinfo",
            subject: "sub",
          },
        }),
      ),
    ).toEqual([
      "server.auth.provider.identity: must have idToken or endpoint, not both",
    ]);
    expect(
      problems(providing({ ...github(), identity: { subject: "id" } })),
    ).toEqual([
      "server.auth.provider.identity.idToken: is required, unless endpoint is given",
    ]);
    expect(
      problems(
        providing({
          ...github(),
          identity: { endpoint: "https://api.github.com/user" },
        }),
      ),
    ).toEqual(["server.auth.provider.identity.subject: is required"]);
  });

  it("needs an issuer to verify an ID token against", () => {
    expect(
      problems(
        providing({
          ...github(),
          identity: { idToken: true, subject: "sub" },
        }),
      ),
    ).toEqual([
      "server.auth.provider.identity.idToken: needs provider.issuer: an ID token is verified against the issuer's keys",
    ]);
  });

  it("uses https, unless allowPrivateNetwork says otherwise", () => {
    const local = {
      ...github(),
      authorizationEndpoint: "http://127.0.0.1:9000/authorize",
      tokenEndpoint: "http://127.0.0.1:9000/token",
      revocationEndpoint: "http://127.0.0.1:9000/revoke",
      identity: { endpoint: "http://127.0.0.1:9000/user", subject: "id" },
    };
    const https =
      "must use https; plain http is accepted only with allowPrivateNetwork: true";
    expect(
      problems(providing(local, { publicUrl: "http://127.0.0.1:3000/mcp" })),
    ).toEqual([
      `server.auth.publicUrl: ${https}`,
      `server.auth.provider.authorizationEndpoint: ${https}`,
      `server.auth.provider.tokenEndpoint: ${https}`,
      `server.auth.provider.revocationEndpoint: ${https}`,
      `server.auth.provider.identity.endpoint: ${https}`,
    ]);
    expect(
      problems(
        providing(
          { ...google(), issuer: "http://127.0.0.1:9000" },
          { allow: { anyone: true } },
        ),
      ),
    ).toEqual([`server.auth.provider.issuer: ${https}`]);
    expect(
      upstream(
        providing(local, {
          publicUrl: "http://127.0.0.1:3000/mcp",
          allowPrivateNetwork: true,
        }),
      ).allowPrivateNetwork,
    ).toBe(true);
  });

  it.each([
    ["not a URL", "mcp.example.com/mcp", "must be an absolute https URL"],
    ["another scheme", "ftp://mcp.example.com/mcp", "must be an https URL"],
    [
      "credentials",
      "https://user:pw@mcp.example.com/mcp",
      "must not contain credentials",
    ],
    ["a query", "https://mcp.example.com/mcp?x=1", "must not contain a query"],
    [
      "a fragment",
      "https://mcp.example.com/mcp#x",
      "must not contain a fragment",
    ],
  ])("refuses a publicUrl with %s", (_name, publicUrl, message) => {
    expect(problems(doc({ auth: auth({ publicUrl }) }))).toEqual([
      `server.auth.publicUrl: ${message}`,
    ]);
  });

  it("does not quote a URL it refuses", () => {
    const secret = "pw-9f3c1a";
    const text = problems(
      doc({
        auth: auth({
          provider: {
            ...github(),
            tokenEndpoint: `https://client:${secret}@github.com/token`,
          },
        }),
      }),
    ).join("\n");
    expect(text).toBe(
      "server.auth.provider.tokenEndpoint: must not contain credentials",
    );
    expect(text).not.toContain(secret);
  });

  it.each([
    "client_id",
    "redirect_uri",
    "response_type",
    "scope",
    "state",
    "nonce",
    "code_challenge",
    "code_challenge_method",
    "STATE",
  ])("refuses the authorization parameter %s, which it sets itself", (name) => {
    expect(
      problems(
        providing({ ...github(), authorizationParams: { [name]: "x" } }),
      ),
    ).toEqual([
      `server.auth.provider.authorizationParams.${name}: is a parameter Instant MCP sets itself and cannot be given here`,
    ]);
  });

  it("takes other authorization parameters as text", () => {
    expect(
      problems(
        providing({ ...github(), authorizationParams: { prompt: true } }),
      ),
    ).toEqual([
      "server.auth.provider.authorizationParams.prompt: must be a string",
    ]);
    const params = JSON.parse('{"__proto__":"x"}') as unknown;
    expect(
      problems(providing({ ...github(), authorizationParams: params })),
    ).toContain(
      'server.auth.provider.authorizationParams["__proto__"]: is not a valid name',
    );
  });

  it("refuses a scope twice, a name with a line break and a secret variable that is not a name", () => {
    expect(
      problems(providing({ ...github(), scopes: ["repo", "repo"] })),
    ).toEqual([
      "server.auth.provider.scopes: must not name the same scope twice",
    ]);
    expect(problems(providing({ ...github(), name: "Git\nHub" }))).toEqual([
      "server.auth.provider.name: must not contain a line break or a control character, or begin or end with a space",
    ]);
    expect(
      problems(providing({ ...github(), clientSecretEnv: "not a name" })),
    ).toEqual([
      "server.auth.provider.clientSecretEnv: must be a valid environment variable name (letters, digits, _)",
    ]);
    expect(
      problems(providing({ ...github(), clientAuthentication: "basic" })),
    ).toEqual([]);
    expect(
      problems(providing({ ...github(), clientAuthentication: "jwt" })),
    ).toEqual([
      "server.auth.provider.clientAuthentication: must be 'basic' or 'body'",
    ]);
  });
});

describe("clients and tokens", () => {
  const client = (more: Doc = {}): Doc => ({
    clientId: "desktop-app",
    name: "Desktop app",
    redirectUris: ["http://127.0.0.1/callback"],
    ...more,
  });
  const withClients = (clients: unknown) => doc({ auth: auth({ clients }) });

  it("takes clients registered by hand and hosts for metadata documents", () => {
    const ref = upstream(
      withClients({
        registered: [client()],
        metadataDocumentHosts: ["claude.ai", "vscode.dev"],
      }),
    );
    expect(ref.clients).toEqual({
      registered: [
        {
          clientId: "desktop-app",
          name: "Desktop app",
          redirectUris: ["http://127.0.0.1/callback"],
        },
      ],
      metadataDocumentHosts: ["claude.ai", "vscode.dev"],
    });
  });

  it("has no client secret to give", () => {
    expect(
      problems(withClients({ registered: [client({ clientSecret: "x" })] })),
    ).toEqual([
      "server.auth.clients.registered[0]: unknown field 'clientSecret'",
    ]);
  });

  it("refuses a client without a redirect URI, and the same client twice", () => {
    expect(
      problems(withClients({ registered: [client({ redirectUris: [] })] })),
    ).toEqual([
      "server.auth.clients.registered[0].redirectUris: must list at least one redirect URI",
    ]);
    expect(problems(withClients({ registered: [client(), client()] }))).toEqual(
      ["server.auth.clients.registered: must not name the same clientId twice"],
    );
  });

  it.each([
    ["https://app.example.com/callback", undefined],
    ["http://127.0.0.1:8123/callback", undefined],
    ["http://[::1]/callback", undefined],
    ["http://localhost:3000/cb?x=1", undefined],
    [
      "http://app.example.com/callback",
      "must be an https URL, or an http URL on 127.0.0.1, [::1] or localhost",
    ],
    [
      "http://127.0.0.1.example.com/callback",
      "must be an https URL, or an http URL on 127.0.0.1, [::1] or localhost",
    ],
    [
      "javascript:alert(1)",
      "must be an https URL, or an http URL on 127.0.0.1, [::1] or localhost",
    ],
    [
      "myapp://callback",
      "must be an https URL, or an http URL on 127.0.0.1, [::1] or localhost",
    ],
    ["https://app.example.com/cb#x", "must not contain a fragment"],
    ["https://u:p@app.example.com/cb", "must not contain credentials"],
    ["/callback", "must be an absolute URL"],
  ])("the redirect URI %s: %s", (uri, problem) => {
    expect(redirectUriProblem(uri)).toBe(problem);
    expect(
      problems(withClients({ registered: [client({ redirectUris: [uri] })] })),
    ).toEqual(
      problem === undefined
        ? []
        : [`server.auth.clients.registered[0].redirectUris[0]: ${problem}`],
    );
  });

  it.each([
    "https://claude.ai",
    "claude.ai:443",
    "claude.ai/oauth",
    "Claude.ai",
    "*.claude.ai",
    "localhost",
  ])("refuses %s as a host for metadata documents", (host) => {
    expect(problems(withClients({ metadataDocumentHosts: [host] }))).toEqual([
      "server.auth.clients.metadataDocumentHosts[0]: must be a host name in lower case, without a scheme, a port or a path",
    ]);
  });

  it("refuses an empty list of hosts, which would read two ways", () => {
    expect(problems(withClients({ metadataDocumentHosts: [] }))).toEqual([
      "server.auth.clients.metadataDocumentHosts: must list at least one host; leave the field out to accept a document from any public host",
    ]);
  });

  it("bounds the lifetimes of the tokens it will issue", () => {
    const withTokens = (tokens: unknown) => doc({ auth: auth({ tokens }) });
    expect(
      upstream(withTokens({ accessTokenMinutes: 5, refreshTokenDays: 365 }))
        .tokens,
    ).toEqual({ accessTokenMinutes: 5, refreshTokenDays: 365 });
    expect(upstream(withTokens({ env: "CI_TOKEN" })).tokens).toEqual({
      accessTokenMinutes: 15,
      refreshTokenDays: 30,
      env: ["CI_TOKEN"],
    });
    // Its callers call nothing, so there is no write to allow.
    expect(
      problems(withTokens({ env: "CI_TOKEN", allowWrite: true })),
    ).toHaveLength(1);
    expect(problems(withTokens({ accessTokenMinutes: 4 }))).toEqual([
      "server.auth.tokens.accessTokenMinutes: must be at least 5",
    ]);
    expect(problems(withTokens({ accessTokenMinutes: 61 }))).toEqual([
      "server.auth.tokens.accessTokenMinutes: must be at most 60",
    ]);
    expect(problems(withTokens({ refreshTokenDays: 0 }))).toEqual([
      "server.auth.tokens.refreshTokenDays: must be greater than 0",
    ]);
    expect(problems(withTokens({ refreshTokenDays: 366 }))).toEqual([
      "server.auth.tokens.refreshTokenDays: must be at most 365 days",
    ]);
  });
});

describe("existing configurations", () => {
  it("say which types there are when the type is not one of them", () => {
    expect(problems(doc({ auth: { type: "proxy" } }))).toContain(
      "server.auth.type: type must be 'bearer', 'oauth' or 'upstream'",
    );
  });

  it("do not take a field of the new mode", () => {
    expect(
      problems({
        version: 1,
        api: { openapi: "./petstore.yaml", baseUrl: "https://api.example.com" },
        operations: { listPets: null },
        server: {
          auth: {
            type: "oauth",
            issuer: "https://login.example.com/",
            audience: "https://mcp.example.com/mcp",
            publicUrl: "https://mcp.example.com/mcp",
          },
        },
      }),
    ).toEqual(["server.auth: unknown field 'publicUrl'"]);
  });
});

describe("nothing serves the mode yet", () => {
  const ref = () => upstream(doc());

  it("stops when the client secret's variable has no value", async () => {
    for (const env of [{}, { GITHUB_CLIENT_SECRET: "" }]) {
      expect(() => requireUpstreamSecrets(ref(), env)).toThrow(
        "server.auth.provider.clientSecretEnv: environment variable GITHUB_CLIENT_SECRET is not set",
      );
      await expect(resolveInboundAuth(ref(), env)).rejects.toThrow(
        InboundAuthError,
      );
    }
    // An inherited member is not a variable.
    expect(() =>
      requireUpstreamSecrets(
        upstream(
          doc({
            auth: auth({
              provider: { ...github(), clientSecretEnv: "toString" },
            }),
          }),
        ),
        {},
      ),
    ).toThrow("environment variable toString is not set");
  });

  it("refuses to build a check for callers, and does not quote the secret", async () => {
    const secret = "client-secret-7d1e4b90";
    const refused = resolveInboundAuth(ref(), {
      GITHUB_CLIENT_SECRET: secret,
    });
    await expect(refused).rejects.toThrow(
      "server.auth.type: upstream is served by `instant-mcp serve` only",
    );
    await expect(refused).rejects.not.toThrow(secret);
  });

  it("gives no credential for a person, so a call fails closed", async () => {
    const provider = credentialProviderFor({ type: "person" }, {});
    await expect(
      provider.resolve({
        subject: "583231",
        signal: new AbortController().signal,
      }),
    ).resolves.toEqual({ unavailable: "not-obtained" });
    expect(provider.secrets({ subject: "583231" })).toEqual([]);
  });

  it("refuses to make the library's HTTP handler", async () => {
    const config = parseConfig(
      {
        ...doc(),
        api: { openapi: PETSTORE, baseUrl: "https://api.example.com" },
      },
      { source: SOURCE, env: {} },
    );
    const runtime = await createRuntime(config);
    await expect(
      createHttpHandler(runtime, {
        env: { GITHUB_CLIENT_SECRET: "x".repeat(40) },
      }),
    ).rejects.toThrow("is served by `instant-mcp serve` only");
  });
});

describe("the commands", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0))
      rmSync(dir, { recursive: true, force: true });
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

  function writeConfig(): string {
    const dir = mkdtempSync(join(tmpdir(), "instant-mcp-per-person-"));
    dirs.push(dir);
    const path = join(dir, "config.yaml");
    writeFileSync(
      path,
      [
        "version: 1",
        "api:",
        `  openapi: ${JSON.stringify(PETSTORE)}`,
        "  baseUrl: https://api.example.com",
        "operations:",
        "  listPets:",
        "credentials:",
        "  type: person",
        "server:",
        "  transport: http",
        "  port: 0",
        "  auth:",
        "    type: upstream",
        "    publicUrl: https://mcp.example.com/mcp",
        "    provider:",
        "      name: GitHub",
        "      authorizationEndpoint: https://github.com/login/oauth/authorize",
        "      tokenEndpoint: https://github.com/login/oauth/access_token",
        "      clientId: Iv23liEXAMPLE",
        "      clientSecretEnv: GITHUB_CLIENT_SECRET",
        "      identity:",
        "        endpoint: https://api.github.com/user",
        "        subject: id",
        "    allow:",
        '      subjects: ["583231"]',
        "store:",
        "  path: ./store.db",
        "  keyEnv: INSTANT_MCP_STORE_KEY",
        "",
      ].join("\n"),
    );
    return path;
  }

  const SECRET = "client-secret-0c55e2a7b1";

  async function cli(args: string[], env: Record<string, string> = {}) {
    const io = capture();
    const code = await run(args, io, { env });
    return { code, out: io.out, err: io.err };
  }

  it("validate accepts the file without any secret", async () => {
    const config = writeConfig();
    const text = await cli(["validate", "--config", config]);
    expect(text.code).toBe(0);
    expect(text.err).not.toContain("server.auth.type");
    const json = await cli(["validate", "--config", config, "--json"]);
    expect(json.code).toBe(0);
    const document = JSON.parse(json.out) as {
      ok: boolean;
      warnings: { code: string }[];
    };
    expect(document.ok).toBe(true);
    expect(document.warnings.map((warning) => warning.code)).not.toContain(
      "auth-mode-not-served",
    );
  });

  it("validate --check-credentials has nothing to ask for a person", async () => {
    const { code, out } = await cli([
      "validate",
      "--config",
      writeConfig(),
      "--check-credentials",
    ]);
    expect(code).toBe(0);
    expect(out).toContain("Credentials: each person's own token");
  });

  it("serve stops before it listens without the client secret, and without the key of the store", async () => {
    const config = writeConfig();
    const unset = await cli(["serve", "--config", config]);
    expect(unset.code).toBe(1);
    expect(unset.err).toContain(
      "instant-mcp serve: server.auth.provider.clientSecretEnv: environment variable GITHUB_CLIENT_SECRET is not set",
    );
    const set = await cli(["serve", "--config", config], {
      GITHUB_CLIENT_SECRET: SECRET,
    });
    expect(set.code).toBe(1);
    expect(set.err).toContain("INSTANT_MCP_STORE_KEY");
    expect(set.err).not.toContain("over http at");
    expect(set.err + set.out).not.toContain(SECRET);
  });

  it("serve --transport stdio is refused: nobody signs in over stdio", async () => {
    const { code, err } = await cli([
      "serve",
      "--config",
      writeConfig(),
      "--transport",
      "stdio",
    ]);
    expect(code).toBe(1);
    expect(err).toContain(
      "instant-mcp serve: credentials.type: person needs the HTTP transport",
    );
  });

  it("env refuses the file: no variable can state the mode", async () => {
    const { code, out, err } = await cli(["env", "--config", writeConfig()]);
    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toContain("cannot be expressed in environment variables");
    expect(err).toContain("server.auth.type: upstream: no variable states");
    expect(err).toContain("credentials.type: person");
  });

  it("connect reads the address and calls the sign-in OAuth", async () => {
    const { code, out } = await cli(["connect", "--config", writeConfig()]);
    expect(code).toBe(0);
    expect(out).toContain(
      "over http at https://mcp.example.com/mcp (from server.auth.publicUrl)",
    );
    expect(out).toContain(
      "Authentication: OAuth. A client sends the person to this server, which sends them on to GitHub to sign in.",
    );
  });
});
