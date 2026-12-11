// The built-in authorization server, where it is not one of the defenses
// (those are in defenses.test.ts): what a person sees when a sign-in cannot
// go on, what the operator is told, and the server over plain http on
// loopback. specs/185-authorization-server.
import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthorizationServer } from "../../src/auth-server/server.js";
import { PersonStore } from "../../src/auth-server/store.js";
import {
  FileSecretStore,
  generateStoreKey,
  readStoreKeys,
} from "../../src/store/index.js";
import {
  approve,
  closeHarnesses,
  codeOf,
  csrfOf,
  PUBLIC_ORIGIN,
  signIn,
  startHarness,
  tokensOf,
  type Harness,
} from "../helpers/sign-in.js";

const MINUTE = 60_000;
const dirs: string[] = [];

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await closeHarnesses();
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

async function atConsent(h: Harness) {
  const browser = h.browser();
  const client = h.client();
  const start = await browser.get(client.authorizeUrl());
  const url = start.location ?? "";
  const consent = await browser.get(url);
  return { browser, client, url, consent };
}

/** A request the scripted browser does not make. */
function raw(
  h: Harness,
  path: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    chunks?: string[];
  } = {},
): Promise<{
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
}> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      `${h.real}${path}`,
      { method: options.method ?? "GET", headers: options.headers },
      (res) => {
        const parts: Buffer[] = [];
        res.on("data", (part: Buffer) => parts.push(part));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text: Buffer.concat(parts).toString("utf8"),
          }),
        );
      },
    );
    req.on("error", reject);
    for (const chunk of options.chunks ?? []) req.write(chunk);
    req.end();
  });
}

