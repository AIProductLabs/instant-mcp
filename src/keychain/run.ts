// Runs a platform's keychain tool. A secret goes to a tool on its standard
// input and comes back on its standard output: never in an argument, which
// any process on the machine can read.
import { spawn } from "node:child_process";

export interface ToolResult {
  /** The exit code; undefined when the tool did not start or was ended. */
  readonly code: number | undefined;
  readonly stdout: string;
  readonly stderr: string;
  /** The tool is not installed. */
  readonly missing: boolean;
  /** The tool was ended because it ran past its time limit. */
  readonly timedOut: boolean;
}

export interface ToolOptions {
  /** Written to the tool's standard input, which is then closed. */
  readonly stdin?: string;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}

/** Injectable, so tests never touch a real keychain. */
export type ToolRunner = (
  file: string,
  args: readonly string[],
  options: ToolOptions,
) => Promise<ToolResult>;

/** Output kept from a tool. More than any keychain answer here needs. */
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

export const runTool: ToolRunner = (file, args, options) =>
  new Promise((done) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    const finish = (code: number | undefined, missing: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", stop);
      done({ code, stdout, stderr, missing, timedOut });
    };
    const child = spawn(file, [...args], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const stop = () => child.kill("SIGKILL");
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, options.timeoutMs);
    if (options.signal?.aborted) stop();
    else options.signal?.addEventListener("abort", stop, { once: true });
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (stdout.length < MAX_OUTPUT_BYTES) stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      if (stderr.length < MAX_OUTPUT_BYTES) stderr += chunk;
    });
    child.on("error", (error: NodeJS.ErrnoException) =>
      finish(undefined, error.code === "ENOENT"),
    );
    child.on("close", (code) => finish(code ?? undefined, false));
    // A tool that exits before it reads everything closes the pipe: that is
    // the tool's failure, reported by its exit code, not an error here.
    child.stdin.on("error", () => {});
    child.stdin.end(options.stdin ?? "");
  });
