import { parseArgs } from "node:util";
import { CatalogError } from "../catalog/index.js";
import {
  ConfigError,
  DEFAULT_MAX_DOCUMENT_BYTES,
  LocalFileConfigProvider,
  MAX_DOCUMENT_BYTES_LIMIT,
  MAX_PORT,
  SERVER_TRANSPORTS,
  type RuntimeConfig,
  type ServerTransport,
} from "../config/index.js";
import {
  encodedForms,
  EnvCredentialProvider,
  redact,
  redactPath,
  type ExecutionLogEntry,
  type ExecutionLogger,
} from "../executor/index.js";
import { OpenApiLoadError } from "../openapi/index.js";
import { createRuntime, type Runtime } from "../runtime/index.js";
import {
  BearerTokenAuth,
  createMcpServer,
  currentRequestId,
  currentRequestToken,
  currentSubject,
  generateToken,
  HttpListenError,
  HttpTransportAdapter,
  InboundAuthError,
  OAuthTokenAuth,
  resolveBearerTokens,
  StdioTransportAdapter,
  type InboundAuthenticator,
  type TransportAdapter,
} from "../transport/index.js";
import { fetchCommand, refreshCommand } from "./fetch.js";
import { readVersion } from "./version.js";

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

/** Process-level dependencies, injectable for tests. */
export interface CliDeps {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly cwd?: string;
  /** The stdio transport. Default: stdio on the current process. */
  readonly transport?: () => TransportAdapter;
  /** Stops an HTTP `serve` when aborted, as SIGTERM and SIGINT do. */
  readonly signal?: AbortSignal;
}

const defaultIo: CliIo = {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
};

const HELP = `Usage: instant-mcp <command> [options]

Turn an API you already have into a small, safe set of tools for an AI agent.

Commands:
  serve            Run the MCP server for a configuration (stdio or HTTP)
  validate         Check a configuration and list the tools it exposes
  fetch            Download an OpenAPI document, check it, and print its SHA-256
  refresh          Download api.source.url again and show what changed
  token            Print a new random token for server.auth

Options:
  -h, --help       Show help
  -v, --version    Show version
`;

const SERVE_HELP = `Usage: instant-mcp serve --config <path> [--transport stdio|http]
                         [--host <host>] [--port <n>] [--max-document-bytes <n>]

Run the MCP server for a configuration. Logs go to stderr.

Over stdio (the default), stdout carries the MCP protocol. Over http, the
server answers Streamable HTTP on http://<host>:<port>/mcp and a health check
on /healthz. Without server.auth in the configuration it accepts every caller,
so it only listens on a loopback address. With server.auth, callers of /mcp
must send "Authorization: Bearer <token>" (a shared token, or an OAuth access
token from the configured issuer), and --host may be any address.

Options:
  -c, --config <path>             Configuration file (YAML or JSON)
      --transport <name>          stdio or http (overrides server.transport;
                                  default stdio)
      --host <host>               Address to listen on over http (overrides
                                  server.host; default 127.0.0.1; loopback
                                  only unless server.auth is set)
      --port <n>                  Port to listen on over http (overrides PORT
                                  and server.port; default 3000)
      --max-document-bytes <n>    Largest OpenAPI document to load, in bytes
                                  (overrides api.maxDocumentBytes; at most
                                  ${MAX_DOCUMENT_BYTES_LIMIT})
  -h, --help                      Show help
`;

const VALIDATE_HELP = `Usage: instant-mcp validate --config <path> [--max-document-bytes <n>]

Load a configuration and its OpenAPI document, then list the tools it exposes.
Exits non-zero if anything is invalid.

Options:
  -c, --config <path>             Configuration file (YAML or JSON)
      --max-document-bytes <n>    Largest OpenAPI document to load, in bytes
                                  (overrides api.maxDocumentBytes; at most
                                  ${MAX_DOCUMENT_BYTES_LIMIT})
  -h, --help                      Show help
`;

