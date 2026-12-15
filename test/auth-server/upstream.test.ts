// Instant MCP as the OAuth client of the upstream provider
// (specs/184-upstream-client), against the offline test provider: the
// authorization request, the exchange of the code with PKCE, who signed in
// (an identity endpoint, or a verified ID token), renewal and revocation,
// and what is checked in the provider's answers (specs/136, D-20). Nothing
// here needs outside network access.
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import type { UpstreamProvider } from "../../src/config/index.js";
import {
  describeUpstreamProblem,
  UpstreamClient,
  UPSTREAM_CALLBACK_PATH,
  type SignedIn,
  type SignInStart,
  type UpstreamProblem,
  type UpstreamTokens,
} from "../../src/auth-server/upstream.js";
import {
  startUpstreamProvider,
  TEST_PUBLIC_URL,
  type TestUpstreamProvider,
  type UpstreamProviderOptions,
} from "../helpers/upstream-provider.js";

const providers: TestUpstreamProvider[] = [];
afterEach(async () => {
  await Promise.all(providers.splice(0).map((p) => p.close()));
});

async function provider(options: UpstreamProviderOptions = {}) {
  const p = await startUpstreamProvider(options);
  providers.push(p);
  return p;
}

function started(value: SignInStart | UpstreamProblem): SignInStart {
  if ("problem" in value) throw new Error(JSON.stringify(value));
  return value;
}

function signedIn(value: SignedIn | UpstreamProblem): SignedIn {
  if ("problem" in value) throw new Error(JSON.stringify(value));
  return value;
}

function tokens(value: UpstreamTokens | UpstreamProblem): UpstreamTokens {
  if ("problem" in value) throw new Error(JSON.stringify(value));
  return value;
}

/** A whole sign-in: begin, the browser at the provider, complete. */
async function signIn(p: TestUpstreamProvider, client: UpstreamClient) {
  const start = started(await client.begin());
  const callback = await p.authorize(start.url);
  return { start, callback, result: await client.complete(callback, start) };
}

describe("the authorization request", () => {
  it("carries the client, the callback under publicUrl's origin, the scopes, a state and a PKCE challenge", async () => {
    const p = await provider();
    const client = new UpstreamClient(
      p.auth("https://mcp.example.test/some/path/mcp", {
        scopes: ["read", "write:things"],
        authorizationParams: { access_type: "offline", prompt: "consent" },
      }),
      p.env,
    );
    expect(client.redirectUri).toBe(
      `https://mcp.example.test${UPSTREAM_CALLBACK_PATH}`,
    );
    const start = started(await client.begin());
    const url = new URL(start.url);
    expect(`${url.origin}${url.pathname}`).toBe(`${p.origin}/authorize`);
    const query = Object.fromEntries(url.searchParams);
    expect(query).toEqual({
      access_type: "offline",
      prompt: "consent",
      response_type: "code",
      client_id: p.clientId,
      redirect_uri: client.redirectUri,
      scope: "read write:things",
      state: start.state,
      code_challenge: createHash("sha256")
        .update(start.codeVerifier)
        .digest("base64url"),
      code_challenge_method: "S256",
    });
    // 256 random bits each, and no nonce without an ID token.
    expect(Buffer.from(start.state, "base64url")).toHaveLength(32);
    expect(Buffer.from(start.codeVerifier, "base64url")).toHaveLength(32);
    expect(start.nonce).toBeUndefined();
    // The secret is in no address a browser is sent to.
    expect(start.url).not.toContain(p.clientSecret);
  });

  it("is new each time, and leaves out a scope parameter when no scope is configured", async () => {
    const p = await provider();
    const client = new UpstreamClient(p.auth(undefined, { scopes: [] }), p.env);
    const a = started(await client.begin());
    const b = started(await client.begin());
    expect(a.state).not.toBe(b.state);
    expect(a.codeVerifier).not.toBe(b.codeVerifier);
    expect(new URL(a.url).searchParams.has("scope")).toBe(false);
  });

  it("keeps a query the configured endpoint has, and its own parameters win", async () => {
    const p = await provider();
    const client = new UpstreamClient(
      p.auth(undefined, {
        authorizationEndpoint: `${p.origin}/authorize?tenant=a&state=fixed`,
      }),
      p.env,
    );
    const start = started(await client.begin());
    const query = new URL(start.url).searchParams;
    expect(query.get("tenant")).toBe("a");
    expect(query.getAll("state")).toEqual([start.state]);
  });

  it("sends no scope and no nonce that only the configured endpoint's query names", async () => {
    const p = await provider();
    const endpoint = `${p.origin}/authorize?tenant=a&scope=write&nonce=fixed`;
    const none = new UpstreamClient(
      p.auth(undefined, { scopes: [], authorizationEndpoint: endpoint }),
      p.env,
    );
    const query = new URL(started(await none.begin()).url).searchParams;
    expect(query.get("tenant")).toBe("a");
    expect(query.has("scope")).toBe(false);
    expect(query.has("nonce")).toBe(false);
    // And the configured scopes replace the endpoint's.
    const some = new UpstreamClient(
      p.auth(undefined, { scopes: ["read"], authorizationEndpoint: endpoint }),
      p.env,
    );
    expect(
      new URL(started(await some.begin()).url).searchParams.getAll("scope"),
    ).toEqual(["read"]);
  });
});

