// THROWAWAY PROTOTYPE for specs/136-per-person-upstream. Not product code,
// not reviewed as such, and removed from the branch in the commit after the
// one that adds it. It exists to test the assumptions listed in plan.md,
// "Prototype".
//
// What runs, all on loopback, in one process:
//   - a fake upstream provider and API (one pre-registered client, opaque
//     rotating tokens, a person who is already signed in and has already
//     consented there: the condition the confused-deputy attack needs);
//   - the built-in authorization server of option 3, about 250 lines;
//   - the real Instant MCP runtime and HTTP transport from dist/, with the
//     real OAuthTokenAuth as the resource server, unchanged;
//   - the MCP SDK's own client (Client ID Metadata Document, PKCE, refresh),
//     and a scripted browser with a cookie jar.
//
// Run:  npm run build && node specs/136-per-person-upstream/prototype/prototype.mjs
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { createRuntime } from "../../../dist/runtime/index.js";
import {
  createMcpServer,
  HttpTransportAdapter,
  OAuthTokenAuth,
} from "../../../dist/transport/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const PETSTORE = resolve(here, "../../../test/openapi/fixtures/petstore.yaml");
const rand = (n = 24) => randomBytes(n).toString("base64url");
const sha256 = (s) => createHash("sha256").update(s).digest("base64url");

// ---------------------------------------------------------------- helpers

