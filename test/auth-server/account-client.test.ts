// What one account's sign-in needs of the OAuth client beyond per-person
// sign-in (specs/316-account-refresh-token): a client without a secret, the
// way the secret is sent, a token endpoint alone, a given redirect URI, and
// a sign-in that asks for no identity.
import { afterEach, describe, expect, it } from "vitest";
import {
  UpstreamClient,
  type OAuthProvider,
} from "../../src/auth-server/upstream.js";
import {
  startUpstreamProvider,
  type TestUpstreamProvider,
  type UpstreamProviderOptions,
} from "../helpers/upstream-provider.js";

const REDIRECT = "http://127.0.0.1:43117/oauth/callback";
const providers: TestUpstreamProvider[] = [];

afterEach(async () => {
  await Promise.all(providers.splice(0).map((p) => p.close()));
});

async function provider(options: UpstreamProviderOptions = {}) {
  const p = await startUpstreamProvider(options);
  providers.push(p);
  return p;
}

/** The provider's configuration without some of its members. */
function without(
  p: TestUpstreamProvider,
  ...names: (keyof OAuthProvider)[]
): OAuthProvider {
  return Object.fromEntries(
    Object.entries(p.auth().provider).filter(
      ([name]) => !names.includes(name as keyof OAuthProvider),
    ),
  ) as unknown as OAuthProvider;
}

async function signIn(p: TestUpstreamProvider, client: UpstreamClient) {
  const start = await client.begin();
  if ("problem" in start) throw new Error(JSON.stringify(start));
  const tokens = await client.exchange(await p.authorize(start.url), start);
  if ("problem" in tokens) throw new Error(JSON.stringify(tokens));
  return { start, tokens };
}

describe("the OAuth client of one account", () => {
  it.each<[string, UpstreamProviderOptions, Partial<OAuthProvider>]>([
    ["no secret", { clientAuthentication: "none" }, {}],
    ["no secret, OpenID", { clientAuthentication: "none", oidc: true }, {}],
    [
      "Basic, though the endpoints are written out",
      { clientAuthentication: "basic" },
      {
        clientAuthentication: "basic",
        clientSecretEnv: "UPSTREAM_CLIENT_SECRET",
      },
    ],
    [
      "the body, though the discovery document does not say so",
      { clientAuthentication: "body", oidc: true },
      {
        clientAuthentication: "body",
        clientSecretEnv: "UPSTREAM_CLIENT_SECRET",
      },
    ],
  ])("signs in, renews and revokes with %s", async (_, options, more) => {
    const p = await provider(options);
    const client = new UpstreamClient(
      {
        provider: { ...without(p, "clientSecretEnv", "identity"), ...more },
        allowPrivateNetwork: true,
        redirectUri: REDIRECT,
      },
      p.env,
    );
    const { start, tokens } = await signIn(p, client);
    const url = new URL(start.url);
    expect(url.searchParams.get("redirect_uri")).toBe(REDIRECT);
    // PKCE always. A nonce is for an ID token, which nobody reads here.
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(start.nonce).toBeUndefined();
    const renewed = await client.refresh(tokens.refreshToken ?? "");
    if ("problem" in renewed) throw new Error(JSON.stringify(renewed));
    expect(p.accepts(renewed.accessToken)).toBe(true);
    expect(
      await client.revoke(renewed.refreshToken ?? "", "refresh_token"),
    ).toBe(true);
    expect(client.secrets()).toEqual(
      more.clientSecretEnv === undefined ? [] : [p.clientSecret],
    );
  });

  it("still names the variable of a secret that is not set", async () => {
    const p = await provider();
    const client = new UpstreamClient(p.auth(), {});
    for (const answer of [
      await client.refresh("r"),
      await client.revoke("r", "refresh_token"),
    ])
      expect(answer).toMatchObject({
        problem: "secret-unset",
        env: "UPSTREAM_CLIENT_SECRET",
      });
    expect(p.tokenRequests()).toHaveLength(0);
  });

  it("renews with a token endpoint alone, and signs nobody in", async () => {
    const p = await provider();
    const full = new UpstreamClient(p.auth(), p.env);
    const { tokens } = await signIn(p, full);
    const client = new UpstreamClient(
      {
        provider: without(p, "authorizationEndpoint", "identity"),
        allowPrivateNetwork: true,
      },
      p.env,
    );
    expect(client.redirectUri).toBeUndefined();
    expect(await client.begin()).toEqual({
      step: "callback",
      problem: "not-configured",
    });
    expect(
      await client.exchange(new URLSearchParams({ state: "s", code: "c" }), {
        state: "s",
        codeVerifier: "v",
      }),
    ).toEqual({ step: "callback", problem: "not-configured" });
    expect(await client.refresh(tokens.refreshToken ?? "")).toHaveProperty(
      "accessToken",
    );
  });

  it("does not use the code when an identity is asked for and none is configured", async () => {
    const p = await provider();
    const client = new UpstreamClient(
      { ...p.auth(), provider: without(p, "identity") },
      p.env,
    );
    const start = await client.begin();
    if ("problem" in start) throw new Error(JSON.stringify(start));
    const back = await p.authorize(start.url);
    expect(await client.complete(back, start)).toEqual({
      step: "identity",
      problem: "not-configured",
    });
    expect(await client.exchange(back, start)).toHaveProperty("accessToken");
  });

  it("checks the state before anything else in the query", async () => {
    const p = await provider();
    const client = new UpstreamClient(p.auth(), p.env);
    const start = await client.begin();
    if ("problem" in start) throw new Error(JSON.stringify(start));
    const back = await p.authorize(start.url);
    back.set("state", "another");
    expect(await client.exchange(back, start)).toMatchObject({
      problem: "mismatch",
      what: "state",
    });
    expect(p.tokenRequests()).toHaveLength(0);
  });
});
