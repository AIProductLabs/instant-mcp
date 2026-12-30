// Library entry: the MCP server and the HTTP handler (see docs/library.md).
// `serve` is made of these two pieces plus a listener.
import type { IncomingMessage, ServerResponse } from "node:http";
import { readVersion } from "../cli/version.js";
import type { Runtime } from "../runtime/index.js";
import {
  isLoopbackAddress,
  McpRequestHandler,
  requestTimeoutFor,
  urlHostname,
  type LocalEndpoint,
} from "../transport/http.js";
import { resolveInboundAuth, type InboundAuth } from "../transport/inbound.js";
import { currentRequestToken } from "../transport/request-context.js";
import {
  createMcpServer as buildMcpServer,
  type Server,
} from "../transport/server.js";
import type { Env } from "./config.js";
import { runtimeState } from "./runtime.js";

export interface McpServerOptions {
  /**
   * The server's name in `initialize`. Default: `server.name` of the
   * configuration, and `instant-mcp` when it has none.
   */
  readonly name?: string;
  /** The server's version in `initialize`. Default: this package's version. */
  readonly version?: string;
  /**
   * Strings to replace in every tool result and error message: the tokens
   * that authenticate callers of your transport, so that a caller who puts
   * one in a tool call does not get it back, and it does not reach the
   * runtime's logger either: an argument is encoded into the logged path.
   * They stay registered with the runtime for as long as it lives. The
   * upstream credential is always redacted.
   */
  readonly redact?: readonly string[];
}

/**
 * An MCP server (the official SDK's `Server`) that lists the runtime's tools
 * and runs them. It has no transport: connect it to one with
 * `server.connect(transport)`. One server serves one connection; make a new
 * one for each.
 */
export function createMcpServer(
  runtime: Runtime,
  options: McpServerOptions = {},
): Server {
  registerSecrets(runtime, options.redact ?? []);
  const name = options.name ?? runtimeState(runtime).config.server.name;
  return buildMcpServer(runtime, {
    ...(name !== undefined && { name }),
    version: options.version ?? readVersion(),
    ...(options.redact !== undefined && { redact: options.redact }),
  });
}

/**
 * Tell the runtime's logger about tokens that authenticate callers. Every
 * place in this module that learns such a token goes through here, so that
 * what is redacted from a result is redacted from the log entry too.
 */
function registerSecrets(runtime: Runtime, tokens: readonly string[]): void {
  const { secrets } = runtimeState(runtime);
  for (const token of tokens)
    if (token !== "" && !secrets.includes(token)) secrets.push(token);
}

export interface HttpHandlerOptions {
  /**
   * Where the tokens `server.auth` names are read from, once, when the
   * handler is made. Default: none, and `process.env` is not read.
   */
  readonly env?: Env;
  /**
   * Without `server.auth` the handler answers only connections that arrive
   * on a loopback address, as `serve` listens only there: anyone who reaches
   * the handler can use the upstream credential. Set this to answer other
   * connections too, when something in front of the handler has already
   * decided who may call it. Default false.
   */
  readonly allowUnauthenticated?: boolean;
  /**
   * Host names accepted in the `Host` and `Origin` headers of a connection
   * on a loopback address, besides `localhost`, `127.0.0.1` and `::1`. Any
   * other name is refused there, which is what stops a web page from
   * reaching a server on the visitor's own machine (DNS rebinding). Add the
   * public name when a proxy on the same machine forwards to the handler;
   * without `server.auth`, everyone who reaches that proxy then reaches the
   * tools.
   */
  readonly allowedHosts?: readonly string[];
  /** The largest request body accepted on `POST /mcp`. Default 4 MiB. */
  readonly maxRequestBytes?: number;
  /** As {@link McpServerOptions.name}. */
  readonly name?: string;
  /** As {@link McpServerOptions.version}; `/healthz` reports it too. */
  readonly version?: string;
}

/** A request listener for `node:http` and `node:https`. It never throws. */
export type HttpHandler = (req: IncomingMessage, res: ServerResponse) => void;

