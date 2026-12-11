// One test per defense, D-01 to D-20 (specs/136-per-person-upstream,
// "Defenses"; specs/185-authorization-server). Each is written as the
// attack: it does what the attacker does and asserts the refusal, and each
// was seen to fail with its defense taken out
// (specs/185-authorization-server/checklist.md). The server runs on the
// real HTTP transport and the real encrypted store; the upstream provider,
// the browser and the MCP client are scripted and on loopback.
import { decodeJwt, SignJWT, generateKeyPair } from "jose";
import { readFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthorizationServer } from "../../src/auth-server/server.js";
import { PersonStore } from "../../src/auth-server/store.js";
import {
  FileSecretStore,
  generateStoreKey,
  readStoreKeys,
  StoreError,
} from "../../src/store/index.js";
import {
  approve,
  closeHarnesses,
  codeOf,
  csrfOf,
  DOCUMENT_CLIENT,
  PUBLIC_ORIGIN,
  PUBLIC_URL,
  REGISTERED_CLIENT,
  REGISTERED_REDIRECT,
  signIn,
  startHarness,
  tokensOf,
  type Harness,
  type Page,
} from "../helpers/sign-in.js";

afterEach(async () => {
  vi.useRealTimers();
  await closeHarnesses();
});

const MINUTE = 60_000;

/** Requests the offline provider got at its authorization and token endpoints. */
function providerSignIns(h: Harness): number {
  return h.provider.server.requests.filter(
    (r) => r.url.startsWith("/authorize") || r.url.startsWith("/token"),
  ).length;
}

/** A page that tells the person something and sends them nowhere. */
function expectRefusalPage(page: Page, status: number): void {
  expect(page.status).toBe(status);
  expect(page.location).toBeUndefined();
  expect(page.headers.get("content-type")).toContain("text/html");
}

/** The browser at the consent page of a new authorization request. */
async function atConsent(h: Harness, client = h.client()) {
  const browser = h.browser();
  const start = await browser.get(client.authorizeUrl());
  expect(start.status).toBe(303);
  const url = start.location ?? "";
  expect(url).toContain(`${PUBLIC_ORIGIN}/oauth/consent/`);
  const consent = await browser.get(url);
  expect(consent.status).toBe(200);
  return { browser, client, start, url, consent };
}

describe("D-01: consent comes before the upstream provider", () => {
  it("answers an authorization request with the consent page, and sends nobody to the provider until the form is approved", async () => {
    const h = await startHarness();
    // The attacker's link: a valid authorization request, opened by a
    // person who is already signed in at the provider and would be sent
    // straight through it.
    const { browser, url, start, consent } = await atConsent(h);
    for (const page of [start, consent])
      expect(page.location ?? "").not.toContain(h.provider.origin);
    expect(browser.cookie("-state")).toBeUndefined();
    expect(providerSignIns(h)).toBe(0);

    // Looking at the page again, or answering no, does not go there either.
    await browser.get(url);
    const fresh = await browser.get(url);
    const denied = await browser.post(url, {
      csrf: csrfOf(fresh),
      decision: "deny",
    });
    expect(denied.location ?? "").not.toContain(h.provider.origin);
    expect(browser.cookie("-state")).toBeUndefined();
    expect(providerSignIns(h)).toBe(0);

    // Only an approved form does.
    const next = await atConsent(h);
    const allowed = await next.browser.post(next.url, {
      csrf: csrfOf(next.consent),
      decision: "allow",
    });
    expect(allowed.status).toBe(200);
    expect(allowed.location).toContain(`${h.provider.origin}/authorize?`);
  });
});

describe("D-02: no consent is remembered", () => {
  it("shows the page again to a browser that has just approved the same client, and does not take one request's approval for another", async () => {
    const h = await startHarness();
    const browser = h.browser();
    const client = h.client();
    const first = await approve(h, browser, client);
    expect(codeOf(first.back)).toBeDefined();

    // The same browser, the same client, a moment later: the attacker's
    // link must not go through on the approval just given.
    const again = await browser.get(h.client().authorizeUrl());
    expect(again.status).toBe(303);
    expect(again.location).toContain("/oauth/consent/");
    expect(codeOf(again)).toBeUndefined();

    // The token of the first request's page, posted for the second.
    const refused = await browser.post(again.location ?? "", {
      csrf: csrfOf(first.consent),
      decision: "allow",
    });
    expect(refused.location ?? "").not.toContain(h.provider.origin);
    expect(refused.status).toBeGreaterThanOrEqual(400);
  });
});

describe("D-03: the consent page says who asks and where the answer goes", () => {
  it("shows the client's name, the host and the full redirect URI, the provider's scopes, and a warning for a loopback address", async () => {
    const h = await startHarness();
    const { consent } = await atConsent(h, h.client("document"));
    const text = consent.text;
    expect(text).toContain('<strong id="client-name">Document Client</strong>');
    expect(text).toContain('id="redirect-host"><strong>127.0.0.1:33418<');
    expect(text).toContain("http:&#47;&#47;127.0.0.1:33418&#47;callback");
    expect(text).toContain('id="loopback-warning"');
    expect(text).toContain("<li><code>read</code></li>");
    expect(text).toContain('<strong id="provider-name">Test Provider<');
    // The redirect host comes before the name the client chose for itself.
    expect(text.indexOf('id="redirect-host"')).toBeLessThan(
      text.indexOf('id="client-name"'),
    );

    const web = await atConsent(h);
    expect(web.consent.text).toContain(
      'id="redirect-host"><strong>client.example.test<',
    );
    expect(web.consent.text).not.toContain('id="loopback-warning"');
  });

  it("shows a name that is markup as text", async () => {
    const h = await startHarness();
    const client = h.publish(
      "https://evil.example.test/client.json",
      ["https://evil.example.test/cb"],
      { client_name: '<script>alert(1)</script><b id="redirect-host">' },
    );
    const { consent } = await atConsent(h, client);
    expect(consent.text).not.toContain("<script>");
    expect(consent.text).toContain("&#60;script&#62;alert(1)");
    expect(consent.text.match(/id="redirect-host"/g)).toHaveLength(1);
  });
});

