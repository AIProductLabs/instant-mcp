// OAuth access-token validation against a local authorization server:
// discovery, every accepted and refused token, and key refresh.
import { afterEach, describe, expect, it } from "vitest";
import {
  InboundAuthError,
  OAuthTokenAuth,
  type AuthDecision,
  type OAuthTokenAuthOptions,
} from "../../src/transport/index.js";
import { startServer } from "../executor/helpers.js";
import {
  hmacToken,
  startAuthServer,
  TEST_AUDIENCE,
  unsignedToken,
  type TestAuthServer,
  type TestAuthServerOptions,
} from "../helpers/auth-server.js";

const METADATA_URL =
  "https://mcp.example.test/.well-known/oauth-protected-resource/mcp";

const servers: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
});

async function authServer(
  options?: TestAuthServerOptions,
): Promise<TestAuthServer> {
  const server = await startAuthServer(options);
  servers.push(server);
  return server;
}

async function started(
  auth: TestAuthServer,
  options: Partial<OAuthTokenAuthOptions> = {},
): Promise<OAuthTokenAuth> {
  const check = new OAuthTokenAuth({
    issuer: auth.issuer,
    audience: TEST_AUDIENCE,
    allowPrivateNetwork: true,
    ...options,
  });
  await check.start();
  return check;
}

const bearer = (token: string) => `Bearer ${token}`;

function refused(decision: AuthDecision) {
  if (decision.ok) throw new Error("the token was accepted");
  return decision;
}

async function startError(options: OAuthTokenAuthOptions): Promise<string> {
  try {
    await new OAuthTokenAuth(options).start();
  } catch (error) {
    expect(error).toBeInstanceOf(InboundAuthError);
    return (error as Error).message;
  }
  throw new Error("start() did not fail");
}

describe("OAuthTokenAuth: an issuer that cannot be reached", () => {
  async function waiting(status: () => number) {
    const auth = await authServer();
    const said: string[] = [];
    let now = Date.now();
    let issuer = "";
    const front = await startServer((_req, res) => {
      res.statusCode = status();
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ issuer, jwks_uri: auth.jwksUri }));
    });
    servers.push(front);
    issuer = front.origin;
    const check = new OAuthTokenAuth({
      issuer,
      audience: TEST_AUDIENCE,
      allowPrivateNetwork: true,
      now: () => now,
      notify: (line) => said.push(line),
    });
    const token = bearer(await auth.sign({ iss: issuer }));
    return {
      check,
      token,
      front,
      said,
      later: (ms: number) => void (now += ms),
    };
  }

  it("refuses tokens, and tries again at most once a minute", async () => {
    let status = 503;
    const { check, token, front, said, later } = await waiting(() => status);
    expect(await check.startOrWait()).toContain("answered HTTP 503");
    const decision = refused(await check.authenticate(token));
    expect(decision.status).toBe(401);
    expect(decision.challenge).toContain(
      "the identity provider's keys are not loaded yet",
    );
    const asked = front.requests.length;
    status = 200;
    await Promise.all([
      check.authenticate(token),
      check.authenticate(bearer("made-up")),
    ]);
    expect(front.requests).toHaveLength(asked);
    later(60_000);
    expect((await check.authenticate(token)).ok).toBe(true);
    expect(said).toEqual([expect.stringContaining("are loaded")]);
  });

  it("says when what keeps the keys away changes, once", async () => {
    let status = 429;
    const { check, token, said, later } = await waiting(() => status);
    expect(await check.startOrWait()).toContain("answered HTTP 429");
    status = 404;
    for (let i = 0; i < 2; i++) {
      expect((await check.authenticate(token)).ok).toBe(false);
      later(60_000);
    }
    expect(said).toEqual([expect.stringContaining("answered HTTP 404")]);
  });

  it("waits for an address where nothing listens, and not for a wrong answer", async () => {
    const closed = await startServer((_req, res) => res.end());
    await closed.close();
    const options = { audience: TEST_AUDIENCE, allowPrivateNetwork: true };
    expect(
      await new OAuthTokenAuth({
        ...options,
        issuer: closed.origin,
      }).startOrWait(),
    ).toContain("cannot read the authorization server's metadata");

    const { check } = await waiting(() => 404);
    await expect(check.startOrWait()).rejects.toBeInstanceOf(InboundAuthError);
    const auth = await authServer();
    await expect(
      new OAuthTokenAuth({
        ...options,
        issuer: `${auth.issuer}/`,
      }).startOrWait(),
    ).rejects.toThrow("must be that value exactly");
  });
});

