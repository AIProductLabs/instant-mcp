/**
 * The protocol library, configured (specs/136-per-person-upstream, "Build
 * or adopt"; specs/185-authorization-server). `oidc-provider` speaks the
 * client-facing OAuth protocol: the authorization and token endpoints,
 * PKCE, exact redirect URIs, one-time codes, refresh token rotation, the
 * `resource` parameter, the `iss` response parameter, JWT access tokens and
 * Client ID Metadata Documents. Everything it is allowed to do is set here,
 * and what it is not given is off.
 *
 * It is loaded only when the mode is configured: this module is the one
 * place that imports it, and it does so when asked.
 */
import type Provider from "oidc-provider";
import type { KoaContext, Token } from "oidc-provider";
import type { UpstreamAuthRef } from "../config/index.js";
import {
  newRefreshToken,
  RESOURCE_SCOPE,
  type ProtocolState,
} from "./adapter.js";
import { documentHostAllowed, registeredClientMetadata } from "./clients.js";
import { errorPage, PAGE_HEADERS } from "./consent.js";
import type { PersonStore, SigningKeys } from "./store.js";

export type Library = typeof import("oidc-provider");

/** Loads the library. Nothing else in the program does. */
export function loadLibrary(): Promise<Library> {
  return import("oidc-provider");
}

/** RFC 8414 metadata. Served by the library, reduced to what this mode offers. */
export const METADATA_PATH = "/.well-known/oauth-authorization-server";
export const AUTHORIZATION_PATH = "/oauth/authorize";
export const TOKEN_PATH = "/oauth/token";
export const JWKS_PATH = "/oauth/jwks";
/** The consent page of one authorization request: this, then its id. */
export const CONSENT_PATH = "/oauth/consent/";

/** How long an authorization request, its consent and its state live. */
export const PENDING_SECONDS = 600;
/** How long a client has to redeem a code. */
export const CODE_SECONDS = 60;

/** The cookies of the mode, by what they are for. */
export interface CookieNames {
  /** The library's: the browser an authorization request began in. */
  readonly interaction: string;
  /** The library's: the browser that may finish it. */
  readonly resume: string;
  /** The library's session, which names nothing here. */
  readonly session: string;
  /** Tied to the token in the consent form. */
  readonly consent: string;
  /** Tied to the state sent to the upstream provider. */
  readonly state: string;
}

/**
 * Over https every cookie has the `__Host-` prefix, which a browser accepts
 * only with `Secure`, `Path=/` and no `Domain`: a page on another host of
 * the same site cannot set or replace it. Over plain http, which the
 * configuration allows only for a trial on a private network, a browser
 * would refuse that prefix, so the names are plain.
 */
export function cookieNames(secure: boolean): CookieNames {
  const prefix = secure ? "__Host-instant-mcp-" : "instant-mcp-";
  return {
    interaction: `${prefix}interaction`,
    resume: `${prefix}resume`,
    session: `${prefix}session`,
    consent: `${prefix}consent`,
    state: `${prefix}state`,
  };
}

// The members of the metadata this mode stands behind. The library also
// describes OpenID Connect, which is not offered: no ID token is issued.
const METADATA_MEMBERS = [
  "issuer",
  "authorization_endpoint",
  "token_endpoint",
  "jwks_uri",
  "response_types_supported",
  "grant_types_supported",
  "code_challenge_methods_supported",
  "token_endpoint_auth_methods_supported",
  "authorization_response_iss_parameter_supported",
  "client_id_metadata_document_supported",
] as const;

export interface ProviderOptions {
  readonly auth: UpstreamAuthRef;
  readonly keys: SigningKeys;
  readonly state: ProtocolState;
  readonly people: Pick<PersonStore, "grant">;
  /** Downloads a client's metadata document. */
  readonly fetch: (url: string | URL, init?: unknown) => Promise<Response>;
  /** Told when the library could not answer, with the error's class. */
  readonly onServerError: (name: string) => void;
}

/**
 * One configured instance of the library, for one set of signing keys. The
 * server makes another when the keys in the store change.
 */