describe("D-04: the consent form cannot be posted by another site", () => {
  it("refuses a form without this browser's cookie", async () => {
    const h = await startHarness();
    const { url, consent } = await atConsent(h);
    // The attacker read the page in their own browser and has the victim's
    // browser post the form: the victim's browser has no cookie for it.
    const victim = h.browser();
    const posted = await victim.post(url, {
      csrf: csrfOf(consent),
      decision: "allow",
    });
    expectRefusalPage(posted, 403);
    expect(providerSignIns(h)).toBe(0);
  });

  it("refuses a form without the page's token, and a form posted a second time", async () => {
    const h = await startHarness();
    const guess = await atConsent(h);
    const cookie = guess.browser.cookie("-consent") ?? "";
    expect(cookie).not.toBe("");
    const guessed = await guess.browser.post(guess.url, {
      csrf: "A".repeat(43),
      decision: "allow",
    });
    expectRefusalPage(guessed, 403);
    // The page's own token is used up by that attempt, also for a browser
    // that still has the cookie.
    guess.browser.jar.set("__Host-instant-mcp-consent", {
      value: cookie,
      path: "/",
    });
    const late = await guess.browser.post(guess.url, {
      csrf: csrfOf(guess.consent),
      decision: "allow",
    });
    expect(late.location).toBeUndefined();
    expect(late.status).toBeGreaterThanOrEqual(400);

    const twice = await atConsent(h);
    const form = { csrf: csrfOf(twice.consent), decision: "allow" };
    const kept = twice.browser.cookie("-consent") ?? "";
    expect((await twice.browser.post(twice.url, form)).location).toContain(
      h.provider.origin,
    );
    twice.browser.jar.set("__Host-instant-mcp-consent", {
      value: kept,
      path: "/",
    });
    const second = await twice.browser.post(twice.url, form);
    expect(second.location).toBeUndefined();
    expect(second.status).toBeGreaterThanOrEqual(400);
    expect(
      h.provider.server.requests.filter((r) => r.url.startsWith("/authorize")),
    ).toHaveLength(0);
  });
});

describe("D-05: no page can be shown in a frame", () => {
  it("sends frame-ancestors and X-Frame-Options with every page", async () => {
    const h = await startHarness();
    const { browser, url, consent } = await atConsent(h);
    const pages = [
      consent,
      // An error page of the authorization endpoint.
      await browser.get(h.client().authorizeUrl({ client_id: "nobody" })),
      // A refused form, a refused callback, and a path that is not there.
      await h.browser().post(url, { csrf: csrfOf(consent), decision: "allow" }),
      await browser.get(`${PUBLIC_ORIGIN}/oauth/callback?state=x&code=y`),
      await browser.get(`${PUBLIC_ORIGIN}/oauth/nothing`),
      await browser.get(`${PUBLIC_ORIGIN}/oauth/consent/unknown`),
    ];
    for (const page of pages) {
      expect(page.headers.get("content-type")).toContain("text/html");
      expect(page.headers.get("content-security-policy")).toContain(
        "frame-ancestors 'none'",
      );
      expect(page.headers.get("x-frame-options")).toBe("DENY");
    }
  });
});

describe("D-06: cookies", () => {
  it("sets only __Host- cookies with Path=/, Secure, HttpOnly, SameSite=Lax and at most ten minutes, holding a random value", async () => {
    const h = await startHarness();
    const browser = h.browser();
    const client = h.client();
    const before = Date.now();
    const start = await browser.get(client.authorizeUrl());
    const steps = await approve(h, browser, h.client());
    const denied = await atConsent(h);
    const deny = await denied.browser.post(denied.url, {
      csrf: csrfOf(denied.consent),
      decision: "deny",
    });
    const set = [
      start,
      steps.consent,
      steps.toProvider,
      steps.callback,
      steps.back,
      denied.start,
      denied.consent,
      deny,
    ].flatMap((page) => page.setCookies);
    // Interaction, resume, consent, state and the library's session.
    expect(
      new Set(set.map((c) => c.slice(0, c.indexOf("=")))).size,
    ).toBeGreaterThanOrEqual(4);
    for (const cookie of set) {
      const [pair = "", ...rest] = cookie.split(";").map((p) => p.trim());
      const attributes = new Map(
        rest.map((a) => {
          const [name = "", value = ""] = a.split("=");
          return [name.toLowerCase(), value] as const;
        }),
      );
      expect(pair.startsWith("__Host-instant-mcp-"), cookie).toBe(true);
      expect(attributes.get("path"), cookie).toBe("/");
      expect(attributes.has("secure"), cookie).toBe(true);
      expect(attributes.has("httponly"), cookie).toBe(true);
      expect(attributes.get("samesite")?.toLowerCase(), cookie).toBe("lax");
      expect(attributes.has("domain"), cookie).toBe(false);
      const maxAge = attributes.get("max-age");
      const expires = attributes.get("expires");
      // A cookie without either lasts as long as the browser is open.
      expect(maxAge !== undefined || expires !== undefined, cookie).toBe(true);
      if (maxAge !== undefined)
        expect(Number(maxAge), cookie).toBeLessThanOrEqual(600);
      if (expires !== undefined)
        expect(Date.parse(expires), cookie).toBeLessThanOrEqual(
          Date.now() + 10 * MINUTE + 1000,
        );
      // The value names a record on the server and says nothing itself.
      const value = pair.slice(pair.indexOf("=") + 1);
      expect(value, cookie).toMatch(/^[A-Za-z0-9_-]*$/);
      for (const known of [REGISTERED_CLIENT, "client.example.test"])
        expect(value).not.toContain(known);
    }
    expect(browser.refused).toEqual([]);
    expect(Date.now() - before).toBeLessThan(MINUTE);
  });
});