describe("OAuthTokenAuth: accepted tokens", () => {
  it("accepts a token for this audience and reports its subject", async () => {
    const auth = await authServer();
    const check = await started(auth);
    const token = await auth.sign();
    expect(await check.authenticate(bearer(token))).toEqual({
      ok: true,
      subject: "user-123",
      token,
    });
    // One download of the keys serves every later token.
    await check.authenticate(bearer(await auth.sign({ sub: "user-456" })));
    expect(auth.jwksRequests()).toBe(1);
  });

  // The subject may select the caller's upstream credential, so it is the
  // signed value and nothing else: subjects that differ only in what a log
  // line would drop, or beyond where one would be cut, stay different.
  it("reports the subject exactly as signed", async () => {
    const auth = await authServer();
    const check = await started(auth);
    const long = "u".repeat(300);
    const subjects = [
      "alice",
      "alice ",
      " alice",
      "ali  ce",
      "alice\n",
      "alice\u200b",
      `${long}1`,
      `${long}2`,
    ];
    const reported: unknown[] = [];
    for (const sub of subjects) {
      const decision = await check.authenticate(
        bearer(await auth.sign({ sub })),
      );
      reported.push(decision.ok ? decision.subject : decision);
    }
    expect(reported).toEqual(subjects);
    expect(new Set(reported).size).toBe(subjects.length);
  });

  it("reports no subject for one that is empty or not a string", async () => {
    const auth = await authServer();
    const check = await started(auth);
    for (const sub of ["", 42]) {
      const decision = await check.authenticate(
        bearer(await auth.sign({ sub })),
      );
      expect(decision).not.toHaveProperty("subject");
      expect(decision.ok).toBe(true);
    }
  });

  it("accepts RSA signatures, and an audience given as a list", async () => {
    const auth = await authServer({ alg: "RS256" });
    const check = await started(auth);
    const token = await auth.sign({
      aud: [TEST_AUDIENCE, `${auth.issuer}/userinfo`],
    });
    expect((await check.authenticate(bearer(token))).ok).toBe(true);
  });

  it("accepts a token without a subject, and one without a key id", async () => {
    const auth = await authServer();
    const check = await started(auth);
    const token = await auth.sign({ sub: null }, { kid: null });
    expect(await check.authenticate(bearer(token))).toEqual({
      ok: true,
      token,
    });
  });

  it("reads scopes from `scope` and from `scp`", async () => {
    const auth = await authServer();
    const check = await started(auth, {
      requiredScopes: ["mcp:tools", "mcp:read"],
    });
    for (const claims of [
      { scope: "openid mcp:read mcp:tools" },
      { scope: null, scp: ["mcp:tools", "mcp:read"] },
      { scope: null, scp: "mcp:tools mcp:read" },
    ]) {
      const decision = await check.authenticate(
        bearer(await auth.sign(claims)),
      );
      expect(decision.ok).toBe(true);
    }
  });
});

