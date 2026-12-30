// HTTP Digest (RFC 7616) without any request: reading the challenges of a
// `WWW-Authenticate` header, choosing one, and the `Authorization` header
// that answers it.
import { createHash } from "node:crypto";
import type { DigestProblem } from "./types.js";

/** One challenge of a `WWW-Authenticate` header. */
export interface Challenge {
  /** Lower case. */
  readonly scheme: string;
  /** By lower-case name, without quotes and escapes. The first of a name. */
  readonly params: ReadonlyMap<string, string>;
}

const TOKEN = "[!#$%&'*+.^_`|~0-9A-Za-z-]+";
const PARAM = new RegExp(
  `(${TOKEN})[ \\t]*=[ \\t]*(?:"((?:[^"\\\\]|\\\\.)*)"|(${TOKEN}))[ \\t]*(?=,|$)`,
  "y",
);
const SCHEME = new RegExp(`(${TOKEN})(?:[ \\t]+|(?=,|$))`, "y");
const TOKEN68 = /[A-Za-z0-9._~+/-]+=*[ \t]*(?=,|$)/y;
const SEPARATOR = /[\s,]*/y;

/**
 * The challenges of a `WWW-Authenticate` header, several headers joined with
 * ", " included. Reading stops at the first thing that is not one, and the
 * challenge it is in is left out.
 */
export function parseChallenges(header: string): Challenge[] {
  const found: { scheme: string; params: Map<string, string> }[] = [];
  let at = 0;
  const take = (pattern: RegExp) => {
    pattern.lastIndex = at;
    const match = pattern.exec(header);
    if (match !== null) at = pattern.lastIndex;
    return match;
  };
  for (;;) {
    take(SEPARATOR);
    if (at >= header.length) return found;
    const current = found.at(-1);
    const param = current === undefined ? null : take(PARAM);
    if (param !== null) {
      const name = (param[1] ?? "").toLowerCase();
      const value = param[2]?.replace(/\\(.)/g, "$1") ?? param[3] ?? "";
      if (!current?.params.has(name)) current?.params.set(name, value);
      continue;
    }
    const scheme = take(SCHEME);
    if (scheme === null) {
      found.pop();
      return found;
    }
    found.push({ scheme: (scheme[1] ?? "").toLowerCase(), params: new Map() });
    // `Negotiate <data>`: what follows is one value and no parameter.
    PARAM.lastIndex = at;
    if (at < header.length && !PARAM.test(header)) take(TOKEN68);
  }
}

/** A Digest challenge that can be answered. */
export interface DigestChallenge {
  readonly hash: "sha256" | "md5";
  /** The `-sess` form of the algorithm. */
  readonly session: boolean;
  /** As the server wrote it. Absent: it named none, which means MD5. */
  readonly algorithm?: string;
  readonly realm: string;
  readonly nonce: string;
  readonly opaque?: string;
  /** False for the form before RFC 7616, without `qop`. */
  readonly qop: boolean;
  readonly userhash: boolean;
}

const ALGORITHMS = new Map<string, Pick<DigestChallenge, "hash" | "session">>([
  ["sha-256", { hash: "sha256", session: false }],
  ["sha-256-sess", { hash: "sha256", session: true }],
  ["md5", { hash: "md5", session: false }],
  ["md5-sess", { hash: "md5", session: true }],
]);

function usable({ params }: Challenge): DigestChallenge | undefined {
  const written = params.get("algorithm");
  const algorithm = ALGORITHMS.get((written ?? "md5").toLowerCase());
  const realm = params.get("realm");
  const nonce = params.get("nonce");
  if (algorithm === undefined || realm === undefined || nonce === undefined)
    return undefined;
  const offered = params.get("qop");
  const qop = offered !== undefined;
  if (
    qop
      ? !offered.split(",").some((q) => q.trim().toLowerCase() === "auth")
      : // Only old servers leave it out, and those know MD5 alone.
        algorithm.hash !== "md5" || algorithm.session
  )
    return undefined;
  const opaque = params.get("opaque");
  return {
    ...algorithm,
    ...(written !== undefined && { algorithm: written }),
    realm,
    nonce,
    ...(opaque !== undefined && { opaque }),
    qop,
    userhash: params.get("userhash")?.toLowerCase() === "true",
  };
}

