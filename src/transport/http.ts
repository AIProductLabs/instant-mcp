import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import http from "node:http";
import { isIP, type AddressInfo } from "node:net";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { RuntimeConfig } from "../config/index.js";
import type { InboundAuthenticator } from "./auth.js";
import {
  currentWriteChallenge,
  setRequestCaller,
  setRequestDeadline,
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

/**
 * The limit on a request for a configuration: the longest a tool call may
 * take, which is `http.timeoutMs` or the longest `wait.maxSeconds`, and the
 * margin.
 */
export function requestTimeoutFor(
  config: Pick<RuntimeConfig, "http" | "operations">,
): number {
  const waits = [...config.operations.values()].map(
    ({ wait }) => (wait?.maxSeconds ?? 0) * 1000,
  );
  return Math.max(config.http.timeoutMs, ...waits) + REQUEST_TIMEOUT_MARGIN_MS;
}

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
   * Called when a request is refused because `server.auth.allow` does not
   * admit its caller, so that the refusal is logged.
   */
  readonly callerRefused?: () => void;
  /**
   * Origins of web pages that may call `/mcp` from a browser, written as
   * browsers send them in `Origin` (`https://app.example.com`) and matched
   * exactly. For these the preflight is answered and responses carry CORS
   * headers. Default: none, and no response from `/mcp` has CORS headers.
   */
  readonly corsOrigins?: readonly string[];
  /**
   * Further paths, answered by something else than the MCP server: the
   * authorization server of per-person sign-in. They are open, as the
   * metadata document is, and are served by {@link McpRequestHandler.handle}
   * only: a platform that hands over a web-standard request has no such
   * paths, and answers 404 for them.
   */
  readonly routes?: HttpRoutes;
  readonly maxRequestBytes?: number;
  readonly requestTimeoutMs?: number;
}

/** Paths of the HTTP transport that the MCP server does not answer. */
export interface HttpRoutes {
  /** Whether a request path, without its query, is one of them. */
  handles(path: string): boolean;
  /** Answers one request to such a path. Must not reject. */
  handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void>;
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

/** What the checks made before the body is read need from a request. */
interface RequestHead {
  readonly method: string | undefined;
  /** The path, without the query string. */
  readonly path: string | undefined;
  readonly host: string | undefined;
  readonly origin: string | undefined;
  readonly authorization: string | undefined;
}

/** A response the handler makes itself: JSON, or nothing when `body` is absent. */
interface Answer {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly body?: unknown;
}

/** An error response in JSON-RPC form, which is what MCP clients expect. */
function failure(
  status: number,
  message: string,
  headers: Record<string, string> = {},
  code = -32000,
): Answer {
  return {
    status,
    headers,
    body: { jsonrpc: "2.0", error: { code, message }, id: null },
  };
}

/** How {@link McpRequestHandler.respond} is told about one request. */
export interface RespondOptions {
  /**
   * A shorter limit for this request than `requestTimeoutMs`, in
   * milliseconds: the time the platform leaves it. The lower of the two
   * applies.
   */
  readonly timeoutMs?: number;
}

/**
 * Answers the requests of the Streamable HTTP transport: `POST /mcp`, plus
 * `GET /healthz` and, with OAuth, the protected resource metadata.
 * Everything else is 404. Requests are answered with plain JSON; no stream is
 * opened and no session is kept, so it works behind a load balancer. It does
 * not listen: {@link HttpTransportAdapter} does, and a host that embeds the
 * runtime passes {@link McpRequestHandler.handle} to its own server.
 *
 * It answers in two forms, which share every check: {@link handle} for
 * `node:http`, and {@link respond} for a web-standard `Request`, which a
 * function platform hands over in place of a connection.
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
        else send(res, failure(500, "internal error"));
      });
    });
  }

  /**
   * Answer one web-standard request with a complete response: the body is
   * never a stream. `local` says how the request arrived, as the listener
   * says it for {@link handle}. Never rejects.
   */
  respond(
    request: Request,
    local: LocalEndpoint,
    options: RespondOptions = {},
  ): Promise<Response> {
    const requestId = randomUUID();
    return withRequestId(requestId, async () => {
      let response: Response;
      try {
        response = await this.#respond(request, local, options);
      } catch {
        // No detail: an unexpected error may quote request data.
        response = toResponse(failure(500, "internal error"), {});
      }
      response.headers.set("x-request-id", requestId);
      return response;
    });
  }