describe("OAuthTokenAuth: refused tokens", () => {
  it("answers 401 with a pointer to the metadata when there is no token", async () => {
    const auth = await authServer();
    const check = await started(auth);
    for (const header of [undefined, ""]) {
      expect(await check.authenticate(header)).toEqual({
        ok: false,
        status: 401,
        challenge: `Bearer resource_metadata="${METADATA_URL}"`,
      });
    }
    const scoped = await started(auth, { requiredScopes: ["mcp:tools", "b"] });
    expect(refused(await scoped.authenticate(undefined)).challenge).toBe(
      `Bearer scope="mcp:tools b", resource_metadata="${METADATA_URL}"`,
    );
  });

  it.each([
    ["another scheme", async () => "Basic dXNlcjpwYXNz", "not a bearer token"],
    ["not a JWT", async () => "Bearer not-a-jwt", "the token is not valid"],
    [
      "an expired token",
      (a: TestAuthServer) => a.sign({}, { expiresIn: -120 }).then(bearer),
      "the token has expired",
    ],
    [
      "a token without an expiry",
      (a: TestAuthServer) => a.sign({}, { expiresIn: null }).then(bearer),
      "the token is not valid",
    ],
    [
      "a token that is not valid yet",
      (a: TestAuthServer) =>
        a.sign({ nbf: Math.floor(Date.now() / 1000) + 600 }).then(bearer),
      "the token is not valid yet",
    ],
    [
      "another issuer",
      (a: TestAuthServer) =>
        a.sign({ iss: "https://other.example.test" }).then(bearer),
      "the token is from another issuer",
    ],
    [
      "the issuer with a trailing slash added",
      (a: TestAuthServer) => a.sign({ iss: `${a.issuer}/` }).then(bearer),
      "the token is from another issuer",
    ],
    [
      "another audience",
      (a: TestAuthServer) =>
        a.sign({ aud: "https://other.example.test/mcp" }).then(bearer),
      "the token was not issued for this server",
    ],
    [
      "no audience",
      (a: TestAuthServer) => a.sign({ aud: null }).then(bearer),
      "the token was not issued for this server",
    ],
    [
      "a signature from another key with the same key id",
      async (a: TestAuthServer) =>
        bearer(await a.sign({}, { key: await a.foreignKey(a.currentKey.kid) })),
      "the token's signature is not valid",
    ],
    [
      "a key the issuer does not publish",
      async (a: TestAuthServer) =>
        bearer(await a.sign({}, { key: await a.foreignKey("unknown") })),
      "the token was not signed with a key of the issuer",
    ],
    [
      "alg none",
      async (a: TestAuthServer) =>
        bearer(
          unsignedToken({ iss: a.issuer, aud: TEST_AUDIENCE, sub: "user-123" }),
        ),
      "the token's signing algorithm is not accepted",
    ],
    [
      "HMAC with the public key as the secret",
      async (a: TestAuthServer) => bearer(await hmacToken(a, {})),
      "the token's signing algorithm is not accepted",
    ],
    [
      "a payload changed after signing",
      async (a: TestAuthServer) => {
        const [header, , signature] = (await a.sign()).split(".");
        const payload = Buffer.from(
          JSON.stringify({
            iss: a.issuer,
            aud: TEST_AUDIENCE,
            sub: "admin",
            exp: Math.floor(Date.now() / 1000) + 300,
          }),
        ).toString("base64url");
        return bearer(`${header}.${payload}.${signature}`);
      },
      "the token's signature is not valid",
    ],
  ])("refuses %s with 401", async (_name, make, description) => {
    const auth = await authServer();
    const check = await started(auth);
    const header = await make(auth);
    const decision = refused(await check.authenticate(header));
    expect(decision.status).toBe(401);
    expect(decision.challenge).toBe(
      `Bearer error="invalid_token", error_description="${
        description === "not a bearer token"
          ? "the Authorization header is not a bearer token"
          : description
      }", resource_metadata="${METADATA_URL}"`,
    );
    // Nothing of the token is repeated.
    expect(decision.challenge).not.toContain(header.split(" ")[1]);
  });

  it("refuses a token without a required scope with 403, naming the scopes", async () => {
    const auth = await authServer();
    const check = await started(auth, {
      requiredScopes: ["mcp:tools", "mcp:admin"],
    });
    for (const claims of [
      { scope: "mcp:tools" },
      { scope: null },
      { scope: "mcp:tools mcp:administrator" },
    ]) {
      expect(await check.authenticate(bearer(await auth.sign(claims)))).toEqual(
        {
          ok: false,
          status: 403,
          challenge:
            'Bearer error="insufficient_scope", ' +
            'error_description="the token does not carry a required scope", ' +
            `scope="mcp:tools mcp:admin", resource_metadata="${METADATA_URL}"`,
        },
      );
    }
  });

  it("counts a broader scope as the scopes it implies, at any depth", async () => {
    const auth = await authServer();
    const check = await started(auth, {
      requiredScopes: ["mcp:tools", "mcp:read"],
      impliedScopes: {
        "mcp:admin": ["mcp:write"],
        "mcp:write": ["mcp:tools", "mcp:read"],
        // A ring must end, and must not grant anything by itself.
        "mcp:read": ["mcp:read", "mcp:list"],
        "mcp:list": ["mcp:read"],
      },
    });
    for (const scope of [
      "mcp:admin",
      "mcp:write",
      "mcp:tools mcp:read",
      "mcp:tools mcp:list",
    ]) {
      const token = await auth.sign({ scope });
      expect((await check.authenticate(bearer(token))).ok, scope).toBe(true);
    }
    // The other way round: a narrower scope does not imply a broader one.
    for (const scope of ["mcp:tools", "mcp:read", "mcp:other", ""]) {
      const decision = refused(
        await check.authenticate(bearer(await auth.sign({ scope }))),
      );
      expect(decision.status, scope).toBe(403);
      // The challenge names what is required, not the hierarchy.
      expect(decision.challenge).toContain('scope="mcp:tools mcp:read"');
    }
  });

  it("does not read the hierarchy for a scope named like an object member", async () => {
    const auth = await authServer();
    const check = await started(auth, {
      requiredScopes: ["mcp:tools"],
      impliedScopes: { "mcp:admin": ["mcp:tools"] },
    });
    for (const scope of ["constructor", "__proto__", "toString", "valueOf"]) {
      const token = await auth.sign({ scope });
      expect(
        refused(await check.authenticate(bearer(token))).status,
        scope,
      ).toBe(403);
    }
  });

  it("compares scopes by name when no hierarchy is configured", async () => {
    const auth = await authServer();
    const check = await started(auth, { requiredScopes: ["mcp:tools"] });
    const token = await auth.sign({ scope: "mcp:admin mcp" });
    expect(refused(await check.authenticate(bearer(token))).status).toBe(403);
  });

  it("checks the token before the scopes: a forged token is 401, not 403", async () => {
    const auth = await authServer();
    const check = await started(auth, { requiredScopes: ["mcp:admin"] });
    const forged = await auth.sign(
      { scope: "" },
      { key: await auth.foreignKey(auth.currentKey.kid) },
    );
    expect(refused(await check.authenticate(bearer(forged))).status).toBe(401);
  });

  it("allows a small clock difference and no more", async () => {
    const auth = await authServer();
    const check = await started(auth);
    const justExpired = await auth.sign({}, { expiresIn: -10 });
    expect((await check.authenticate(bearer(justExpired))).ok).toBe(true);
    const strict = await started(auth, { clockToleranceSeconds: 0 });
    expect((await strict.authenticate(bearer(justExpired))).ok).toBe(false);
  });
});

