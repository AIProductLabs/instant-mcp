// AWS Signature Version 4 (specs/276-signed-requests): the canonical form of
// a request and its signature. Nothing here reads a key from anywhere or
// sends anything: which requests are signed is in aws-credentials.ts.
import { createHash, createHmac } from "node:crypto";
import type { HttpRequest } from "./types.js";

const ALGORITHM = "AWS4-HMAC-SHA256";
const UNSIGNED = "UNSIGNED-PAYLOAD";

interface ServiceRules {
  /** The path is signed as an object's key: encoded once, not normalized. */
  readonly keyPath?: true;
  /** What `x-amz-content-sha256` says. Without it, the header is not sent. */
  readonly contentHash?: "body" | typeof UNSIGNED;
}

const S3_RULES: ServiceRules = { keyPath: true, contentHash: "body" };

/**
 * The services that differ from the common rules, by the name they are signed
 * with. The header with the hash belongs to the signer, so nobody can add it
 * in a configuration: a service that requires it must be here.
 */
const SERVICE_RULES: ReadonlyMap<string, ServiceRules> = new Map([
  ["s3", S3_RULES],
  ["s3express", S3_RULES],
  ["s3-outposts", S3_RULES],
  ["s3-object-lambda", S3_RULES],
  // OpenSearch Serverless: the header is required, also without a body.
  ["aoss", { contentHash: "body" }],
  // VPC Lattice cannot check the hash of a body and requires this text.
  ["vpc-lattice-svcs", { contentHash: UNSIGNED }],
]);

export interface AwsKeys {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  /** Of temporary keys only. */
  readonly sessionToken?: string;
}

/** What a signature is valid for, besides the day. */
export interface AwsScope {
  readonly region: string;
  readonly service: string;
}

/** A request as it is signed. */
export interface SignableRequest {
  readonly method: string;
  /** The path in its canonical form: {@link canonicalPath}. */
  readonly path: string;
  /** The query as it is sent, without the "?". */
  readonly query: string;
  /** Every header to sign. One that is given twice is joined, in order. */
  readonly headers: readonly (readonly [name: string, value: string])[];
  /** SHA-256 of the body, in hexadecimal, or the text that stands for it. */
  readonly bodyHash: string;
}

export const sha256Hex = (data: string | Uint8Array): string =>
  createHash("sha256").update(data).digest("hex");

const hmac = (key: string | Uint8Array, text: string): Buffer =>
  createHmac("sha256", key).update(text, "utf8").digest();

/**
 * Percent-encodes everything but letters, digits and `-._~`. The rule of
 * `encodeURIComponent`, and so of the addresses sent here, leaves `!'()*` too.
 */