const FETCH_HELP = `Usage: instant-mcp fetch <url> [--out <file>] [--force]
                         [--allow-private-network] [--max-document-bytes <n>]

Download an OpenAPI document once, check that it loads, save it, and print its
title, version, operation count and SHA-256. Nothing is saved if the document
does not load. No credentials are sent.

Options:
  -o, --out <file>                Where to save it. Default: the file name in
                                  the URL, or openapi.json / openapi.yaml
      --force                     Replace the file if it exists
      --allow-private-network     Allow plain http, and private, loopback and
                                  link-local addresses (for a local server)
      --max-document-bytes <n>    Largest document to download, in bytes
                                  (default ${DEFAULT_MAX_DOCUMENT_BYTES}; at most
                                  ${MAX_DOCUMENT_BYTES_LIMIT})
  -h, --help                      Show help
`;

const REFRESH_HELP = `Usage: instant-mcp refresh --config <path> [--write]
                           [--allow-private-network] [--max-document-bytes <n>]

Download the document at api.source.url again and compare it with the local
file. Prints the operationIds that were added, removed, or changed method or
path, and which allowlisted operations are affected. Without --write, nothing
is written.

Options:
  -c, --config <path>             Configuration file (YAML or JSON)
      --write                     Save the new document and set
                                  api.source.sha256 in the configuration
      --allow-private-network     Allow plain http, and private, loopback and
                                  link-local addresses (for a local server)
      --max-document-bytes <n>    Largest document to download, in bytes
                                  (overrides api.maxDocumentBytes; at most
                                  ${MAX_DOCUMENT_BYTES_LIMIT})
  -h, --help                      Show help
`;

const TOKEN_HELP = `Usage: instant-mcp token

Print a new random token (43 characters) for the HTTP transport. Put it in the
environment variable that server.auth.env names, on the server, and give it to
the clients that may connect. It is not saved anywhere.

Options:
  -h, --help                      Show help
`;

type OptionName =
  | "config"
  | "max-document-bytes"
  | "transport"
  | "host"
  | "port"
  | "out"
  | "force"
  | "write"
  | "allow-private-network";

interface CommandSpec {
  readonly help: string;
  /** Options the command accepts, besides --help. */
  readonly options: readonly OptionName[];
  /** Name of the single positional argument, when the command takes one. */
  readonly positional?: string;
}

const COMMANDS: Readonly<Record<string, CommandSpec>> = {
  serve: {
    help: SERVE_HELP,
    options: ["config", "max-document-bytes", "transport", "host", "port"],
  },
  validate: { help: VALIDATE_HELP, options: ["config", "max-document-bytes"] },
  fetch: {
    help: FETCH_HELP,
    options: ["out", "force", "allow-private-network", "max-document-bytes"],
    positional: "url",
  },
  refresh: {
    help: REFRESH_HELP,
    options: ["config", "write", "allow-private-network", "max-document-bytes"],
  },
  token: { help: TOKEN_HELP, options: [] },
};