describe("pages of the authorization server", () => {
  it("answers a path, a method or an address it does not have with a page", async () => {
    const h = await startHarness();
    const { url } = await atConsent(h);
    const path = new URL(url).pathname;
    for (const [target, method, status] of [
      ["/oauth/nothing", "GET", 404],
      ["/oauth/consent/not.an.id", "GET", 404],
      ["/oauth/authorize/not.an.id", "GET", 404],
      [path, "PUT", 405],
      ["/oauth/callback?state=x", "POST", 405],
    ] as const) {
      const answer = await raw(h, target, { method });
      expect(answer.status, target).toBe(status);
      expect(answer.headers["x-frame-options"]).toBe("DENY");
      expect(answer.headers["cache-control"]).toBe("no-store");
      expect(answer.text).toContain("<h1>");
    }
    expect((await raw(h, path, { method: "PUT" })).headers.allow).toBe(
      "GET, POST",
    );
  });

  it("answers the consent form with a page that sends the browser on, never with a redirect", async () => {
    // A browser holds every redirect after a form's submission to the
    // form-action of the form's page, which allows this server only. The
    // provider and the client are elsewhere, so a redirect would stop there.
    const h = await startHarness();
    for (const decision of ["allow", "deny"]) {
      const { browser, url, consent } = await atConsent(h);
      expect(consent.headers.get("content-security-policy")).toContain(
        "form-action 'self'",
      );
      const cookie = [...browser.jar]
        .map(([name, c]) => `${name}=${c.value}`)
        .join("; ");
      const answer = await raw(h, new URL(url).pathname, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          cookie,
        },
        chunks: [`csrf=${csrfOf(consent)}&decision=${decision}`],
      });
      expect(answer.status, decision).toBe(200);
      expect(answer.headers.location, decision).toBeUndefined();
      expect(answer.headers["x-frame-options"]).toBe("DENY");
      expect(answer.headers["cache-control"]).toBe("no-store");
      expect(answer.headers["referrer-policy"]).toBe("no-referrer");
      // No script: the page's own policy allows none.
      expect(answer.text).not.toContain("<script");
      const target = /<meta http-equiv="refresh" content="0;url=([^"]*)">/
        .exec(answer.text)?.[1]
        ?.replace(/&#(\d+);/g, (_all, code: string) =>
          String.fromCharCode(Number(code)),
        );
      expect(answer.text.match(/href="/g)).toHaveLength(1);
      if (decision === "allow") {
        expect(target).toContain(`${h.provider.origin}/authorize?`);
        // The state's cookie comes with the page that sends the person on.
        expect(String(answer.headers["set-cookie"])).toContain("-state=");
      } else {
        // Back to the library, which tells the client: a navigation of its
        // own, that no form started.
        expect(target).toMatch(/^\/oauth\/authorize\/[A-Za-z0-9_-]+$/);
        const back = await browser.get(`${PUBLIC_ORIGIN}${target ?? ""}`);
        expect(new URL(back.location ?? "").searchParams.get("error")).toBe(
          "access_denied",
        );
      }
    }
  });

  it("shows no consent page to a browser the request did not come from, or for a request nobody made", async () => {
    const h = await startHarness();
    const { url } = await atConsent(h);
    const other = await h.browser().get(url);
    expect(other.status).toBe(400);
    expect(other.text).not.toContain("<form");
    const unknown = await h
      .browser()
      .get(`${PUBLIC_ORIGIN}/oauth/consent/${"A".repeat(43)}`);
    expect(unknown.status).toBe(400);
    expect(unknown.text).not.toContain("<form");
  });

  it("refuses a form that is not a form, is too long, or has no token", async () => {
    const h = await startHarness();
    const cookieOf = (browser: ReturnType<Harness["browser"]>) =>
      [...browser.jar].map(([name, c]) => `${name}=${c.value}`).join("; ");

    const json = await atConsent(h);
    const notForm = await raw(h, new URL(json.url).pathname, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: cookieOf(json.browser),
      },
      chunks: [
        JSON.stringify({ csrf: csrfOf(json.consent), decision: "allow" }),
      ],
    });
    expect(notForm.status).toBe(400);

    const long = await atConsent(h);
    const tooLong = await raw(h, new URL(long.url).pathname, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        cookie: cookieOf(long.browser),
        "content-length": "5000",
      },
      chunks: [
        `csrf=${csrfOf(long.consent)}&decision=allow&pad=${"x".repeat(4950)}`.slice(
          0,
          5000,
        ),
      ],
    });
    expect(tooLong.status).toBe(400);

    // Without a length, in pieces.
    const chunked = await atConsent(h);
    const streamed = await raw(h, new URL(chunked.url).pathname, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded; charset=utf-8",
        cookie: cookieOf(chunked.browser),
        "transfer-encoding": "chunked",
      },
      chunks: [
        `csrf=${csrfOf(chunked.consent)}&decision=allow&pad=`,
        "x".repeat(3000),
        "x".repeat(3000),
      ],
    });
    expect(streamed.status).toBe(400);

    const bare = await atConsent(h);
    const noToken = await bare.browser.post(bare.url, { decision: "allow" });
    expect(noToken.status).toBe(403);
    expect(
      h.provider.server.requests.filter((r) => r.url.startsWith("/authorize")),
    ).toHaveLength(0);
  });

  it("tells the client when the person says no at the provider", async () => {
    const h = await startHarness();
    const { browser, url, consent } = await atConsent(h);
    const sent = await browser.post(url, {
      csrf: csrfOf(consent),
      decision: "allow",
    });
    const state = new URL(sent.location ?? "").searchParams.get("state") ?? "";
    const callback = await browser.get(
      `${PUBLIC_ORIGIN}/oauth/callback?error=access_denied&state=${state}`,
    );
    expect(callback.status).toBe(303);
    const back = await browser.get(callback.location ?? "");
    const answer = new URL(back.location ?? "");
    expect(answer.searchParams.get("error")).toBe("access_denied");
    expect(answer.searchParams.get("code")).toBeNull();
    expect((await h.people.people()).people).toEqual([]);
  });

  it("shows a page and tells the operator when the provider refuses the code, or another error comes back", async () => {
    const h = await startHarness();
    h.provider.failNext("invalid_grant");
    const steps = await approve(h, h.browser(), h.client());
    expect(steps.callback.status).toBe(502);
    expect(steps.callback.location).toBeUndefined();
    expect(steps.callback.text).toContain(
      "The sign-in at Test Provider could not be completed.",
    );
    expect(steps.callback.text).not.toContain("SECRET-DESCRIPTION");
    expect(h.notices.join("\n")).toContain("a sign-in failed:");
    expect(h.notices.join("\n")).not.toContain("SECRET-DESCRIPTION");

    const { browser, url, consent } = await atConsent(h);
    const sent = await browser.post(url, {
      csrf: csrfOf(consent),
      decision: "allow",
    });
    const state = new URL(sent.location ?? "").searchParams.get("state") ?? "";
    const other = await browser.get(
      `${PUBLIC_ORIGIN}/oauth/callback?error=server_error&error_description=SECRET-DESCRIPTION&state=${state}`,
    );
    expect(other.status).toBe(502);
    expect(other.text).not.toContain("SECRET-DESCRIPTION");
    expect((await h.people.people()).people).toEqual([]);
  });

  it("shows a page when the provider cannot be asked where to sign in", async () => {
    const h = await startHarness({
      provider: {
        oidc: true,
        discovery: { issuer: "https://another-issuer.example.test" },
      },
    });
    const { browser, url, consent } = await atConsent(h);
    const sent = await browser.post(url, {
      csrf: csrfOf(consent),
      decision: "allow",
    });
    expect(sent.status).toBe(502);
    expect(sent.location).toBeUndefined();
    expect(sent.text).toContain(
      "Test Provider cannot be reached for sign-in at the moment.",
    );
    expect(browser.cookie("-state")).toBeUndefined();
    expect(h.notices.join("\n")).toContain("a sign-in could not be started:");
  });

  it("ends a request the person took too long over", async () => {
    const h = await startHarness();
    const start = Date.now();
    // The form is answered after the authorization request has expired.
    const slow = h.browser();
    const first = await slow.get(h.client().authorizeUrl());
    vi.useFakeTimers({ toFake: ["Date"], now: start + 5 * MINUTE });
    const page = await slow.get(first.location ?? "");
    expect(page.status).toBe(200);
    vi.setSystemTime(start + 10 * MINUTE + 5000);
    const late = await slow.post(first.location ?? "", {
      csrf: csrfOf(page),
      decision: "allow",
    });
    expect(late.status).toBe(400);
    expect(late.location).toBeUndefined();

    // The provider answers after it has.
    vi.setSystemTime(start + 20 * MINUTE);
    const browser = h.browser();
    const again = await browser.get(h.client().authorizeUrl());
    vi.setSystemTime(start + 25 * MINUTE);
    const consent = await browser.get(again.location ?? "");
    const sent = await browser.post(again.location ?? "", {
      csrf: csrfOf(consent),
      decision: "allow",
    });
    const answer = await h.provider.authorize(sent.location ?? "");
    vi.setSystemTime(start + 30 * MINUTE + 5000);
    const callback = await browser.get(
      `${PUBLIC_ORIGIN}/oauth/callback?${answer.toString()}`,
    );
    expect(callback.status).toBe(400);
    expect(callback.location).toBeUndefined();
    expect((await h.people.people()).people).toEqual([]);
  });

  it("answers with a page, and no detail, when it cannot read its store", async () => {
    const h = await startHarness();
    const { url } = await atConsent(h);
    vi.spyOn(PersonStore.prototype, "publishedKeys").mockRejectedValueOnce(
      new TypeError("SECRET-DETAIL"),
    );
    const page = await h.browser().get(url);
    expect(page.status).toBe(500);
    expect(page.text).toContain("The server could not answer.");
    expect(page.text).not.toContain("SECRET-DETAIL");
    expect(h.notices).toContain(
      "the authorization server could not answer a request (TypeError)",
    );
    expect(h.notices.join("\n")).not.toContain("SECRET-DETAIL");
  });
});