/** The schemes a message may name. Any other text of a server is not shown. */
const KNOWN_SCHEMES = new Map([
  ["basic", "Basic"],
  ["bearer", "Bearer"],
  ["ntlm", "NTLM"],
  ["negotiate", "Negotiate"],
]);

/**
 * The challenge to answer: one with SHA-256 when there is one, wherever it
 * is in the list, and one with MD5 only when that is allowed.
 */
export function chooseChallenge(
  header: string | undefined,
  allowMd5: boolean,
): DigestChallenge | DigestProblem {
  const all = parseChallenges(header ?? "");
  const digest = all.filter(({ scheme }) => scheme === "digest");
  if (digest.length === 0)
    return {
      kind: "not-offered",
      offered: [
        ...new Set(
          all.flatMap(({ scheme }) => KNOWN_SCHEMES.get(scheme) ?? []),
        ),
      ],
    };
  const answerable = digest.flatMap((challenge) => usable(challenge) ?? []);
  const strong = answerable.find(({ hash }) => hash === "sha256");
  if (strong !== undefined) return strong;
  const weak = answerable[0];
  if (weak === undefined) return { kind: "unsupported" };
  return allowMd5 ? weak : { kind: "md5" };
}

export interface DigestAnswer {
  readonly username: string;
  readonly password: string;
  readonly method: string;
  /** The path and query, as they are on the request line. */
  readonly uri: string;
  readonly cnonce: string;
  /** How many requests used the nonce, this one included. */
  readonly count: number;
}

/** The value of `Authorization`, and the hash in it. */
export function answerChallenge(
  challenge: DigestChallenge,
  { username, password, method, uri, cnonce, count }: DigestAnswer,
): { readonly authorization: string; readonly response: string } {
  const { realm, nonce, opaque, qop } = challenge;
  // A header is read as Latin-1, one character for each byte, so this gives
  // the bytes of the realm the server sent, whatever its encoding.
  const realmBytes = Buffer.from(realm, "latin1");
  const hash = (...parts: (string | Buffer)[]) => {
    const h = createHash(challenge.hash);
    parts.forEach((part, index) => {
      if (index > 0) h.update(":");
      h.update(typeof part === "string" ? Buffer.from(part, "utf8") : part);
    });
    return h.digest("hex");
  };
  // What the server sent goes into the hash as the bytes it sent.
  const sent = (value: string) => Buffer.from(value, "latin1");
  const nc = count.toString(16).padStart(8, "0");
  const secret = hash(username, realmBytes, password);
  const a1 = challenge.session ? hash(secret, sent(nonce), cnonce) : secret;
  const a2 = hash(method, uri);
  const response = qop
    ? hash(a1, sent(nonce), nc, cnonce, "auth", a2)
    : hash(a1, sent(nonce), a2);
  const user = challenge.userhash
    ? `username=${quoted(hash(username, realmBytes))}`
    : /^[\x20-\x7e]*$/.test(username)
      ? `username=${quoted(username)}`
      : `username*=UTF-8''${extended(username)}`;
  const authorization = `Digest ${[
    user,
    `realm=${quoted(realm)}`,
    `uri=${quoted(uri)}`,
    ...(challenge.algorithm === undefined
      ? []
      : [`algorithm=${challenge.algorithm}`]),
    `nonce=${quoted(nonce)}`,
    ...(qop ? [`nc=${nc}`, `cnonce=${quoted(cnonce)}`, "qop=auth"] : []),
    `response=${quoted(response)}`,
    ...(opaque === undefined ? [] : [`opaque=${quoted(opaque)}`]),
    ...(challenge.userhash ? ["userhash=true"] : []),
  ].join(", ")}`;
  return { authorization, response };
}

function quoted(value: string): string {
  return `"${value.replace(/["\\]/g, "\\$&")}"`;
}

/** The value of an extended parameter (RFC 8187): UTF-8, percent-encoded. */
function extended(value: string): string {
  return encodeURIComponent(value).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}