describe("a provider with written-out endpoints and an identity endpoint", () => {
  it("gives the person's tokens and identity, with the subject as a string", async () => {
    const p = await provider({ scopeSeparator: "," });
    p.person = { id: 583231, claims: { login: "octocat", site_admin: false } };
    let now = 1_000_000;
    const client = new UpstreamClient(
      p.auth(undefined, { scopes: ["repo", "gist"] }),
      p.env,
      { now: () => now },
    );
    const { result } = await signIn(p, client);
    const person = signedIn(result);
    expect(person.subject).toBe("583231");
    expect({ ...person.claims }).toEqual({
      id: 583231,
      login: "octocat",
      site_admin: false,
    });
    expect(person.tokens).toEqual({
      accessToken: expect.stringMatching(/^upstream-access-/) as string,
      refreshToken: expect.stringMatching(/^upstream-refresh-/) as string,
      obtainedAt: 1_000_000,
      expiresAt: 1_000_000 + 3_600_000,
      // GitHub separates scopes with commas.
      scopes: ["repo", "gist"],
    });
    expect(p.accepts(person.tokens.accessToken)).toBe(true);
    now += 1;

    // The secret was sent in the body, with the code and its verifier, to
    // the token endpoint and nowhere else.
    const [request] = p.tokenRequests("authorization_code");
    const form = new URLSearchParams(request?.body);
    expect(request?.headers.authorization).toBeUndefined();
    expect(form.get("client_secret")).toBe(p.clientSecret);
    expect(form.get("redirect_uri")).toBe(client.redirectUri);
    expect(request?.headers.accept).toBe("application/json");
    for (const other of p.server.requests.filter((r) => r.url !== "/token"))
      expect(JSON.stringify(other)).not.toContain(p.clientSecret);
  });

  it("counts a token's life from when it was asked for, and states none when the provider states none", async () => {
    const p = await provider({ expiresIn: null });
    const client = new UpstreamClient(p.auth(), p.env, { now: () => 5_000 });
    const person = signedIn((await signIn(p, client)).result);
    expect(person.tokens.expiresAt).toBeUndefined();
    expect(person.tokens.obtainedAt).toBe(5_000);

    const q = await provider({ expiresIn: "28800" });
    const other = new UpstreamClient(q.auth(), q.env, { now: () => 5_000 });
    expect(signedIn((await signIn(q, other)).result).tokens.expiresAt).toBe(
      5_000 + 28_800_000,
    );
  });

  it("keeps only scalar claims, and none that could reach an object's prototype", async () => {
    const p = await provider();
    p.person = {
      id: "u-1",
      claims: {
        plan: { name: "pro" },
        orgs: ["a"],
        nothing: null,
        level: 3,
        ["__proto__"]: "x",
        constructor: "y",
      },
    };
    const person = signedIn(
      (await signIn(p, new UpstreamClient(p.auth(), p.env))).result,
    );
    expect(Object.getPrototypeOf(person.claims)).toBeNull();
    expect({ ...person.claims }).toEqual({
      id: "u-1",
      level: 3,
      constructor: "y",
    });
  });

  it.each([
    ["a fraction", 1.5],
    ["an empty string", ""],
    ["an object", { id: 1 }],
    ["true", true],
    ["a string longer than a subject may be", "x".repeat(513)],
  ])("refuses an identity whose subject is %s", async (_, id) => {
    const p = await provider();
    p.person = { id: 1, claims: { id } };
    const { result } = await signIn(p, new UpstreamClient(p.auth(), p.env));
    expect(result).toEqual({ step: "identity", problem: "no-subject" });
  });

  it("refuses an identity that lacks the claim named as the subject", async () => {
    const p = await provider();
    const client = new UpstreamClient(
      p.auth(undefined, {
        identity: { endpoint: `${p.origin}/me`, subject: "toString" },
      }),
      p.env,
    );
    expect((await signIn(p, client)).result).toEqual({
      step: "identity",
      problem: "no-subject",
    });
  });

  it("says so when the identity endpoint does not answer with a JSON object", async () => {
    const p = await provider();
    const client = new UpstreamClient(
      p.auth(undefined, {
        identity: { endpoint: `${p.origin}/nothing-here`, subject: "id" },
      }),
      p.env,
    );
    expect((await signIn(p, client)).result).toEqual({
      step: "identity",
      problem: "status",
      status: 404,
    });
  });
});