export function buildProvider(
  lib: Library,
  options: ProviderOptions,
): Provider {
  const { auth, keys, state, people } = options;
  const { interactionPolicy, errors } = lib;
  const publicUrl = new URL(auth.publicUrl);
  const issuer = publicUrl.origin;
  const secure = publicUrl.protocol === "https:";
  const names = cookieNames(secure);
  const accessTokenSeconds = auth.tokens.accessTokenMinutes * 60;
  const refreshTokenSeconds = auth.tokens.refreshTokenDays * 86_400;

  // Consent is asked at every sign-in (D-01, D-02): an authorization
  // request goes on only with the answer the callback recorded for it. No
  // earlier sign-in of the same browser counts.
  const answered = (ctx: KoaContext): boolean => {
    const result = ctx.oidc?.result;
    return (
      typeof result?.["login"] === "object" &&
      typeof result["consent"] === "object"
    );
  };
  const policy = interactionPolicy.base();
  policy.clear();
  policy.add(
    new interactionPolicy.Prompt({ name: "login", requestable: true }),
  );
  policy.add(
    new interactionPolicy.Prompt(
      { name: "consent", requestable: true },
      new interactionPolicy.Check(
        "every_sign_in",
        "the person is asked at every sign-in",
        "interaction_required",
        (ctx) =>
          answered(ctx)
            ? interactionPolicy.Check.NO_NEED_TO_PROMPT
            : interactionPolicy.Check.REQUEST_PROMPT,
      ),
    ),
  );

  const cookie = { httpOnly: true, sameSite: "lax", secure, path: "/" };
  const provider = new lib.default(issuer, {
    adapter: state.adapter,
    clients: auth.clients.registered.map(registeredClientMetadata),
    // The key that signs first, then those still published.
    jwks: {
      keys: [keys.current, ...keys.published]
        .filter((key, at, all) => all.indexOf(key) === at)
        .map((key) => ({
          ...key.privateJwk,
          kid: key.kid,
          alg: key.alg,
          use: "sig",
        })),
    },
    // Every client is public, and none registers itself.
    clientAuthMethods: ["none"],
    clientDefaults: {
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      // A metadata document states none, and the library's default is an
      // algorithm this server has no key for.
      id_token_signed_response_alg: "ES256",
    },
    responseTypes: ["code"],
    scopes: [],
    claims: {},
    // S256 on every request (D-10). The library offers no other method.
    pkce: { required: () => true },
    // The redirect URI is stated in every request and compared (D-07).
    allowOmittingSingleRegisteredRedirectUri: false,
    routes: {
      authorization: AUTHORIZATION_PATH,
      token: TOKEN_PATH,
      jwks: JWKS_PATH,
    },
    cookies: { names, long: cookie, short: cookie },
    ttl: {
      AccessToken: accessTokenSeconds,
      AuthorizationCode: CODE_SECONDS,
      Grant: PENDING_SECONDS,
      Interaction: PENDING_SECONDS,
      // Without use: each new refresh token lives this long again.
      RefreshToken: refreshTokenSeconds,
      Session: PENDING_SECONDS,
    },
    // Nothing is kept about a browser, so no token is tied to its session.
    expiresWithSession: () => false,
    // Every refresh returns a new refresh token (D-13).
    rotateRefreshToken: true,
    issueRefreshToken: () => true,
    formats: {
      bitsOfOpaqueRandomness: 256,
      customizers: {
        // The sign-in an access token came from, which /mcp checks.
        jwt: (
          _ctx: unknown,
          token: Token,
          parts: { payload: Record<string, unknown> },
        ) => {
          parts.payload["sid"] = token.grantId;
        },
      },
    },
    features: {
      devInteractions: { enabled: false },
      dPoP: { enabled: false },
      pushedAuthorizationRequests: { enabled: false },
      rpInitiatedLogout: { enabled: false },
      userinfo: { enabled: false },
      // No Dynamic Client Registration: a client is known by its metadata
      // document or by `clients.registered` (FR-005).
      registration: { enabled: false },
      clientIdMetadataDocument: {
        enabled: true,
        ack: "draft-03",
        allowFetch: (_ctx: unknown, clientId: string) =>
          documentHostAllowed(auth.clients.metadataDocumentHosts, clientId),
        allowClient: () => true,
        cacheDuration: { min: 30, max: 86_400 },
      },
      resourceIndicators: {
        enabled: true,
        // A token is for this server and for nothing else (D-14).
        defaultResource: () => auth.publicUrl,
        useGrantedResource: () => true,
        getResourceServerInfo: (_ctx: unknown, resource: string) => {
          if (resource !== auth.publicUrl)
            throw new errors.InvalidTarget(
              "resource must be this server's URL",
            );
          return {
            scope: RESOURCE_SCOPE,
            audience: auth.publicUrl,
            accessTokenFormat: "jwt",
            accessTokenTTL: accessTokenSeconds,
            jwt: { sign: { alg: "ES256", kid: keys.current.kid } },
          };
        },
      },
    },
    interactions: {
      policy,
      url: (_ctx: unknown, interaction: { uid: string }) =>
        `${CONSENT_PATH}${interaction.uid}`,
    },
    // A person exists here while their upstream tokens are stored (D-18).
    findAccount: async (_ctx: unknown, subject: string) =>
      (await people.grant(subject)) === undefined
        ? undefined
        : { accountId: subject, claims: () => ({ sub: subject }) },
    fetch: options.fetch,
    fetchResponseBodyLimits: { "client_id metadata document": 5 * 1024 },
    // An error that must not redirect (D-07, D-11) is a page, in fixed
    // words: nothing a request carried is repeated.
    renderError: (ctx: KoaContext, out: { error?: unknown }) => {
      const code =
        typeof out.error === "string" && /^[a-z_]{1,40}$/.test(out.error)
          ? out.error
          : "invalid_request";
      ctx.type = "html";
      ctx.body = errorPage(
        "This sign-in cannot continue",
        `The request to sign in was refused (${code}). The program that sent you here is not known to this server, or its request is not valid.`,
      );
    },
  });

  // The server is reached through the operator's proxy, at `publicUrl`. The
  // routes hand over each request with the host and scheme of that address.
  provider.proxy = true;

  // A refresh token names its sign-in, so that it is found in the store by
  // what the client presents and by nothing kept in memory.
  provider.RefreshToken.prototype.generateTokenId = function (this: Token) {
    if (this.grantId === undefined) throw new errors.InvalidGrant();
    return newRefreshToken(this.grantId);
  };

  provider.use(async (ctx, next) => {
    if (ctx.path === AUTHORIZATION_PATH) {
      // One scope, whatever a client asks for, and the answer in the query
      // of the redirect: the other response modes are pages with a script.
      const query: KoaContext["query"] = {
        ...ctx.query,
        scope: RESOURCE_SCOPE,
      };
      delete query["response_mode"];
      ctx.query = query;
    }
    await next();
    for (const [name, value] of Object.entries(PAGE_HEADERS)) {
      // Metadata and keys may be cached, as the library says.
      if (name === "cache-control" && !isHtml(ctx)) continue;
      ctx.set(name, value);
    }
    if (ctx.path === METADATA_PATH && isObject(ctx.body)) {
      const body = ctx.body;
      ctx.body = {
        ...Object.fromEntries(
          METADATA_MEMBERS.flatMap((member) =>
            body[member] === undefined ? [] : [[member, body[member]]],
          ),
        ),
        scopes_supported: [RESOURCE_SCOPE],
        response_modes_supported: ["query"],
      };
    }
    // The library sets this one cookie on the path it is read at. Here it
    // has `Path=/` like the others, which the `__Host-` prefix requires.
    const cookies = ctx.response.get("set-cookie");
    if (Array.isArray(cookies))
      ctx.set(
        "set-cookie",
        cookies.map((value) =>
          value.startsWith(`${names.resume}=`)
            ? value.replace(/; path=[^;]*/i, "; path=/")
            : value,
        ),
      );
  });

  provider.on("server_error", (_ctx, error) => {
    options.onServerError(error instanceof Error ? error.name : "Error");
  });
  return provider;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isHtml(ctx: KoaContext): boolean {
  return /html/i.test(ctx.type);
}