/** What both forms of the handler are made of. */
async function requestHandler(
  runtime: Runtime,
  options: HttpHandlerOptions,
  local: (req: IncomingMessage) => LocalEndpoint,
  open: (authenticated: boolean) => boolean,
): Promise<{ handler: McpRequestHandler; auth: InboundAuth | undefined }> {
  const state = runtimeState(runtime);
  const { server } = state.config;
  const auth =
    server.auth === undefined
      ? undefined
      : await resolveInboundAuth(server.auth, options.env ?? {});
  const tokens = auth?.tokens ?? [];
  registerSecrets(runtime, tokens);
  const version = options.version ?? readVersion();
  const name = options.name ?? server.name;
  const isOpen = open(auth !== undefined);

  const handler = new McpRequestHandler(
    {
      createServer: () => {
        // An OAuth access token differs per request. It is redacted like a
        // shared token, should a caller put it in a tool call.
        const token = currentRequestToken();
        const redact = token === undefined ? tokens : [...tokens, token];
        return buildMcpServer(runtime, {
          ...(name !== undefined && { name }),
          version,
          ...(redact.length > 0 && { redact }),
        });
      },
      info: { version, toolCount: runtime.tools.length },
      ...(auth !== undefined && { auth: auth.check }),
      refuseWrite: (toolName) => runtime.refuseWrite(toolName),
      callerRefused: () => runtime.callerRefused(),
      ...(server.cors !== undefined && {
        corsOrigins: server.cors.allowedOrigins,
      }),
      ...(options.maxRequestBytes !== undefined && {
        maxRequestBytes: options.maxRequestBytes,
      }),
      requestTimeoutMs: requestTimeoutFor(state.config),
    },
    (req) => {
      const endpoint = local(req);
      return !endpoint.loopback && !isOpen
        ? { ...endpoint, refuse: NOT_LOOPBACK_MESSAGE }
        : endpoint;
    },
  );
  return { handler, auth };
}

const NOT_LOOPBACK_MESSAGE =
  "this server has no inbound authentication and answers on a loopback address only";

/**
 * The request handling of `serve --transport http`, without the listener:
 * `POST /mcp` (Streamable HTTP, stateless), `GET /healthz`, with OAuth the
 * protected resource metadata, and `404` for any other path. Authentication
 * and CORS are the configuration's `server.auth` and `server.cors`; the
 * request size limit, the time limit (`http.timeoutMs`, or the longest
 * `wait.maxSeconds` when that is longer, plus five seconds)
 * and the redaction of inbound tokens are the same as `serve`'s.
 *
 * Rejects with `InboundAuthError` when `server.auth` cannot be set up: a
 * token variable that is not set in `env`, or an OAuth issuer that cannot
 * be read.
 */
export async function createHttpHandler(
  runtime: Runtime,
  options: HttpHandlerOptions = {},
): Promise<HttpHandler> {
  const hosts = new Set(
    [
      "localhost",
      "127.0.0.1",
      "[::1]",
      ...(options.allowedHosts ?? []),
    ].flatMap((name) => {
      const hostname = urlHostname(name);
      return hostname === undefined ? [] : [hostname];
    }),
  );
  const { handler } = await requestHandler(
    runtime,
    options,
    (req) => {
      // The address the connection was accepted on, which a caller cannot
      // choose: it is the listener's, not a header's.
      const address = req.socket.localAddress;
      const loopback = address !== undefined && isLoopbackAddress(address);
      const own = address === undefined ? undefined : urlHostname(address);
      return {
        loopback,
        allowedHosts:
          own === undefined || hosts.has(own)
            ? hosts
            : new Set([...hosts, own]),
      };
    },
    (authenticated) => authenticated || options.allowUnauthenticated === true,
  );
  return (req, res) => handler.handle(req, res);
}

/** What {@link createWebHandler} needs: the handler's options that apply to it. */
export type WebHandlerOptions = Pick<
  HttpHandlerOptions,
  "env" | "maxRequestBytes" | "name" | "version"
>;

/**
 * Answers a web-standard `Request` with a complete `Response`. `timeoutMs`
 * is the time the platform leaves this request, when that is less than the
 * handler's own limit.
 */
export type WebHandler = (
  request: Request,
  options?: { readonly timeoutMs?: number },
) => Promise<Response>;

/**
 * Not part of the public entry: {@link createHttpHandler} for a platform
 * that hands over a web-standard `Request` in place of a connection, such
 * as a function (see `src/lambda`). Nothing here knows the address a
 * request arrived on, so every request is taken to come from a network:
 * without `server.auth` each one is answered `403`, `/healthz` included,
 * and nothing can turn that off.
 *
 * Resolves to the handler and to what `server.auth` says about callers, for
 * the start log. Rejects as `createHttpHandler` does.
 */
export async function createWebHandler(
  runtime: Runtime,
  options: WebHandlerOptions = {},
): Promise<{ handle: WebHandler; auth: InboundAuth | undefined }> {
  const { handler, auth } = await requestHandler(
    runtime,
    options,
    // Never called: there is no connection.
    () => NETWORK,
    (authenticated) => authenticated,
  );
  const local: LocalEndpoint =
    auth === undefined ? { ...NETWORK, refuse: NOT_LOOPBACK_MESSAGE } : NETWORK;
  return {
    handle: (request, respond = {}) => handler.respond(request, local, respond),
    auth,
  };
}

/** A request that did not arrive on a loopback address. */
const NETWORK: LocalEndpoint = { loopback: false, allowedHosts: new Set() };
