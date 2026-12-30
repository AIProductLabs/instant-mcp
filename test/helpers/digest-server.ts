// A server that signs callers in with HTTP Digest (RFC 7616). It checks an
// answer with its own code, not with the code under test.
import { createHash, randomBytes } from "node:crypto";
import type http from "node:http";
import {
  startServer,
  type Recorded,
  type TestServer,
} from "../executor/helpers.js";

export interface DigestServerOptions {
  readonly username?: string;
  readonly password: string;
  /** What is offered, in this order. Default: SHA-256 alone. */
  readonly algorithms?: readonly ("SHA-256" | "MD5")[];
  readonly answer?: (req: Recorded, res: http.ServerResponse) => void;
}

export interface DigestServer extends TestServer {
  /** The server forgets every nonce it gave. */
  forget(): void;
  /** From now on every request is refused with this header. */
  refuseWith(challenge: string): void;
  /** The requests that were signed in. */
  readonly accepted: Recorded[];
}

export const REALM = 'pets, and \\ "more"';

export function fieldsOf(authorization: string): Map<string, string> {
  return new Map(
    [
      ...authorization
        .replace(/^Digest /, "")
        .matchAll(/([\w*]+)=(?:"((?:[^"\\]|\\.)*)"|([^,]*))/g),
    ].map((m) => [m[1] ?? "", m[2]?.replace(/\\(.)/g, "$1") ?? m[3] ?? ""]),
  );
}

export async function startDigestServer(
  options: DigestServerOptions,
): Promise<DigestServer> {
  const username = options.username ?? "account-7";
  const algorithms = options.algorithms ?? ["SHA-256"];
  const nonces = new Map<string, number>();
  const accepted: Recorded[] = [];
  let refusal: string | undefined;

  const valid = (req: Recorded): "yes" | "no" | "stale" => {
    const header = req.headers.authorization ?? "";
    if (!header.startsWith("Digest ")) return "no";
    const f = fieldsOf(header);
    const name = f.get("algorithm") ?? "";
    if (!algorithms.some((a) => a === name)) return "no";
    const h = (text: string) =>
      createHash(name === "MD5" ? "md5" : "sha256")
        .update(text)
        .digest("hex");
    const nonce = f.get("nonce") ?? "";
    const expected = h(
      [
        h(`${username}:${REALM}:${options.password}`),
        nonce,
        f.get("nc"),
        f.get("cnonce"),
        "auth",
        h(`${req.method}:${req.url}`),
      ].join(":"),
    );
    if (
      f.get("response") !== expected ||
      f.get("username") !== username ||
      f.get("uri") !== req.url ||
      f.get("opaque") !== "o-1"
    )
      return "no";
    const last = nonces.get(nonce);
    const count = parseInt(f.get("nc") ?? "", 16);
    // A count that was used is a replay.
    if (last === undefined || count <= last) return "stale";
    nonces.set(nonce, count);
    return "yes";
  };

  const server = await startServer((req, res) => {
    const state = refusal === undefined ? valid(req) : "no";
    if (state === "yes") {
      accepted.push(req);
      if (options.answer !== undefined) return options.answer(req, res);
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true}');
      return;
    }
    const nonce = randomBytes(12).toString("base64");
    nonces.set(nonce, 0);
    const realm = REALM.replace(/["\\]/g, "\\$&");
    res.writeHead(401, {
      "www-authenticate":
        refusal ??
        algorithms.map(
          (a) =>
            `Digest realm="${realm}", qop="auth-int, auth", algorithm=${a}, nonce="${nonce}", opaque="o-1"${state === "stale" ? ", stale=true" : ""}`,
        ),
    });
    res.end("no");
  });
  return {
    origin: server.origin,
    requests: server.requests,
    close: () => server.close(),
    accepted,
    forget: () => nonces.clear(),
    refuseWith: (challenge) => void (refusal = challenge),
  };
}