describe("the provider's answer to the sign-in is checked (D-20)", () => {
  it("refuses a callback whose state is not the one sent, before anything is requested", async () => {
    const p = await provider();
    const client = new UpstreamClient(p.auth(), p.env);
    const mine = started(await client.begin());
    const theirs = started(await client.begin());
    // An attacker's code, with the attacker's state, in the victim's flow.
    const callback = await p.authorize(theirs.url);
    const before = p.server.requests.length;
    expect(await client.complete(callback, mine)).toEqual({
      step: "callback",
      problem: "mismatch",
      what: "state",
    });
    const none = new URLSearchParams({ code: callback.get("code") ?? "" });
    expect(await client.complete(none, mine)).toMatchObject({
      problem: "mismatch",
      what: "state",
    });
    expect(p.server.requests).toHaveLength(before);
  });

  it("sends the PKCE verifier, so a code is no use with another verifier", async () => {
    const p = await provider();
    const client = new UpstreamClient(p.auth(), p.env);
    const start = started(await client.begin());
    const callback = await p.authorize(start.url);
    // Whoever has the code but not what `begin` returned gets nothing.
    const result = await client.complete(callback, {
      state: start.state,
      codeVerifier: "another-verifier",
    });
    expect(result).toEqual({
      step: "token",
      problem: "refused",
      error: "invalid_grant",
      status: 400,
    });
    // And the code was spent by the attempt.
    expect(await client.complete(callback, start)).toMatchObject({
      problem: "refused",
    });
  });

  it("passes on an error by its code, and never its description or an odd code", async () => {
    const p = await provider();
    const client = new UpstreamClient(p.auth(), p.env);
    const start = started(await client.begin());
    const denied = new URLSearchParams({
      state: start.state,
      error: "access_denied",
      error_description: "SECRET-DESCRIPTION",
    });
    const result = await client.complete(denied, start);
    expect(result).toEqual({
      step: "callback",
      problem: "refused",
      error: "access_denied",
    });
    const odd = new URLSearchParams({
      state: start.state,
      error: "<script>alert(1)</script>",
    });
    expect(await client.complete(odd, start)).toEqual({
      step: "callback",
      problem: "refused",
    });
    expect(p.tokenRequests()).toHaveLength(0);
  });

  it("refuses a callback without a code", async () => {
    const p = await provider();
    const client = new UpstreamClient(p.auth(), p.env);
    const start = started(await client.begin());
    expect(
      await client.complete(new URLSearchParams({ state: start.state }), start),
    ).toEqual({ step: "callback", problem: "invalid-response" });
  });

  it("compares iss when the provider sends one, and requires it when the provider says it sends one", async () => {
    const p = await provider({ oidc: true, sendIss: true });
    const client = new UpstreamClient(p.auth(), p.env);
    const ok = await signIn(p, client);
    expect(ok.callback.get("iss")).toBe(p.issuer);
    expect(signedIn(ok.result).subject).toBe("583231");

    // A code from another provider, mixed into this flow.
    const start = started(await client.begin());
    const mixed = await p.authorize(start.url);
    mixed.set("iss", "https://attacker.example");
    const wrong = await client.complete(mixed, start);
    expect(wrong).toEqual({
      step: "callback",
      problem: "mismatch",
      what: "issuer",
    });
    const again = started(await client.begin());
    const stripped = await p.authorize(again.url);
    stripped.delete("iss");
    expect(await client.complete(stripped, again)).toMatchObject({
      problem: "mismatch",
      what: "issuer",
    });
    // Neither code was sent to the token endpoint.
    expect(p.tokenRequests()).toHaveLength(1);
  });

  it("reports an error the token endpoint states with HTTP 200", async () => {
    const p = await provider({ errorsWith200: true });
    const client = new UpstreamClient(p.auth(), p.env);
    const start = started(await client.begin());
    const callback = await p.authorize(start.url);
    await client.complete(callback, start);
    // The code is spent: the second exchange is an error, sent with 200.
    const result = await client.complete(callback, start);
    expect(result).toEqual({
      step: "token",
      problem: "refused",
      error: "invalid_grant",
      status: 200,
    });
    expect(JSON.stringify(result)).not.toContain("SECRET-DESCRIPTION");
  });

  it.each([
    ["no access token", { token_type: "bearer" }],
    [
      "a token type that cannot be sent",
      { access_token: "a", token_type: "mac" },
    ],
    ["an access token with a space", { access_token: "a b" }],
    [
      "a refresh token that is not text",
      { access_token: "a", refresh_token: 5 },
    ],
  ])("refuses a token response with %s", async (_, body) => {
    const p = await provider();
    const client = new UpstreamClient(p.auth(), p.env, {
      httpClient: {
        send: () =>
          Promise.resolve({
            status: 200,
            statusText: "OK",
            headers: {},
            body: new TextEncoder().encode(JSON.stringify(body)),
            truncated: false,
          }),
      },
    });
    expect(await client.refresh("r")).toEqual({
      step: "token",
      problem: "invalid-response",
    });
  });

  it("does not follow a redirect from the token endpoint, or read an answer that is not JSON", async () => {
    const p = await provider();
    const answers = [
      { status: 302, body: "" },
      { status: 200, body: "<html>" },
      { status: 200, body: "[]" },
    ];
    const sent: string[] = [];
    const client = new UpstreamClient(p.auth(), p.env, {
      httpClient: {
        send: (request) => {
          sent.push(request.url.toString());
          const answer = answers.shift() ?? { status: 500, body: "" };
          return Promise.resolve({
            status: answer.status,
            statusText: "",
            headers: { location: "https://elsewhere.example/token" },
            body: new TextEncoder().encode(answer.body),
            truncated: false,
          });
        },
      },
    });
    expect(await client.refresh("r")).toEqual({
      step: "token",
      problem: "status",
      status: 302,
    });
    expect(await client.refresh("r")).toMatchObject({
      problem: "invalid-response",
    });
    expect(await client.refresh("r")).toMatchObject({
      problem: "invalid-response",
    });
    expect(new Set(sent)).toEqual(new Set([`${p.origin}/token`]));
  });
});