  /**
   * How the request arrived, which is checked for every path: the answer
   * when it is refused, and the origin when it is one listed for CORS.
   */
  #arrival(
    head: RequestHead,
    local: LocalEndpoint,
    /** False: the Host header is checked and Origin is not. */
    checkOrigin = true,
  ): { corsOrigin?: string; answer?: Answer } {
    // DNS rebinding: a page on another site can point its own name at
    // 127.0.0.1 and have the browser send requests here. Such a request
    // carries the attacker's name in Host and Origin. On another address
    // the server is reached by names it cannot know (a proxy, a DNS name),
    // so the check does not apply; there every caller of /mcp has to
    // present the token, which a page on another site does not have.
    //
    // An origin listed for CORS is one more accepted Origin. The Host check
    // is not relaxed by it: a rebinding page still names itself in Host.
    const origin = head.origin;
    const corsOrigin =
      origin !== undefined && this.#corsOrigins.has(origin)
        ? origin
        : undefined;
    if (local.refuse !== undefined)
      return { answer: failure(403, local.refuse) };
    if (local.loopback) {
      if (!hostAllowed(head.host, local.allowedHosts))
        return { answer: failure(403, "Host header is not allowed") };
      if (
        checkOrigin &&
        origin !== undefined &&
        corsOrigin === undefined &&
        !originAllowed(origin, local.allowedHosts)
      )
        return { answer: failure(403, "Origin header is not allowed") };
    }
    return corsOrigin === undefined ? {} : { corsOrigin };
  }

  /**
   * Everything that is decided before the body is read: how the request
   * arrived, the path, CORS, the caller and the method. `headers` go on
   * every response to this request, the MCP server's included; `answer` is
   * set when the request ends here.
   */
  async #before(
    head: RequestHead,
    local: LocalEndpoint,
  ): Promise<{ headers: Record<string, string>; answer?: Answer }> {
    const headers: Record<string, string> = {};
    const { corsOrigin, answer: refused } = this.#arrival(head, local);
    if (refused !== undefined) return { headers, answer: refused };

    const { path, method } = head;
    if (path === HEALTH_PATH) {
      if (method !== "GET" && method !== "HEAD")
        return {
          headers,
          answer: failure(405, "method not allowed", { allow: "GET, HEAD" }),
        };
      // Answered from memory: the upstream API is never contacted.
      const { version, toolCount } = this.#options.info;
      return {
        headers,
        answer: {
          status: 200,
          headers: {},
          body: { status: "ok", version, tools: toolCount },
        },
      };
    }
    const auth = this.#options.auth;
    // Open, like /healthz: it tells a client where to sign in, and holds
    // nothing that is not already in the 401 challenge.
    if (path !== undefined && auth?.metadata?.paths.includes(path)) {
      if (method !== "GET" && method !== "HEAD")
        return {
          headers,
          answer: failure(405, "method not allowed", { allow: "GET, HEAD" }),
        };
      return {
        headers,
        answer: {
          status: 200,
          headers: {
            "cache-control": "public, max-age=300",
            // Clients that run in a browser read it from another origin.
            "access-control-allow-origin": "*",
          },
          body: auth.metadata.body,
        },
      };
    }
    if (path !== MCP_PATH)
      return { headers, answer: failure(404, "not found") };
    if (this.#corsOrigins.size > 0) {
      // The response depends on Origin, whether or not this one is listed.
      headers["vary"] = "Origin";
      if (corsOrigin !== undefined) {
        // The origin itself, never `*`, and never Allow-Credentials: the
        // token travels in Authorization, which the page sets itself.
        headers["access-control-allow-origin"] = corsOrigin;
        // A preflight carries no Authorization header, so it is answered
        // before authentication. It runs nothing.
        if (method === "OPTIONS")
          return {
            headers,
            answer: {
              status: 204,
              headers: {
                "access-control-allow-methods": "POST",
                "access-control-allow-headers": CORS_ALLOWED_HEADERS,
                "access-control-max-age": String(CORS_MAX_AGE_SECONDS),
              },
            },
          };
        // Set here so that 401 and 403 carry it and the page can read the
        // challenge.
        headers["access-control-expose-headers"] = CORS_EXPOSED_HEADERS;
      }
    }
    // Before anything else on /mcp, and before the body is read. Only the
    // Authorization header counts: a token in the query string is ignored.
    if (auth !== undefined) {
      const decision = await auth.authenticate(head.authorization);
      if (!decision.ok) {
        const { challenge } = decision;
        if (challenge === undefined) this.#options.callerRefused?.();
        return {
          headers,
          answer: failure(
            decision.status,
            decision.status === 403 ? "forbidden" : "unauthorized",
            challenge === undefined ? {} : { "www-authenticate": challenge },
          ),
        };
      }
      setRequestCaller(decision);
    }
    // Stateless: there is no stream to open (GET) or session to end (DELETE).
    if (method !== "POST")
      return {
        headers,
        answer: failure(405, "method not allowed", { allow: "POST" }),
      };
    return { headers };
  }

  /**
   * The message in a request body, or the answer when the body is not one
   * this caller may send.
   */
  #parse(body: Uint8Array): { message: unknown } | { answer: Answer } {
    let message: unknown;
    try {
      message = JSON.parse(Buffer.from(body).toString("utf8"));
    } catch {
      return {
        answer: failure(400, "request body is not valid JSON", {}, -32700),
      };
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
      return {
        answer: failure(403, "forbidden", {
          "www-authenticate": writeChallenge,
        }),
      };
    }
    return { message };
  }

  async #route(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const head: RequestHead = {
      method: req.method,
      path: (req.url ?? "/").split("?", 1)[0],
      host: req.headers.host,
      origin: req.headers.origin,
      authorization: req.headers.authorization,
    };
    const local = this.#local(req);
    const routes = this.#options.routes;
    if (
      routes !== undefined &&
      head.path !== undefined &&
      routes.handles(head.path)
    ) {
      // The Host header is checked as for every path. Origin is not: a
      // browser sends `Origin: null` with the form of a page that asks for
      // no referrer, as these pages do, and what such a form may do is
      // decided by the token in it and the cookie beside it.
      const { answer } = this.#arrival(head, local, false);
      if (answer !== undefined) return send(res, answer);
      return routes.handle(req, res);
    }
    const before = await this.#before(head, local);
    for (const [name, value] of Object.entries(before.headers))
      res.setHeader(name, value);
    if (before.answer !== undefined) return send(res, before.answer);

    // The deadline runs from here, so it also covers a body that arrives
    // slowly. Once the request is over (answered, timed out, or the client
    // has gone), nothing below may start a tool call, and closing the MCP
    // server aborts a call that is already running, along with its upstream
    // request.
    const whenOver: (() => void)[] = [];
    let over = false;
    const limit = this.#options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    setRequestDeadline(Date.now() + limit);
    const timer = setTimeout(() => {
      over = true;
      if (res.headersSent) res.destroy();
      else
        send(res, failure(504, "request timed out", { connection: "close" }));
    }, limit);
    res.once("close", () => {
      over = true;
      clearTimeout(timer);
      for (const fn of whenOver) fn();
    });

    const max = this.#options.maxRequestBytes ?? DEFAULT_MAX_REQUEST_BYTES;
    const body = await readBody(req, max);
    if (over) return;
    if (body === undefined) {
      return send(
        res,
        failure(413, `request body is larger than ${max} bytes`, {
          connection: "close",
        }),
      );
    }
    const parsed = this.#parse(body);
    if ("answer" in parsed) return send(res, parsed.answer);

    const server = this.#options.createServer();
    const transport = new StreamableHTTPServerTransport({
      enableJsonResponse: true,
    });
    const closeServer = () => void server.close().catch(() => undefined);
    await server.connect(transport as Transport);
    if (over) return closeServer();
    whenOver.push(closeServer);
    await transport.handleRequest(req, res, parsed.message);
  }

  async #respond(
    request: Request,
    local: LocalEndpoint,
    options: RespondOptions,
  ): Promise<Response> {
    // The deadline starts before anything is awaited. Authentication is
    // inside it: checking a token can wait on the identity provider for its
    // keys, and a platform that gave `timeoutMs` stops the request when that
    // time is over, whatever it was spent on. As in #route, once the
    // deadline has passed nothing starts a tool call and a call that is
    // running is aborted.
    const whenOver: (() => void)[] = [];
    let over = false;
    const end = () => {
      over = true;
      for (const fn of whenOver.splice(0)) fn();
    };
    const limit = Math.min(
      this.#options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
      options.timeoutMs ?? Infinity,
    );
    // No time is left: nothing is started that would have to be stopped.
    if (!(limit > 0)) return toResponse(failure(504, "request timed out"), {});
    setRequestDeadline(Date.now() + limit);
    // The headers every answer carries, known once the checks have run.
    let carried: Record<string, string> = {};
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<Response>((resolve) => {
      timer = setTimeout(() => {
        end();
        resolve(toResponse(failure(504, "request timed out"), carried));
      }, limit);
    });
    // The caller of the platform went away.
    request.signal.addEventListener("abort", end, { once: true });

    const answered = (async (): Promise<Response> => {
      const url = new URL(request.url);
      const before = await this.#before(
        {
          method: request.method,
          path: url.pathname,
          host: request.headers.get("host") ?? url.host,
          origin: request.headers.get("origin") ?? undefined,
          authorization: request.headers.get("authorization") ?? undefined,
        },
        local,
      );
      carried = before.headers;
      if (before.answer !== undefined) {
        const response = toResponse(before.answer, carried);
        // A HEAD response has the headers of the GET and no body.
        return request.method === "HEAD"
          ? new Response(null, response)
          : response;
      }
      if (over) return toResponse(failure(504, "request timed out"), carried);

      const max = this.#options.maxRequestBytes ?? DEFAULT_MAX_REQUEST_BYTES;
      const body = await readWebBody(request, max);
      if (body === undefined)
        return toResponse(
          failure(413, `request body is larger than ${max} bytes`),
          carried,
        );
      const parsed = this.#parse(body);
      if ("answer" in parsed) return toResponse(parsed.answer, carried);
      if (over) return toResponse(failure(504, "request timed out"), carried);

      const server = this.#options.createServer();
      // Stateless, and JSON in place of a stream: the response is complete
      // when `handleRequest` resolves.
      const transport = new WebStandardStreamableHTTPServerTransport({
        enableJsonResponse: true,
      });
      const closeServer = () => void server.close().catch(() => undefined);
      await server.connect(transport as Transport);
      if (over) {
        closeServer();
        return toResponse(failure(504, "request timed out"), carried);
      }
      whenOver.push(closeServer);
      // The body was read above, so the transport is given the message.
      const response = await transport.handleRequest(request, {
        parsedBody: parsed.message,
      });
      const text = await response.text();
      const headers = new Headers(response.headers);
      for (const [name, value] of Object.entries(carried))
        headers.set(name, value);
      return new Response(text === "" ? null : text, {
        status: response.status,
        headers,
      });
    })();
    try {
      return await Promise.race([answered, timedOut]);
    } finally {
      clearTimeout(timer);
      // Nothing is left running once the response is on its way.
      end();
      // When the deadline won, what the request went on to do is dropped.
      answered.catch(() => undefined);
    }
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

/** Write an answer. Headers already set on `res` are kept. */
function send(res: http.ServerResponse, answer: Answer): void {
  if (answer.body === undefined) {
    res.writeHead(answer.status, answer.headers);
    res.end();
    return;
  }
  res.writeHead(answer.status, {
    "content-type": "application/json",
    ...answer.headers,
  });
  res.end(JSON.stringify(answer.body));
}

/** An answer as a web-standard response, with the request's `carried` headers. */
function toResponse(
  answer: Answer,
  carried: Readonly<Record<string, string>>,
): Response {
  const headers = { ...carried, ...answer.headers };
  return answer.body === undefined
    ? new Response(null, { status: answer.status, headers })
    : new Response(JSON.stringify(answer.body), {
        status: answer.status,
        headers: { "content-type": "application/json", ...headers },
      });
}

/** The body of a web request, or undefined when it is longer than `max` bytes. */
async function readWebBody(
  request: Request,
  max: number,
): Promise<Uint8Array | undefined> {
  if (Number(request.headers.get("content-length") ?? 0) > max)
    return undefined;
  if (request.body === null) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}