function encode(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) {
    const char = String.fromCharCode(byte);
    out += /[A-Za-z0-9\-._~]/.test(char)
      ? char
      : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

/**
 * The bytes a percent-encoded text stands for. They need not be UTF-8, and a
 * "%" that begins no escape stands for itself. A "+" does too: only a form
 * reads it as a space.
 */
function decode(text: string): Uint8Array {
  return Buffer.concat(
    text
      .split(/(%[0-9A-Fa-f]{2})/)
      .map((part, index) =>
        index % 2 === 1 ? Buffer.from(part.slice(1), "hex") : utf8(part),
      ),
  );
}

/** Without empty and dot segments. A "/" at the end stays. */
function normalize(path: string): string {
  const kept: string[] = [];
  for (const segment of path.split("/"))
    if (segment === "..") kept.pop();
    else if (segment !== "" && segment !== ".") kept.push(segment);
  return kept.length === 0
    ? "/"
    : `/${kept.join("/")}${path.endsWith("/") ? "/" : ""}`;
}

/**
 * The path as AWS wants it signed. `path` is the one that is sent, so it is
 * encoded once already. Every service but S3's wants it encoded once more.
 */
export function canonicalPath(
  path: string,
  options: { readonly encodeAgain: boolean; readonly normalize: boolean },
): string {
  return (options.normalize ? normalize(path) : path)
    .split("/")
    .map((segment) =>
      options.encodeAgain
        ? encode(utf8(segment))
        : // An object's key may have a "/" that was sent as "%2F".
          encode(decode(segment)).replaceAll("%2F", "/"),
    )
    .join("/");
}

const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Every pair decoded, encoded by AWS's rule and sorted, first by name. */
function canonicalQuery(query: string): string {
  return query
    .split("&")
    .filter((pair) => pair !== "")
    .map((pair) => {
      const at = pair.indexOf("=");
      const name = at < 0 ? pair : pair.slice(0, at);
      const value = at < 0 ? "" : pair.slice(at + 1);
      return [encode(decode(name)), encode(decode(value))] as const;
    })
    .sort((a, b) => order(a[0], b[0]) || order(a[1], b[1]))
    .map(([name, value]) => `${name}=${value}`)
    .join("&");
}

/** The text whose hash is signed, and the names of the headers in it. */
export function canonicalRequest(request: SignableRequest): {
  readonly text: string;
  readonly signedHeaders: string;
} {
  const headers = new Map<string, string>();
  for (const [name, value] of request.headers) {
    const lower = name.toLowerCase();
    const clean = value.trim().replace(/\s+/g, " ");
    const before = headers.get(lower);
    headers.set(lower, before === undefined ? clean : `${before},${clean}`);
  }
  const sorted = [...headers].sort(([a], [b]) => order(a, b));
  const signedHeaders = sorted.map(([name]) => name).join(";");
  return {
    text: [
      request.method,
      request.path,
      canonicalQuery(request.query),
      ...sorted.map(([name, value]) => `${name}:${value}`),
      "",
      signedHeaders,
      request.bodyHash,
    ].join("\n"),
    signedHeaders,
  };
}

/** The time as AWS writes it: `20150830T123600Z`. */
export const awsTime = (time: number): string =>
  new Date(time).toISOString().replace(/[-:]|\.\d{3}/g, "");

/** The `Authorization` header for a request that is sent at `time`. */
export function authorize(
  request: SignableRequest,
  keys: AwsKeys,
  scope: AwsScope,
  time: string,
): {
  readonly authorization: string;
  readonly signature: string;
  readonly stringToSign: string;
} {
  const { text, signedHeaders } = canonicalRequest(request);
  const day = time.slice(0, 8);
  const credential = `${day}/${scope.region}/${scope.service}/aws4_request`;
  const stringToSign = [ALGORITHM, time, credential, sha256Hex(text)].join(
    "\n",
  );
  // The key for one day, region and service is a secret too: it is made for
  // each request and not kept.
  let key = hmac(`AWS4${keys.secretAccessKey}`, day);
  for (const part of [scope.region, scope.service, "aws4_request"])
    key = hmac(key, part);
  const signature = hmac(key, stringToSign).toString("hex");
  return {
    authorization: `${ALGORITHM} Credential=${keys.accessKeyId}/${credential}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    signature,
    stringToSign,
  };
}

/**
 * `request` with the headers that sign it. Everything that is signed is read
 * from the request itself, so nothing may change it afterwards. Not every
 * header is signed: a proxy may change `accept` or `user-agent`.
 */
export function signRequest(
  request: HttpRequest,
  keys: AwsKeys,
  scope: AwsScope,
  now: number,
): {
  readonly request: HttpRequest;
  readonly authorization: string;
  readonly signature: string;
} {
  const { url } = request;
  const { keyPath = false, contentHash } =
    SERVICE_RULES.get(scope.service) ?? {};
  const time = awsTime(now);
  const bodyHash =
    contentHash === UNSIGNED ? UNSIGNED : sha256Hex(request.body ?? "");
  const headers: Record<string, string> = {
    ...request.headers,
    "x-amz-date": time,
    ...(keys.sessionToken !== undefined && {
      "x-amz-security-token": keys.sessionToken,
    }),
    ...(contentHash !== undefined && { "x-amz-content-sha256": bodyHash }),
  };
  const { authorization, signature } = authorize(
    {
      method: request.method,
      path: canonicalPath(url.pathname, {
        encodeAgain: !keyPath,
        normalize: !keyPath,
      }),
      query: url.search.slice(1),
      headers: [
        ["host", url.host],
        ...Object.entries(headers).filter(
          ([name]) => name === "content-type" || name.startsWith("x-amz-"),
        ),
      ],
      bodyHash,
    },
    keys,
    scope,
    time,
  );
  return {
    request: { ...request, headers: { ...headers, authorization } },
    authorization,
    signature,
  };
}