describe("an OpenID provider", () => {
  it("reads its endpoints from the discovery document, sends the secret in Basic, and takes the identity from the verified ID token", async () => {
    const p = await provider({ oidc: true });
    p.person = {
      id: "google-sub-1",
      claims: { hd: "example.com", email_verified: true },
    };
    const client = new UpstreamClient(p.auth(), p.env);
    const { start, result } = await signIn(p, client);
    expect(Buffer.from(start.nonce ?? "", "base64url")).toHaveLength(32);
    expect(new URL(start.url).searchParams.get("nonce")).toBe(start.nonce);
    const person = signedIn(result);
    expect(person.subject).toBe("google-sub-1");
    expect(person.claims).toMatchObject({
      hd: "example.com",
      email_verified: true,
      sub: "google-sub-1",
    });
    const [request] = p.tokenRequests("authorization_code");
    expect(request?.headers.authorization).toBe(
      `Basic ${Buffer.from(`${p.clientId}:${p.clientSecret}`).toString("base64")}`,
    );
    expect(request?.body).not.toContain(p.clientSecret);
    // One discovery document and one key set, for this and the next sign-in.
    signedIn((await signIn(p, client)).result);
    const count = (path: string) =>
      p.server.requests.filter((r) => r.url === path).length;
    expect(count("/.well-known/openid-configuration")).toBe(1);
    expect(count("/jwks")).toBe(1);
  });

  it.each<[string, TestUpstreamProvider["idToken"], UpstreamProblem]>([
    [
      "signed with a key the provider does not publish",
      { foreignKey: true },
      { step: "identity", problem: "id-token" },
    ],
    [
      "that is not signed",
      { unsigned: true },
      { step: "identity", problem: "id-token" },
    ],
    [
      "of another issuer",
      { claims: { iss: "https://attacker.example" } },
      { step: "identity", problem: "id-token" },
    ],
    [
      "for another client",
      { claims: { aud: "another-client" } },
      { step: "identity", problem: "id-token" },
    ],
    [
      "for several clients that names another as the one it was issued to",
      { claims: { aud: ["instant-mcp-test-client", "other"], azp: "other" } },
      { step: "identity", problem: "id-token" },
    ],
    [
      "for several clients that names none",
      { claims: { aud: ["instant-mcp-test-client", "other"] } },
      { step: "identity", problem: "id-token" },
    ],
    [
      "that names another client as the one it was issued to",
      { claims: { azp: "other" } },
      { step: "identity", problem: "id-token" },
    ],
    [
      "that has expired",
      { expiresIn: -600 },
      { step: "identity", problem: "id-token" },
    ],
    [
      "with another sign-in's nonce",
      { claims: { nonce: "the-nonce-of-another-sign-in" } },
      { step: "identity", problem: "mismatch", what: "nonce" },
    ],
    [
      "without a nonce",
      { claims: { nonce: null } },
      { step: "identity", problem: "mismatch", what: "nonce" },
    ],
  ])("refuses an ID token %s", async (_, idToken, expected) => {
    const p = await provider({ oidc: true });
    p.idToken = idToken;
    const { result } = await signIn(p, new UpstreamClient(p.auth(), p.env));
    expect(result).toEqual(expected);
  });

  it("accepts an ID token for several clients that names this one", async () => {
    const p = await provider({ oidc: true });
    p.idToken = {
      claims: { aud: [p.clientId, "other"], azp: p.clientId },
    };
    const { result } = await signIn(p, new UpstreamClient(p.auth(), p.env));
    expect(signedIn(result).subject).toBe("583231");
  });

  it("refuses a sign-in whose answer has no ID token", async () => {
    const p = await provider({ oidc: true });
    const client = new UpstreamClient(p.auth(), p.env);
    const start = started(await client.begin());
    const callback = await p.authorize(start.url);
    // What `begin` returned, without the nonce: the answer is not checked
    // against anything, so it is refused.
    expect(
      await client.complete(callback, {
        state: start.state,
        codeVerifier: start.codeVerifier,
      }),
    ).toEqual({ step: "identity", problem: "id-token" });
  });

  it("downloads the keys again when the provider replaced its key, and not for every unknown key", async () => {
    const p = await provider({ oidc: true });
    let now = 0;
    const client = new UpstreamClient(p.auth(), p.env, { now: () => now });
    signedIn((await signIn(p, client)).result);
    const jwks = () =>
      p.server.requests.filter((r) => r.url === "/jwks").length;
    expect(jwks()).toBe(1);

    await p.rotateKey();
    // Too soon after the last download: refused without a request.
    now += 1_000;
    expect((await signIn(p, client)).result).toEqual({
      step: "identity",
      problem: "id-token",
    });
    expect(jwks()).toBe(1);
    now += 30_000;
    signedIn((await signIn(p, client)).result);
    expect(jwks()).toBe(2);
  });

  it("shares one download of the keys between sign-ins that need them at the same time", async () => {
    const p = await provider({ oidc: true });
    const { NodeHttpClient } =
      await import("../../src/executor/node-http-client.js");
    const http = new NodeHttpClient({ allowPrivateNetwork: true });
    // The keys are held back until the second sign-in has its tokens. From
    // there to asking for the keys it does no input or output, so a timer
    // fires only after it has joined the first one's download.
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let exchanges = 0;
    const client = new UpstreamClient(p.auth(), p.env, {
      httpClient: {
        send: async (request) => {
          if (request.url.pathname === "/jwks") await released;
          const response = await http.send(request);
          if (request.url.pathname === "/token" && ++exchanges === 2)
            setTimeout(release, 10);
          return response;
        },
      },
    });
    const [a, b] = await Promise.all([signIn(p, client), signIn(p, client)]);
    signedIn(a.result);
    signedIn(b.result);
    expect(p.server.requests.filter((r) => r.url === "/jwks")).toHaveLength(1);
  });

  it("downloads keys older than a quarter of an hour again, so a key replaced under the same key id is found", async () => {
    const p = await provider({ oidc: true });
    let now = 0;
    const client = new UpstreamClient(p.auth(), p.env, { now: () => now });
    signedIn((await signIn(p, client)).result);
    const jwks = () =>
      p.server.requests.filter((r) => r.url === "/jwks").length;

    // The key id is found among the keys held, so nothing says "unknown key".
    await p.rotateKey(true);
    now += 15 * 60_000 - 1;
    expect((await signIn(p, client)).result).toEqual({
      step: "identity",
      problem: "id-token",
    });
    expect(jwks()).toBe(1);
    now += 1;
    signedIn((await signIn(p, client)).result);
    expect(jwks()).toBe(2);

    // Keys that cannot be downloaded when they are due stay in use.
    const q = await provider({ oidc: true });
    let failing = false;
    const { NodeHttpClient } =
      await import("../../src/executor/node-http-client.js");
    const http = new NodeHttpClient({ allowPrivateNetwork: true });
    const flaky = new UpstreamClient(q.auth(), q.env, {
      now: () => now,
      httpClient: {
        send: (request) =>
          failing && request.url.pathname === "/jwks"
            ? Promise.reject(new Error("down"))
            : http.send(request),
      },
    });
    signedIn((await signIn(q, flaky)).result);
    failing = true;
    now += 15 * 60_000;
    signedIn((await signIn(q, flaky)).result);
  });

  it("takes a member named problem, in a discovery document or an identity, as what it is", async () => {
    // Nothing a provider sends is told apart from a failure by its members.
    const p = await provider({
      oidc: true,
      discovery: { problem: "none", step: "token" },
    });
    p.person = { id: "sub-7", claims: { problem: "custom value", step: 3 } };
    const person = signedIn(
      (await signIn(p, new UpstreamClient(p.auth(), p.env))).result,
    );
    expect(person.subject).toBe("sub-7");
    expect(person.claims).toMatchObject({ problem: "custom value", step: 3 });
    expect(person.tokens.accessToken).toMatch(/^upstream-access-/);

    const q = await provider();
    q.person = { id: 42, claims: { problem: "custom value" } };
    const other = signedIn(
      (await signIn(q, new UpstreamClient(q.auth(), q.env))).result,
    );
    expect(other.subject).toBe("42");
    expect({ ...other.claims }).toEqual({ id: 42, problem: "custom value" });
  });

  it("refuses a discovery document that names another issuer, or lacks an endpoint", async () => {
    const other = await provider({
      oidc: true,
      discovery: { issuer: "https://attacker.example" },
    });
    let now = 0;
    const client = new UpstreamClient(other.auth(), other.env, {
      now: () => now,
    });
    const bad = { step: "discovery", problem: "invalid-response" };
    expect(await client.begin()).toEqual(bad);
    // Not asked again at once.
    expect(await client.refresh("r")).toEqual(bad);
    expect(
      other.server.requests.filter((r) => r.url.startsWith("/.well-known/")),
    ).toHaveLength(1);
    now += 30_000;
    expect(await client.begin()).toEqual(bad);
    expect(
      other.server.requests.filter((r) => r.url.startsWith("/.well-known/")),
    ).toHaveLength(2);

    for (const discovery of [
      { token_endpoint: undefined },
      { authorization_endpoint: 5 },
      { jwks_uri: "not a url" },
      { token_endpoint: "https://user:pass@id.example/token" },
    ]) {
      const p = await provider({ oidc: true, discovery });
      expect(await new UpstreamClient(p.auth(), p.env).begin()).toEqual(bad);
    }
  });

  it("refuses an endpoint on plain http unless the operator allowed it", async () => {
    const p = await provider({ oidc: true });
    const client = new UpstreamClient(
      { ...p.auth(), allowPrivateNetwork: false },
      p.env,
      // A client that would connect: the URL is refused before it is asked.
      {
        httpClient: {
          send: () => Promise.reject(new Error("must not be asked")),
        },
      },
    );
    expect(await client.begin()).toEqual({
      step: "discovery",
      problem: "not-configured",
    });
  });

  it("reads the discovery document again after an hour, and keeps the endpoints it has when that fails", async () => {
    const p = await provider({ oidc: true });
    let now = 0;
    const client = new UpstreamClient(p.auth(), p.env, { now: () => now });
    const documents = () =>
      p.server.requests.filter((r) => r.url.startsWith("/.well-known/")).length;
    started(await client.begin());
    now += 60 * 60_000 - 1;
    started(await client.begin());
    expect(documents()).toBe(1);
    now += 1;
    // Two at once share one request.
    await Promise.all([client.begin(), client.begin()]);
    expect(documents()).toBe(2);

    await p.close();
    now += 60 * 60_000;
    expect(started(await client.begin()).url).toContain(
      `${p.origin}/authorize`,
    );
    expect(started(await client.begin()).url).toContain(
      `${p.origin}/authorize`,
    );
  });

  it("sends the secret in the body to a provider that takes it only there", async () => {
    const p = await provider({
      oidc: true,
      discovery: {
        token_endpoint_auth_methods_supported: ["client_secret_post"],
      },
    });
    const client = new UpstreamClient(p.auth(), p.env);
    // This test provider wants Basic, so it refuses: what matters is how
    // the request was made.
    await client.refresh("anything");
    const [request] = p.tokenRequests("refresh_token");
    expect(request?.headers.authorization).toBeUndefined();
    expect(new URLSearchParams(request?.body).get("client_secret")).toBe(
      p.clientSecret,
    );
  });
});