describe("the paths of the authorization server on the HTTP transport", () => {
  it("are behind the same Host check as /mcp, and take a form from a page that sends no referrer", async () => {
    const h = await startHarness();
    // A page on another site that points its own name at this computer.
    for (const path of [
      "/oauth/authorize?client_id=x",
      "/oauth/token",
      "/.well-known/oauth-authorization-server",
      "/oauth/callback?state=x",
    ]) {
      const rebound = await raw(h, path, {
        headers: { host: "attacker.example.test" },
      });
      expect(rebound.status, path).toBe(403);
      expect(rebound.text).toContain("Host header is not allowed");
    }
    // A browser sends `Origin: null` with the consent form, because the
    // page asks for no referrer. The form is held by its token and cookie.
    const { browser, url, consent } = await atConsent(h);
    const cookie = [...browser.jar]
      .map(([name, c]) => `${name}=${c.value}`)
      .join("; ");
    const posted = await raw(h, new URL(url).pathname, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: "null",
        cookie,
      },
      chunks: [`csrf=${csrfOf(consent)}&decision=allow`],
    });
    expect(posted.status).toBe(200);
    expect(posted.text).toContain('<meta http-equiv="refresh"');
    // `/mcp` itself still refuses a page of another origin.
    const mcp = await raw(h, "/mcp", {
      method: "POST",
      headers: { origin: "https://attacker.example.test" },
    });
    expect(mcp.status).toBe(403);
  });
});

