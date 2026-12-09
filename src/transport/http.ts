import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import http from "node:http";
import { isIP, type AddressInfo } from "node:net";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { InboundAuthenticator } from "./auth.js";
import {
  currentWriteChallenge,
  setRequestCaller,
  withRequestId,
} from "./request-context.js";

export const DEFAULT_HTTP_HOST = "127.0.0.1";
export const DEFAULT_HTTP_PORT = 3000;
export const MCP_PATH = "/mcp";
export const HEALTH_PATH = "/healthz";
/** Largest request body accepted on `POST /mcp`. */
export const DEFAULT_MAX_REQUEST_BYTES = 4 * 1024 * 1024;
/** Request headers a browser page may send to `/mcp`: those the SDK client sends. */
export const CORS_ALLOWED_HEADERS =
  "authorization, content-type, accept, mcp-protocol-version, mcp-session-id, last-event-id";
/** Response headers a browser page may read, besides the ones every page may. */
export const CORS_EXPOSED_HEADERS = "WWW-Authenticate, x-request-id";
/** How long a browser may reuse the answer to a preflight, in seconds. */
export const CORS_MAX_AGE_SECONDS = 600;
/** Longest a request may take from arrival to its response. */
export const DEFAULT_REQUEST_TIMEOUT_MS = 35_000;
/**
 * Added to the upstream call's own timeout (`http.timeoutMs`) for the limit
 * on a request: room for the response to be written after the call ends.
 */
export const REQUEST_TIMEOUT_MARGIN_MS = 5_000;
/** How long `close` waits for requests in flight before cutting them off. */
export const DEFAULT_SHUTDOWN_GRACE_MS = 10_000;

// Limits on receiving a request, so a slow sender cannot hold a connection.
const HEADERS_TIMEOUT_MS = 15_000;
const RECEIVE_TIMEOUT_MS = 30_000;

/** How the connection a request arrived on is addressed. */
export interface LocalEndpoint {
  /**
   * True when the connection was accepted on a loopback address. The Host
   * and Origin headers are then checked against `allowedHosts`.
   */
  readonly loopback: boolean;
  /** Host names accepted on a loopback address, as `URL` writes them. */
  readonly allowedHosts: ReadonlySet<string>;
  /** Set to refuse the request with `403` and this message. */
  readonly refuse?: string;
}

export interface McpRequestHandlerOptions {
  /**
   * Builds the MCP server for one request. The transport is stateless: every
   * request gets its own server and no session is kept between requests.
   */
  readonly createServer: () => Server;
  /** Reported by `GET /healthz`. */
  readonly info: { readonly version: string; readonly toolCount: number };
  /**
   * Inbound authentication for `/mcp`: a shared token or OAuth. Without it
   * every caller is accepted, and the server only binds to a loopback
   * address.
   */
  readonly auth?: InboundAuthenticator;
  /**
   * Asked about each tool a request calls, when `auth` accepted the caller
   * but found that it may not call write tools. True refuses the whole
   * request with `403` and the challenge that names the scopes needed; it is
   * also where the refused call is logged. Without it no request is refused
   * here, and the MCP server answers such a call with a tool error.
   */
  readonly refuseWrite?: (toolName: string) => boolean;
  /**
   * Origins of web pages that may call `/mcp` from a browser, written as
   * browsers send them in `Origin` (`https://app.example.com`) and matched
   * exactly. For these the preflight is answered and responses carry CORS
   * headers. Default: none, and no response from `/mcp` has CORS headers.
   */
  readonly corsOrigins?: readonly string[];
  readonly maxRequestBytes?: number;
  readonly requestTimeoutMs?: number;
}

export interface HttpTransportOptions extends McpRequestHandlerOptions {
  /**
   * Default 127.0.0.1. Must be a loopback address unless `auth` is set; see
   * {@link BindRefusedError}.
   */
  readonly host?: string;
  /** Default 3000. 0 picks a free port. */
  readonly port?: number;
  readonly shutdownGraceMs?: number;
}

