// The parts of the built-in authorization server on their own
// (specs/185-authorization-server): who is admitted, what a client's
// metadata document may say, the pages, what the protocol library is given
// to store with, and the check of an access token.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importJWK, SignJWT, type JWK, type JWTPayload } from "jose";
import { afterEach, describe, expect, it } from "vitest";
import {
  Expiring,
  MAX_PENDING,
  newRefreshToken,
  ProtocolState,
} from "../../src/auth-server/adapter.js";
import { admitted, checkedClaims } from "../../src/auth-server/allow.js";
import {
  documentHostAllowed,
  MAX_METADATA_DOCUMENT_BYTES,
  metadataDocumentFetch,
  readMetadataDocument,
  registeredClientMetadata,
} from "../../src/auth-server/clients.js";
import {
  consentPage,
  errorPage,
  escapeHtml,
  isLoopbackRedirect,
  onwardPage,
} from "../../src/auth-server/consent.js";
import { PersonTokenAuth } from "../../src/auth-server/resource.js";
import { PersonStore } from "../../src/auth-server/store.js";
import {
  HttpClientError,
  type HttpResponse,
} from "../../src/executor/index.js";
import {
  FileSecretStore,
  generateStoreKey,
  readStoreKeys,
} from "../../src/store/index.js";
import {
  closeHarnesses,
  PUBLIC_ORIGIN,
  PUBLIC_URL,
  REGISTERED_CLIENT,
  signIn,
  startHarness,
} from "../helpers/sign-in.js";

const dirs: string[] = [];
const stores: FileSecretStore[] = [];