describe("D-07 and D-11: the redirect URI is the client's own, compared exactly", () => {
  it("answers a redirect URI that is not the client's with an error page, and redirects nowhere", async () => {
    const h = await startHarness();
    const browser = h.browser();
    for (const redirectUri of [
      "https://attacker.example.test/callback",
      `${REGISTERED_REDIRECT}/`,
      `${REGISTERED_REDIRECT}?next=https://attacker.example.test`,
      `${REGISTERED_REDIRECT}/../callback`,
      "https://client.example.test/callback2",
      "https://client.example.test:444/callback",
      "https://CLIENT.example.test/callback",
      "https://client.example.test.attacker.example/callback",
    ]) {
      const page = await browser.get(
        h.client().authorizeUrl({ redirect_uri: redirectUri }),
      );
      expectRefusalPage(page, 400);
      expect(page.setCookies, redirectUri).toEqual([]);
    }
    // Also when the request is wrong in another way: the error is not sent
    // to an address nobody registered (D-11).
    const broken = await browser.get(
      h.client().authorizeUrl({
        redirect_uri: "https://attacker.example.test/callback",
        code_challenge: null,
        response_type: "token",
      }),
    );
    expectRefusalPage(broken, 400);
    // A client nobody knows, and a request without a redirect URI.
    expectRefusalPage(
      await browser.get(h.client().authorizeUrl({ client_id: "unknown" })),
      400,
    );
    expectRefusalPage(
      await browser.get(h.client().authorizeUrl({ redirect_uri: null })),
      400,
    );
    expect(providerSignIns(h)).toBe(0);
  });

  it("sends an error to the redirect URI once it is known to be the client's", async () => {
    const h = await startHarness();
    const page = await h
      .browser()
      .get(h.client().authorizeUrl({ code_challenge: null }));
    expect(page.status).toBe(303);
    const back = new URL(page.location ?? "");
    expect(`${back.origin}${back.pathname}`).toBe(REGISTERED_REDIRECT);
    expect(back.searchParams.get("error")).toBe("invalid_request");
    expect(back.searchParams.get("code")).toBeNull();
  });

  it("does not compare the port of a loopback redirect URI, and compares everything else of it", async () => {
    const h = await startHarness();
    const browser = h.browser();
    const other = await browser.get(
      h
        .client("document")
        .authorizeUrl({ redirect_uri: "http://127.0.0.1:50123/callback" }),
    );
    expect(other.status).toBe(303);
    expect(other.location).toContain("/oauth/consent/");
    for (const redirectUri of [
      "http://127.0.0.1:50123/other",
      "http://localhost:33418/callback",
      "https://127.0.0.1:33418/callback",
      "http://127.0.0.1.attacker.example:33418/callback",
    ])
      expectRefusalPage(
        await browser.get(
          h.client("document").authorizeUrl({ redirect_uri: redirectUri }),
        ),
        400,
      );
    // The exception is for loopback only.
    expectRefusalPage(
      await browser.get(
        h.client().authorizeUrl({
          redirect_uri: "https://client.example.test:8443/callback",
        }),
      ),
      400,
    );
  });

  it("compares the redirect URI again at the token endpoint", async () => {
    const h = await startHarness();
    const client = h.client();
    const { back } = await approve(h, h.browser(), client);
    const answer = await client.redeem(codeOf(back) ?? "", {
      redirect_uri: "https://attacker.example.test/callback",
    });
    expect(answer.status).toBe(400);
    expect(answer.body["error"]).toBe("invalid_grant");
    expect(answer.body["access_token"]).toBeUndefined();
  });
});