describe("answers that cannot be used", () => {
  it("refuses a token response that was cut off, and takes scopes that are not text as not stated", async () => {
    const p = await provider();
    const answers = [
      { truncated: true, body: { access_token: "a" } },
      { truncated: false, body: { access_token: "a", scope: ["read"] } },
    ];
    const client = new UpstreamClient(p.auth(), p.env, {
      now: () => 7,
      httpClient: {
        send: () => {
          const answer = answers.shift();
          return Promise.resolve({
            status: 200,
            statusText: "OK",
            headers: {},
            body: new TextEncoder().encode(JSON.stringify(answer?.body)),
            truncated: answer?.truncated ?? false,
          });
        },
      },
    });
    expect(await client.refresh("r")).toEqual({
      step: "token",
      problem: "invalid-response",
    });
    expect(await client.refresh("r")).toEqual({
      accessToken: "a",
      obtainedAt: 7,
    });
  });

  it("keeps a bounded number of claims", async () => {
    const p = await provider();
    p.person = {
      id: 1,
      claims: Object.fromEntries(
        Array.from({ length: 300 }, (_, i) => [`claim${i}`, i]),
      ),
    };
    const person = signedIn(
      (await signIn(p, new UpstreamClient(p.auth(), p.env))).result,
    );
    expect(Object.keys(person.claims)).toHaveLength(200);
  });

  it("says so when the revocation endpoint cannot be reached, or a sign-in is completed while the provider is down", async () => {
    const p = await provider({ oidc: true });
    const client = new UpstreamClient(p.auth(), p.env);
    const fresh = new UpstreamClient(p.auth(), p.env);
    const start = started(await client.begin());
    const callback = await p.authorize(start.url);
    await p.close();
    expect(await client.revoke("t", "access_token")).toEqual({
      step: "revocation",
      problem: "unreachable",
      code: "network",
    });
    // A server that started after the provider went down knows no endpoint.
    expect(await fresh.complete(callback, start)).toEqual({
      step: "discovery",
      problem: "unreachable",
      code: "network",
    });
  });

  it("refuses a sign-in with an ID token when the provider publishes no keys, or keys that are not keys", async () => {
    const none = await provider({
      oidc: true,
      discovery: { jwks_uri: undefined },
    });
    expect(
      (await signIn(none, new UpstreamClient(none.auth(), none.env))).result,
    ).toEqual({ step: "keys", problem: "not-configured" });

    for (const jwks of ["/me", "/.well-known/openid-configuration"]) {
      // /me answers 401 without a token; the discovery document is JSON
      // and not a key set.
      const p = await provider({ oidc: true });
      const q = await provider({
        oidc: true,
        discovery: { jwks_uri: `${p.origin}${jwks}` },
      });
      expect(
        (await signIn(q, new UpstreamClient(q.auth(), q.env))).result,
      ).toEqual({ step: "keys", problem: "invalid-response" });
    }
  });

  it("downloads the keys once for sign-ins that finish together", async () => {
    const p = await provider({ oidc: true });
    const client = new UpstreamClient(p.auth(), p.env);
    const starts = [
      started(await client.begin()),
      started(await client.begin()),
    ];
    const callbacks = await Promise.all(starts.map((s) => p.authorize(s.url)));
    const results = await Promise.all(
      starts.map((s, i) =>
        client.complete(callbacks[i] ?? new URLSearchParams(), s),
      ),
    );
    for (const result of results)
      expect(signedIn(result).subject).toBe("583231");
    expect(p.server.requests.filter((r) => r.url === "/jwks")).toHaveLength(1);
  });

  it("names no endpoint for a provider configured with neither an issuer nor endpoints", async () => {
    const p = await provider();
    const client = new UpstreamClient(
      p.auth(undefined, {
        authorizationEndpoint: "not a url",
        identity: { endpoint: "ftp://id.example/me", subject: "id" },
      }),
      p.env,
    );
    expect(await client.begin()).toEqual({
      step: "discovery",
      problem: "not-configured",
    });
    const odd = new UpstreamClient(
      p.auth(undefined, {
        identity: { endpoint: "ftp://id.example/me", subject: "id" },
      }),
      p.env,
    );
    expect((await signIn(p, odd)).result).toEqual({
      step: "identity",
      problem: "not-configured",
    });
  });
});