describe("what the server does when something under it fails", () => {
  it("answers a token request with an error and no detail, and tells the operator", async () => {
    const h = await startHarness();
    const client = h.client();
    const tokens = await signIn(h, { id: 31 }, client);
    vi.spyOn(PersonStore.prototype, "refreshToken").mockRejectedValueOnce(
      new TypeError("SECRET-DETAIL"),
    );
    const failed = await client.refresh(tokens.refreshToken);
    expect(failed.status).toBe(500);
    expect(JSON.stringify(failed.body)).not.toContain("SECRET-DETAIL");
    expect(failed.body["access_token"]).toBeUndefined();
    expect(h.notices).toContain(
      "the authorization server could not answer a request (TypeError)",
    );
    // Nothing was used up by the request that failed.
    expect((await client.refresh(tokens.refreshToken)).status).toBe(200);
  });

  it("gives no new token for a person whose tokens are gone", async () => {
    const h = await startHarness();
    const client = h.client();
    const tokens = await signIn(h, { id: 32 }, client);
    vi.spyOn(PersonStore.prototype, "grant").mockResolvedValue(undefined);
    const refused = await client.refresh(tokens.refreshToken);
    expect(refused.status).toBe(400);
    expect(refused.body["access_token"]).toBeUndefined();
  });

  it("gives no code when the person was removed while they signed in", async () => {
    const h = await startHarness();
    vi.spyOn(PersonStore.prototype, "startSignIn").mockResolvedValueOnce(
      undefined,
    );
    const steps = await approve(h, h.browser(), h.client());
    expect(steps.callback.status).toBe(400);
    expect(steps.callback.location).toBeUndefined();
  });

  it("makes a signing key when the store has lost its own", async () => {
    const h = await startHarness();
    vi.spyOn(PersonStore.prototype, "publishedKeys").mockResolvedValueOnce(
      undefined,
    );
    const metadata = await raw(h, "/.well-known/oauth-authorization-server");
    expect(metadata.status).toBe(200);
    expect(metadata.headers["cache-control"]).not.toBe("no-store");
  });

  it("reads the cookies it set and ignores what is not one", async () => {
    const h = await startHarness();
    const { browser, url, consent } = await atConsent(h);
    const mine = [...browser.jar]
      .map(([name, c]) => `${name}=${c.value}`)
      .join("; ");
    const path = new URL(url).pathname;
    const body = `csrf=${csrfOf(consent)}&decision=deny`;
    // No content type: not a form.
    expect(
      (
        await raw(h, path, {
          method: "POST",
          headers: { cookie: mine },
          chunks: [body],
        })
      ).status,
    ).toBe(400);
    const again = await atConsent(h);
    const cookie = [...again.browser.jar]
      .map(([name, c]) => `${name}=${c.value}`)
      .join("; ");
    const answer = await raw(h, new URL(again.url).pathname, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        // Junk around the cookies, and a second value under a name.
        cookie: `; =x; novalue; ${cookie}; __Host-instant-mcp-consent=other`,
      },
      chunks: [`csrf=${csrfOf(again.consent)}&decision=deny`],
    });
    expect(answer.status).toBe(200);
    expect(answer.text).toContain('<meta http-equiv="refresh"');
  });
});