describe("OAuthTokenAuth: write scopes", () => {
  const WRITE_CHALLENGE =
    'Bearer error="insufficient_scope", ' +
    'error_description="the token does not carry a scope required for write operations", ' +
    `scope="mcp:tools mcp:write", resource_metadata="${METADATA_URL}"`;

  it("accepts a token without the write scope, with the challenge for a write", async () => {
    const auth = await authServer();
    const check = await started(auth, {
      requiredScopes: ["mcp:tools"],
      writeScopes: ["mcp:write"],
    });
    const token = await auth.sign();
    expect(await check.authenticate(bearer(token))).toEqual({
      ok: true,
      subject: "user-123",
      token,
      writeChallenge: WRITE_CHALLENGE,
    });
  });

  it("gives no challenge to a token that carries every write scope", async () => {
    const auth = await authServer();
    const check = await started(auth, {
      requiredScopes: ["mcp:tools"],
      writeScopes: ["mcp:write", "mcp:delete"],
    });
    const some = await check.authenticate(
      bearer(await auth.sign({ scope: "mcp:tools mcp:write" })),
    );
    expect(some).toMatchObject({ ok: true });
    expect(some).toHaveProperty("writeChallenge");
    const all = await check.authenticate(
      bearer(
        await auth.sign({ scp: ["mcp:tools", "mcp:delete", "mcp:write"] }),
      ),
    );
    expect(all).toMatchObject({ ok: true });
    expect(all).not.toHaveProperty("writeChallenge");
  });

  it("counts a broader scope as the write scope it implies", async () => {
    const auth = await authServer();
    const check = await started(auth, {
      requiredScopes: ["mcp:tools"],
      writeScopes: ["mcp:write"],
      impliedScopes: { "mcp:admin": ["mcp:tools", "mcp:write"] },
    });
    expect(
      await check.authenticate(bearer(await auth.sign({ scope: "mcp:admin" }))),
    ).not.toHaveProperty("writeChallenge");
  });

  it("still refuses a token without a required scope, naming the required scopes only", async () => {
    const auth = await authServer();
    const check = await started(auth, {
      requiredScopes: ["mcp:tools"],
      writeScopes: ["mcp:write"],
    });
    const decision = refused(
      await check.authenticate(bearer(await auth.sign({ scope: "mcp:write" }))),
    );
    expect(decision.status).toBe(403);
    expect(decision.challenge).toBe(
      'Bearer error="insufficient_scope", ' +
        'error_description="the token does not carry a required scope", ' +
        `scope="mcp:tools", resource_metadata="${METADATA_URL}"`,
    );
    // So does the challenge a caller without a token gets.
    expect(refused(await check.authenticate(undefined)).challenge).toBe(
      `Bearer scope="mcp:tools", resource_metadata="${METADATA_URL}"`,
    );
  });

  it("names the write scopes alone when no scope is required", async () => {
    const auth = await authServer();
    const check = await started(auth, { writeScopes: ["mcp:write"] });
    expect(
      await check.authenticate(bearer(await auth.sign({ scope: null }))),
    ).toMatchObject({
      ok: true,
      writeChallenge: expect.stringContaining('scope="mcp:write", ') as string,
    });
  });

  it("lists the write scopes in the metadata, after the required ones", () => {
    const check = new OAuthTokenAuth({
      issuer: "https://auth.example.com/",
      audience: "https://mcp.example.com/mcp",
      requiredScopes: ["mcp:tools"],
      writeScopes: ["mcp:write"],
    });
    expect(check.metadata.body["scopes_supported"]).toEqual([
      "mcp:tools",
      "mcp:write",
    ]);
  });
});

