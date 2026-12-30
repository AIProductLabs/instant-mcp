// An offline upstream provider for tests of per-person sign-in
// (specs/136-per-person-upstream, "Testing"): one pre-registered client,
// PKCE, a person who is already signed in and has already consented, an API
// that answers each person as themselves, and switches for the ways
// providers differ. Everything is on loopback; keys are generated here.
import { createHash, randomBytes } from "node:crypto";
import type http from "node:http";
import type { webcrypto } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import type { UpstreamAuthRef } from "../../src/config/index.js";
import {
  startServer,
  type Recorded,
  type TestServer,
} from "../executor/helpers.js";

/** Someone with an account at the provider. */
export interface TestPerson {
  /** The stable id: `sub` of an ID token, `id` of the identity endpoint. */
  readonly id: string | number;
  /** Further members of their identity. */
  readonly claims?: Readonly<Record<string, unknown>>;
}

export interface UpstreamProviderOptions {
  /**
   * An OpenID provider: a discovery document, keys, an ID token, and the
   * client secret in HTTP Basic. Default false: endpoints written out, an
   * identity endpoint, the secret in the body, as GitHub.
   */
  readonly oidc?: boolean;
  /** Each refresh returns a new refresh token and ends the old. Default true. */
  readonly rotate?: boolean;
  /** A refresh ends the access token it replaces. Default: as `rotate`. */
  readonly endOldAccessToken?: boolean;
  /** An error is reported with HTTP 200, as GitHub does. Default false. */
  readonly errorsWith200?: boolean;
  /** `expires_in`, in seconds. `null`: none is stated. Default 3600. */
  readonly expiresIn?: number | string | null;
  /** How scopes are separated in a token response. Default a space. */
  readonly scopeSeparator?: " " | ",";
  /** Send `iss` with the authorization response, and say so. Default false. */
  readonly sendIss?: boolean;
  /** Replaces members of the discovery document. */
  readonly discovery?: Readonly<Record<string, unknown>>;
  /**
   * How the client says who it is, at the token and revocation endpoints.
   * `none`: it was registered without a secret, and one is refused.
   * Default: `basic` for an OpenID provider, `body` otherwise, and `body`
   * at the revocation endpoint.
   */
  readonly clientAuthentication?: "basic" | "body" | "none";
  /** false: no refresh token is given, as without `offline_access`. */
  readonly refreshToken?: boolean;
  /** The scopes granted, whatever is asked for. Default: those asked for. */
  readonly grantScopes?: readonly string[];
}

export interface IdTokenOverrides {
  /** Replaces claims; `null` removes one. */
  readonly claims?: Readonly<Record<string, unknown>>;
  /** Sign with a key the provider does not publish. */
  readonly foreignKey?: boolean;
  /** An unsigned token (`alg: none`). */
  readonly unsigned?: boolean;
  /** Seconds from now. Default 300. */
  readonly expiresIn?: number;
}

export interface TestUpstreamProvider {
  readonly origin: string;
  /** The issuer identifier, with `oidc`. */
  readonly issuer: string;
  readonly clientId: string;
  readonly clientSecret: string;
  /** The environment a server of the mode runs with. */
  readonly env: Readonly<Record<string, string>>;
  /** The base URL of the API the provider protects. */
  readonly apiUrl: string;
  readonly server: TestServer;
  /** `server.auth` for a server at `publicUrl`, as the loader would give it. */
  auth(
    publicUrl?: string,
    more?: Partial<UpstreamAuthRef["provider"]>,
  ): UpstreamAuthRef;
  /** Who the browser is signed in as at the provider. */
  person: TestPerson;
  /**
   * What a browser does with the authorization URL: the provider redirects
   * at once, without a page, because the person is signed in and has
   * consented. Returns the query of the redirect to the callback.
   */
  authorize(url: string): Promise<URLSearchParams>;
  /** Changes what the next ID tokens look like. */
  idToken: IdTokenOverrides;
  /**
   * Replaces the published key, as a rotation does. With `keepKid`, the new
   * key has the key id of the old one.
   */
  rotateKey(keepKid?: boolean): Promise<void>;
  /** Ends an access token, as its expiry does. */
  expire(accessToken: string): void;
  /** Revokes everything issued to a person: their next refresh is refused. */
  endGrant(id: string | number): void;
  /** The next token request is answered with this error. */
  failNext(error: string, status?: number): void;
  /**
   * Holds every answer of the token endpoint until the function returned
   * is called.
   */
  hold(): () => void;
  /** Requests received by the token endpoint, by grant type. */
  tokenRequests(grantType?: string): Recorded[];
  /** Requests received by the API. */
  apiRequests(): Recorded[];
  /** Tokens presented to the revocation endpoint. */
  readonly revoked: string[];
  /** Whether an access token would be accepted by the API now. */
  accepts(accessToken: string): boolean;
  close(): Promise<void>;
}

