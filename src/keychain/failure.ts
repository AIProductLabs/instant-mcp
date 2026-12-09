import { KeychainError, type KeychainErrorCode } from "./types.js";
import type { ToolResult } from "./run.js";

/** How long a keychain tool may take before it is ended. */
export const TOOL_TIMEOUT_MS = 20_000;

/** The attribute that marks what `secret set` stored, where a keychain has one. */
export const MARKER = "instant-mcp secret";

/**
 * The first line a tool wrote to its error output, made safe to print: no
 * control characters, cut short, and without `secret` should the tool have
 * repeated it.
 */
export function detail(result: ToolResult, secret?: string): string {
  let text = result.stderr;
  if (secret !== undefined && secret !== "")
    text = text.split(secret).join("***");
  const line =
    text
      .split(/\r?\n/)
      .map((l) => l.replace(/[^\x20-\x7E]/g, " ").trim())
      .find((l) => l !== "" && !l.startsWith("#<")) ?? "";
  return line.length > 200 ? `${line.slice(0, 200)}...` : line;
}

/** The error for a tool that did not do what it was asked. */
export function toolFailure(
  label: string,
  tool: string,
  result: ToolResult,
  options: { readonly code?: KeychainErrorCode; readonly secret?: string } = {},
): KeychainError {
  if (result.missing)
    return new KeychainError(
      "unavailable",
      `${label} cannot be used: the ${tool} command was not found`,
    );
  if (result.timedOut)
    return new KeychainError(
      "failed",
      `${label} did not answer within ${TOOL_TIMEOUT_MS / 1000} seconds; it may be locked and waiting for its password`,
    );
  if (result.code === undefined)
    return new KeychainError(
      "failed",
      `${label} was not read: ${tool} was stopped`,
    );
  const said = detail(result, options.secret);
  return new KeychainError(
    options.code ?? "failed",
    `${label} cannot be used: ${tool} exited with ${result.code}${said === "" ? "" : ` (${said})`}`,
  );
}
