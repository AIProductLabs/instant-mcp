import { parseArgs } from "node:util";
import { readVersion } from "./version.js";

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

const defaultIo: CliIo = {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
};

const HELP = `Usage: instant-mcp <command> [options]

Turn configured APIs into tools that MCP-compatible agents can discover and call.

Commands:
  serve            Run the MCP server for a configuration (not yet implemented)

Options:
  -h, --help       Show help
  -v, --version    Show version
`;

const SERVE_HELP = `Usage: instant-mcp serve [options]

Run the MCP server over stdio for a configuration.

Options:
  -h, --help       Show help
`;

/** Runs the CLI with the given arguments (excluding node and script path) and returns an exit code. */
export function run(argv: readonly string[], io: CliIo = defaultIo): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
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

  switch (command) {
    case "serve":
      if (values.help) {
        io.stdout(SERVE_HELP);
        return 0;
      }
      if (rest.length > 0) {
        io.stderr(
          `instant-mcp serve: unexpected argument '${rest[0]}'\n\n${SERVE_HELP}`,
        );
        return 2;
      }
      io.stderr("instant-mcp serve: not implemented yet\n");
      return 1;
    default:
      io.stderr(`instant-mcp: unknown command '${command}'\n\n${HELP}`);
      return 2;
  }
}
