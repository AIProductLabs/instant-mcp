import { createReadStream } from "node:fs";
import { resolve } from "node:path";
import {
  ConfigError,
  LocalFileConfigProvider,
  type RuntimeConfig,
} from "../config/index.js";
import { SEARCH_TOOL_NAMES } from "../search/index.js";
import {
  MAX_LOG_LINE_LENGTH,
  reportJson,
  reportLines,
  UsageCollector,
} from "../stats/index.js";
import type { CliDeps, CliIo } from "./run.js";

export interface StatsArgs {
  readonly config: string;
  /** Log files, read in this order. */
  readonly logs: readonly string[];
  readonly json: boolean;
}

function readFailure(error: unknown): string {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT"
    ? "file not found"
    : code === "EACCES"
      ? "permission denied"
      : code === "EISDIR"
        ? "path is a directory"
        : `cannot read file (${code ?? "unknown error"})`;
}

/**
 * `stats`: what a server's log says about each allowlisted operation. Reads
 * the configuration file and the log files, and nothing else: not the OpenAPI
 * document, not a credential, and nothing over the network. So it works on a
 * log, and a configuration, brought from another machine.
 */
export async function statsCommand(
  args: StatsArgs,
  io: CliIo,
  deps: CliDeps,
): Promise<number> {
  const fail = (message: string) => {
    io.stderr(`instant-mcp stats: ${message}\n`);
    return 1;
  };
  let config: RuntimeConfig;
  try {
    config = await new LocalFileConfigProvider({
      path: args.config,
      ...(deps.env !== undefined && { env: deps.env }),
      ...(deps.cwd !== undefined && { cwd: deps.cwd }),
      // Nothing is called, and the credential's value is not needed.
      requireCredentialEnv: false,
    }).load();
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return fail(error.message);
  }

  const collector = new UsageCollector(
    [...config.operations].map(([operationId, policy]) => ({
      operationId,
      shaped: policy.response !== undefined,
    })),
    config.tools?.mode === "search" ? SEARCH_TOOL_NAMES : [],
  );
  const cwd = deps.cwd ?? process.cwd();
  const logs = args.logs.map((log) => resolve(cwd, log));
  for (const log of logs) {
    try {
      // Split by hand: a line longer than the report reads is dropped as it
      // arrives, so a file without line ends does not fill the memory.
      let rest = "";
      let tooLong = false;
      for await (const chunk of createReadStream(log, "utf8")) {
        const parts = `${rest}${chunk as string}`.split("\n");
        rest = parts.pop() ?? "";
        for (const part of parts) {
          collector.add(tooLong ? "" : part);
          tooLong = false;
        }
        if (rest.length > MAX_LOG_LINE_LENGTH) {
          rest = "";
          tooLong = true;
        }
      }
      if (rest !== "" || tooLong) collector.add(tooLong ? "" : rest);
    } catch (error) {
      return fail(`cannot read the log ${log}: ${readFailure(error)}`);
    }
  }

  const report = collector.report();
  io.stdout(
    args.json
      ? `${JSON.stringify(reportJson(report, config.source, logs), null, 2)}\n`
      : `${reportLines(report, config.source, logs).join("\n")}\n`,
  );
  return 0;
}