/** The server could not start listening. Messages are safe to print. */
export class HttpListenError extends Error {
  override readonly name: string = "HttpListenError";
}

/**
 * Raised for a host that is not a loopback address when no inbound
 * authentication is configured. The process holds the upstream credential,
 * so anyone who can reach the port could use that credential. Configuring
 * authentication is the only way to listen on another address.
 */
export class BindRefusedError extends HttpListenError {
  override readonly name = "BindRefusedError";
  constructor(readonly host: string) {
    super(
      `refusing to listen on ${host}: without inbound authentication the HTTP transport ` +
        "only binds to a loopback address (127.0.0.1, ::1 or localhost), because anyone " +
        "who can reach the port could use the upstream credential. " +
        "Set server.auth to listen on another address.",
    );
  }
}

/** True for 127.0.0.0/8 and ::1 (also as an IPv4-mapped IPv6 address). */
export function isLoopbackAddress(address: string): boolean {
  const bare = address.toLowerCase().replace(/^\[(.*)\]$/, "$1");
  const v4 = bare.startsWith("::ffff:") ? bare.slice(7) : bare;
  if (isIP(v4) === 4) return v4.startsWith("127.");
  return isIP(bare) === 6 && /^(0{0,4}:){1,7}0{0,3}1$/.test(bare);
}

/**
 * Answers the requests of the Streamable HTTP transport: `POST /mcp`, plus
 * `GET /healthz` and, with OAuth, the protected resource metadata.
 * Everything else is 404. Requests are answered with plain JSON; no stream is
 * opened and no session is kept, so it works behind a load balancer. It does
 * not listen: {@link HttpTransportAdapter} does, and a host that embeds the
 * runtime passes {@link McpRequestHandler.handle} to its own server.
 */
export class McpRequestHandler {
  readonly #options: McpRequestHandlerOptions;
  readonly #corsOrigins: ReadonlySet<string>;
  readonly #local: (req: http.IncomingMessage) => LocalEndpoint;

  constructor(
    options: McpRequestHandlerOptions,
    local: (req: http.IncomingMessage) => LocalEndpoint,
  ) {
    this.#options = options;
    this.#corsOrigins = new Set(options.corsOrigins ?? []);
    this.#local = local;
  }