describe("renewal", () => {
  it("gives new tokens, and the new refresh token of a provider that rotates", async () => {
    const p = await provider();
    const client = new UpstreamClient(p.auth(), p.env);
    const first = signedIn((await signIn(p, client)).result).tokens;
    const second = tokens(await client.refresh(first.refreshToken ?? ""));
    expect(second.accessToken).not.toBe(first.accessToken);
    expect(second.refreshToken).not.toBe(first.refreshToken);
    // GitHub: "that refresh token and the old user access token will no longer work".
    expect(p.accepts(first.accessToken)).toBe(false);
    expect(await client.refresh(first.refreshToken ?? "")).toEqual({
      step: "token",
      problem: "refused",
      error: "invalid_grant",
      status: 400,
    });
  });

  it("gives no refresh token when the provider does not rotate", async () => {
    const p = await provider({ rotate: false });
    const client = new UpstreamClient(p.auth(), p.env);
    const first = signedIn((await signIn(p, client)).result).tokens;
    const second = tokens(await client.refresh(first.refreshToken ?? ""));
    expect(second.refreshToken).toBeUndefined();
    expect(p.accepts(first.accessToken)).toBe(true);
    expect(p.accepts(second.accessToken)).toBe(true);
  });

  it("names the variable when the client secret is not set, and asks nothing", async () => {
    const p = await provider();
    for (const env of [{}, { UPSTREAM_CLIENT_SECRET: "" }]) {
      const client = new UpstreamClient(p.auth(), env);
      expect(client.secrets()).toEqual([]);
      expect(await client.refresh("r")).toEqual({
        step: "token",
        problem: "secret-unset",
        env: "UPSTREAM_CLIENT_SECRET",
      });
      expect(await client.revoke("r", "refresh_token")).toEqual({
        step: "revocation",
        problem: "secret-unset",
        env: "UPSTREAM_CLIENT_SECRET",
      });
    }
    // An inherited member is not a value of the variable.
    const inherited = Object.create({
      UPSTREAM_CLIENT_SECRET: "inherited",
    }) as Record<string, string>;
    expect(new UpstreamClient(p.auth(), inherited).secrets()).toEqual([]);
    expect(p.server.requests).toHaveLength(0);
    expect(new UpstreamClient(p.auth(), p.env).secrets()).toEqual([
      p.clientSecret,
    ]);
  });

  it("does not reach a private address unless the operator allowed it", async () => {
    const p = await provider();
    // The real HTTP client, with the address guard on: the provider is on
    // loopback. `https` is not what refuses it; the address is.
    const auth = p.auth(undefined, {
      tokenEndpoint: `${p.origin.replace("http:", "https:")}/token`,
      authorizationEndpoint: `${p.origin.replace("http:", "https:")}/authorize`,
    });
    const client = new UpstreamClient(
      { ...auth, allowPrivateNetwork: false },
      p.env,
    );
    expect(await client.refresh("r")).toEqual({
      step: "token",
      problem: "unreachable",
      code: "blocked-destination",
    });
    expect(p.server.requests).toHaveLength(0);
  });

  it("says when the provider cannot be reached", async () => {
    const p = await provider();
    const client = new UpstreamClient(p.auth(), p.env);
    await p.close();
    expect(await client.refresh("r")).toEqual({
      step: "token",
      problem: "unreachable",
      code: "network",
    });
    const odd = new UpstreamClient(p.auth(), p.env, {
      httpClient: { send: () => Promise.reject(new Error("boom")) },
    });
    expect(await odd.refresh("r")).toMatchObject({ code: "network" });
  });
});