describe("a person who is not admitted", () => {
  it("is refused also when the provider has no revocation endpoint", async () => {
    const h = await startHarness({
      auth: (auth) => {
        const provider = Object.fromEntries(
          Object.entries(auth.provider).filter(
            ([name]) => name !== "revocationEndpoint",
          ),
        ) as unknown as typeof auth.provider;
        return { ...auth, provider, allow: { subjects: ["1"] } };
      },
    });
    h.provider.person = { id: 2 };
    const steps = await approve(h, h.browser(), h.client());
    expect(steps.callback.status).toBe(403);
    expect(h.provider.revoked).toEqual([]);
    expect((await h.people.people()).people).toEqual([]);
  });

  it("has the tokens the provider issued for them revoked there", async () => {
    const h = await startHarness({
      auth: (auth) => ({ ...auth, allow: { subjects: ["1"] } }),
    });
    h.provider.person = { id: 2 };
    await approve(h, h.browser(), h.client());
    expect(h.provider.revoked).toHaveLength(1);
    expect(h.provider.revoked[0]).toContain("upstream-refresh-");
  });
});

describe("over plain http, on this computer", () => {
  it("signs a person in with cookies a browser accepts without https", async () => {
    const publicUrl = "http://localhost:8080/mcp";
    const h = await startHarness({ auth: (auth) => ({ ...auth, publicUrl }) });
    const browser = h.browser();
    const client = h.client();
    h.provider.person = { id: 9 };
    const steps = await approve(h, browser, client);
    expect(browser.refused).toEqual([]);
    for (const page of [steps.consent, steps.toProvider, steps.callback])
      for (const cookie of page.setCookies) {
        expect(cookie.startsWith("instant-mcp-")).toBe(true);
        expect(cookie).not.toMatch(/; Secure/i);
        expect(cookie).toMatch(/; HttpOnly/i);
      }
    const tokens = tokensOf(await client.redeem(codeOf(steps.back) ?? ""));
    expect((await h.mcp(tokens.accessToken)).status).toBe(200);
    expect(new URL(steps.back.location ?? "").searchParams.get("iss")).toBe(
      "http://localhost:8080",
    );
  });
});

describe("AuthorizationServer.start", () => {
  it("makes the first signing key, and says which paths are its own", async () => {
    const dir = mkdtempSync(join(tmpdir(), "instant-mcp-as-"));
    dirs.push(dir);
    const h = await startHarness();
    const store = await FileSecretStore.open({
      path: join(dir, "store.json"),
      keys: readStoreKeys(["K"], { K: generateStoreKey() }),
      shared: true,
    });
    try {
      const sent: string[] = [];
      const server = await AuthorizationServer.start({
        auth: h.auth,
        store,
        env: h.env,
        apiTitle: "Test API",
        notify: () => undefined,
        httpClient: {
          send: (request) => {
            sent.push(request.url.toString());
            return Promise.reject(new Error("offline"));
          },
        },
      });
      expect(
        (await new PersonStore(store).publishedKeys())?.published,
      ).toHaveLength(1);
      expect(server.secrets()).toEqual([h.provider.clientSecret]);
      for (const path of [
        "/.well-known/oauth-authorization-server",
        "/oauth/authorize",
        "/oauth/token",
        "/oauth/callback",
        "/oauth/consent/x",
      ])
        expect(server.handles(path), path).toBe(true);
      for (const path of ["/mcp", "/healthz", "/oauthx", "/"])
        expect(server.handles(path), path).toBe(false);
    } finally {
      await store.close();
    }
  });

  it("keeps signing with the same key after a restart", async () => {
    const h = await startHarness();
    const tokens = await signIn(h, { id: 1 });
    const before = await h.people.publishedKeys();
    await h.restart();
    expect((await h.people.publishedKeys())?.current.kid).toBe(
      before?.current.kid,
    );
    expect((await h.mcp(tokens.accessToken)).status).toBe(200);
  });
});