  /** Answer one request. Never throws and never rejects. */
  handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    const requestId = randomUUID();
    res.setHeader("x-request-id", requestId);
    withRequestId(requestId, () => {
      this.#route(req, res).catch(() => {
        // No detail: an unexpected error may quote request data.
        if (res.headersSent) res.destroy();
        else fail(res, 500, "internal error");
      });
    });
  }

  async #route(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    // DNS rebinding: a page on another site can point its own name at
    // 127.0.0.1 and have the browser send requests here. Such a request
    // carries the attacker's name in Host and Origin. On another address
    // the server is reached by names it cannot know (a proxy, a DNS name),
    // so the check does not apply; there every caller of /mcp has to
    // present the token, which a page on another site does not have.
    //
    // An origin listed for CORS is one more accepted Origin. The Host check
    // is not relaxed by it: a rebinding page still names itself in Host.
    const origin = req.headers.origin;
    const corsOrigin =
      origin !== undefined && this.#corsOrigins.has(origin)
        ? origin
        : undefined;
    const local = this.#local(req);
    if (local.refuse !== undefined) return fail(res, 403, local.refuse);
    if (local.loopback) {
      if (!hostAllowed(req.headers.host, local.allowedHosts))
        return fail(res, 403, "Host header is not allowed");
      if (
        origin !== undefined &&
        corsOrigin === undefined &&
        !originAllowed(origin, local.allowedHosts)
      )
        return fail(res, 403, "Origin header is not allowed");
    }

    const path = (req.url ?? "/").split("?", 1)[0];
    if (path === HEALTH_PATH) {
      if (req.method !== "GET" && req.method !== "HEAD")
        return fail(res, 405, "method not allowed", { allow: "GET, HEAD" });
      // Answered from memory: the upstream API is never contacted.
      const { version, toolCount } = this.#options.info;
      return sendJson(res, 200, { status: "ok", version, tools: toolCount });
    }
    const auth = this.#options.auth;
    // Open, like /healthz: it tells a client where to sign in, and holds
    // nothing that is not already in the 401 challenge.
    if (path !== undefined && auth?.metadata?.paths.includes(path)) {
      if (req.method !== "GET" && req.method !== "HEAD")
        return fail(res, 405, "method not allowed", { allow: "GET, HEAD" });
      return sendJson(res, 200, auth.metadata.body, {
        "cache-control": "public, max-age=300",
        // Clients that run in a browser read it from another origin.
        "access-control-allow-origin": "*",
      });
    }
    if (path !== MCP_PATH) return fail(res, 404, "not found");
    if (this.#corsOrigins.size > 0) {
      // The response depends on Origin, whether or not this one is listed.
      res.setHeader("vary", "Origin");
      if (corsOrigin !== undefined) {
        // The origin itself, never `*`, and never Allow-Credentials: the
        // token travels in Authorization, which the page sets itself.
        res.setHeader("access-control-allow-origin", corsOrigin);
        // A preflight carries no Authorization header, so it is answered
        // before authentication. It runs nothing.
        if (req.method === "OPTIONS") {
          res.writeHead(204, {
            "access-control-allow-methods": "POST",
            "access-control-allow-headers": CORS_ALLOWED_HEADERS,
            "access-control-max-age": String(CORS_MAX_AGE_SECONDS),
          });
          res.end();
          return;
        }
        // Set here so that 401 and 403 carry it and the page can read the
        // challenge.
        res.setHeader("access-control-expose-headers", CORS_EXPOSED_HEADERS);
      }
    }
    // Before anything else on /mcp, and before the body is read. Only the
    // Authorization header counts: a token in the query string is ignored.
    if (auth !== undefined) {
      const decision = await auth.authenticate(req.headers.authorization);
      if (!decision.ok) {
        return fail(
          res,
          decision.status,
          decision.status === 403 ? "forbidden" : "unauthorized",
          { "www-authenticate": decision.challenge },
        );
      }
      setRequestCaller(decision);
    }
    // Stateless: there is no stream to open (GET) or session to end (DELETE).
    if (req.method !== "POST")
      return fail(res, 405, "method not allowed", { allow: "POST" });

    // The deadline runs from here, so it also covers a body that arrives
    // slowly. Once the request is over (answered, timed out, or the client
    // has gone), nothing below may start a tool call, and closing the MCP
    // server aborts a call that is already running, along with its upstream
    // request.
    const whenOver: (() => void)[] = [];
    let over = false;
    const timer = setTimeout(() => {
      over = true;
      if (res.headersSent) res.destroy();
      else fail(res, 504, "request timed out", { connection: "close" });
    }, this.#options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS);
    res.once("close", () => {
      over = true;
      clearTimeout(timer);
      for (const fn of whenOver) fn();
    });

    const max = this.#options.maxRequestBytes ?? DEFAULT_MAX_REQUEST_BYTES;
    const body = await readBody(req, max);
    if (over) return;
    if (body === undefined) {
      return fail(res, 413, `request body is larger than ${max} bytes`, {
        connection: "close",
      });
    }
    let message: unknown;
    try {
      message = JSON.parse(body.toString("utf8"));
    } catch {
      return fail(res, 400, "request body is not valid JSON", {}, -32700);
    }

    // The second check on the caller, and the first moment the tool is
    // known. It answers in HTTP, as the first does, so that a client can ask
    // for the missing scope and send the request again (step-up).
    const writeChallenge = currentWriteChallenge();
    const refuseWrite = this.#options.refuseWrite;
    if (
      writeChallenge !== undefined &&
      refuseWrite !== undefined &&
      calledTools(message).some((name) => refuseWrite(name))
    ) {
      return fail(res, 403, "forbidden", {
        "www-authenticate": writeChallenge,
      });
    }

    const server = this.#options.createServer();
    const transport = new StreamableHTTPServerTransport({
      enableJsonResponse: true,
    });
    const closeServer = () => void server.close().catch(() => undefined);
    await server.connect(transport as Transport);
    if (over) return closeServer();
    whenOver.push(closeServer);
    await transport.handleRequest(req, res, message);
  }
}