describe("D-08: the state of the upstream sign-in", () => {
  it("is made only for an approved form, and is tied to the browser that approved", async () => {
    const h = await startHarness();
    // The attacker approves in their own browser, signs in at the provider
    // as themselves, and stops before the callback.
    const attacker = await atConsent(h);
    expect(attacker.browser.cookie("-state")).toBeUndefined();
    const sent = await attacker.browser.post(attacker.url, {
      csrf: csrfOf(attacker.consent),
      decision: "allow",
    });
    const state = new URL(sent.location ?? "").searchParams.get("state");
    expect(state).toMatch(/^[A-Za-z0-9_-]{43,}$/);
    expect(attacker.browser.cookie("-state")).toBe(state);
    h.provider.person = { id: "attacker" };
    const answer = await h.provider.authorize(sent.location ?? "");
    const link = `${PUBLIC_ORIGIN}/oauth/callback?${answer.toString()}`;

    // The victim opens the attacker's callback link.
    const victim = h.browser();
    const opened = await victim.get(link);
    expectRefusalPage(opened, 400);
    expect((await h.people.people()).people).toEqual([]);

    // The state was used up by that request: it is worth nothing now, also
    // in the browser it was made for.
    const late = await attacker.browser.get(link);
    expectRefusalPage(late, 400);
    expect((await h.people.people()).people).toEqual([]);
  });

  it("refuses a callback without a state, with one nobody made, and a second callback with the same state", async () => {
    const h = await startHarness();
    const browser = h.browser();
    for (const query of [
      "code=abc",
      "code=abc&state=",
      "code=abc&state=made-up",
    ])
      expectRefusalPage(
        await browser.get(`${PUBLIC_ORIGIN}/oauth/callback?${query}`),
        400,
      );

    const client = h.client();
    const start = await browser.get(client.authorizeUrl());
    const consent = await browser.get(start.location ?? "");
    const sent = await browser.post(start.location ?? "", {
      csrf: csrfOf(consent),
      decision: "allow",
    });
    const answer = await h.provider.authorize(sent.location ?? "");
    const link = `${PUBLIC_ORIGIN}/oauth/callback?${answer.toString()}`;
    const state = browser.cookie("-state") ?? "";
    const first = await browser.get(link);
    expect(first.status).toBe(303);
    // The cookie is gone with the state; put back, it still opens nothing.
    expect(browser.cookie("-state")).toBeUndefined();
    browser.jar.set("__Host-instant-mcp-state", { value: state, path: "/" });
    expectRefusalPage(await browser.get(link), 400);
  });

  it("lasts ten minutes", async () => {
    const h = await startHarness();
    const { browser, url, consent } = await atConsent(h);
    const sent = await browser.post(url, {
      csrf: csrfOf(consent),
      decision: "allow",
    });
    const answer = await h.provider.authorize(sent.location ?? "");
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 10 * MINUTE + 1 });
    expectRefusalPage(
      await browser.get(`${PUBLIC_ORIGIN}/oauth/callback?${answer.toString()}`),
      400,
    );
    expect((await h.people.people()).people).toEqual([]);
  });
});

describe("D-09: no token is passed through", () => {
  it("does not accept the provider's token at /mcp, and gives the client a token of its own", async () => {
    const h = await startHarness();
    const tokens = await signIn(h, { id: 41 });
    const upstream = await h.people.grant("41");
    expect(upstream?.accessToken).toBeDefined();
    // A token the provider issued, for the same person, presented here.
    for (const token of [upstream?.accessToken, upstream?.refreshToken]) {
      const refused = await h.mcp(token);
      expect(refused.status).toBe(401);
    }
    expect(tokens.accessToken).not.toBe(upstream?.accessToken);
    expect(tokens.accessToken).not.toContain(upstream?.accessToken ?? "-");
    expect(tokens.refreshToken).not.toBe(upstream?.refreshToken);
    expect((await h.mcp(tokens.accessToken)).status).toBe(200);
    // Nothing the client holds was sent to the provider.
    for (const request of h.provider.server.requests) {
      const seen = `${request.url} ${request.body} ${JSON.stringify(request.headers)}`;
      expect(seen).not.toContain(tokens.accessToken);
      expect(seen).not.toContain(tokens.refreshToken);
    }
  });
});

describe("D-10: PKCE, and a code that works once", () => {
  it("refuses an authorization request without an S256 challenge", async () => {
    const h = await startHarness();
    const browser = h.browser();
    for (const change of [
      { code_challenge_method: "plain" },
      { code_challenge: null, code_challenge_method: null },
      { code_challenge_method: null, code_challenge: "plain-verifier-value" },
    ]) {
      const page = await browser.get(h.client().authorizeUrl(change));
      expect(page.location ?? "").not.toContain("/oauth/consent/");
      expect(codeOf(page)).toBeUndefined();
      expect(new URL(page.location ?? "").searchParams.get("error")).toBe(
        "invalid_request",
      );
    }
  });

  it("refuses a code without its verifier, for another client, and a second time", async () => {
    const h = await startHarness();
    const client = h.client();
    const first = await approve(h, h.browser(), client);
    const code = codeOf(first.back) ?? "";
    // The thief has the code from the redirect and not the verifier.
    const guessed = await client.redeem(code, {
      code_verifier: "B".repeat(43),
    });
    expect(guessed.body["error"]).toBe("invalid_grant");
    expect(guessed.body["access_token"]).toBeUndefined();

    const second = await approve(h, h.browser(), h.client());
    const other = await h.client("document").redeem(codeOf(second.back) ?? "", {
      redirect_uri: REGISTERED_REDIRECT,
    });
    expect(other.status).toBeGreaterThanOrEqual(400);
    expect(other.body["access_token"]).toBeUndefined();

    const mine = h.client();
    const third = await approve(h, h.browser(), mine);
    const once = codeOf(third.back) ?? "";
    const tokens = tokensOf(await mine.redeem(once));
    expect((await h.mcp(tokens.accessToken)).status).toBe(200);
    const again = await mine.redeem(once);
    expect(again.body["error"]).toBe("invalid_grant");
    expect(again.body["access_token"]).toBeUndefined();
    // A code seen twice was stolen: what it gave ends too.
    expect((await h.mcp(tokens.accessToken)).status).toBe(401);
    expect((await mine.refresh(tokens.refreshToken)).status).toBe(400);
  });

  it("gives tokens to one of two requests that redeem a code at the same moment", async () => {
    const h = await startHarness();
    for (let round = 0; round < 5; round += 1) {
      const client = h.client();
      const { back } = await approve(h, h.browser(), client);
      const code = codeOf(back) ?? "";
      const answers = await Promise.all([
        client.redeem(code),
        client.redeem(code),
        client.redeem(code),
      ]);
      expect(
        answers.filter((a) => a.body["access_token"] !== undefined).length,
      ).toBeLessThanOrEqual(1);
      expect(
        answers.filter((a) => a.body["error"] === "invalid_grant").length,
      ).toBeGreaterThanOrEqual(2);
    }
  });
});