/** Runs the CLI with the given arguments (excluding node and script path) and resolves to an exit code. */
export async function run(
  argv: readonly string[],
  io: CliIo = defaultIo,
  deps: CliDeps = {},
): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
        config: { type: "string", short: "c" },
        "max-document-bytes": { type: "string" },
        out: { type: "string", short: "o" },
        force: { type: "boolean" },
        write: { type: "boolean" },
        "allow-private-network": { type: "boolean" },
        transport: { type: "string" },
        host: { type: "string" },
        port: { type: "string" },
      },
    });
  } catch (err) {
    io.stderr(`instant-mcp: ${(err as Error).message}\n\n${HELP}`);
    return 2;
  }

  const { values, positionals } = parsed;
  const [command, ...rest] = positionals;

  if (values.version && command === undefined) {
    io.stdout(`${readVersion()}\n`);
    return 0;
  }

  if (command === undefined) {
    if (values.help) {
      io.stdout(HELP);
      return 0;
    }
    io.stderr(HELP);
    return 2;
  }

  const spec = Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : undefined;
  if (spec === undefined) {
    io.stderr(`instant-mcp: unknown command '${command}'\n\n${HELP}`);
    return 2;
  }
  const { help } = spec;
  if (values.help) {
    io.stdout(help);
    return 0;
  }
  const usage = (message: string) => {
    io.stderr(`instant-mcp ${command}: ${message}\n\n${help}`);
    return 2;
  };
  for (const name of Object.keys(values)) {
    if (name !== "version" && !spec.options.includes(name as OptionName))
      return usage(`option --${name} is not valid here`);
  }
  const extra = rest[spec.positional === undefined ? 0 : 1];
  if (extra !== undefined) return usage(`unexpected argument '${extra}'`);
  const positional = rest[0];
  if (spec.positional !== undefined && positional === undefined)
    return usage(`<${spec.positional}> is required`);
  if (
    spec.options.includes("config") &&
    (values.config === undefined || values.config === "")
  )
    return usage("--config is required");

  let maxDocumentBytes: number | undefined;
  const rawMax = values["max-document-bytes"];
  if (rawMax !== undefined) {
    maxDocumentBytes = /^[0-9]+$/.test(rawMax) ? Number(rawMax) : NaN;
    if (
      !Number.isSafeInteger(maxDocumentBytes) ||
      maxDocumentBytes < 1 ||
      maxDocumentBytes > MAX_DOCUMENT_BYTES_LIMIT
    ) {
      return usage(
        `--max-document-bytes must be an integer from 1 to ${MAX_DOCUMENT_BYTES_LIMIT}`,
      );
    }
  }

  const transport = values.transport;
  if (transport !== undefined && !isServerTransport(transport))
    return usage("--transport must be stdio or http");
  if (values.host === "") return usage("--host must not be empty");
  let port: number | undefined;
  if (values.port !== undefined) {
    port = parsePort(values.port);
    if (port === undefined)
      return usage(`--port must be an integer from 0 to ${MAX_PORT}`);
  }

  if (command === "token") {
    io.stdout(`${generateToken()}\n`);
    return 0;
  }

  const allowPrivateNetwork = values["allow-private-network"] ?? false;
  if (command === "fetch") {
    return fetchCommand(
      {
        url: positional ?? "",
        ...(values.out !== undefined && { out: values.out }),
        force: values.force ?? false,
        allowPrivateNetwork,
        ...(maxDocumentBytes !== undefined && { maxDocumentBytes }),
      },
      io,
      deps,
    );
  }
  const configPath = values.config ?? "";
  if (command === "refresh") {
    return refreshCommand(
      {
        config: configPath,
        write: values.write ?? false,
        allowPrivateNetwork,
        ...(maxDocumentBytes !== undefined && { maxDocumentBytes }),
      },
      io,
      deps,
    );
  }

  // Filled in once the inbound tokens are known; the logger redacts them.
  const secrets: string[] = [];
  const logger = stderrLogger(io, secrets);
  const loaded = await load(
    command,
    configPath,
    io,
    deps,
    logger,
    maxDocumentBytes,
  );
  if (loaded === undefined) return 1;

  if (command !== "serve") return validate(loaded, io);

  const settings = loaded.config.server;
  if ((transport ?? settings.transport) === "stdio") {
    for (const name of ["host", "port"] as const) {
      if (values[name] !== undefined)
        return usage(`--${name} is only used with --transport http`);
    }
    return serve(loaded, io, deps);
  }
  // Read before anything listens. Over stdio there is no caller to
  // authenticate, so server.auth is not read there.
  let auth: InboundAuth | undefined;
  if (settings.auth !== undefined) {
    try {
      if (settings.auth.type === "oauth") {
        // Reads the issuer's metadata and keys, so a wrong issuer stops
        // startup instead of refusing every caller later.
        const check = new OAuthTokenAuth(settings.auth);
        await check.start();
        auth = {
          tokens: [],
          check,
          notice: `callers of /mcp must send an access token from ${settings.auth.issuer}`,
        };
      } else {
        const tokens = resolveBearerTokens(
          settings.auth,
          deps.env ?? process.env,
        );
        auth = {
          tokens,
          check: new BearerTokenAuth(tokens),
          notice: `callers of /mcp must send a bearer token (${tokens.length} accepted)`,
        };
        secrets.push(...tokens);
      }
    } catch (error) {
      if (!(error instanceof InboundAuthError)) throw error;
      io.stderr(`instant-mcp serve: ${error.message}\n`);
      return 1;
    }
  }
  // Hosts set PORT; it wins over the file, and --port wins over both.
  if (port === undefined) {
    const fromEnv = (deps.env ?? process.env)["PORT"];
    if (typeof fromEnv === "string" && fromEnv !== "") {
      port = parsePort(fromEnv);
      if (port === undefined) {
        io.stderr(
          `instant-mcp serve: PORT must be an integer from 0 to ${MAX_PORT}\n`,
        );
        return 1;
      }
    }
  }
  return serveHttp(
    loaded,
    { host: values.host ?? settings.host, port: port ?? settings.port },
    auth,
    io,
    deps,
  );
}