describe("revocation", () => {
  it("presents the token to the revocation endpoint, with the client's secret", async () => {
    const p = await provider();
    const client = new UpstreamClient(p.auth(), p.env);
    expect(client.canRevoke).toBe(true);
    const first = signedIn((await signIn(p, client)).result).tokens;
    expect(await client.revoke(first.refreshToken ?? "", "refresh_token")).toBe(
      true,
    );
    expect(p.revoked).toEqual([first.refreshToken]);
    expect(p.accepts(first.accessToken)).toBe(false);
    const request = p.server.requests.find((r) => r.url === "/revoke");
    expect(Object.fromEntries(new URLSearchParams(request?.body))).toEqual({
      token: first.refreshToken,
      token_type_hint: "refresh_token",
      client_id: p.clientId,
      client_secret: p.clientSecret,
    });
  });

  it("says so when the provider has no such endpoint, or refuses", async () => {
    const p = await provider();
    const without = Object.fromEntries(
      Object.entries(p.auth().provider).filter(
        ([name]) => name !== "revocationEndpoint",
      ),
    ) as unknown as UpstreamProvider;
    const none = new UpstreamClient({ ...p.auth(), provider: without }, p.env);
    expect(none.canRevoke).toBe(false);
    expect(await none.revoke("t", "access_token")).toEqual({
      step: "revocation",
      problem: "not-configured",
    });

    const wrong = new UpstreamClient(p.auth(), {
      UPSTREAM_CLIENT_SECRET: "not-the-secret",
    });
    expect(await wrong.revoke("t", "access_token")).toEqual({
      step: "revocation",
      problem: "refused",
      error: "invalid_client",
      status: 401,
    });
    const missing = new UpstreamClient(
      p.auth(undefined, { revocationEndpoint: `${p.origin}/gone` }),
      p.env,
    );
    expect(await missing.revoke("t", "access_token")).toEqual({
      step: "revocation",
      problem: "status",
      status: 404,
    });
  });
});

