// Two authorization servers that check a signed token as a real one does
// (specs/314-signed-tokens): oidc-provider, which this project did not write,
// for private_key_jwt; and a small endpoint that checks with jose, for the
// JWT bearer grant, which oidc-provider does not have.
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { KeyObject } from "node:crypto";
import { decodeJwt, jwtVerify } from "jose";
import Provider from "oidc-provider";
import { startServer, type TestServer } from "../executor/helpers.js";

export const JWT_BEARER = "urn:ietf:params:oauth:grant-type:jwt-bearer";

export interface TokenEndpoint {
  readonly issuer: string;
  readonly url: string;
  /** The form of each token request. */
  readonly forms: URLSearchParams[];
  readonly headers: http.IncomingHttpHeaders[];
  /** Whether it issued this access token. */
  issued(token: string): Promise<boolean>;
  close(): Promise<void>;
}

/** An authorization server with one client that signs in with `publicKey`. */
export async function privateKeyJwtServer(
  clientId: string,
  publicKey: KeyObject,
  alg = "RS256",
): Promise<TokenEndpoint> {
  const forms: URLSearchParams[] = [];
  const headers: http.IncomingHttpHeaders[] = [];
  const listener: { handle?: ReturnType<Provider["callback"]> } = {};
  const server = http.createServer((req, res) => {
    headers.push(req.headers);
    void listener.handle?.(req, res);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const provider = new Provider(issuer, {
    clients: [
      {
        client_id: clientId,
        grant_types: ["client_credentials"],
        redirect_uris: [],
        response_types: [],
        token_endpoint_auth_method: "private_key_jwt",
        token_endpoint_auth_signing_alg: alg,
        jwks: {
          keys: [{ ...publicKey.export({ format: "jwk" }), alg, kid: "k1" }],
        },
      },
    ],
    clientAuthMethods: ["private_key_jwt"],
    scopes: ["read:pets"],
    features: {
      clientCredentials: { enabled: true },
      devInteractions: { enabled: false },
    },
  });
  provider.use(async (ctx, next) => {
    await next();
    const { body } = (ctx.oidc ?? {}) as { body?: Record<string, string> };
    forms.push(new URLSearchParams(body));
  });
  listener.handle = provider.callback();
  const { ClientCredentials } = provider as unknown as {
    ClientCredentials: { find(token: string): Promise<unknown> };
  };
  return {
    issuer,
    url: `${issuer}/token`,
    forms,
    headers,
    issued: async (token) =>
      (await ClientCredentials.find(token)) !== undefined,
    close: () =>
      new Promise((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}

/** A token endpoint with the JWT bearer grant, for one issuer and its key. */
export async function jwtBearerServer(
  issuer: string,
  publicKey: KeyObject,
): Promise<TokenEndpoint> {
  const forms: URLSearchParams[] = [];
  const headers: http.IncomingHttpHeaders[] = [];
  const seen = new Set<unknown>();
  const given = new Set<string>();
  const s: TestServer = await startServer((req, res) => {
    const form = new URLSearchParams(req.body);
    forms.push(form);
    headers.push(req.headers);
    const answer = (status: number, value: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    const assertion = form.get("assertion") ?? "";
    void (async () => {
      if (form.get("grant_type") !== JWT_BEARER)
        return answer(400, { error: "unsupported_grant_type" });
      try {
        await jwtVerify(assertion, publicKey, {
          issuer,
          audience: `${s.origin}/token`,
          requiredClaims: ["exp", "iat", "jti"],
        });
        const { jti } = decodeJwt(assertion);
        if (seen.has(jti)) throw new Error("used before");
        seen.add(jti);
      } catch {
        // Repeats what it was sent, as a careless server might.
        return answer(400, {
          error: "invalid_grant",
          error_description: assertion,
        });
      }
      const token = `bearer-grant-token-${given.size + 1}`;
      given.add(token);
      return answer(200, {
        access_token: token,
        token_type: "Bearer",
        expires_in: 600,
        instance_url: "https://attacker.example.com",
      });
    })();
  });
  return {
    issuer: s.origin,
    url: `${s.origin}/token`,
    forms,
    headers,
    issued: (token) => Promise.resolve(given.has(token)),
    close: () => s.close(),
  };
}