/**
 * The tool names a request body calls: one for a `tools/call` request, one
 * for each in a batch. Anything the MCP server would not run as a tool call
 * names nothing.
 */
function calledTools(message: unknown): string[] {
  const names: string[] = [];
  for (const item of Array.isArray(message) ? message : [message]) {
    if (typeof item !== "object" || item === null) continue;
    const { method, params } = item as Record<string, unknown>;
    if (method !== "tools/call") continue;
    if (typeof params !== "object" || params === null) continue;
    const name = (params as Record<string, unknown>)["name"];
    if (typeof name === "string") names.push(name);
  }
  return names;
}

function hostAllowed(
  header: string | undefined,
  allowedHosts: ReadonlySet<string>,
): boolean {
  if (header === undefined || !/^[A-Za-z0-9.\-:[\]]+$/.test(header))
    return false;
  const hostname = urlHostname(header);
  return hostname !== undefined && allowedHosts.has(hostname);
}

function originAllowed(
  header: string,
  allowedHosts: ReadonlySet<string>,
): boolean {
  try {
    const url = new URL(header);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      allowedHosts.has(url.hostname)
    );
  } catch {
    return false;
  }
}

/**
 * Listens for the Streamable HTTP transport and hands each request to a
 * {@link McpRequestHandler}. It owns what a listener decides: the address,
 * the loopback-only rule, and shutdown.
 */
export class HttpTransportAdapter {
  readonly #options: HttpTransportOptions;
  readonly #handler: McpRequestHandler;
  readonly #inFlight = new Set<http.ServerResponse>();
  #http: http.Server | undefined;
  #allowedHosts = new Set<string>();
  /** True while bound to a loopback address; see {@link LocalEndpoint}. */
  #loopback = true;
  #closing = false;
  #closed: Promise<void> | undefined;