describe("OAuthTokenAuth: allow", () => {
  const FORBIDDEN = { ok: false, status: 403 };

  async function decide(
    allow: OAuthTokenAuthOptions["allow"],
    claims: Record<string, unknown>,
    options: Partial<OAuthTokenAuthOptions> = {},
  ): Promise<AuthDecision> {
    const auth = await authServer();
    const check = await started(auth, {
      ...options,
      ...(allow !== undefined && { allow }),
    });
    return check.authenticate(bearer(await auth.sign(claims)));
  }

  it("admits a listed subject, and refuses any other without a challenge", async () => {
    const allow = { subjects: ["auth0|a", "42"] };
    expect(await decide(allow, { sub: "auth0|a" })).toMatchObject({
      ok: true,
      subject: "auth0|a",
    });
    for (const sub of ["auth0|b", "auth0|A", "auth0|a ", "", 42, null])
      expect(await decide(allow, { sub }), String(sub)).toEqual(FORBIDDEN);
  });

  it.each([
    ["equal text", { org: "x" }, { org: "x" }, true],
    ["other text", { org: "x" }, { org: "y" }, false],
    ["another case", { org: "x" }, { org: "X" }, false],
    ["a missing claim", { org: "x" }, {}, false],
    ["true", { ok: true }, { ok: true }, true],
    ["true as text", { ok: true }, { ok: "true" }, false],
    ["a number", { level: 2 }, { level: 2 }, true],
    ["a number as text", { level: 2 }, { level: "2" }, false],
    ["every claim", { a: "1", b: "2" }, { a: "1", b: "2" }, true],
    ["one of two claims", { a: "1", b: "2" }, { a: "1" }, false],
    ["a list with it", { groups: "ops" }, { groups: ["dev", "ops"] }, true],
    ["a list without it", { groups: "ops" }, { groups: ["ops-x"] }, false],
    ["an empty list", { groups: "ops" }, { groups: [] }, false],
    ["a list of another type", { groups: 1 }, { groups: ["1"] }, false],
    ["a list in a list", { groups: "ops" }, { groups: [["ops"]] }, false],
    ["text that contains it", { groups: "ops" }, { groups: "dev ops" }, false],
    ["an object", { groups: "ops" }, { groups: { ops: true } }, false],
    ["an object member's name", { toString: "x" }, {}, false],
  ] as [string, Record<string, string | number | boolean>, object, boolean][])(
    "compares claims exactly: %s",
    async (_name, claims, token, admitted) => {
      const decision = await decide({ claims }, { ...token });
      expect(decision.ok).toBe(admitted);
      if (!admitted) expect(decision).toEqual(FORBIDDEN);
    },
  );

  it("needs both the subject and the claims when both are given", async () => {
    const allow = { subjects: ["a"], claims: { org: "x" } };
    expect((await decide(allow, { sub: "a", org: "x" })).ok).toBe(true);
    expect(await decide(allow, { sub: "b", org: "x" })).toEqual(FORBIDDEN);
    expect(await decide(allow, { sub: "a", org: "y" })).toEqual(FORBIDDEN);
  });

  it("admits everyone with anyone: true, and nobody with an empty section", async () => {
    expect((await decide({ anyone: true }, { sub: null })).ok).toBe(true);
    expect(await decide({}, {})).toEqual(FORBIDDEN);
    expect(await decide({ claims: {} }, {})).toEqual(FORBIDDEN);
  });

  it("does not ask a caller who is not admitted for a scope", async () => {
    const options = { requiredScopes: ["mcp:other"] };
    expect(await decide({ subjects: ["a"] }, { sub: "b" }, options)).toEqual(
      FORBIDDEN,
    );
    // One who is admitted still needs the scope.
    expect(
      refused(await decide({ subjects: ["a"] }, { sub: "a" }, options))
        .challenge,
    ).toContain('error="insufficient_scope"');
  });

  it("checks the token first: a forged or expired one is 401", async () => {
    const auth = await authServer();
    const check = await started(auth, { allow: { subjects: ["user-123"] } });
    for (const token of [
      await auth.sign({}, { key: await auth.foreignKey() }),
      await auth.sign({ sub: "b" }, { expiresIn: -120 }),
    ]) {
      const decision = refused(await check.authenticate(bearer(token)));
      expect(decision.status).toBe(401);
      expect(decision.challenge).toContain('error="invalid_token"');
    }
  });
});