function isServerTransport(value: string): value is ServerTransport {
  return (SERVER_TRANSPORTS as readonly string[]).includes(value);
}

function parsePort(text: string): number | undefined {
  if (!/^[0-9]{1,5}$/.test(text)) return undefined;
  const port = Number(text);
  return port <= MAX_PORT ? port : undefined;
}

/** The check on callers of /mcp, and the shared tokens it accepts, if any. */
interface InboundAuth {
  /** Shared secrets, to redact. Empty for OAuth. */
  readonly tokens: readonly string[];
  readonly check: InboundAuthenticator;
  /** Printed once the server listens. Never contains a secret. */
  readonly notice: string;
}

interface Loaded {
  readonly config: RuntimeConfig;
  readonly runtime: Runtime;
}

/** Load config, the API description, and the catalog; report failures on stderr. */
async function load(
  command: string,
  path: string,
  io: CliIo,
  deps: CliDeps,
  logger: ExecutionLogger,
  maxDocumentBytes: number | undefined,
): Promise<Loaded | undefined> {
  try {
    const loaded = await new LocalFileConfigProvider({
      path,
      ...(deps.env !== undefined && { env: deps.env }),
      ...(deps.cwd !== undefined && { cwd: deps.cwd }),
    }).load();
    // The command-line flag wins over the configuration file.
    const config: RuntimeConfig =
      maxDocumentBytes === undefined
        ? loaded
        : { ...loaded, api: { ...loaded.api, maxDocumentBytes } };
    // Credentials resolve from the same environment the configuration was
    // checked against, so an injected env is never mixed with process.env.
    const runtime = await createRuntime({
      config,
      logger,
      ...(deps.env !== undefined && {
        credentialProvider: new EnvCredentialProvider(deps.env),
      }),
    });
    for (const warning of runtime.description.warnings) {
      const where =
        warning.operation === undefined ||
        warning.message.includes(warning.operation)
          ? ""
          : ` (${warning.operation})`;
      io.stderr(
        `instant-mcp ${command}: warning: ${warning.message}${where}\n`,
      );
    }
    return { config, runtime };
  } catch (error) {
    if (error instanceof ConfigError || error instanceof CatalogError) {
      io.stderr(`instant-mcp ${command}: ${error.message}\n`);
      return undefined;
    }
    if (error instanceof OpenApiLoadError) {
      io.stderr(
        `instant-mcp ${command}: cannot load the OpenAPI document: ${error.message}\n`,
      );
      return undefined;
    }
    throw error;
  }
}

function validate({ config, runtime }: Loaded, io: CliIo): number {
  const { description } = runtime;
  const lines = [
    `Configuration: ${config.source}`,
    `API: ${description.title} ${description.version}`,
    `Upstream: ${config.api.baseUrl}`,
    "",
    `Tools (${runtime.tools.length}):`,
  ];
  const width = Math.max(0, ...runtime.tools.map((t) => t.name.length));
  for (const tool of runtime.tools) {
    const { method, pathTemplate, isWrite } = tool.operation;
    lines.push(
      `  ${tool.name.padEnd(width)}  ${isWrite ? "write" : "read "}  ${method} ${pathTemplate}`,
    );
  }
  const excluded = runtime.catalog.excluded;
  if (excluded.length > 0) {
    lines.push("", `Not exposed (${excluded.length}):`);
    for (const e of excluded) {
      lines.push(
        e.reason === "write-not-allowed"
          ? `  ${e.operationId}: write operation; set allowWrite: true to expose it`
          : `  ${e.operationId}: ${e.reason}`,
      );
    }
  }
  io.stdout(`${lines.join("\n")}\n`);
  return 0;
}

