/**
 * Where a sign-in on a person's own computer ends
 * (specs/316-account-refresh-token, "`auth login`"): an HTTP listener on a
 * loopback address that waits for the one request the provider sends the
 * browser back with. Everything else is refused, and the wait goes on, so
 * that another page in the browser cannot end the sign-in.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";

const DEFAULT_PATH = "/oauth/callback";

/** Fixed text: nothing of the request is in it. */
const PAGE = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Instant MCP</title>
<p>Instant MCP received the answer. The terminal says whether you are signed in. You can close this page.</p>
</html>
`;

const HEADERS = {
  "cache-control": "no-store",
  "content-security-policy": "default-src 'none'",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  connection: "close",
};

/** The listener could not be started. `code` is the system's, such as EADDRINUSE. */
export class LoopbackError extends Error {
  override readonly name = "LoopbackError";
  constructor(
    readonly code: string,
    readonly address: string,
  ) {
    super(`cannot listen on ${address} (${code})`);
  }
}

/** Why an address is not the answer that is waited for. */
export type NotTheAnswer = "address" | "state";

export interface Loopback {
  /** What the provider is told to send the browser back to. */
  readonly redirectUri: string;
  /**
   * The query of the first request, or pasted address, with this `state`.
   * Never settles without one: the caller sets the limit.
   */
  answer(state: string): Promise<URLSearchParams>;
  /**
   * Takes the address a browser ended at, by the rules for a request.
   * Undefined: it was accepted.
   */
  paste(address: string): NotTheAnswer | undefined;
  close(): Promise<void>;
}

function sameText(a: string, b: string): boolean {
  const digest = (text: string) => createHash("sha256").update(text).digest();
  return timingSafeEqual(digest(a), digest(b));
}

function listen(server: http.Server, host: string, port: number) {
  return new Promise<number>((resolve, reject) => {
    const failed = (error: NodeJS.ErrnoException) =>
      reject(
        new LoopbackError(
          error.code ?? "unknown",
          `${host.includes(":") ? `[${host}]` : host}:${port}`,
        ),
      );
    server.once("error", failed);
    server.listen(port, host, () => {
      server.off("error", failed);
      resolve((server.address() as AddressInfo).port);
    });
  });
}

/**
 * Starts to listen. `redirectUri` is a configured `http` URL on a loopback
 * host with a port; without one the system picks a free port. Rejects with
 * {@link LoopbackError}.
 */
export async function openLoopback(redirectUri?: string): Promise<Loopback> {
  const configured =
    redirectUri === undefined ? undefined : new URL(redirectUri);
  let expected: { readonly url: URL; readonly state?: string } | undefined;
  let accept: (query: URLSearchParams) => void = () => undefined;
  const answered = new Promise<URLSearchParams>((resolve) => {
    accept = resolve;
  });

  /** The query of an address that is the answer. The state is read first, and nothing else before it. */
  const check = (address: URL): URLSearchParams | NotTheAnswer => {
    if (
      expected === undefined ||
      address.origin !== expected.url.origin ||
      address.pathname !== expected.url.pathname
    )
      return "address";
    const state = address.searchParams.get("state");
    return expected.state !== undefined &&
      state !== null &&
      sameText(state, expected.state)
      ? address.searchParams
      : "state";
  };

  const handle = (req: http.IncomingMessage, res: http.ServerResponse) => {
    const refuse = (status: number, text: string) => {
      res.writeHead(status, {
        ...HEADERS,
        "content-type": "text/plain; charset=utf-8",
      });
      res.end(text);
    };
    // A page of another site whose name was pointed at this computer sends
    // its own name here.
    if (
      expected === undefined ||
      req.headers.host?.toLowerCase() !== expected.url.host
    )
      return refuse(403, "Not for this address.\n");
    let address: URL;
    try {
      address = new URL(req.url ?? "", expected.url.origin);
    } catch {
      return refuse(400, "Not an address.\n");
    }
    const query = check(address);
    if (query === "address") return refuse(404, "Nothing is here.\n");
    if (req.method !== "GET") return refuse(405, "Only GET.\n");
    if (query === "state")
      return refuse(
        400,
        "This is not the answer to the sign-in that is waiting.\n",
      );
    // The page first: the process may end once the answer is known.
    res.once("close", () => accept(query));
    res.writeHead(200, {
      ...HEADERS,
      "content-type": "text/html; charset=utf-8",
    });
    res.end(PAGE);
  };

  const servers: http.Server[] = [];
  const start = async (host: string, port: number) => {
    const server = http.createServer(handle);
    const bound = await listen(server, host, port);
    servers.push(server);
    return bound;
  };
  const close = async () => {
    await Promise.all(
      servers.splice(0).map(
        (server) =>
          new Promise<void>((resolve) => {
            server.close(() => resolve());
            server.closeAllConnections();
          }),
      ),
    );
  };

  let url: URL;
  if (configured === undefined) {
    const port = await start("127.0.0.1", 0);
    url = new URL(`http://127.0.0.1:${port}${DEFAULT_PATH}`);
  } else {
    url = configured;
    const port = Number(url.port === "" ? 80 : url.port);
    const host = url.hostname.replace(/^\[|\]$/g, "");
    try {
      await start(host === "localhost" ? "127.0.0.1" : host, port);
      // A browser may take localhost for either address. A computer without
      // IPv6 has one of them. On one that has it, another program at that
      // port would be sent the code, so that is an error.
      if (host === "localhost")
        await start("::1", port).catch((error: unknown) => {
          if (
            !(error instanceof LoopbackError) ||
            !["EADDRNOTAVAIL", "EAFNOSUPPORT"].includes(error.code)
          )
            throw error;
        });
    } catch (error) {
      await close();
      throw error;
    }
  }
  expected = { url };

  return {
    redirectUri: redirectUri ?? url.href,
    answer: (state) => {
      expected = { url, state };
      return answered;
    },
    paste: (address) => {
      let parsed: URL;
      try {
        parsed = new URL(address.trim());
      } catch {
        return "address";
      }
      const query = check(parsed);
      if (typeof query === "string") return query;
      accept(query);
      return undefined;
    },
    close,
  };
}