describe("D-12: client ID metadata documents", () => {
  const ID = "https://app2.example.test/client.json";
  const REDIRECT = "https://app2.example.test/cb";

  async function refused(h: Harness, id: string, redirect = REDIRECT) {
    const client = h.publish("https://unused.example.test/x", [redirect]);
    h.documents.delete("https://unused.example.test/x");
    const page = await h
      .browser()
      .get(client.authorizeUrl({ client_id: id, redirect_uri: redirect }));
    expectRefusalPage(page, 400);
    expect(page.text).not.toContain("consent");
  }

  it("refuses a document that names another client, is not JSON, lacks a field, or is too large", async () => {
    const h = await startHarness();
    const good = {
      client_id: ID,
      client_name: "App Two",
      redirect_uris: [REDIRECT],
    };
    h.documents.set(ID, { body: good });
    expect(
      (await h.browser().get(h.publish(ID, [REDIRECT]).authorizeUrl())).status,
    ).toBe(303);

    const bad: [string, unknown][] = [
      // The attacker serves a copy of a well-known client's document.
      ["other-id", { ...good, client_id: DOCUMENT_CLIENT }],
      ["id-differs-by-case", { ...good, client_id: ID.toUpperCase() }],
      ["not-json", "<html>not json</html>"],
      ["array", [good]],
      ["no-name", { client_id: ID, redirect_uris: [REDIRECT] }],
      ["no-redirects", { client_id: ID, client_name: "x" }],
      ["empty-redirects", { ...good, redirect_uris: [] }],
      ["redirect-not-string", { ...good, redirect_uris: [7] }],
      ["secret", { ...good, client_secret: "s" }],
      [
        "confidential",
        { ...good, token_endpoint_auth_method: "client_secret_basic" },
      ],
      ["too-large", { ...good, padding: "x".repeat(6000) }],
    ];
    for (const [name, body] of bad) {
      const id = `https://app2.example.test/${name}.json`;
      h.documents.set(id, {
        body:
          typeof body === "object" && body !== null && !Array.isArray(body)
            ? {
                ...body,
                ...((body as { client_id?: string }).client_id === ID && {
                  client_id: id,
                }),
              }
            : body,
      });
      await refused(h, id);
    }
    // A document that is not there, and one answered with a redirect.
    await refused(h, "https://app2.example.test/missing.json");
    h.documents.set("https://app2.example.test/moved.json", {
      status: 302,
      body: good,
      headers: { location: ID },
    });
    await refused(h, "https://app2.example.test/moved.json");
  });

  it("compares the redirect URI of a request with the document's", async () => {
    const h = await startHarness();
    const client = h.publish(ID, [REDIRECT]);
    for (const redirectUri of [
      "https://attacker.example.test/cb",
      `${REDIRECT}/x`,
    ])
      expectRefusalPage(
        await h
          .browser()
          .get(client.authorizeUrl({ redirect_uri: redirectUri })),
        400,
      );
  });

  it("asks only hosts the configuration lists, when it lists any", async () => {
    const h = await startHarness({
      auth: (auth) => ({
        ...auth,
        clients: {
          ...auth.clients,
          metadataDocumentHosts: ["app.example.test"],
        },
      }),
    });
    const listed = await h.browser().get(h.client("document").authorizeUrl());
    expect(listed.status).toBe(303);
    const before = h.documentRequests.length;
    const client = h.publish(ID, [REDIRECT]);
    expectRefusalPage(await h.browser().get(client.authorizeUrl()), 400);
    expect(h.documentRequests.length).toBe(before);
  });

  it("does not connect to a private or loopback address for a document", async () => {
    // The real client, with its address guard: the attacker names an
    // address inside the operator's network as a client id. A listener
    // that counts connections stands in for that inner service.
    const h = await startHarness({ realDocumentClient: true });
    let connections = 0;
    const inner = createServer((socket) => {
      connections += 1;
      socket.destroy();
    });
    await new Promise<void>((done) => inner.listen(0, "127.0.0.1", done));
    const { port } = inner.address() as AddressInfo;
    try {
      for (const id of [
        `https://127.0.0.1:${port}/client.json`,
        `https://localhost:${port}/client.json`,
        `https://127.1:${port}/client.json`,
        `https://[::ffff:127.0.0.1]:${port}/client.json`,
        "https://169.254.169.254/latest/meta-data",
        "https://10.0.0.1/client.json",
        // Plain http is not a client id at all.
        `http://127.0.0.1:${port}/client.json`,
      ]) {
        const page = await h
          .browser()
          .get(h.client().authorizeUrl({ client_id: id }));
        expectRefusalPage(page, 400);
      }
      expect(connections).toBe(0);
    } finally {
      await new Promise((done) => inner.close(done));
    }
  }, 30_000);
});