function listen(handler) {
  return new Promise((ok) => {
    const server = http.createServer((req, res) => {
      Promise.resolve(handler(req, res)).catch((error) => {
        res.writeHead(500).end(String(error));
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const origin = `http://127.0.0.1:${server.address().port}`;
      ok({ origin, close: () => new Promise((r) => server.close(r)) });
      server.closeAllConnections?.bind(server);
    });
  });
}

async function readForm(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

const cookiesOf = (req) =>
  new Map(
    (req.headers.cookie ?? "")
      .split(";")
      .map((c) => c.trim().split("="))
      .filter((c) => c.length === 2),
  );

const json = (res, status, body, headers = {}) =>
  res
    .writeHead(status, {
      "content-type": "application/json",
      "cache-control": "no-store",
      ...headers,
    })
    .end(JSON.stringify(body));

const redirect = (res, url, headers = {}) =>
  res.writeHead(302, { location: String(url), ...headers }).end();

const escapeHtml = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );

// ------------------------------------------- the fake upstream provider

const UPSTREAM_CLIENT = { id: "static-client", secret: "static-secret" };
const PEOPLE = { alice: 1001, bob: 1002, mallory: 1003 };

async function startUpstream() {
  const codes = new Map();
  const access = new Map(); // token -> login
  const refresh = new Map(); // token -> login
  const seen = []; // what the API was called with
  let redirectUri;
  const issue = (login) => {
    const tokens = { access_token: `uat_${rand()}`, refresh_token: `urt_${rand()}` };
    access.set(tokens.access_token, login);
    refresh.set(tokens.refresh_token, login);
    return { ...tokens, token_type: "bearer", expires_in: 3600 };
  };
  const bearer = (req) => access.get((req.headers.authorization ?? "").slice(7));

  const server = await listen(async (req, res) => {
    const url = new URL(req.url, "http://upstream");
    if (url.pathname === "/authorize") {
      const q = url.searchParams;
      if (q.get("client_id") !== UPSTREAM_CLIENT.id || q.get("redirect_uri") !== redirectUri)
        return json(res, 400, { error: "invalid_request" });
      const login = cookiesOf(req).get("up");
      if (!(login in PEOPLE)) return json(res, 401, { error: "login_required" });
      // Already signed in, already consented to this client: no page shown.
      const code = rand();
      codes.set(code, { login, challenge: q.get("code_challenge") });
      const back = new URL(redirectUri);
      back.searchParams.set("code", code);
      back.searchParams.set("state", q.get("state") ?? "");
      return redirect(res, back);
    }
    if (url.pathname === "/token" && req.method === "POST") {
      const form = await readForm(req);
      if (form.get("client_id") !== UPSTREAM_CLIENT.id || form.get("client_secret") !== UPSTREAM_CLIENT.secret)
        return json(res, 401, { error: "invalid_client" });
      if (form.get("grant_type") === "authorization_code") {
        const code = codes.get(form.get("code"));
        codes.delete(form.get("code"));
        if (!code || sha256(form.get("code_verifier") ?? "") !== code.challenge)
          return json(res, 400, { error: "invalid_grant" });
        return json(res, 200, issue(code.login));
      }
      if (form.get("grant_type") === "refresh_token") {
        const login = refresh.get(form.get("refresh_token"));
        refresh.delete(form.get("refresh_token")); // rotates: one use
        if (!login) return json(res, 400, { error: "invalid_grant" });
        return json(res, 200, issue(login));
      }
      return json(res, 400, { error: "unsupported_grant_type" });
    }
    if (url.pathname === "/user") {
      const login = bearer(req);
      if (!login) return json(res, 401, {});
      return json(res, 200, { id: PEOPLE[login], login });
    }
    if (url.pathname === "/pets") {
      const login = bearer(req);
      seen.push(login ?? `refused:${req.headers.authorization ?? "nothing"}`);
      if (!login) return json(res, 401, { message: "bad credentials" });
      return json(res, 200, [{ id: 1, name: `the pet of ${login}` }]);
    }
    json(res, 404, {});
  });
  return {
    ...server,
    seen,
    setRedirectUri: (uri) => (redirectUri = uri),
    /** Every access token of this person stops working, as at expiry. */
    expire: (login) => {
      for (const [token, who] of access) if (who === login) access.delete(token);
    },
    refreshTokensLive: () => refresh.size,
  };
}

// ------------------------------------- stored upstream tokens, encrypted

class Vault {
  #key;
  #indexKey;
  #file;
  #records = {};
  constructor(file, secret) {
    // Two keys from one secret: one encrypts, one hides the subject.
    this.#key = createHmac("sha256", secret).update("encrypt").digest();
    this.#indexKey = createHmac("sha256", secret).update("index").digest();
    this.#file = file;
  }
  #id(subject) {
    return createHmac("sha256", this.#indexKey).update(subject).digest("base64url");
  }
  put(subject, tokens) {
    const iv = randomBytes(12);
    const id = this.#id(subject);
    const cipher = createCipheriv("aes-256-gcm", this.#key, iv);
    cipher.setAAD(Buffer.from(id)); // a record cannot be moved to another person
    const data = Buffer.concat([cipher.update(JSON.stringify(tokens)), cipher.final()]);
    this.#records[id] = [iv, data, cipher.getAuthTag()].map((b) => b.toString("base64url"));
    writeFileSync(this.#file, JSON.stringify({ v: 1, records: this.#records }), { mode: 0o600 });
  }
  get(subject) {
    const id = this.#id(subject);
    const record = this.#records[id];
    if (!record) return undefined;
    const [iv, data, tag] = record.map((s) => Buffer.from(s, "base64url"));
    const decipher = createDecipheriv("aes-256-gcm", this.#key, iv);
    decipher.setAAD(Buffer.from(id));
    decipher.setAuthTag(tag);
    return JSON.parse(Buffer.concat([decipher.update(data), decipher.final()]).toString());
  }
  delete(subject) {
    delete this.#records[this.#id(subject)];
    writeFileSync(this.#file, JSON.stringify({ v: 1, records: this.#records }));
  }
}

// ------------------------------------- the built-in authorization server

/**
 * `defenses` exists only so that the attack scenarios can show what each
 * defense stops. The product would have no such switch.
 */
async function createAuthServer({ origin, upstream, vault, clients, allow, accessTtl, defenses }) {
  const issuer = origin;
  const resource = `${origin}/mcp`;
  const callback = `${origin}/oauth/callback`;
  const { privateKey, publicKey } = await generateKeyPair("ES256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "ES256", use: "sig" };
  const csrfKey = randomBytes(32);
  const consents = new Map(); // tx -> authorization request, before consent
  const pending = new Map(); // state -> approved request, between consent and callback
  const codes = new Map(); // our authorization codes
  const refreshTokens = new Map(); // sha256(token) -> grant
  const refreshes = new Map(); // subject -> promise: one upstream refresh at a time
  const refreshedAt = new Map(); // subject -> when the last upstream refresh finished
  const log = [];

  const metadata = {
    issuer,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    jwks_uri: `${origin}/oauth/jwks`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    // No registration_endpoint: Dynamic Client Registration is not offered.
  };

  /** The page for a request that must not be redirected anywhere. */
  const refuse = (res, status, why) => {
    log.push(`refused: ${why}`);
    res.writeHead(status, { "content-type": "text/plain" }).end(why);
  };

  async function upstreamToken(form) {
    const response = await fetch(`${upstream.origin}/token`, {
      method: "POST",
      body: new URLSearchParams({
        client_id: UPSTREAM_CLIENT.id,
        client_secret: UPSTREAM_CLIENT.secret,
        ...form,
      }),
    });
    return response.ok ? response.json() : undefined;
  }

  async function mint(grant) {
    const now = Math.floor(Date.now() / 1000);
    const accessToken = await new SignJWT({ client_id: grant.clientId, scope: "mcp" })
      .setProtectedHeader({ alg: "ES256", kid: jwk.kid, typ: "at+jwt" })
      .setIssuer(issuer)
      .setAudience(resource)
      .setSubject(grant.subject)
      .setIssuedAt(now)
      .setExpirationTime(now + accessTtl)
      .setJti(rand(12))
      .sign(privateKey);
    const refreshToken = `imr_${rand(32)}`;
    refreshTokens.set(sha256(refreshToken), grant); // only the digest is kept
    return {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: accessTtl,
      refresh_token: refreshToken,
      scope: "mcp",
    };
  }

  async function handle(req, res) {
    const url = new URL(req.url, origin);

    if (url.pathname === "/.well-known/oauth-authorization-server") return json(res, 200, metadata);
    if (url.pathname === "/oauth/jwks") return json(res, 200, { keys: [jwk] });

    if (url.pathname === "/oauth/authorize" && req.method === "GET") {
      const q = url.searchParams;
      const client = await clients(q.get("client_id") ?? "");
      // Nothing is redirected until the client and its redirect URI are known.
      if (!client) return refuse(res, 400, "unknown client");
      if (!client.redirect_uris.includes(q.get("redirect_uri"))) // exact strings
        return refuse(res, 400, "redirect_uri is not registered for this client");
      if (q.get("response_type") !== "code" || q.get("code_challenge_method") !== "S256" || !q.get("code_challenge"))
        return refuse(res, 400, "PKCE with S256 is required");
      if (q.get("resource") !== null && q.get("resource") !== resource)
        return refuse(res, 400, "unknown resource");
      const request = {
        clientId: client.client_id,
        clientName: client.client_name,
        redirectUri: q.get("redirect_uri"),
        challenge: q.get("code_challenge"),
        clientState: q.get("state"),
        expires: Date.now() + 600_000,
      };
      if (!defenses.consent) return toUpstream(res, request);

      const tx = rand();
      const nonce = rand();
      consents.set(tx, { ...request, nonce });
      const csrf = createHmac("sha256", csrfKey).update(`${tx}.${nonce}`).digest("base64url");
      const host = new URL(request.redirectUri).host;
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy": "default-src 'none'; frame-ancestors 'none'; form-action 'self'",
        "x-frame-options": "DENY",
        "referrer-policy": "no-referrer",
        "set-cookie": `__Host-imcp-consent=${nonce}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600`,
      });
      return res.end(
        `<!doctype html><title>Allow access</title>
<h1>${escapeHtml(request.clientName)} wants to use Petstore as you</h1>
<p>Application: <b>${escapeHtml(request.clientName)}</b> (${escapeHtml(request.clientId)})</p>
<p>It will be sent back to: <b>${escapeHtml(host)}</b> (${escapeHtml(request.redirectUri)})</p>
<p>At the upstream provider it asks for: <b>read:pets</b></p>
<form method="post" action="/oauth/consent">
<input type="hidden" name="tx" value="${tx}"><input type="hidden" name="csrf" value="${csrf}">
<button name="decision" value="allow">Allow</button><button name="decision" value="deny">Deny</button>
</form>`,
      );
    }

    if (url.pathname === "/oauth/consent" && req.method === "POST") {
      const form = await readForm(req);
      const tx = form.get("tx") ?? "";
      const request = consents.get(tx);
      consents.delete(tx); // one answer per page
      const nonce = cookiesOf(req).get("__Host-imcp-consent") ?? "";
      const expected = createHmac("sha256", csrfKey).update(`${tx}.${nonce}`).digest();
      const given = Buffer.from(form.get("csrf") ?? "", "base64url");
      if (!request || request.expires < Date.now() || request.nonce !== nonce ||
          given.length !== expected.length || !timingSafeEqual(given, expected))
        return refuse(res, 400, "the consent form is not valid");
      if (form.get("decision") !== "allow") {
        const back = new URL(request.redirectUri);
        back.searchParams.set("error", "access_denied");
        if (request.clientState) back.searchParams.set("state", request.clientState);
        back.searchParams.set("iss", issuer);
        return redirect(res, back);
      }
      log.push(`consent: ${request.clientId}`);
      return toUpstream(res, request);
    }

    if (url.pathname === "/oauth/callback") {
      const state = url.searchParams.get("state") ?? "";
      const request = pending.get(state);
      pending.delete(state); // single use, whatever happens next
      if (!request || request.expires < Date.now()) return refuse(res, 400, "unknown or expired state");
      // The browser that returns must be the one that approved.
      if (defenses.stateCookie && cookiesOf(req).get("__Host-imcp-state") !== state)
        return refuse(res, 400, "state does not belong to this browser");
      const tokens = await upstreamToken({
        grant_type: "authorization_code",
        code: url.searchParams.get("code") ?? "",
        redirect_uri: callback,
        code_verifier: request.upstreamVerifier,
      });
      if (!tokens) return refuse(res, 502, "the upstream provider refused the code");
      const who = await (
        await fetch(`${upstream.origin}/user`, { headers: { authorization: `Bearer ${tokens.access_token}` } })
      ).json();
      if (!allow.includes(who.login)) return refuse(res, 403, "this account may not sign in");
      const subject = `up:${who.id}`; // the provider's stable id, never the login
      vault.put(subject, { access: tokens.access_token, refresh: tokens.refresh_token });
      const code = rand();
      codes.set(code, { ...request, subject, expires: Date.now() + 60_000 });
      const back = new URL(request.redirectUri);
      back.searchParams.set("code", code);
      if (request.clientState) back.searchParams.set("state", request.clientState);
      back.searchParams.set("iss", issuer);
      return redirect(res, back, {
        "set-cookie": "__Host-imcp-state=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0",
      });
    }

    if (url.pathname === "/oauth/token" && req.method === "POST") {
      const form = await readForm(req);
      if (form.get("grant_type") === "authorization_code") {
        const code = codes.get(form.get("code") ?? "");
        codes.delete(form.get("code") ?? "");
        if (!code || code.expires < Date.now() || code.clientId !== form.get("client_id") ||
            code.redirectUri !== form.get("redirect_uri") || sha256(form.get("code_verifier") ?? "") !== code.challenge)
          return json(res, 400, { error: "invalid_grant" });
        return json(res, 200, await mint({ subject: code.subject, clientId: code.clientId }));
      }
      if (form.get("grant_type") === "refresh_token") {
        const digest = sha256(form.get("refresh_token") ?? "");
        const grant = refreshTokens.get(digest);
        refreshTokens.delete(digest); // rotation: a refresh token works once
        if (!grant || grant.clientId !== form.get("client_id") || !vault.get(grant.subject))
          return json(res, 400, { error: "invalid_grant" });
        log.push(`refresh: ${grant.subject}`);
        return json(res, 200, await mint(grant));
      }
      return json(res, 400, { error: "unsupported_grant_type" });
    }
    return false;
  }

  /** Called only after consent. The state and its cookie are created here. */
  function toUpstream(res, request) {
    const state = rand(32);
    const upstreamVerifier = rand(48);
    pending.set(state, { ...request, upstreamVerifier, expires: Date.now() + 600_000 });
    const to = new URL(`${upstream.origin}/authorize`);
    to.search = new URLSearchParams({
      response_type: "code",
      client_id: UPSTREAM_CLIENT.id,
      redirect_uri: callback,
      scope: "read:pets",
      state,
      code_challenge: sha256(upstreamVerifier),
      code_challenge_method: "S256",
    }).toString();
    return redirect(res, to, {
      "set-cookie": [
        `__Host-imcp-state=${state}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600`,
        "__Host-imcp-consent=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0",
      ],
    });
  }

  /** specs/134: the upstream credential of the person the call is for. */
  const credentialProvider = {
    resolve: ({ subject }) => {
      const tokens = subject === undefined ? undefined : vault.get(subject);
      return Promise.resolve(
        tokens ? { headers: { authorization: `Bearer ${tokens.access}` } } : { unavailable: "not-obtained" },
      );
    },
    invalidate: ({ subject }) => {
      if (subject === undefined) return Promise.resolve(false);
      let running = refreshes.get(subject);
      // FINDING: a call whose 401 arrives after another call's refresh has
      // finished asks for a second refresh, because invalidate() is not told
      // which token was refused. Without the next line the three calls of
      // scenario 2 refresh twice. The product should compare the refused
      // token with the stored one instead of using a clock; see plan.md.
      if (!running && defenses.refreshGuard && Date.now() - (refreshedAt.get(subject) ?? 0) < 5000)
        return Promise.resolve(true);
      if (!running) {
        running = (async () => {
          const held = vault.get(subject);
          const tokens = held && (await upstreamToken({ grant_type: "refresh_token", refresh_token: held.refresh }));
          if (!tokens) return false;
          vault.put(subject, { access: tokens.access_token, refresh: tokens.refresh_token });
          refreshedAt.set(subject, Date.now());
          log.push(`upstream refresh: ${subject}`);
          return true;
        })().finally(() => refreshes.delete(subject));
        refreshes.set(subject, running);
      }
      return running;
    },
    secrets: ({ subject }) => {
      const tokens = subject === undefined ? undefined : vault.get(subject);
      return tokens ? [tokens.access, tokens.refresh] : [];
    },
  };

  /** The resource server reads the issuer's documents without a request. */
  const inProcessHttpClient = {
    send: ({ url }) => {
      const body =
        url.pathname === "/.well-known/oauth-authorization-server"
          ? metadata
          : url.pathname === "/oauth/jwks"
            ? { keys: [jwk] }
            : undefined;
      return Promise.resolve({
        status: body ? 200 : 404,
        statusText: "",
        headers: {},
        body: new TextEncoder().encode(JSON.stringify(body ?? {})),
        truncated: false,
      });
    },
  };

  return { issuer, resource, callback, handle, credentialProvider, inProcessHttpClient, log };
}

// --------------------------------------------- everything wired together

async function world({ defenses = {}, accessTtl = 300 } = {}) {
  defenses = { consent: true, stateCookie: true, refreshGuard: true, ...defenses };
  const upstream = await startUpstream();
  const dir = mkdtempSync(join(tmpdir(), "imcp-136-"));
  const vaultFile = join(dir, "upstream-tokens.json");
  const vault = new Vault(vaultFile, "a-secret-from-the-environment");

  // Client ID Metadata Documents, as the product would fetch them over https.
  const documents = {
    "https://client.example/mcp-client.json": {
      client_id: "https://client.example/mcp-client.json",
      client_name: "Scripted Client",
      redirect_uris: ["http://127.0.0.1:9/callback"],
      token_endpoint_auth_method: "none",
    },
    "https://evil.example/client.json": {
      client_id: "https://evil.example/client.json",
      client_name: "Scripted Client", // a name costs an attacker nothing
      redirect_uris: ["https://evil.example/collect"],
      token_endpoint_auth_method: "none",
    },
  };
  const clients = (id) => Promise.resolve(documents[id]);

  let authServer;
  let mcpOrigin;
  // One public origin: the authorization server's paths are answered here,
  // everything else goes to the unchanged Instant MCP HTTP transport.
  const front = await listen(async (req, res) => {
    if ((await authServer.handle(req, res)) !== false) return;
    const target = new URL(req.url, mcpOrigin);
    const out = http.request(target, { method: req.method, headers: req.headers }, (back) => {
      res.writeHead(back.statusCode, back.headers);
      back.pipe(res);
    });
    out.on("error", () => res.destroy());
    req.pipe(out);
  });
  authServer = await createAuthServer({
    origin: front.origin,
    upstream,
    vault,
    clients,
    allow: ["alice", "bob"],
    accessTtl,
    defenses,
  });
  upstream.setRedirectUri(authServer.callback);

  const oauth = new OAuthTokenAuth({
    issuer: authServer.issuer,
    audience: authServer.resource,
    allowPrivateNetwork: true,
    httpClient: authServer.inProcessHttpClient,
    clockToleranceSeconds: 0,
  });
  await oauth.start();
  const runtime = await createRuntime({
    config: {
      version: 1,
      source: "/prototype/config.yaml",
      api: { openapi: PETSTORE, baseUrl: upstream.origin },
      operations: new Map([["listPets", { allowWrite: false }]]),
      http: { timeoutMs: 2000, maxResponseBytes: 4096, allowPrivateNetwork: true },
      server: { transport: "http", host: "127.0.0.1", port: 0 },
    },
    credentialProvider: authServer.credentialProvider,
  });
  const adapter = new HttpTransportAdapter({
    createServer: () => createMcpServer(runtime, { version: "0.0.0-prototype" }),
    info: { version: "0.0.0-prototype", toolCount: runtime.tools.length },
    port: 0,
    shutdownGraceMs: 100,
    auth: oauth,
  });
  mcpOrigin = new URL(await adapter.listen()).origin;

  return {
    upstream,
    vault,
    vaultFile,
    authServer,
    url: new URL(authServer.resource),
    close: async () => {
      await adapter.close();
      await front.close();
      await upstream.close();
    },
  };
}

// ------------------------------------------------ the scripted browser

/** A person's browser: a cookie jar per origin, and redirects by hand. */
function browser(w, login) {
  const jar = new Map([[w.upstream.origin, new Map([["up", login]])]]);
  const local = [w.upstream.origin, w.url.origin];
  async function request(url, init = {}) {
    const origin = new URL(url).origin;
    const cookies = [...(jar.get(origin) ?? [])].map(([k, v]) => `${k}=${v}`).join("; ");
    const response = await fetch(url, {
      ...init,
      redirect: "manual",
      headers: { ...init.headers, ...(cookies && { cookie: cookies }) },
    });
    for (const line of response.headers.getSetCookie()) {
      const [pair, ...attributes] = line.split(";").map((s) => s.trim());
      const [name, value] = pair.split("=");
      const mine = jar.get(origin) ?? new Map();
      if (attributes.includes("Max-Age=0")) mine.delete(name);
      else mine.set(name, value);
      jar.set(origin, mine);
    }
    return response;
  }
  /** Follow redirects until a page, or a URL that leaves these servers. */
  async function open(url, init) {
    let response = await request(url, init);
    while (response.status === 302) {
      const next = response.headers.get("location");
      if (!local.includes(new URL(next).origin)) return { left: new URL(next) };
      response = await request(next);
    }
    return { status: response.status, text: await response.text(), headers: response.headers };
  }
  /** Press a button on the consent page. */
  function answer(page, decision, { follow = true } = {}) {
    const field = (name) => new RegExp(`name="${name}" value="([^"]*)"`).exec(page.text)?.[1] ?? "";
    const init = {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ tx: field("tx"), csrf: field("csrf"), decision }).toString(),
    };
    return follow ? open(`${w.url.origin}/oauth/consent`, init) : request(`${w.url.origin}/oauth/consent`, init);
  }
  return { open, answer, request };
}

/** The MCP SDK's client, with the storage an OAuthClientProvider needs. */
function sdkClient(w) {
  const saved = {};
  const provider = {
    redirectUrl: "http://127.0.0.1:9/callback",
    clientMetadataUrl: "https://client.example/mcp-client.json",
    clientMetadata: { client_name: "Scripted Client", redirect_uris: ["http://127.0.0.1:9/callback"] },
    clientInformation: () => saved.client,
    saveClientInformation: (c) => void (saved.client = c),
    tokens: () => saved.tokens,
    saveTokens: (t) => void (saved.tokens = t),
    redirectToAuthorization: (u) => void (saved.authorizationUrl = u),
    saveCodeVerifier: (v) => void (saved.verifier = v),
    codeVerifier: () => saved.verifier,
  };
  const transport = () => new StreamableHTTPClientTransport(w.url, { authProvider: provider });
  return { saved, transport };
}

async function signIn(w, login) {
  const sdk = sdkClient(w);
  const first = sdk.transport();
  const client = new Client({ name: "scripted", version: "0" });
  await client.connect(first).then(
    () => {
      throw new Error("connected without signing in");
    },
    () => {},
  );
  const person = browser(w, login);
  const page = await person.open(sdk.saved.authorizationUrl);
  if (page.status !== 200) return { refused: page, sdk };
  const done = await person.answer(page, "allow");
  if (!done.left) return { refused: done, sdk, page };
  await first.finishAuth(done.left.searchParams.get("code"));
  const connected = new Client({ name: "scripted", version: "0" });
  await connected.connect(sdk.transport());
  return { client: connected, sdk, page, returned: done.left };
}

const call = async (client) => {
  const result = await client.callTool({ name: "listPets" });
  return result.content.map((c) => c.text).join("");
};

/** Build an authorization request by hand, as an attacker's client would. */
function evilRequest(w) {
  const verifier = rand(48);
  const url = new URL(`${w.url.origin}/oauth/authorize`);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: "https://evil.example/client.json",
    redirect_uri: "https://evil.example/collect",
    code_challenge: sha256(verifier),
    code_challenge_method: "S256",
    resource: w.authServer.resource,
    state: "x",
  }).toString();
  const redeem = async (code) => {
    const response = await fetch(`${w.url.origin}/oauth/token`, {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: "https://evil.example/client.json",
        redirect_uri: "https://evil.example/collect",
        code_verifier: verifier,
      }),
    });
    const tokens = await response.json();
    const answer = await fetch(w.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${tokens.access_token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "evil", version: "0" } },
      }),
    });
    return answer.status;
  };
  return { url, redeem };
}

