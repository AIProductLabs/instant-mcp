import { parseArgs } from "node:util";
import { CatalogError } from "../catalog/index.js";
import {
  ConfigError,
  DEFAULT_MAX_DOCUMENT_BYTES,
  LocalFileConfigProvider,
  MAX_DOCUMENT_BYTES_LIMIT,
  type RuntimeConfig,
} from "../config/index.js";
import {
  EnvCredentialProvider,
  type ExecutionLogEntry,
  type ExecutionLogger,
} from "../executor/index.js";
import { OpenApiLoadError } from "../openapi/index.js";
import { createRuntime, type Runtime } from "../runtime/index.js";
import {
  createMcpServer,
  StdioTransportAdapter,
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
  /** Default: stdio on the current process. */
  readonly transport?: () => TransportAdapter;
}

const defaultIo: CliIo = {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
};

const HELP = `Usage: instant-mcp <command> [options]

Turn configured APIs into tools that MCP-compatible agents can discover and call.

Commands:
  serve            Run the MCP server over stdio for a configuration
  validate         Check a configuration and list the tools it exposes
  fetch            Download an OpenAPI document, check it, and print its SHA-256
  refresh          Download api.source.url again and show what changed

Options:
  -h, --help       Show help
  -v, --version    Show version
`;

const SERVE_HELP = `Usage: instant-mcp serve --config <path> [--max-document-bytes <n>]

Run the MCP server over stdio for a configuration. stdout carries the MCP
protocol; logs go to stderr.

Options:
  -c, --config <path>             Configuration file (YAML or JSON)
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

type OptionName =
  | "config"
  | "max-document-bytes"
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
  serve: { help: SERVE_HELP, options: ["config", "max-document-bytes"] },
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

  const logger = stderrLogger(io);
  const loaded = await load(
    command,
    configPath,
    io,
    deps,
    logger,
    maxDocumentBytes,
  );
  if (loaded === undefined) return 1;

  return command === "serve" ? serve(loaded, io, deps) : validate(loaded, io);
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

/** One JSON line per tool call on stderr. Entries never carry secrets or bodies. */
function stderrLogger(io: CliIo): ExecutionLogger {
  return {
    log(entry: ExecutionLogEntry) {
      io.stderr(`${JSON.stringify({ event: "tool-call", ...entry })}\n`);
    },
  };
}
