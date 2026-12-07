// A local authorization server for tests: it publishes metadata and signing
// keys and signs access tokens. Keys are generated here; nothing leaves the
// machine.
import type { webcrypto } from "node:crypto";
import {
  exportJWK,
  generateKeyPair,
  SignJWT,
  type JWK,
  type JWTPayload,
} from "jose";
import { startServer, type TestServer } from "../executor/helpers.js";

interface SigningKey {
  readonly kid: string;
  readonly alg: string;
  readonly privateKey: webcrypto.CryptoKey;
  readonly jwk: JWK;
}

export interface TestAuthServerOptions {
  /** Path of the issuer identifier, such as "/tenant1". Default: none. */
  readonly path?: string;
  /** Appended to the issuer identifier, as Auth0 does with "/". */
  readonly suffix?: string;
  /** Which metadata document is published. Default "oauth" (RFC 8414). */
  readonly metadata?: "oauth" | "oidc" | "oidc-insert";
  /** Replaces fields of the metadata document. */
  readonly override?: Record<string, unknown>;
  readonly alg?: string;
}

export interface SignOptions {
  /** Seconds from now. Default 300. A negative value is already expired. */
  readonly expiresIn?: number | null;
  /** Sign with this key instead of the server's current one. */
  readonly key?: SigningKey;
  /** The `kid` header. Default: the signing key's. `null` leaves it out. */
  readonly kid?: string | null;
}

export interface TestAuthServer {
  readonly issuer: string;
  readonly origin: string;
  readonly jwksUri: string;
  readonly server: TestServer;
  /** How many times the keys were downloaded. */
  jwksRequests(): number;
  /** An access token; `claims` replace the defaults (a `null` removes one). */
  sign(
    claims?: Record<string, unknown>,
    options?: SignOptions,
  ): Promise<string>;
  /** Replace the published key with a new one, as a rotation does. */
  rotate(): Promise<void>;
  /** A key the server does not publish, for forged tokens. */
  foreignKey(kid?: string): Promise<SigningKey>;
  readonly currentKey: SigningKey;
  close(): Promise<void>;
}

export const TEST_AUDIENCE = "https://mcp.example.test/mcp";

let counter = 0;
async function newKey(alg: string, kid?: string): Promise<SigningKey> {
  const { publicKey, privateKey } = await generateKeyPair(alg, {
    extractable: true,
  });
  const id = kid ?? `test-key-${++counter}`;
  const jwk = { ...(await exportJWK(publicKey)), kid: id, alg, use: "sig" };
  return { kid: id, alg, privateKey, jwk };
}

export async function startAuthServer(
  options: TestAuthServerOptions = {},
): Promise<TestAuthServer> {
  const alg = options.alg ?? "ES256";
  const path = options.path ?? "";
  const kind = options.metadata ?? "oauth";
  let key = await newKey(alg);
  let issuer = "";
  let jwksUri = "";

  const metadataPath =
    kind === "oauth"
      ? `/.well-known/oauth-authorization-server${path}`
      : kind === "oidc-insert"
        ? `/.well-known/openid-configuration${path}`
        : `${path}/.well-known/openid-configuration`;

  const server = await startServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === metadataPath) {
      res.end(
        JSON.stringify({
          issuer,
          jwks_uri: jwksUri,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          ...options.override,
        }),
      );
    } else if (req.url === `${path}/jwks`) {
      res.end(JSON.stringify({ keys: [key.jwk] }));
    } else {
      res.statusCode = 404;
      res.end("{}");
    }
  });
  issuer = `${server.origin}${path}${options.suffix ?? ""}`;
  jwksUri = `${server.origin}${path}/jwks`;

  return {
    issuer,
    origin: server.origin,
    jwksUri,
    server,
    get currentKey() {
      return key;
    },
    jwksRequests: () =>
      server.requests.filter((r) => r.url === `${path}/jwks`).length,
    async sign(claims = {}, signOptions = {}) {
      const signer = signOptions.key ?? key;
      const payload: JWTPayload = Object.fromEntries(
        Object.entries({
          iss: issuer,
          aud: TEST_AUDIENCE,
          sub: "user-123",
          scope: "mcp:tools",
          ...claims,
        }).filter(([, value]) => value !== null),
      );
      const kid = signOptions.kid === undefined ? signer.kid : signOptions.kid;
      const jwt = new SignJWT(payload)
        .setProtectedHeader({
          alg: signer.alg,
          typ: "at+jwt",
          ...(kid !== null && { kid }),
        })
        .setIssuedAt();
      const expiresIn = signOptions.expiresIn;
      if (expiresIn !== null)
        jwt.setExpirationTime(
          Math.floor(Date.now() / 1000) + (expiresIn ?? 300),
        );
      return jwt.sign(signer.privateKey);
    },
    async rotate() {
      key = await newKey(alg);
    },
    foreignKey: (kid) => newKey(alg, kid),
    close: () => server.close(),
  };
}

const b64 = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

/** A token with `alg: none` and no signature. */
export function unsignedToken(claims: Record<string, unknown>): string {
  return `${b64({ alg: "none", typ: "JWT" })}.${b64({
    exp: Math.floor(Date.now() / 1000) + 300,
    ...claims,
  })}.`;
}

/**
 * A token signed with HMAC, using the server's public key as the secret: the
 * classic algorithm-confusion forgery.
 */
export async function hmacToken(
  auth: TestAuthServer,
  claims: Record<string, unknown>,
): Promise<string> {
  return new SignJWT({
    iss: auth.issuer,
    aud: TEST_AUDIENCE,
    sub: "user-123",
    scope: "mcp:tools",
    ...claims,
  })
    .setProtectedHeader({ alg: "HS256", kid: auth.currentKey.kid })
    .setExpirationTime("5m")
    .sign(new TextEncoder().encode(JSON.stringify(auth.currentKey.jwk)));
}