describe("D-13: refresh tokens rotate, and a reused one ends the sign-in", () => {
  it("gives a new refresh token at every refresh, and ends the sign-in when a spent one comes back", async () => {
    const h = await startHarness();
    const client = h.client();
    const first = await signIn(h, { id: 7 }, client);
    const second = tokensOf(await client.refresh(first.refreshToken));
    expect(second.refreshToken).not.toBe(first.refreshToken);
    const third = tokensOf(await client.refresh(second.refreshToken));
    expect(third.refreshToken).not.toBe(second.refreshToken);
    expect((await h.mcp(third.accessToken)).status).toBe(200);

    // The thief copied the first token and uses it after the client did.
    const replay = await client.refresh(first.refreshToken);
    expect(replay.status).toBe(400);
    expect(replay.body["error"]).toBe("invalid_grant");
    expect(replay.body["access_token"]).toBeUndefined();
    // The whole sign-in is over: the newest refresh token and every access
    // token of it.
    expect((await client.refresh(third.refreshToken)).status).toBe(400);
    for (const tokens of [first, second, third])
      expect((await h.mcp(tokens.accessToken)).status).toBe(401);
    // Another sign-in of the same person is not touched.
    const other = await signIn(h, { id: 7 });
    expect((await h.mcp(other.accessToken)).status).toBe(200);
  });

  it("also after a restart, when the client refreshed first", async () => {
    const h = await startHarness();
    const client = h.client();
    const stolen = await signIn(h, { id: 8 }, client);
    const current = tokensOf(await client.refresh(stolen.refreshToken));
    await h.restart();
    expect((await h.mcp(current.accessToken)).status).toBe(200);
    const thief = await client.refresh(stolen.refreshToken);
    expect(thief.status).toBe(400);
    expect(thief.body["access_token"]).toBeUndefined();
    expect((await client.refresh(current.refreshToken)).status).toBe(400);
    expect((await h.mcp(current.accessToken)).status).toBe(401);
  });

  it("also after a restart, when the thief refreshed first", async () => {
    const h = await startHarness();
    const client = h.client();
    const stolen = await signIn(h, { id: 9 }, client);
    const thief = tokensOf(await client.refresh(stolen.refreshToken));
    await h.restart();
    // The client comes with the token it still believes is current.
    const mine = await client.refresh(stolen.refreshToken);
    expect(mine.status).toBe(400);
    expect(mine.body["access_token"]).toBeUndefined();
    // Which ends what the thief got.
    expect((await client.refresh(thief.refreshToken)).status).toBe(400);
    expect((await h.mcp(thief.accessToken)).status).toBe(401);
  });

  it("refuses a refresh token for another client, and one nobody issued", async () => {
    const h = await startHarness();
    const tokens = await signIn(h, { id: 10 });
    const other = await h.client("document").refresh(tokens.refreshToken);
    expect(other.status).toBe(400);
    expect(other.body["access_token"]).toBeUndefined();
    const id = tokens.refreshToken.split(".")[0] ?? "";
    for (const made of [`${id}.${"A".repeat(43)}`, id, "x.y", ""]) {
      const answer = await h.client().refresh(made);
      expect(answer.status).toBe(400);
      expect(answer.body["access_token"]).toBeUndefined();
    }
  });
});

describe("D-14: tokens are for this server", () => {
  it("refuses another resource, and names this server in every access token", async () => {
    const h = await startHarness();
    const browser = h.browser();
    for (const resource of [
      "https://other.example.test/mcp",
      `${PUBLIC_URL}/more`,
      PUBLIC_ORIGIN,
    ]) {
      const page = await browser.get(h.client().authorizeUrl({ resource }));
      expect(page.location ?? "").not.toContain("/oauth/consent/");
      expect(codeOf(page)).toBeUndefined();
      expect(new URL(page.location ?? "").searchParams.get("error")).toBe(
        "invalid_target",
      );
    }

    const client = h.client();
    const { back } = await approve(h, h.browser(), client);
    const elsewhere = await client.redeem(codeOf(back) ?? "", {
      resource: "https://other.example.test/mcp",
    });
    expect(elsewhere.body["error"]).toBe("invalid_target");
    expect(elsewhere.body["access_token"]).toBeUndefined();

    const tokens = await signIn(h, { id: 3 });
    expect(decodeJwt(tokens.accessToken).aud).toBe(PUBLIC_URL);
    const refreshed = tokensOf(await h.client().refresh(tokens.refreshToken));
    expect(decodeJwt(refreshed.accessToken).aud).toBe(PUBLIC_URL);
    const wide = await h.client().token({
      grant_type: "refresh_token",
      refresh_token: refreshed.refreshToken,
      client_id: REGISTERED_CLIENT,
      resource: "https://other.example.test/mcp",
    });
    expect(wide.body["access_token"]).toBeUndefined();
  });

  it("names this server also when the client sent no resource", async () => {
    const h = await startHarness();
    const client = h.client();
    const browser = h.browser();
    const start = await browser.get(client.authorizeUrl({ resource: null }));
    const consent = await browser.get(start.location ?? "");
    const sent = await browser.post(start.location ?? "", {
      csrf: csrfOf(consent),
      decision: "allow",
    });
    const answer = await h.provider.authorize(sent.location ?? "");
    const callback = await browser.get(
      `${PUBLIC_ORIGIN}/oauth/callback?${answer.toString()}`,
    );
    const back = await browser.get(callback.location ?? "");
    const tokens = tokensOf(await client.redeem(codeOf(back) ?? ""));
    expect(decodeJwt(tokens.accessToken).aud).toBe(PUBLIC_URL);
  });
});

