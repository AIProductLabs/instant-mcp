// THROWAWAY PROTOTYPE for specs/136-per-person-upstream, "Build or adopt".
// Removed from the branch in the commit after the one that adds it.
//
// Question: can oidc-provider (not a dependency of this repository) do the
// client-facing protocol parts on plain node:http, with a Client ID Metadata
// Document, for the MCP SDK's client, and issue a token that Instant MCP's
// unchanged resource-server check accepts? The upstream sign-in is not here:
// the interaction signs in a fixed person. prototype.mjs has that part.
//
// Run:  npm run build && npm install --no-save --ignore-scripts oidc-provider@9.16.1
//       node specs/136-per-person-upstream/prototype/adopt-oidc-provider.mjs
import http from "node:http";
import { generateKeyPair, exportJWK, decodeJwt, decodeProtectedHeader } from "jose";
import Provider from "oidc-provider";
import { auth } from "@modelcontextprotocol/sdk/client/auth.js";
import { OAuthTokenAuth } from "../../../dist/transport/index.js";

const CLIENT_ID = "https://client.example/mcp-client.json";
const REDIRECT = "http://127.0.0.1:9/callback";
const realFetch = globalThis.fetch;
let documentFetches = 0;
globalThis.fetch = (input, init) => {
  const url = String(input?.url ?? input);
  if (url === CLIENT_ID) {
    documentFetches += 1;
    return Promise.resolve(new Response(JSON.stringify({
      client_id: CLIENT_ID, client_name: "Scripted Client", redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
    }), { headers: { "content-type": "application/json" } }));
  }
  return realFetch(input, init);
};

const server = http.createServer((req, res) => handler(req, res));
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = "http://127.0.0.1:" + server.address().port;
const resource = origin + "/mcp";
const { privateKey } = await generateKeyPair("ES256", { extractable: true });
const jwk = { ...(await exportJWK(privateKey)), kid: "k1", alg: "ES256", use: "sig" };

const provider = new Provider(origin, {
  clients: [],
  clientDefaults: { id_token_signed_response_alg: "ES256" },
  jwks: { keys: [jwk] },
  cookies: { keys: ["prototype-cookie-key"] },
  scopes: ["mcp", "offline_access"],
  features: {
    devInteractions: { enabled: false },
    clientIdMetadataDocument: { enabled: true, ack: process.env.ACK ?? "draft-03" },
    resourceIndicators: {
      enabled: true,
      defaultResource: () => resource,
      useGrantedResource: () => true,
      getResourceServerInfo: (ctx, indicator) => {
        if (indicator !== resource) throw new Error("unknown resource");
        return { scope: "mcp", audience: resource, accessTokenFormat: "jwt", accessTokenTTL: 300, jwt: { sign: { alg: "ES256" } } };
      },
    },
  },
  interactions: { url: (ctx, interaction) => "/interaction/" + interaction.uid },
  findAccount: (ctx, id) => ({ accountId: id, claims: () => ({ sub: id }) }),
  issueRefreshToken: () => true,
});
provider.on("server_error", (ctx, err) => console.log("server_error:", err.message));
provider.on("authorization.error", (ctx, err) => console.log("authorization.error:", err.message, err.error_description ?? ""));
provider.on("grant.error", (ctx, err) => console.log("grant.error:", err.message, err.error_description ?? ""));
const callback = provider.callback();
let interactions = 0;
async function handler(req, res) {
  if (req.url.startsWith("/interaction/")) {
    // Where the consent page and the upstream sign-in would go.
    interactions += 1;
    const details = await provider.interactionDetails(req, res);
    const accountId = "up:1001";
    console.log("interaction prompt:", details.prompt.name, JSON.stringify(details.prompt.details), "session:", details.session?.accountId);
    const grant = new provider.Grant({ accountId, clientId: details.params.client_id });
    grant.addOIDCScope("mcp offline_access");
    grant.addResourceScope(resource, "mcp");
    const grantId = await grant.save();
    return provider.interactionFinished(req, res, { login: { accountId }, consent: { grantId } }, { mergeWithLastSubmission: false });
  }
  return callback(req, res);
}

// The SDK's client, and a browser that keeps cookies.
const saved = {};
const clientProvider = {
  redirectUrl: REDIRECT, clientMetadataUrl: CLIENT_ID,
  clientMetadata: { client_name: "Scripted Client", redirect_uris: [REDIRECT], scope: "mcp offline_access" },
  clientInformation: () => saved.client, saveClientInformation: (c) => void (saved.client = c),
  tokens: () => saved.tokens, saveTokens: (t) => void (saved.tokens = t),
  redirectToAuthorization: (u) => void (saved.url = u),
  saveCodeVerifier: (v) => void (saved.verifier = v), codeVerifier: () => saved.verifier,
};
// Protected resource metadata, as Instant MCP serves it today.
const fetchFn = (input, init) => {
  const url = new URL(String(input?.url ?? input));
  if (url.pathname.startsWith("/.well-known/oauth-protected-resource"))
    return Promise.resolve(new Response(JSON.stringify({ resource, authorization_servers: [origin], scopes_supported: ["mcp"] }), { headers: { "content-type": "application/json" } }));
  return realFetch(input, init);
};
const first = await auth(clientProvider, { serverUrl: resource, fetchFn });
console.log("first auth():", first, "| client_id sent:", saved.url.searchParams.get("client_id"), "| scope:", saved.url.searchParams.get("scope"), "| resource:", saved.url.searchParams.get("resource"));

const jar = new Map();
let next = saved.url.href, final;
for (let i = 0; i < 10; i++) {
  const response = await realFetch(next, { redirect: "manual", headers: { cookie: [...jar].map(([k, v]) => k + "=" + v).join("; ") } });
  for (const line of response.headers.getSetCookie()) { const pair = line.split(";")[0]; const i = pair.indexOf("="); const k = pair.slice(0, i), v = pair.slice(i + 1); if (v === "") jar.delete(k); else jar.set(k, v); }
  const location = response.headers.get("location");
  if (!location) { console.log("stopped at", response.status, (await response.text()).slice(0, 300)); break; }
  const to = new URL(location, next);
  if (to.origin !== origin) { final = to; break; }
  next = to.href;
}
console.log("returned to client:", final?.origin + final?.pathname, "| iss:", final?.searchParams.get("iss"), "| interactions:", interactions, "| document fetches:", documentFetches);
const second = await auth(clientProvider, { serverUrl: resource, fetchFn, authorizationCode: final.searchParams.get("code") });
const token = saved.tokens.access_token;
console.log("second auth():", second, "| refresh token:", Boolean(saved.tokens.refresh_token), "| expires_in:", saved.tokens.expires_in);
console.log("header:", JSON.stringify(decodeProtectedHeader(token)));
console.log("claims:", JSON.stringify(decodeJwt(token)));

const oauth = new OAuthTokenAuth({ issuer: origin, audience: resource, allowPrivateNetwork: true });
await oauth.start();
const decision = await oauth.authenticate("Bearer " + token);
console.log("Instant MCP's unchanged check:", JSON.stringify({ ok: decision.ok, subject: decision.subject, challenge: decision.challenge }));
const meta = await (await realFetch(origin + "/.well-known/oauth-authorization-server")).json().catch(() => undefined);
console.log("RFC 8414 metadata:", meta ? JSON.stringify({ cimd: meta.client_id_metadata_document_supported, iss: meta.authorization_response_iss_parameter_supported, pkce: meta.code_challenge_methods_supported, auth: meta.token_endpoint_auth_methods_supported, registration: meta.registration_endpoint }) : "not served");
process.exit(0);