async function serve(
  { runtime }: Loaded,
  io: CliIo,
  deps: CliDeps,
): Promise<number> {
  const server = createMcpServer(runtime, { version: readVersion() });
  const adapter = (deps.transport ?? (() => new StdioTransportAdapter()))();
  io.stderr(
    `instant-mcp serve: serving ${runtime.tools.length} tool(s) over stdio\n`,
  );
  await adapter.serve(server);
  return 0;
}

// Room for the response to be written after the upstream call's own timeout.
const REQUEST_TIMEOUT_MARGIN_MS = 5_000;

async function serveHttp(
  { config, runtime }: Loaded,
  listen: { readonly host: string; readonly port: number },
  auth: InboundAuth | undefined,
  io: CliIo,
  deps: CliDeps,
): Promise<number> {
  const version = readVersion();
  const adapter = new HttpTransportAdapter({
    createServer: () => {
      // An OAuth access token differs per request. It is redacted like a
      // shared token, should a caller put it in a tool call.
      const token = currentRequestToken();
      const redact = [
        ...(auth?.tokens ?? []),
        ...(token === undefined ? [] : [token]),
      ];
      return createMcpServer(runtime, {
        version,
        ...(redact.length > 0 && { redact }),
      });
    },
    info: { version, toolCount: runtime.tools.length },
    host: listen.host,
    port: listen.port,
    ...(auth !== undefined && { auth: auth.check }),
    requestTimeoutMs: config.http.timeoutMs + REQUEST_TIMEOUT_MARGIN_MS,
  });
  let url: string;
  try {
    url = await adapter.listen();
  } catch (error) {
    if (!(error instanceof HttpListenError)) throw error;
    io.stderr(`instant-mcp serve: ${error.message}\n`);
    return 1;
  }
  io.stderr(
    `instant-mcp serve: serving ${runtime.tools.length} tool(s) over http at ${url}\n`,
  );
  if (auth !== undefined) io.stderr(`instant-mcp serve: ${auth.notice}\n`);

  let closing: Promise<number> | undefined;
  const stop = () => {
    if (closing !== undefined) return;
    io.stderr("instant-mcp serve: shutting down\n");
    closing = adapter.close();
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  deps.signal?.addEventListener("abort", stop, { once: true });
  if (deps.signal?.aborted) stop();
  try {
    await adapter.closed();
  } finally {
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
    deps.signal?.removeEventListener("abort", stop);
  }
  const cutOff = (await closing) ?? 0;
  if (cutOff > 0)
    io.stderr(
      `instant-mcp serve: closed ${cutOff} request(s) that did not finish in time\n`,
    );
  return 0;
}

/**
 * One JSON line per tool call on stderr. Entries never carry secrets or
 * bodies. Over HTTP the line also carries the id of the request and, with
 * OAuth, the subject of the caller's token. Each of `secrets` (the inbound
 * tokens) and the request's own access token is replaced should a field ever
 * contain it.
 * Fields are redacted before the line is serialized, because JSON escaping
 * would hide a token that contains a quote or a backslash; the path is also
 * checked percent-decoded, because arguments are encoded into it.
 */
function stderrLogger(io: CliIo, secrets: readonly string[]): ExecutionLogger {
  return {
    log(entry: ExecutionLogEntry) {
      const requestId = currentRequestId();
      const subject = currentSubject();
      const token = currentRequestToken();
      const all = token === undefined ? secrets : [...secrets, token];
      const forms = encodedForms(all);
      const fields = Object.fromEntries(
        Object.entries(entry).map(([key, value]) => [
          key,
          typeof value !== "string"
            ? value
            : key === "path"
              ? redactPath(redact(value, forms), all)
              : redact(value, forms),
        ]),
      );
      io.stderr(
        `${JSON.stringify({
          event: "tool-call",
          ...fields,
          ...(requestId !== undefined && { requestId }),
          ...(subject !== undefined && { subject }),
        })}\n`,
      );
    },
  };
}