afterEach(async () => {
  await closeHarnesses();
  await Promise.all(stores.splice(0).map((s) => s.close()));
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

async function people(): Promise<PersonStore> {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-parts-"));
  dirs.push(dir);
  const store = await FileSecretStore.open({
    path: join(dir, "store.json"),
    keys: readStoreKeys(["K"], { K: generateStoreKey() }),
    shared: true,
  });
  stores.push(store);
  return new PersonStore(store);
}

describe("who is admitted", () => {
  const alice = { subject: "1", claims: { hd: "example.com", verified: true } };

  it("admits nobody when no form is configured", () => {
    expect(admitted({}, alice)).toBe(false);
    expect(admitted({ anyone: true }, alice)).toBe(true);
  });

  it("compares subjects and claims exactly, and by type", () => {
    expect(admitted({ subjects: ["1"] }, alice)).toBe(true);
    expect(admitted({ subjects: ["10", " 1"] }, alice)).toBe(false);
    expect(admitted({ claims: { hd: "example.com" } }, alice)).toBe(true);
    expect(admitted({ claims: { hd: "Example.com" } }, alice)).toBe(false);
    expect(admitted({ claims: { verified: true } }, alice)).toBe(true);
    expect(admitted({ claims: { verified: "true" } }, alice)).toBe(false);
    expect(admitted({ claims: { missing: "x" } }, alice)).toBe(false);
    // A claim named like a member every object has is not found on one.
    expect(
      admitted({ claims: { constructor: "x" } }, { subject: "1", claims: {} }),
    ).toBe(false);
    // Every form that is there must hold, `anyone` beside another included.
    expect(
      admitted({ subjects: ["2"], claims: { hd: "example.com" } }, alice),
    ).toBe(false);
    expect(admitted({ anyone: true, subjects: ["2"] }, alice)).toBe(false);
  });

  it("keeps only the claims it checked", () => {
    expect(checkedClaims({ anyone: true }, alice)).toEqual({});
    expect(
      checkedClaims({ claims: { hd: "example.com", missing: "x" } }, alice),
    ).toEqual({ hd: "example.com" });
    expect(
      Object.getPrototypeOf(checkedClaims({ claims: { hd: "x" } }, alice)),
    ).toBeNull();
  });
});

describe("a client's metadata document", () => {
  const URL_ = "https://app.example.test/client.json";
  const good = {
    client_id: URL_,
    client_name: "App",
    redirect_uris: ["https://app.example.test/cb"],
  };
  const read = (doc: unknown) =>
    readMetadataDocument(
      URL_,
      typeof doc === "string" ? doc : JSON.stringify(doc),
    );

  it("is reduced to what this server uses", () => {
    expect(
      read({
        ...good,
        token_endpoint_auth_method: "none",
        jwks_uri: "https://app.example.test/keys",
        scope: "admin",
        grant_types: ["client_credentials"],
      }),
    ).toEqual({
      client: {
        client_id: URL_,
        client_name: "App",
        redirect_uris: ["https://app.example.test/cb"],
        application_type: "web",
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      },
    });
    const native = read({
      ...good,
      redirect_uris: [
        "http://127.0.0.1:7777/cb",
        "https://app.example.test/cb",
      ],
    });
    expect("client" in native && native.client.application_type).toBe("native");
  });

  it("is refused for each thing it must not say", () => {
    const refusal = (doc: unknown) => {
      const result = read(doc);
      return "refused" in result ? result.refused : "accepted";
    };
    expect(refusal("{")).toBe("it is not JSON");
    expect(refusal("null")).toBe("it is not a JSON object");
    expect(refusal([good])).toBe("it is not a JSON object");
    expect(refusal({ ...good, client_id: `${URL_}/` })).toContain("client_id");
    expect(refusal({ redirect_uris: good.redirect_uris })).toContain(
      "client_id",
    );
    expect(refusal({ ...good, client_name: "" })).toBe("it has no client_name");
    expect(refusal({ ...good, client_name: 7 })).toBe("it has no client_name");
    for (const uris of [
      undefined,
      "https://app.example.test/cb",
      [],
      ["myapp://callback"],
      ["http://app.example.test/cb"],
      ["https://app.example.test/cb#fragment"],
      Array.from({ length: 17 }, (_, i) => `https://app.example.test/cb${i}`),
    ])
      expect(refusal({ ...good, redirect_uris: uris })).toContain(
        "redirect_uris must list",
      );
    expect(
      refusal({ ...good, token_endpoint_auth_method: "private_key_jwt" }),
    ).toBe("it asks for a client authentication method");
    expect(refusal({ ...good, client_secret: "" })).toBe(
      "it contains a client secret",
    );
  });

  it("shows a name on one line, without what cannot be seen", () => {
    const result = read({ ...good, client_name: " Real‮App\n\tname " });
    expect("client" in result && result.client.client_name).not.toMatch(
      /[\n\t‮]/,
    );
  });

  it("comes only from a listed host, when hosts are listed", () => {
    expect(documentHostAllowed(undefined, "anything")).toBe(true);
    expect(documentHostAllowed(["app.example.test"], URL_)).toBe(true);
    expect(documentHostAllowed(["example.test"], URL_)).toBe(false);
    expect(
      documentHostAllowed(
        ["app.example.test"],
        "https://app.example.test:8443/client.json",
      ),
    ).toBe(false);
    expect(documentHostAllowed(["app.example.test"], "not a url")).toBe(false);
    expect(documentHostAllowed([], URL_)).toBe(false);
  });

  it("describes a registered client to the library", () => {
    expect(
      registeredClientMetadata({
        clientId: "desk",
        name: "Desk",
        redirectUris: ["http://localhost:1/cb"],
      }),
    ).toMatchObject({
      client_id: "desk",
      application_type: "native",
      token_endpoint_auth_method: "none",
    });
  });

  function fetcher(
    answer: Partial<HttpResponse> | Error,
    seen: { url?: string; headers?: Record<string, string>; max?: number } = {},
  ) {
    return metadataDocumentFetch({
      userAgent: "instant-mcp/test",
      httpClient: {
        send(request) {
          seen.url = request.url.toString();
          seen.headers = { ...request.headers };
          seen.max = request.maxResponseBytes;
          if (answer instanceof Error) return Promise.reject(answer);
          return Promise.resolve({
            status: 200,
            statusText: "",
            headers: {},
            body: Buffer.from(JSON.stringify(good)),
            truncated: false,
            ...answer,
          });
        },
      },
    });
  }

  it("is downloaded with one bounded request, and handed on checked", async () => {
    const seen: {
      url?: string;
      headers?: Record<string, string>;
      max?: number;
    } = {};
    const response = await fetcher(
      {
        headers: { "cache-control": "max-age=60", "set-cookie": "a=b" },
        body: Buffer.from(JSON.stringify({ ...good, jwks_uri: "x" })),
      },
      seen,
    )(new URL(URL_));
    expect(seen.url).toBe(URL_);
    expect(seen.max).toBe(MAX_METADATA_DOCUMENT_BYTES);
    expect(seen.headers?.["user-agent"]).toBe("instant-mcp/test");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("max-age=60");
    expect(response.headers.get("set-cookie")).toBeNull();
    const body = (await response.json()) as Record<string, unknown>;
    expect(body["client_id"]).toBe(URL_);
    expect(body["jwks_uri"]).toBeUndefined();
  });

  it("is not downloaded from an address that is not https, and a failure says nothing of the answer", async () => {
    const seen: { url?: string } = {};
    await expect(fetcher({}, seen)("not a url")).rejects.toThrow(
      "the client id is not a URL",
    );
    await expect(
      fetcher({}, seen)("http://app.example.test/client.json"),
    ).rejects.toThrow("over https only");
    expect(seen.url).toBeUndefined();
    await expect(fetcher({ status: 302 })(URL_)).rejects.toThrow("HTTP 302");
    await expect(fetcher({ truncated: true })(URL_)).rejects.toThrow(
      "larger than",
    );
    await expect(
      fetcher({ body: Buffer.from("SECRET-BODY") })(URL_),
    ).rejects.toThrow("the metadata document is refused: it is not JSON");
    await expect(
      fetcher(new HttpClientError("blocked-destination", "SECRET-DETAIL"))(
        URL_,
      ),
    ).rejects.toThrow(
      "the metadata document could not be read (blocked-destination)",
    );
    await expect(fetcher(new TypeError("a bug"))(URL_)).rejects.toThrow(
      TypeError,
    );
  });
});

describe("the pages", () => {
  const input = {
    action: "/oauth/consent/abc",
    csrf: "token",
    clientName: "App",
    clientId: "https://app.example.test/client.json",
    redirectUri: "https://app.example.test/cb",
    providerName: "Provider",
    scopes: ["read", "write"],
    apiTitle: "API",
    publicUrl: PUBLIC_URL,
  };

  it("escape everything they are given", () => {
    expect(escapeHtml(`<a href="x" onclick='y'>&\`=/`)).not.toMatch(
      /[<>"'`=/]|&(?!#)/,
    );
    const page = consentPage({
      ...input,
      clientName: "<img src=x>",
      providerName: "<b>P</b>",
      apiTitle: "<i>A</i>",
      scopes: ["<s>"],
      csrf: '"><script>',
    });
    for (const markup of ["<img", "<b>", "<i>", "<s>", "<script>"])
      expect(page).not.toContain(markup);
    expect(errorPage("<h>", "<m>")).not.toMatch(/<h>|<m>/);
    const onward = onwardPage('https://p.example/a?x=1&y="><script>');
    expect(onward).not.toContain("<script>");
    expect(onward).toContain(
      'content="0;url=https:&#47;&#47;p.example&#47;a?x&#61;1&#38;y&#61;&#34;&#62;&#60;script&#62;"',
    );
  });

  it("say when the provider is asked for no scope, and warn for this computer's address", () => {
    expect(consentPage({ ...input, scopes: [] })).toContain(
      "asks Provider for no scope",
    );
    expect(consentPage(input)).not.toContain("loopback-warning");
    for (const redirectUri of [
      "http://127.0.0.1:9/cb",
      "http://localhost:9/cb",
      "http://[::1]:9/cb",
    ]) {
      expect(isLoopbackRedirect(redirectUri)).toBe(true);
      expect(consentPage({ ...input, redirectUri })).toContain(
        "loopback-warning",
      );
    }
    expect(isLoopbackRedirect("https://localhost.example.test/cb")).toBe(false);
    expect(isLoopbackRedirect("not a url")).toBe(false);
    // An address that cannot be read is shown as it is, escaped.
    expect(consentPage({ ...input, redirectUri: "not a <url>" })).toContain(
      'id="redirect-host"><strong>not a &#60;url&#62;</strong>',
    );
  });
});

describe("pending entries", () => {
  it("end at their time, are taken once, and never grow past the limit", () => {
    let now = 1000;
    const kept = new Expiring<string>(() => now);
    kept.set("a", "1", 2000);
    expect(kept.get("a")).toBe("1");
    expect(kept.take("a")).toBe("1");
    expect(kept.take("a")).toBeUndefined();
    kept.set("b", "2", 2000);
    now = 2000;
    expect(kept.get("b")).toBeUndefined();
    expect(kept.size).toBe(0);

    kept.set("expired", "x", 2500);
    for (let i = 0; i < MAX_PENDING - 1; i += 1)
      kept.set(`live-${i}`, "x", 9000);
    expect(kept.size).toBe(MAX_PENDING);
    now = 3000;
    // Room is made from what has ended, and then from the oldest.
    kept.set("new-1", "x", 9000);
    expect(kept.size).toBe(MAX_PENDING);
    expect(kept.get("live-0")).toBe("x");
    kept.set("new-2", "x", 9000);
    expect(kept.size).toBe(MAX_PENDING);
    expect(kept.get("live-0")).toBeUndefined();
    expect(kept.get("new-1")).toBe("x");
    kept.deleteWhere((value) => value === "x");
    expect(kept.size).toBe(0);
    expect(kept.delete("nothing")).toBe(false);
  });
});

describe("what the protocol library stores with", () => {
  async function state() {
    const store = await people();
    const refused = new Error("refused");
    const protocol = new ProtocolState({
      people: store,
      publicUrl: PUBLIC_URL,
      refreshTokenMs: 86_400_000,
      refuse: () => refused,
    });
    return { store, protocol, refused };
  }

  async function person(store: PersonStore, placeholder: string) {
    await store.putGrant({
      subject: "1",
      accessToken: "upstream-access",
      scopes: [],
      claims: {},
    });
    const made = await store.startSignIn({
      subject: "1",
      clientId: "client",
      refreshToken: placeholder,
      endsAt: Date.now() + 60_000,
    });
    if (made === undefined) throw new Error("no sign-in");
    return made;
  }

  it("keeps nothing about a browser's session", async () => {
    const { protocol } = await state();
    const session = protocol.adapter("Session");
    await session.upsert("id", { accountId: "1" }, 60);
    expect(await session.find("id")).toBeUndefined();
    expect(await session.findByUid("id")).toBeUndefined();
    expect(await session.findByUserCode("id")).toBeUndefined();
    await session.consume("id");
    await session.destroy("id");
    await session.revokeByGrantId("id");
  });

  it("keeps a code in memory, for one use", async () => {
    const { protocol, refused, store } = await state();
    const signIn = await person(store, "placeholder");
    const codes = protocol.adapter("AuthorizationCode");
    await codes.upsert("code", { grantId: signIn.id }, 60);
    expect(await codes.find("code")).toEqual({ grantId: signIn.id });
    expect(await codes.findByUid("code")).toBeUndefined();
    expect(await codes.findByUserCode("code")).toBeUndefined();
    await codes.consume("code");
    expect((await codes.find("code"))?.["consumed"]).toBeTypeOf("number");
    // The second use ends the sign-in the code was for.
    await expect(codes.consume("code")).rejects.toBe(refused);
    expect(await codes.find("code")).toBeUndefined();
    expect(await store.findSignIn(signIn.id)).toBeUndefined();
    await expect(codes.consume("unknown")).rejects.toBe(refused);

    await codes.upsert("a", { grantId: "g1" }, 60);
    await codes.upsert("b", { grantId: "g2" }, 60);
    await codes.upsert("c", {}, 60);
    await codes.consume("c");
    await expect(codes.consume("c")).rejects.toBe(refused);
    await codes.revokeByGrantId("g1");
    expect(await codes.find("a")).toBeUndefined();
    expect(await codes.find("b")).toBeDefined();
    await codes.destroy("b");
    expect(await codes.find("b")).toBeUndefined();
  });

  it("finds a grant in memory until the code is redeemed, and in the store after", async () => {
    const { protocol, store } = await state();
    const signIn = await person(store, "placeholder");
    const grants = protocol.adapter("Grant");
    expect(await grants.find("nobody")).toBeUndefined();
    await grants.upsert(signIn.id, { accountId: "1", marker: true }, 60);
    expect((await grants.find(signIn.id))?.["marker"]).toBe(true);

    protocol.started(signIn.id, "placeholder", Date.now() + 60_000);
    const first = newRefreshToken(signIn.id);
    await protocol
      .adapter("RefreshToken")
      .upsert(first, { accountId: "1", grantId: signIn.id }, 60);
    const found = await grants.find(signIn.id);
    expect(found).toMatchObject({
      accountId: "1",
      clientId: "client",
      resources: { [PUBLIC_URL]: "mcp" },
    });
    expect(found?.["marker"]).toBeUndefined();
    await grants.destroy(signIn.id);
    expect(await store.findSignIn(signIn.id)).toBeUndefined();
    expect(await grants.find(signIn.id)).toBeUndefined();
  });

  it("stores a refresh token only in place of the one presented", async () => {
    const { protocol, store, refused } = await state();
    const signIn = await person(store, "placeholder");
    const tokens = protocol.adapter("RefreshToken");
    const first = newRefreshToken(signIn.id);
    expect(first.startsWith(`${signIn.id}.`)).toBe(true);
    const payload = { accountId: "1", grantId: signIn.id };

    // Without a sign-in the callback started, there is nothing to replace.
    await expect(tokens.upsert(first, payload, 60)).rejects.toBe(refused);
    // A token that names another sign-in, or a payload without its owner.
    protocol.started(signIn.id, "placeholder", Date.now() + 60_000);
    await expect(
      tokens.upsert(newRefreshToken("other"), payload, 60),
    ).rejects.toBe(refused);
    await expect(tokens.upsert(first, { grantId: signIn.id }, 60)).rejects.toBe(
      refused,
    );
    await expect(tokens.upsert(first, { accountId: "1" }, 60)).rejects.toBe(
      refused,
    );

    await tokens.upsert(first, payload, 60);
    expect(await tokens.find(first)).toMatchObject({
      accountId: "1",
      clientId: "client",
      grantId: signIn.id,
      resource: PUBLIC_URL,
    });
    expect((await tokens.find(first))?.["consumed"]).toBeUndefined();
    expect(await tokens.find("no-dot")).toBeUndefined();
    expect(await tokens.find(`${signIn.id}.unknown`)).toBeUndefined();
    expect(await tokens.find(".x")).toBeUndefined();

    // A later token: outside a request nothing was presented.
    const second = newRefreshToken(signIn.id);
    await expect(tokens.consume(first)).rejects.toBe(refused);
    await expect(
      tokens.upsert(second, { ...payload, rotations: 1 }, 60),
    ).rejects.toBe(refused);
    await protocol.request.run({}, async () => {
      await tokens.consume(first);
      await tokens.upsert(second, { ...payload, rotations: 1 }, 60);
    });
    expect((await tokens.find(first))?.["consumed"]).toBeTypeOf("number");
    expect((await tokens.find(second))?.["consumed"]).toBeUndefined();

    // The spent one, presented again, ends the sign-in.
    await protocol.request.run({}, async () => {
      await tokens.consume(first);
      await expect(
        tokens.upsert(
          newRefreshToken(signIn.id),
          { ...payload, rotations: 2 },
          60,
        ),
      ).rejects.toBe(refused);
    });
    expect(await tokens.find(second)).toBeUndefined();

    const again = await person(store, "p2");
    await tokens.revokeByGrantId(again.id);
    expect(await store.findSignIn(again.id)).toBeUndefined();
  });
});

describe("the check of an access token", () => {
  async function fixture() {
    const h = await startHarness();
    const tokens = await signIn(h, { id: 21 });
    const keys = await h.people.signingKeys();
    const key = await importJWK(keys.current.privateJwk as JWK, "ES256");
    const sid = tokens.refreshToken.split(".")[0] ?? "";
    const claims: JWTPayload = {
      iss: PUBLIC_ORIGIN,
      aud: PUBLIC_URL,
      sub: "21",
      sid,
      client_id: REGISTERED_CLIENT,
      exp: Math.floor(Date.now() / 1000) + 300,
    };
    const sign = (
      change: Record<string, unknown> = {},
      header: Record<string, unknown> = {},
    ) =>
      new SignJWT({ ...claims, ...change })
        .setProtectedHeader({
          alg: "ES256",
          typ: "at+jwt",
          kid: keys.current.kid,
          ...header,
        })
        .sign(key);
    const check = new PersonTokenAuth({
      publicUrl: PUBLIC_URL,
      people: h.people,
    });
    const why = async (token: string) => {
      const decision = await check.authenticate(`Bearer ${token}`);
      return decision.ok ? "accepted" : decision.challenge;
    };
    return { h, sign, check, why, tokens };
  }

  it("accepts a token of this server for a sign-in that stands, and says why it refuses another", async () => {
    const { sign, why, check, tokens } = await fixture();
    expect(await why(tokens.accessToken)).toBe("accepted");
    expect(await why(await sign())).toBe("accepted");
    expect(
      await why(await sign({ iss: "https://other.example.test" })),
    ).toContain("the token is from another issuer");
    expect(
      await why(await sign({ aud: "https://other.example.test/mcp" })),
    ).toContain("the token was not issued for this server");
    expect(await why(await sign({ exp: 1 }))).toContain(
      "the token has expired",
    );
    expect(await why(await sign({ sid: undefined }))).toContain(
      "the token is not valid",
    );
    expect(await why(await sign({ sub: "" }))).toContain(
      "the token is not valid",
    );
    expect(await why(await sign({ sid: 7 }))).toContain(
      "the token is not valid",
    );
    expect(await why(await sign({ nbf: 9_999_999_999 }))).toContain(
      "the token is not valid",
    );
    expect(await why(await sign({}, { typ: "JWT" }))).toContain(
      "the token is not valid",
    );
    expect(await why(await sign({}, { kid: "another" }))).toContain(
      "the token was not signed with a key of this server",
    );
    expect(await why(await sign({ sub: "22" }))).toContain(
      "the sign-in this token came from has ended",
    );
    expect(await why(await sign({ client_id: "another" }))).toContain(
      "the sign-in this token came from has ended",
    );
    expect(await why("not-a-jwt")).toContain("the token is not valid");
    const [head = "", body = ""] = tokens.accessToken.split(".");
    expect(await why(`${head}.${body}.${"A".repeat(86)}`)).toContain(
      "the token's signature is not valid",
    );

    for (const header of [undefined, "", "Basic abc"]) {
      const decision = await check.authenticate(header);
      expect(decision.ok).toBe(false);
      if (!decision.ok) {
        expect(decision.status).toBe(401);
        expect(decision.challenge).toContain(
          `resource_metadata="${PUBLIC_ORIGIN}/.well-known/oauth-protected-resource/mcp"`,
        );
      }
    }
    expect(check.metadata.body).toMatchObject({
      resource: PUBLIC_URL,
      authorization_servers: [PUBLIC_ORIGIN],
    });
  });

  it("refuses every token while the store has no key", async () => {
    const check = new PersonTokenAuth({
      publicUrl: PUBLIC_URL,
      people: await people(),
    });
    const decision = await check.authenticate("Bearer a.b.c");
    expect(decision.ok).toBe(false);
    if (!decision.ok)
      expect(decision.challenge).toContain(
        "the token was not signed with a key of this server",
      );
  });
});