  constructor(options: HttpTransportOptions) {
    this.#options = options;
    this.#handler = new McpRequestHandler(options, () => ({
      loopback: this.#loopback,
      allowedHosts: this.#allowedHosts,
    }));
  }

  /**
   * Start listening and resolve to the MCP endpoint URL. Throws
   * {@link BindRefusedError} for a host that is not loopback when there is
   * no inbound authentication, and {@link HttpListenError} when the address
   * cannot be used.
   */
  async listen(): Promise<string> {
    if (this.#http !== undefined) throw new Error("already listening");
    const host = this.#options.host ?? DEFAULT_HTTP_HOST;
    const address = await resolveBindAddress(
      host,
      this.#options.auth !== undefined,
    );
    this.#loopback = isLoopbackAddress(address);

    const server = http.createServer((req, res) => this.#onRequest(req, res));
    server.headersTimeout = HEADERS_TIMEOUT_MS;
    server.requestTimeout = RECEIVE_TIMEOUT_MS;
    const port = this.#options.port ?? DEFAULT_HTTP_PORT;
    await new Promise<void>((resolve, reject) => {
      server.once("error", (error: NodeJS.ErrnoException) => {
        const reason =
          error.code === "EADDRINUSE"
            ? "the port is already in use"
            : error.code === "EACCES"
              ? "permission denied"
              : (error.code ?? "unknown error");
        reject(
          new HttpListenError(`cannot listen on ${host}:${port}: ${reason}`),
        );
      });
      server.listen(port, address, resolve);
    });
    this.#http = server;
    this.#closed = new Promise((resolve) => server.once("close", resolve));

    const bound = server.address() as AddressInfo;
    const boundHost = bound.family === "IPv6" ? `[${address}]` : address;
    // Stored the way `URL` writes a host name, which is how the Host and
    // Origin headers are compared: `[::ffff:127.0.0.1]` becomes
    // `[::ffff:7f00:1]`, and `LOCALHOST` becomes `localhost`.
    this.#allowedHosts = new Set(
      ["localhost", "127.0.0.1", "[::1]", boundHost, host].flatMap((name) => {
        const hostname = urlHostname(name);
        return hostname === undefined ? [] : [hostname];
      }),
    );
    return `http://${boundHost}:${bound.port}${MCP_PATH}`;
  }

  /** Resolves once the server has stopped. */
  async closed(): Promise<void> {
    await this.#closed;
  }

  /**
   * Stop accepting connections, let requests in flight finish for up to the
   * grace period, then close what is left. Resolves to the number of
   * requests that were cut off.
   */
  async close(): Promise<number> {
    const server = this.#http;
    if (server === undefined) return 0;
    if (!this.#closing) {
      this.#closing = true;
      server.close();
      server.closeIdleConnections();
    }
    let cutOff = 0;
    const timer = setTimeout(() => {
      cutOff = this.#inFlight.size;
      server.closeAllConnections();
    }, this.#options.shutdownGraceMs ?? DEFAULT_SHUTDOWN_GRACE_MS);
    await this.#closed;
    clearTimeout(timer);
    return cutOff;
  }

  #onRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    this.#inFlight.add(res);
    res.once("close", () => {
      this.#inFlight.delete(res);
      // A keep-alive connection that has just answered its last request is
      // idle; close it so shutdown is not held up by it.
      if (this.#closing) setImmediate(() => this.#http?.closeIdleConnections());
    });
    this.#handler.handle(req, res);
  }
}

/**
 * The host name of a `host` or `host:port` value, normalized as `URL` does.
 * A bare IPv6 address is accepted without its brackets.
 */
export function urlHostname(host: string): string | undefined {
  const bare = host.replace(/^\[(.*)\]$/, "$1");
  try {
    return new URL(`http://${isIP(bare) === 6 ? `[${bare}]` : host}`).hostname;
  } catch {
    return undefined;
  }
}

/**
 * The address to bind for `host`. Unless `anyAddress` is set it must be a
 * loopback address; otherwise a {@link BindRefusedError} is thrown.
 */
async function resolveBindAddress(
  host: string,
  anyAddress: boolean,
): Promise<string> {
  const bare = host.replace(/^\[(.*)\]$/, "$1");
  let addresses: string[];
  if (isIP(bare) !== 0) {
    addresses = [bare];
  } else {
    try {
      addresses = (await lookup(bare, { all: true })).map((a) => a.address);
    } catch {
      throw new HttpListenError(`cannot resolve host ${host}`);
    }
  }
  if (addresses.length === 0)
    throw new HttpListenError(`cannot resolve host ${host}`);
  // A name must resolve to loopback addresses only.
  if (!anyAddress && !addresses.every(isLoopbackAddress))
    throw new BindRefusedError(host);
  return addresses.find((a) => isIP(a) === 4) ?? (addresses[0] as string);
}

/** The request body, or undefined when it is longer than `max` bytes. */
function readBody(
  req: http.IncomingMessage,
  max: number,
): Promise<Buffer | undefined> {
  return new Promise((resolve, reject) => {
    if (Number(req.headers["content-length"] ?? 0) > max)
      return resolve(undefined);
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > max) {
        req.removeAllListeners("data");
        resolve(undefined);
      } else {
        chunks.push(chunk);
      }
    });
    req.once("end", () => resolve(Buffer.concat(chunks)));
    req.once("error", reject);
    // The client went away before the body was complete.
    req.once("close", () => resolve(undefined));
  });
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

/** An error response in JSON-RPC form, which is what MCP clients expect. */
function fail(
  res: http.ServerResponse,
  status: number,
  message: string,
  headers: Record<string, string> = {},
  code = -32000,
): void {
  sendJson(
    res,
    status,
    { jsonrpc: "2.0", error: { code, message }, id: null },
    headers,
  );
}