describe("D-15: the issuer is named in every authorization response", () => {
  it("sends iss with a code and with an error, and says so in the metadata", async () => {
    const h = await startHarness();
    const { back } = await approve(h, h.browser(), h.client());
    expect(new URL(back.location ?? "").searchParams.get("iss")).toBe(
      PUBLIC_ORIGIN,
    );

    const denied = await atConsent(h);
    const sent = await denied.browser.post(denied.url, {
      csrf: csrfOf(denied.consent),
      decision: "deny",
    });
    const answer = await denied.browser.get(sent.location ?? "");
    const error = new URL(answer.location ?? "");
    expect(error.searchParams.get("error")).toBe("access_denied");
    expect(error.searchParams.get("iss")).toBe(PUBLIC_ORIGIN);
    expect(error.searchParams.get("code")).toBeNull();

    const early = await h
      .browser()
      .get(h.client().authorizeUrl({ code_challenge: null }));
    expect(new URL(early.location ?? "").searchParams.get("iss")).toBe(
      PUBLIC_ORIGIN,
    );

    const metadata = (await (
      await fetch(`${h.real}/.well-known/oauth-authorization-server`)
    ).json()) as Record<string, unknown>;
    expect(metadata["issuer"]).toBe(PUBLIC_ORIGIN);
    expect(metadata["authorization_response_iss_parameter_supported"]).toBe(
      true,
    );
    expect(metadata["code_challenge_methods_supported"]).toEqual(["S256"]);
    expect(metadata["registration_endpoint"]).toBeUndefined();
  });
});

describe("D-16: every request to /mcp is verified", () => {
  it("refuses a request without a token, with a value of the sign-in that is not an access token, and with a token it did not sign", async () => {
    const h = await startHarness();
    const browser = h.browser();
    const client = h.client();
    h.provider.person = { id: 5 };
    const steps = await approve(h, browser, client);
    const code = codeOf(steps.back) ?? "";
    const state = new URL(steps.toProvider.location ?? "").searchParams.get(
      "state",
    );
    const handles = [
      undefined,
      code,
      state ?? "",
      csrfOf(steps.consent),
      ...[...browser.jar.values()].map((c) => c.value),
      steps.consent.setCookies[0]?.split(";")[0]?.split("=")[1] ?? "",
    ];
    for (const handle of handles) {
      const refused = await h.mcp(handle);
      expect(refused.status).toBe(401);
      expect(refused.headers.get("www-authenticate")).toContain(
        "resource_metadata=",
      );
    }
    const tokens = tokensOf(await client.redeem(code));
    expect((await h.mcp(tokens.refreshToken)).status).toBe(401);
    expect((await h.mcp(tokens.accessToken)).status).toBe(200);

    // The same claims, signed with a key that is not this server's, and
    // with no signature.
    const claims = decodeJwt(tokens.accessToken);
    const { privateKey } = await generateKeyPair("ES256");
    const kid = JSON.parse(
      Buffer.from(
        tokens.accessToken.split(".")[0] ?? "",
        "base64url",
      ).toString(),
    ) as { kid: string };
    const forged = await new SignJWT(claims)
      .setProtectedHeader({ alg: "ES256", typ: "at+jwt", kid: kid.kid })
      .sign(privateKey);
    expect((await h.mcp(forged)).status).toBe(401);
    const [, payload = ""] = tokens.accessToken.split(".");
    const unsigned = `${Buffer.from(
      JSON.stringify({ alg: "none", typ: "at+jwt" }),
    ).toString("base64url")}.${payload}.`;
    expect((await h.mcp(unsigned)).status).toBe(401);

    // And one that has expired.
    vi.useFakeTimers({
      toFake: ["Date"],
      now: Date.now() + h.auth.tokens.accessTokenMinutes * MINUTE + 10_000,
    });
    expect((await h.mcp(tokens.accessToken)).status).toBe(401);
  });
});

describe("D-17: who may sign in is decided before anything is stored", () => {
  it("gives no code to a person the configuration does not admit, and keeps nothing about them", async () => {
    const h = await startHarness({
      auth: (auth) => ({ ...auth, allow: { subjects: ["100"] } }),
    });
    h.provider.person = { id: 666 };
    const browser = h.browser();
    const client = h.client();
    const steps = await approve(h, browser, client);
    expectRefusalPage(steps.callback, 403);
    expect(steps.callback.text).toContain("You may not sign in here");
    expect(await h.people.people()).toEqual({ people: [], unreadable: 0 });
    expect(await h.people.grant("666")).toBeUndefined();
    // The authorization request is over: nothing resumes it into a code.
    const uid = /consent&#47;([A-Za-z0-9_-]+)"/.exec(steps.consent.text)?.[1];
    expect(uid).toBeDefined();
    const resumed = await browser.get(
      `${PUBLIC_ORIGIN}/oauth/authorize/${uid ?? ""}`,
    );
    expect(codeOf(resumed)).toBeUndefined();
    expect(h.notices.join("\n")).toContain("is not admitted");

    const admitted = await signIn(h, { id: 100 });
    expect((await h.mcp(admitted.accessToken)).status).toBe(200);
    expect((await h.people.people()).people.map((p) => p.subject)).toEqual([
      "100",
    ]);
  });

  it("requires every form of allow that is configured", async () => {
    const h = await startHarness({
      provider: { oidc: true },
      auth: (auth) => ({
        ...auth,
        allow: { subjects: ["1", "2"], claims: { hd: "example.com" } },
      }),
    });
    for (const person of [
      { id: 1, claims: { hd: "other.example" } },
      { id: 1 },
      { id: 3, claims: { hd: "example.com" } },
      // A list is not the string it contains.
      { id: 2, claims: { hd: ["example.com"] } },
    ]) {
      h.provider.person = person;
      const steps = await approve(h, h.browser(), h.client());
      expectRefusalPage(steps.callback, 403);
    }
    expect((await h.people.people()).people).toEqual([]);
    const tokens = await signIn(h, { id: 2, claims: { hd: "example.com" } });
    expect((await h.mcp(tokens.accessToken)).status).toBe(200);
  });
});