describe("OAuthTokenAuth: protected resource metadata", () => {
  it("describes the resource, the issuer and the scopes", () => {
    const check = new OAuthTokenAuth({
      issuer: "https://auth.example.com/",
      audience: "https://mcp.example.com/mcp",
      requiredScopes: ["mcp:tools"],
    });
    expect(check.metadata).toEqual({
      paths: [
        "/.well-known/oauth-protected-resource",
        "/.well-known/oauth-protected-resource/mcp",
      ],
      body: {
        resource: "https://mcp.example.com/mcp",
        authorization_servers: ["https://auth.example.com/"],
        bearer_methods_supported: ["header"],
        scopes_supported: ["mcp:tools"],
      },
    });
    expect(check.metadataUrl).toBe(
      "https://mcp.example.com/.well-known/oauth-protected-resource/mcp",
    );
  });

  it("uses `resource` when the audience is not this server's URL", () => {
    const check = new OAuthTokenAuth({
      issuer: "https://auth.example.com",
      audience: "api://instant-mcp",
      resource: "https://mcp.example.com/",
    });
    expect(check.metadata.paths).toEqual([
      "/.well-known/oauth-protected-resource",
    ]);
    expect(check.metadata.body).toEqual({
      resource: "https://mcp.example.com/",
      authorization_servers: ["https://auth.example.com"],
      bearer_methods_supported: ["header"],
    });
    expect(check.metadataUrl).toBe(
      "https://mcp.example.com/.well-known/oauth-protected-resource",
    );
  });

  it.each([
    [{ issuer: "http://auth.example.com" }, "issuer must use https"],
    [{ issuer: "ftp://auth.example.com" }, "issuer must use https"],
    [{ issuer: "https://u:p@auth.example.com" }, "must not contain"],
    [{ issuer: "auth.example.com" }, "must be an absolute https URL"],
    [{ audience: "http://mcp.example.com/mcp" }, "resource must use https"],
    [{ audience: "api://instant-mcp" }, "resource must use https"],
  ])("refuses %j", (options, message) => {
    expect(
      () =>
        new OAuthTokenAuth({
          issuer: "https://auth.example.com",
          audience: "https://mcp.example.com/mcp",
          ...options,
        }),
    ).toThrow(message);
  });
});

