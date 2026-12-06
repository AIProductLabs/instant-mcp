import { parseArgs } from "node:util";
import { CatalogError } from "../catalog/index.js";
import {
  ConfigError,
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

const COMMAND_HELP: Readonly<Record<string, string>> = {
  serve: SERVE_HELP,
  validate: VALIDATE_HELP,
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

  const help = COMMAND_HELP[command];
  if (help === undefined || !Object.hasOwn(COMMAND_HELP, command)) {
    io.stderr(`instant-mcp: unknown command '${command}'\n\n${HELP}`);
    return 2;
  }
  if (values.help) {
    io.stdout(help);
    return 0;
  }
  if (rest.length > 0) {
    io.stderr(
      `instant-mcp ${command}: unexpected argument '${rest[0]}'\n\n${help}`,
    );
    return 2;
  }
  if (values.config === undefined || values.config === "") {
    io.stderr(`instant-mcp ${command}: --config is required\n\n${help}`);
    return 2;
  }

  let maxDocumentBytes: number | undefined;
  const rawMax = values["max-document-bytes"];
  if (rawMax !== undefined) {
    maxDocumentBytes = /^[0-9]+$/.test(rawMax) ? Number(rawMax) : NaN;
    if (
      !Number.isSafeInteger(maxDocumentBytes) ||
      maxDocumentBytes < 1 ||
      maxDocumentBytes > MAX_DOCUMENT_BYTES_LIMIT
    ) {
      io.stderr(
        `instant-mcp ${command}: --max-document-bytes must be an integer from 1 to ${MAX_DOCUMENT_BYTES_LIMIT}\n\n${help}`,
      );
      return 2;
    }
  }

  const logger = stderrLogger(io);
  const loaded = await load(
    command,
    values.config,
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
