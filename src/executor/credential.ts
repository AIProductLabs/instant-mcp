/**
 * What credential providers share: telling two credentials apart, and when
 * a token that expires is replaced.
 */
import {
  queryPairName,
  sameCookieName,
  sameQueryName,
} from "../openapi/query-name.js";
import type {
  AppliedCredential,
  ChallengeOptions,
  CredentialUnavailable,
  HttpClient,
  HttpRequest,
  HttpResponse,
} from "./types.js";

/**
 * Sends a request that already has what `credential` adds to it: as it is,
 * or through the credential when that answers a challenge of the server.
 */
export function sendWith(
  credential: AppliedCredential,
  client: HttpClient,
  request: HttpRequest,
  options: ChallengeOptions,
): Promise<HttpResponse | CredentialUnavailable> {
  return credential.challenge === undefined
    ? client.send(request)
    : credential.challenge.send(client, request, options);
}

/**
 * Whether two credentials put the same headers, query parameters, cookies,
 * username token and SOAP headers on a request. Header names are compared without regard to case, all else exactly.
 */
export function sameCredential(
  a: AppliedCredential,
  b: AppliedCredential,
): boolean {
  const lower = (credential: AppliedCredential) =>
    new Map([
      ...Object.entries(credential.headers).map(
        ([name, value]) => [`header ${name.toLowerCase()}`, value] as const,
      ),
      ...Object.entries(credential.query ?? {}).map(
        ([name, value]) => [`query ${name}`, value] as const,
      ),
      ...Object.entries(credential.cookies ?? {}).map(
        ([name, value]) => [`cookie ${name}`, value] as const,
      ),
      ...Object.entries(credential.usernameToken ?? {}).map(
        ([name, value]) => [`token ${name}`, value as string] as const,
      ),
      ...Object.entries(credential.soapHeaders ?? {}).map(
        ([name, value]) => [`soap ${name}`, value] as const,
      ),
    ]);
  const left = lower(a);
  const right = lower(b);
  if (left.size !== right.size) return false;
  for (const [name, value] of left) if (right.get(name) !== value) return false;
  return true;
}

/**
 * The URL to send: `url` with the credential's query parameters, each there
 * once. A pair of the same name already in it, which a redirect can carry,
 * is left out. The rest of the query is not written again, so its encoding
 * stays as it was. `url` itself is not changed.
 */
export function withCredentialQuery(
  url: URL,
  credential: AppliedCredential,
): URL {
  const added = Object.entries(credential.query ?? {});
  if (added.length === 0) return url;
  const kept = url.search
    .replace(/^\?/, "")
    .split("&")
    .filter(
      (pair) =>
        pair !== "" &&
        !added.some(([name]) => sameQueryName(queryPairName(pair), name)),
    );
  const sent = new URL(url);
  sent.search = [
    ...kept,
    ...added.map(
      ([name, value]) =>
        `${encodeURIComponent(name)}=${encodeURIComponent(value).replaceAll("'", "%27")}`,
    ),
  ].join("&");
  return sent;
}

/**
 * The `Cookie` header to send: `cookie`, what the call's arguments made of it,
 * with the credential's cookies, each there once. Undefined when there is no
 * cookie at all.
 */
export function withCredentialCookies(
  cookie: string | undefined,
  credential: AppliedCredential,
): string | undefined {
  const added = Object.entries(credential.cookies ?? {});
  if (added.length === 0) return cookie;
  const kept = (cookie ?? "")
    .split("; ")
    .filter(
      (pair) =>
        pair !== "" &&
        !added.some(([name]) =>
          sameCookieName(pair.split("=", 1)[0] ?? "", name),
        ),
    );
  return [...kept, ...added.map(([name, value]) => `${name}=${value}`)].join(
    "; ",
  );
}

/**
 * The forms in which an API can echo the value of a cookie: as sent, without
 * the quotes around it, and percent-decoded, as many servers read one.
 */
export function echoedCookieForms(value: string): string[] {
  const forms = [value];
  const quoted = /^"(.+)"$/.exec(value)?.[1];
  if (quoted !== undefined) forms.push(quoted);
  for (const form of [...forms])
    try {
      forms.push(decodeURIComponent(form));
    } catch {
      // Not percent-encoded, so not read as that.
    }
  return [...new Set(forms)];
}

/**
 * The forms in which an API can echo the value of a credential header: the
 * value, the part after its scheme, and for HTTP Basic what that part
 * encodes, the pair and the password.
 */
export function echoedForms(value: string): string[] {
  const scheme = /^(bearer|basic)\s+/i.exec(value);
  if (scheme === null) return [value];
  const rest = value.slice(scheme[0].length);
  if (scheme[1]?.toLowerCase() !== "basic") return [value, rest];
  const pair = Buffer.from(rest, "base64").toString("utf8");
  const colon = pair.indexOf(":");
  return [value, rest, ...(colon < 0 ? [] : [pair, pair.slice(colon + 1)])];
}

/** A token is replaced this long before it expires, or a tenth of its life if that is less. */
export const MAX_RENEW_MARGIN_MS = 60_000;

/** When a token is replaced and when it is no longer sent. */
export interface TokenTimes {
  /** From here on a new token is asked for. */
  readonly renewAt: number;
  /** From here on the token is not sent. */
  readonly expiresAt: number;
}

/**
 * The times of a token that lives `lifetimeMs`, counted from `askedAt`: when
 * the request for it was sent, not when the answer arrived. The server that
 * issued it counted from no earlier than that, so a slow answer shortens
 * the time the token is used and never lets it be sent after it expired.
 *
 * It is replaced before it expires because a write is never sent twice: a
 * write that met an expired token would hand its `401` to the agent.
 */
export function tokenTimes(askedAt: number, lifetimeMs: number): TokenTimes {
  return {
    renewAt:
      askedAt + lifetimeMs - Math.min(MAX_RENEW_MARGIN_MS, lifetimeMs / 10),
    expiresAt: askedAt + lifetimeMs,
  };
}

/**
 * The life a token response states (`expires_in`), in milliseconds, or
 * undefined when it states none that can be used. Seconds as a number; some
 * servers send a string of digits.
 */
export function statedLifetimeMs(expiresIn: unknown): number | undefined {
  const seconds =
    typeof expiresIn === "string" && /^\d{1,12}$/.test(expiresIn)
      ? Number(expiresIn)
      : expiresIn;
  return typeof seconds === "number" && Number.isFinite(seconds) && seconds >= 0
    ? seconds * 1000
    : undefined;
}