describe("OAuthTokenAuth: discovery", () => {
  it.each([
    ["RFC 8414 metadata", {}],
    ["OpenID Connect discovery", { metadata: "oidc" }],
    ["an issuer with a trailing slash", { metadata: "oidc", suffix: "/" }],
    ["an issuer with a path (RFC 8414)", { path: "/tenant1" }],
    [
      "an issuer with a path (OpenID Connect, inserted)",
      { path: "/tenant1", metadata: "oidc-insert" },
    ],
    [
      "an issuer with a path (OpenID Connect, appended)",
      { path: "/tenant1", metadata: "oidc" },
    ],
  ] as const)("finds the keys through %s", async (_name, options) => {
    const auth = await authServer(options);
    const check = await started(auth);
    expect((await check.authenticate(bearer(await auth.sign()))).ok).toBe(true);
  });

  it("stops when the metadata names another issuer, and says which", async () => {
    const auth = await authServer({
      override: { issuer: "https://auth.example.test/" },
    });
    const message = await startError({
      issuer: auth.issuer,
      audience: TEST_AUDIENCE,
      allowPrivateNetwork: true,
    });
    expect(message).toContain('names the issuer "https://auth.example.test/"');
    expect(message).toContain("server.auth.issuer must be that value exactly");
    expect(auth.jwksRequests()).toBe(0);
  });

  it("stops when there is no metadata or no jwks_uri", async () => {
    const empty = await startServer((_req, res) => {
      res.statusCode = 404;
      res.end();
    });
    servers.push(empty);
    expect(
      await startError({
        issuer: empty.origin,
        audience: TEST_AUDIENCE,
        allowPrivateNetwork: true,
      }),
    ).toBe(
      "cannot read the authorization server's metadata: " +
        `${empty.origin}/.well-known/oauth-authorization-server: answered HTTP 404`,
    );
    expect(empty.requests.map((r) => r.url)).toEqual([
      "/.well-known/oauth-authorization-server",
      "/.well-known/openid-configuration",
    ]);

    const auth = await authServer({ override: { jwks_uri: undefined } });
    expect(
      await startError({
        issuer: auth.issuer,
        audience: TEST_AUDIENCE,
        allowPrivateNetwork: true,
      }),
    ).toContain("has no jwks_uri");
  });

  it("refuses a private address unless it is allowed", async () => {
    const auth = await authServer();
    // https, so only the address rule can refuse it; nothing is sent.
    const message = await startError({
      issuer: auth.issuer.replace("http:", "https:"),
      audience: TEST_AUDIENCE,
    });
    expect(message).toContain("private, loopback, link-local, or reserved");
    expect(message).toContain("server.auth.allowPrivateNetwork");
    expect(auth.server.requests).toHaveLength(0);
  });

  it("refuses keys served over plain http unless that is allowed", async () => {
    // The metadata is reached (the client is injected), the keys are not.
    const auth = await authServer();
    const { NodeHttpClient } = await import("../../src/executor/index.js");
    const loopback = new NodeHttpClient({ allowPrivateNetwork: true });
    const message = await startError({
      issuer: auth.issuer.replace("http:", "https:"),
      audience: TEST_AUDIENCE,
      httpClient: {
        send: (request) =>
          loopback.send({
            ...request,
            url: new URL(request.url.href.replace("https:", "http:")),
          }),
      },
    });
    expect(message).toContain("names the issuer");

    const plain = await authServer({
      override: { issuer: "https://issuer.example.test" },
    });
    const viaHttp = await startError({
      issuer: "https://issuer.example.test",
      audience: TEST_AUDIENCE,
      httpClient: {
        send: (request) =>
          loopback.send({
            ...request,
            url: new URL(request.url.pathname, plain.origin),
          }),
      },
    });
    expect(viaHttp).toContain("the issuer's jwks_uri must use https");
    expect(plain.jwksRequests()).toBe(0);
  });

  it("does not follow a redirect, and stops at the size limit", async () => {
    const target = await startServer((_req, res) => res.end("{}"));
    const redirecting = await startServer((_req, res) => {
      res.statusCode = 302;
      res.setHeader("location", `${target.origin}/elsewhere`);
      res.end();
    });
    servers.push(redirecting, target);
    expect(
      await startError({
        issuer: redirecting.origin,
        audience: TEST_AUDIENCE,
        allowPrivateNetwork: true,
      }),
    ).toContain("answered HTTP 302");
    expect(target.requests).toHaveLength(0);

    const huge = await startServer((_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ padding: "x".repeat(600 * 1024) }));
    });
    servers.push(huge);
    expect(
      await startError({
        issuer: huge.origin,
        audience: TEST_AUDIENCE,
        allowPrivateNetwork: true,
      }),
    ).toContain("is larger than 524288 bytes");
  });

  it("stops when the keys are not a key set", async () => {
    const notKeys = await startServer((_req, res) => res.end('{"keys":"no"}'));
    servers.push(notKeys);
    const other = await authServer({
      override: { jwks_uri: `${notKeys.origin}/jwks` },
    });
    expect(
      await startError({
        issuer: other.issuer,
        audience: TEST_AUDIENCE,
        allowPrivateNetwork: true,
      }),
    ).toBe(`server.auth: ${notKeys.origin}/jwks is not a JSON Web Key Set`);
  });
});