// ------------------------------------------------------------ scenarios

let failed = 0;
function check(name, ok, detail = "") {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `  [${detail}]` : ""}`);
}

async function main() {
  console.log("\n1. Two people sign in with the SDK's client and call the same tool");
  let w = await world();
  const alice = await signIn(w, "alice");
  const bob = await signIn(w, "bob");
  check("the SDK client used its Client ID Metadata Document, without registering",
    alice.sdk.saved.client?.client_secret === undefined && alice.sdk.saved.authorizationUrl.searchParams.get("client_id") === "https://client.example/mcp-client.json",
    JSON.stringify(alice.sdk.saved.client));
  check("the consent page names the client, the redirect host and the upstream scope",
    /Scripted Client/.test(alice.page.text) && /127\.0\.0\.1:9/.test(alice.page.text) && /read:pets/.test(alice.page.text));
  check("the consent page cannot be framed",
    /frame-ancestors 'none'/.test(alice.page.headers.get("content-security-policy")) && alice.page.headers.get("x-frame-options") === "DENY");
  check("the authorization response names the issuer (RFC 9207)", alice.returned.searchParams.get("iss") === w.authServer.issuer);
  const fromAlice = await call(alice.client);
  const fromBob = await call(bob.client);
  check("each person gets their own data", /the pet of alice/.test(fromAlice) && /the pet of bob/.test(fromBob), fromAlice.trim());
  check("the upstream API saw two different people", w.upstream.seen.join(",") === "alice,bob", w.upstream.seen.join(","));
  const stored = w.vault.get("up:1001");
  check("the client never held an upstream token",
    !JSON.stringify(alice.sdk.saved).includes(stored.access) && !JSON.stringify(alice.sdk.saved).includes(stored.refresh));
  check("the upstream never saw a token Instant MCP issued",
    !w.upstream.seen.some((s) => s.includes(alice.sdk.saved.tokens.access_token)));

  console.log("\n2. The upstream access token expires");
  await new Promise((r) => setTimeout(r, 10));
  w.upstream.expire("alice");
  const again = await call(alice.client);
  check("a read is answered after one upstream refresh", /the pet of alice/.test(again) && w.authServer.log.filter((l) => l === "upstream refresh: up:1001").length === 1,
    w.upstream.seen.slice(2).join(","));
  for (const refreshGuard of [true, false]) {
    const w2 = await world({ defenses: { refreshGuard } });
    const person = await signIn(w2, "alice");
    w2.upstream.expire("alice");
    const together = await Promise.all([call(person.client), call(person.client), call(person.client)]);
    const count = w2.authServer.log.filter((l) => l === "upstream refresh: up:1001").length;
    check("three calls at once are all answered", together.every((t) => /the pet of alice/.test(t)));
    if (refreshGuard) check("and share one refresh of the rotating refresh token", count === 1, `${count} refresh(es)`);
    else check("WITHOUT the guard in invalidate(): a late 401 refreshes again", count > 1, `${count} refresh(es)`);
    await person.client.close();
    await w2.close();
  }

  console.log("\n3. The stored tokens");
  const file = readFileSync(w.vaultFile, "utf8");
  const held = w.vault.get("up:1001");
  check("the file on disk holds no token, subject or login",
    !file.includes(held.access) && !file.includes(held.refresh) && !file.includes("up:1001") && !file.includes("alice"), `${file.length} bytes`);
  let wrongKey = "read";
  try {
    const other = new Vault(w.vaultFile, "another-secret");
    wrongKey = other.get("up:1001") === undefined ? "nothing found" : "read";
  } catch {
    wrongKey = "refused";
  }
  check("another key reads nothing from it", wrongKey !== "read", wrongKey);

  console.log("\n4. A person is removed");
  w.vault.delete("up:1002");
  const afterRemoval = await call(bob.client);
  check("their next call sends nothing upstream", /credential-unavailable/.test(afterRemoval) && w.upstream.seen.at(-1) !== "bob", afterRemoval.trim().slice(0, 60));

  console.log("\n5. Someone who is not on the list");
  const mallory = await signIn(w, "mallory");
  check("is refused after the upstream sign-in, and nothing is stored", mallory.refused?.status === 403 && w.vault.get("up:1003") === undefined, mallory.refused?.text);
  await alice.client.close();
  await bob.client.close();
  await w.close();

  console.log("\n6. The access token Instant MCP issued expires");
  w = await world({ accessTtl: 1 });
  const carol = await signIn(w, "alice");
  await new Promise((r) => setTimeout(r, 1600));
  const refreshed = await call(carol.client);
  check("the SDK client refreshes it and the call succeeds", /the pet of alice/.test(refreshed) && w.authServer.log.includes("refresh: up:1001"));
  await carol.client.close();
  await w.close();

  console.log("\n7. Confused deputy: a crafted link, a victim already signed in upstream");
  for (const consent of [true, false]) {
    w = await world({ defenses: { consent, stateCookie: true } });
    const attack = evilRequest(w);
    const victim = await browser(w, "alice").open(attack.url);
    if (consent) {
      check("with the consent page: the victim sees a page and nothing is sent to the attacker",
        victim.status === 200 && victim.left === undefined && /evil\.example/.test(victim.text));
    } else {
      const status = victim.left ? await attack.redeem(victim.left.searchParams.get("code")) : 0;
      check("WITHOUT it: the attacker receives a code and calls the server as the victim",
        victim.left?.host === "evil.example" && status === 200, `attacker's request answered ${status}`);
    }
    await w.close();
  }

  console.log("\n8. Consent bypass: the attacker approves, the victim finishes");
  for (const stateCookie of [true, false]) {
    w = await world({ defenses: { consent: true, stateCookie } });
    const attack = evilRequest(w);
    const attacker = browser(w, "mallory");
    const page = await attacker.open(attack.url);
    const approved = await attacker.answer(page, "allow", { follow: false });
    const upstreamUrl = approved.headers.get("location"); // sent to the victim instead of followed
    const victim = await browser(w, "alice").open(upstreamUrl);
    if (stateCookie) {
      check("with the state cookie: the callback refuses the victim's browser",
        victim.status === 400 && victim.left === undefined, victim.text);
    } else {
      const status = victim.left ? await attack.redeem(victim.left.searchParams.get("code")) : 0;
      check("WITHOUT it: the attacker receives a code and calls the server as the victim",
        victim.left?.host === "evil.example" && status === 200, `attacker's request answered ${status}`);
    }
    await w.close();
  }

  console.log("\n9. Requests that must never be redirected");
  w = await world();
  const b = browser(w, "alice");
  const good = sdkClient(w);
  const base = new URL(`${w.url.origin}/oauth/authorize`);
  const params = {
    response_type: "code",
    client_id: "https://client.example/mcp-client.json",
    redirect_uri: "http://127.0.0.1:9/callback",
    code_challenge: sha256("v"),
    code_challenge_method: "S256",
  };
  const tryWith = async (change) => {
    base.search = new URLSearchParams({ ...params, ...change }).toString();
    return b.open(base);
  };
  check("a redirect URI that differs by a path segment", (await tryWith({ redirect_uri: "http://127.0.0.1:9/callback/x" })).status === 400);
  check("a redirect URI of another client", (await tryWith({ redirect_uri: "https://evil.example/collect" })).status === 400);
  check("an unknown client", (await tryWith({ client_id: "https://nobody.example/c.json" })).status === 400);
  check("no PKCE", (await tryWith({ code_challenge_method: "plain" })).status === 400);
  const page = await tryWith({});
  const forged = await browser(w, "alice").answer(page, "allow"); // another browser: no cookie
  check("a consent form posted from another browser", forged.status === 400, forged.text);
  const fresh = await tryWith({});
  const replay = await b.answer(fresh, "allow");
  const second = await b.answer(fresh, "allow");
  check("a consent form posted twice", replay.left !== undefined && second.status === 400);
  const code = replay.left.searchParams.get("code");
  const redeem = (verifier) =>
    fetch(`${w.url.origin}/oauth/token`, {
      method: "POST",
      body: new URLSearchParams({ grant_type: "authorization_code", code, client_id: params.client_id, redirect_uri: params.redirect_uri, code_verifier: verifier }),
    });
  check("a code redeemed with the wrong verifier, then with the right one (single use)",
    (await redeem("wrong")).status === 400 && (await redeem("v")).status === 400);
  void good;
  await w.close();

  console.log(failed === 0 ? "\nAll checks passed." : `\n${failed} check(s) FAILED.`);
  process.exit(failed === 0 ? 0 : 1);
}

await main();