describe("D-18: a removed person is refused at their next request", () => {
  it("refuses the access token and the refresh token of a person a command removed while the server ran", async () => {
    const h = await startHarness();
    const client = h.client();
    const tokens = await signIn(h, { id: 77 }, client);
    const kept = await signIn(h, { id: 78 });
    expect((await h.mcp(tokens.accessToken)).status).toBe(200);

    // `instant-mcp auth remove 77`, in another process on the same file.
    const command = await h.command();
    expect(await command.removePerson("77")).toBeDefined();

    // Minutes of the access token are left, and it is refused now.
    expect(decodeJwt(tokens.accessToken).exp ?? 0).toBeGreaterThan(
      Date.now() / 1000 + 60,
    );
    expect((await h.mcp(tokens.accessToken)).status).toBe(401);
    const refreshed = await client.refresh(tokens.refreshToken);
    expect(refreshed.status).toBe(400);
    expect(refreshed.body["access_token"]).toBeUndefined();
    expect((await h.mcp(kept.accessToken)).status).toBe(200);
  });
});

describe("D-19: a stored record decrypts only with the key", () => {
  it("accepts no token and starts no server on a store opened with another key", async () => {
    const h = await startHarness();
    const tokens = await signIn(h, { id: 12 });
    const file = readFileSync(h.path, "utf8");
    // Nothing a person or a client holds is in the file as it is.
    const upstream = await h.people.grant("12");
    for (const secret of [
      tokens.accessToken,
      tokens.refreshToken,
      tokens.refreshToken.split(".")[1] ?? "-",
      upstream?.accessToken ?? "-",
      upstream?.refreshToken ?? "-",
      "Test Provider",
    ])
      expect(file).not.toContain(secret);
    // The records under one person's id are not another's: test/auth-server/
    // person-store.test.ts moves them and asserts the refusal.
    const other = await FileSecretStore.open({
      path: h.path,
      keys: readStoreKeys(["K"], { K: generateStoreKey() }),
      shared: true,
    });
    try {
      const people = new PersonStore(other);
      await expect(people.grant("12")).rejects.toThrow(StoreError);
      await expect(people.signingKeys()).rejects.toThrow(StoreError);
      await expect(
        AuthorizationServer.start({
          auth: h.auth,
          store: other,
          env: h.env,
          apiTitle: "Test API",
          notify: () => undefined,
        }),
      ).rejects.toThrow(StoreError);
    } finally {
      await other.close();
    }
  });
});

describe("D-20: the provider's answer is checked", () => {
  it("uses PKCE towards the provider, and stores nothing when the code does not belong to this sign-in", async () => {
    const h = await startHarness();
    const { browser, url, consent } = await atConsent(h);
    const sent = await browser.post(url, {
      csrf: csrfOf(consent),
      decision: "allow",
    });
    const toProvider = new URL(sent.location ?? "");
    expect(toProvider.searchParams.get("code_challenge_method")).toBe("S256");
    expect(toProvider.searchParams.get("code_challenge")).toMatch(
      /^[A-Za-z0-9_-]{43}$/,
    );
    // The attacker swaps in a code from a sign-in of their own.
    const other = await atConsent(h);
    const otherSent = await other.browser.post(other.url, {
      csrf: csrfOf(other.consent),
      decision: "allow",
    });
    h.provider.person = { id: "attacker" };
    const theirs = await h.provider.authorize(otherSent.location ?? "");
    const state = toProvider.searchParams.get("state") ?? "";
    const page = await browser.get(
      `${PUBLIC_ORIGIN}/oauth/callback?code=${theirs.get("code") ?? ""}&state=${state}`,
    );
    expectRefusalPage(page, 502);
    expect((await h.people.people()).people).toEqual([]);
    expect(h.notices.join("\n")).toContain("a sign-in failed");
  });

  it("refuses an answer that names another issuer, and an ID token with another nonce", async () => {
    const h = await startHarness({ provider: { oidc: true, sendIss: true } });
    const first = await atConsent(h);
    const sent = await first.browser.post(first.url, {
      csrf: csrfOf(first.consent),
      decision: "allow",
    });
    const answer = await h.provider.authorize(sent.location ?? "");
    answer.set("iss", "https://attacker.example.test");
    expectRefusalPage(
      await first.browser.get(
        `${PUBLIC_ORIGIN}/oauth/callback?${answer.toString()}`,
      ),
      502,
    );

    h.provider.idToken = { claims: { nonce: "another-nonce" } };
    const steps = await approve(h, h.browser(), h.client());
    expectRefusalPage(steps.callback, 502);
    expect((await h.people.people()).people).toEqual([]);

    h.provider.idToken = {};
    const tokens = await signIn(h, { id: 4 });
    expect((await h.mcp(tokens.accessToken)).status).toBe(200);
  });
});