interface Key {
  readonly kid: string;
  readonly privateKey: webcrypto.CryptoKey;
  readonly jwk: JWK;
}

interface Code {
  readonly person: TestPerson;
  readonly challenge: string | null;
  readonly redirectUri: string;
  readonly nonce: string | null;
  readonly scopes: readonly string[];
}

interface Issued {
  readonly person: TestPerson;
  readonly scopes: readonly string[];
}

let keyCounter = 0;
async function newKey(as?: string): Promise<Key> {
  const { publicKey, privateKey } = await generateKeyPair("ES256", {
    extractable: true,
  });
  const kid = as ?? `upstream-key-${++keyCounter}`;
  return {
    kid,
    privateKey,
    jwk: { ...(await exportJWK(publicKey)), kid, alg: "ES256", use: "sig" },
  };
}

const b64 = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

export const TEST_PUBLIC_URL = "https://mcp.example.test/mcp";

export async function startUpstreamProvider(
  options: UpstreamProviderOptions = {},
): Promise<TestUpstreamProvider> {
  const oidc = options.oidc ?? false;
  const rotate = options.rotate ?? true;
  const endOld = options.endOldAccessToken ?? rotate;
  const clientId = "instant-mcp-test-client";
  const clientSecret = `secret-${randomBytes(12).toString("hex")}`;
  let key = await newKey();
  const foreign = await newKey();

  const codes = new Map<string, Code>();
  const accessTokens = new Map<string, Issued>();
  const refreshTokens = new Map<string, Issued>();
  /** The access token each refresh token came with. */
  const pairedAccess = new Map<string, string>();
  const revoked: string[] = [];
  let failing: { error: string; status: number } | undefined;
  let gate: Promise<void> | undefined;
  let serial = 0;
  let origin = "";

  const json = (res: http.ServerResponse, status: number, body: unknown) => {
    res.statusCode = status;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(body));
  };
  const oauthError = (res: http.ServerResponse, error: string, status = 400) =>
    json(res, options.errorsWith200 ? 200 : status, {
      error,
      // What must never reach a result, a log line or a message.
      error_description: `SECRET-DESCRIPTION for ${error}`,
    });

  /** The client's id and secret, from Basic or from the body. */
  const authenticated = (
    req: Recorded,
    form: URLSearchParams,
    how = options.clientAuthentication ?? (oidc ? "basic" : "body"),
  ): boolean => {
    const header = req.headers.authorization;
    if (how === "none")
      return (
        header === undefined &&
        form.get("client_id") === clientId &&
        !form.has("client_secret")
      );
    if (how === "basic") {
      if (header === undefined || !header.startsWith("Basic ")) return false;
      const [id, secret] = Buffer.from(header.slice(6), "base64")
        .toString("utf8")
        .split(":")
        .map((part) => decodeURIComponent(part.replace(/\+/g, " ")));
      return id === clientId && secret === clientSecret;
    }
    return (
      header === undefined &&
      form.get("client_id") === clientId &&
      form.get("client_secret") === clientSecret
    );
  };

  const issue = async (
    res: http.ServerResponse,
    issued: Issued,
    more: { nonce?: string | null; refreshToken?: string } = {},
  ) => {
    const accessToken = `upstream-access-${++serial}-${randomBytes(9).toString("hex")}`;
    accessTokens.set(accessToken, issued);
    let refreshToken = more.refreshToken;
    if (refreshToken === undefined) {
      refreshToken = `upstream-refresh-${++serial}-${randomBytes(9).toString("hex")}`;
      refreshTokens.set(refreshToken, issued);
    }
    pairedAccess.set(refreshToken, accessToken);
    const body: Record<string, unknown> = {
      access_token: accessToken,
      token_type: "bearer",
      scope: issued.scopes.join(options.scopeSeparator ?? " "),
    };
    // A provider that does not rotate sends the refresh token once.
    if (more.refreshToken === undefined && options.refreshToken !== false)
      body["refresh_token"] = refreshToken;
    if (options.expiresIn !== null)
      body["expires_in"] = options.expiresIn ?? 3600;
    if (oidc && more.nonce !== undefined)
      body["id_token"] = await signIdToken(issued.person, more.nonce);
    json(res, 200, body);
  };

  const overrides: { value: IdTokenOverrides } = { value: {} };
  const signIdToken = async (
    person: TestPerson,
    nonce: string | null,
  ): Promise<string> => {
    const { claims, foreignKey, unsigned, expiresIn } = overrides.value;
    const now = Math.floor(Date.now() / 1000);
    const payload = Object.fromEntries(
      Object.entries({
        iss: origin,
        aud: clientId,
        sub: String(person.id),
        iat: now,
        exp: now + (expiresIn ?? 300),
        ...(nonce !== null && { nonce }),
        ...person.claims,
        ...claims,
      }).filter(([, value]) => value !== null),
    );
    if (unsigned) return `${b64({ alg: "none", typ: "JWT" })}.${b64(payload)}.`;
    const signer = foreignKey ? foreign : key;
    return new SignJWT(payload)
      .setProtectedHeader({ alg: "ES256", kid: signer.kid })
      .sign(signer.privateKey);
  };

  const server = await startServer((req, res) => {
    void handle(req, res).catch(() => {
      res.statusCode = 500;
      res.end();
    });
  });
  origin = server.origin;

  let person: TestPerson = { id: 583231 };

  async function handle(req: Recorded, res: http.ServerResponse) {
    const url = new URL(req.url, origin);

    if (oidc && url.pathname === "/.well-known/openid-configuration") {
      return json(res, 200, {
        issuer: origin,
        authorization_endpoint: `${origin}/authorize`,
        token_endpoint: `${origin}/token`,
        jwks_uri: `${origin}/jwks`,
        code_challenge_methods_supported: ["S256"],
        ...(options.sendIss && {
          authorization_response_iss_parameter_supported: true,
        }),
        ...options.discovery,
      });
    }
    if (oidc && url.pathname === "/jwks")
      return json(res, 200, { keys: [key.jwk] });

    if (url.pathname === "/authorize") {
      const query = url.searchParams;
      const redirectUri = query.get("redirect_uri");
      // An unknown client or redirect URI is not redirected anywhere.
      if (
        query.get("client_id") !== clientId ||
        redirectUri === null ||
        query.get("response_type") !== "code"
      ) {
        res.statusCode = 400;
        return res.end("bad authorization request");
      }
      const challenge = query.get("code_challenge");
      if (challenge !== null && query.get("code_challenge_method") !== "S256") {
        res.statusCode = 400;
        return res.end("bad code_challenge_method");
      }
      const code = `upstream-code-${++serial}-${randomBytes(9).toString("hex")}`;
      codes.set(code, {
        person,
        challenge,
        redirectUri,
        nonce: query.get("nonce"),
        scopes:
          options.grantScopes ??
          (query.get("scope") ?? "").split(" ").filter((s) => s !== ""),
      });
      const back = new URL(redirectUri);
      back.searchParams.set("code", code);
      const state = query.get("state");
      if (state !== null) back.searchParams.set("state", state);
      if (options.sendIss) back.searchParams.set("iss", origin);
      res.statusCode = 302;
      res.setHeader("location", back.toString());
      return res.end();
    }

    if (url.pathname === "/token" && req.method === "POST") {
      if (gate !== undefined) await gate;
      const form = new URLSearchParams(req.body);
      if (failing !== undefined) {
        const { error, status } = failing;
        failing = undefined;
        return error === ""
          ? json(res, status, {})
          : oauthError(res, error, status);
      }
      if (!authenticated(req, form))
        return oauthError(res, "invalid_client", 401);
      if (form.get("grant_type") === "authorization_code") {
        const code = form.get("code") ?? "";
        const found = codes.get(code);
        // A code works once.
        codes.delete(code);
        const verifier = form.get("code_verifier");
        if (
          found === undefined ||
          form.get("redirect_uri") !== found.redirectUri ||
          (found.challenge !== null &&
            (verifier === null ||
              createHash("sha256").update(verifier).digest("base64url") !==
                found.challenge))
        )
          return oauthError(res, "invalid_grant");
        return issue(
          res,
          { person: found.person, scopes: found.scopes },
          { nonce: found.nonce },
        );
      }
      if (form.get("grant_type") === "refresh_token") {
        const presented = form.get("refresh_token") ?? "";
        const found = refreshTokens.get(presented);
        if (found === undefined)
          return oauthError(
            res,
            options.errorsWith200 ? "bad_refresh_token" : "invalid_grant",
          );
        if (endOld) {
          const old = pairedAccess.get(presented);
          if (old !== undefined) accessTokens.delete(old);
        }
        if (rotate) {
          refreshTokens.delete(presented);
          pairedAccess.delete(presented);
          return issue(res, found);
        }
        return issue(res, found, { refreshToken: presented });
      }
      return oauthError(res, "unsupported_grant_type");
    }

    if (url.pathname === "/revoke" && req.method === "POST") {
      const form = new URLSearchParams(req.body);
      if (!authenticated(req, form, options.clientAuthentication ?? "body"))
        return oauthError(res, "invalid_client", 401);
      const token = form.get("token") ?? "";
      revoked.push(token);
      const issued = refreshTokens.get(token) ?? accessTokens.get(token);
      // Revoking one token ends the grant, as Google does.
      if (issued !== undefined) endGrant(issued.person.id);
      return json(res, 200, {});
    }

    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    const caller = bearer === undefined ? undefined : accessTokens.get(bearer);

    if (url.pathname === "/me") {
      if (caller === undefined) return json(res, 401, { message: "no" });
      return json(res, 200, {
        id: caller.person.id,
        ...caller.person.claims,
      });
    }

    if (url.pathname.startsWith("/api/")) {
      if (caller === undefined)
        return json(res, 401, { message: "Bad credentials" });
      return json(res, 200, {
        // What the API's audit log would name.
        calledAs: String(caller.person.id),
        // An API that echoes what it was sent: it must be redacted.
        echo: req.headers.authorization,
        method: req.method,
      });
    }

    res.statusCode = 404;
    res.end("{}");
  }

  function endGrant(id: string | number) {
    for (const tokens of [accessTokens, refreshTokens])
      for (const [token, issued] of tokens)
        if (String(issued.person.id) === String(id)) tokens.delete(token);
  }

  return {
    origin,
    issuer: origin,
    clientId,
    clientSecret,
    env: { UPSTREAM_CLIENT_SECRET: clientSecret },
    apiUrl: `${origin}/api`,
    server,
    auth(publicUrl = TEST_PUBLIC_URL, more = {}) {
      return {
        type: "upstream",
        publicUrl,
        provider: {
          name: "Test Provider",
          ...(oidc
            ? { issuer: origin }
            : {
                authorizationEndpoint: `${origin}/authorize`,
                tokenEndpoint: `${origin}/token`,
              }),
          revocationEndpoint: `${origin}/revoke`,
          clientId,
          clientSecretEnv: "UPSTREAM_CLIENT_SECRET",
          scopes: ["read"],
          authorizationParams: {},
          identity: oidc
            ? { idToken: true, subject: "sub" }
            : { endpoint: `${origin}/me`, subject: "id" },
          ...more,
        },
        allow: { anyone: true },
        clients: { registered: [] },
        tokens: { accessTokenMinutes: 15, refreshTokenDays: 30 },
        allowPrivateNetwork: true,
      };
    },
    get person() {
      return person;
    },
    set person(value: TestPerson) {
      person = value;
    },
    async authorize(url) {
      const response = await fetch(url, { redirect: "manual" });
      const location = response.headers.get("location");
      if (response.status !== 302 || location === null)
        throw new Error(
          `the provider did not redirect: ${response.status} ${await response.text()}`,
        );
      return new URL(location).searchParams;
    },
    get idToken() {
      return overrides.value;
    },
    set idToken(value: IdTokenOverrides) {
      overrides.value = value;
    },
    async rotateKey(keepKid = false) {
      key = await newKey(keepKid ? key.kid : undefined);
    },
    expire(accessToken) {
      accessTokens.delete(accessToken);
    },
    endGrant,
    failNext(error, status = 400) {
      failing = { error, status };
    },
    hold() {
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      gate = held;
      return () => {
        if (gate === held) gate = undefined;
        release();
      };
    },
    tokenRequests(grantType) {
      return server.requests.filter(
        (r) =>
          r.url === "/token" &&
          (grantType === undefined ||
            new URLSearchParams(r.body).get("grant_type") === grantType),
      );
    },
    apiRequests() {
      return server.requests.filter((r) => r.url.startsWith("/api/"));
    },
    revoked,
    accepts: (accessToken) => accessTokens.has(accessToken),
    close: () => server.close(),
  };
}