describe("OAuthTokenAuth: key refresh", () => {
  it("picks up a rotated key without a restart", async () => {
    const auth = await authServer();
    const check = await started(auth);
    const before = await auth.sign();
    expect((await check.authenticate(bearer(before))).ok).toBe(true);

    await auth.rotate();
    const after = await auth.sign({ sub: "after-rotation" });
    expect(await check.authenticate(bearer(after))).toMatchObject({
      ok: true,
      subject: "after-rotation",
    });
    expect(auth.jwksRequests()).toBe(2);
    // The old key is no longer published, so its tokens are refused.
    expect((await check.authenticate(bearer(before))).ok).toBe(false);
  });

  it("downloads the keys at most once per interval for unknown key ids", async () => {
    const auth = await authServer();
    let now = Date.now();
    const check = await started(auth, {
      now: () => now,
      minKeyRefreshMs: 60_000,
    });
    const forged = await Promise.all(
      [1, 2, 3, 4, 5].map(async (n) =>
        bearer(
          await auth.sign({}, { key: await auth.foreignKey(`fake-${n}`) }),
        ),
      ),
    );
    // Concurrent requests share one download; later ones cause none.
    const decisions = await Promise.all(
      forged.map((header) => check.authenticate(header)),
    );
    for (const header of forged)
      decisions.push(await check.authenticate(header));
    expect(decisions.every((d) => !d.ok)).toBe(true);
    expect(auth.jwksRequests()).toBe(2);

    // A real rotation inside the interval waits for it to pass.
    await auth.rotate();
    const rotated = bearer(await auth.sign());
    now += 59_000;
    expect((await check.authenticate(rotated)).ok).toBe(false);
    expect(auth.jwksRequests()).toBe(2);
    now += 2_000;
    expect((await check.authenticate(rotated)).ok).toBe(true);
    expect(auth.jwksRequests()).toBe(3);
  });

  it("downloads old keys again, so a withdrawn key stops being accepted", async () => {
    const auth = await authServer();
    let now = Date.now();
    const check = await started(auth, {
      now: () => now,
      maxKeyAgeMs: 10 * 60_000,
      // Expiry is not what this test is about.
      clockToleranceSeconds: 3_600,
    });
    const token = bearer(await auth.sign());
    expect((await check.authenticate(token)).ok).toBe(true);
    await auth.rotate();
    now += 9 * 60_000;
    expect((await check.authenticate(token)).ok).toBe(true);
    expect(auth.jwksRequests()).toBe(1);
    now += 2 * 60_000;
    expect((await check.authenticate(token)).ok).toBe(false);
    expect(auth.jwksRequests()).toBe(2);
  });

  it("keeps the keys it has when a download fails", async () => {
    const auth = await authServer();
    let now = Date.now();
    const check = await started(auth, {
      now: () => now,
      clockToleranceSeconds: 3_600,
    });
    const token = bearer(await auth.sign());
    await auth.close();
    now += 20 * 60_000;
    expect((await check.authenticate(token)).ok).toBe(true);
  });

  it("does not download anything for a request without a token", async () => {
    const auth = await authServer();
    let now = Date.now();
    const check = await started(auth, { now: () => now });
    now += 60 * 60_000;
    await check.authenticate(undefined);
    await check.authenticate("Basic abc");
    expect(auth.jwksRequests()).toBe(1);
  });
});