describe("what a problem is called", () => {
  const cases: readonly UpstreamProblem[] = [
    { step: "token", problem: "secret-unset", env: "UPSTREAM_CLIENT_SECRET" },
    { step: "token", problem: "unreachable", code: "blocked-destination" },
    { step: "discovery", problem: "unreachable", code: "timeout" },
    { step: "keys", problem: "unreachable", code: "network" },
    { step: "token", problem: "status", status: 503 },
    { step: "identity", problem: "invalid-response" },
    { step: "token", problem: "refused", error: "invalid_grant", status: 400 },
    { step: "callback", problem: "refused" },
    { step: "callback", problem: "mismatch", what: "state" },
    { step: "callback", problem: "mismatch", what: "issuer" },
    { step: "identity", problem: "mismatch", what: "nonce" },
    { step: "identity", problem: "id-token" },
    { step: "identity", problem: "no-subject" },
    { step: "revocation", problem: "not-configured" },
  ];

  it("is one line of fixed text for each, with nothing the provider wrote but a status and an error code", () => {
    const lines = cases.map((c) => describeUpstreamProblem(c, "Example ID"));
    expect(lines).toMatchInlineSnapshot(`
      [
        "the client secret is not available (environment variable UPSTREAM_CLIENT_SECRET is unset or empty)",
        "the address of Example ID's token endpoint is private, loopback, link-local, or reserved; set server.auth.allowPrivateNetwork to allow it",
        "Example ID's discovery document did not answer in time",
        "Example ID's keys could not be reached (network)",
        "Example ID's token endpoint answered HTTP 503",
        "Example ID's identity endpoint gave an answer that cannot be used",
        "Example ID's token endpoint refused the request (invalid_grant)",
        "Example ID answered the sign-in with an error",
        "the answer to the sign-in does not carry the state that was sent",
        "the answer to the sign-in does not name Example ID as its issuer",
        "the ID token does not carry the nonce that was sent",
        "Example ID gave no ID token that verifies against its keys, issuer and this client",
        "the identity Example ID gave has no usable value for the claim named by server.auth.provider.identity.subject",
        "the configuration names no revocation endpoint for Example ID",
      ]
    `);
    expect(new Set(lines).size).toBe(lines.length);
  });
});

describe("the address the tests sign in at", () => {
  it("is the one the test provider configures", () => {
    expect(TEST_PUBLIC_URL).toBe("https://mcp.example.test/mcp");
  });
});
