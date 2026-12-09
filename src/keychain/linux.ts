// The Secret Service (GNOME Keyring, KWallet) through `secret-tool`, which
// comes with libsecret. `store` reads the secret from standard input and
// `lookup` writes it to standard output.
import { MARKER, TOOL_TIMEOUT_MS, toolFailure } from "./failure.js";
import type { ToolResult, ToolRunner } from "./run.js";
import {
  formatSecretName,
  isSecretName,
  KeychainError,
  type Keychain,
  type KeychainReadOptions,
  type SecretName,
} from "./types.js";

const TOOL = "secret-tool";
const LABEL = "the Secret Service keyring";

/** What secret-tool says when no Secret Service can be reached. */
const NO_SERVICE =
  /org\.freedesktop\.secrets|org\.freedesktop\.DBus\.Error|d-?bus|autolaunch|message bus|\$DISPLAY/i;

function attributes(name: SecretName): string[] {
  return ["service", name.service, "account", name.account];
}

/**
 * The names in the output of `secret-tool search`. Each item's attributes
 * are printed as `attribute.<name> = <value>` lines, in no fixed order. They
 * go to the error output, apart from the `[path]` line that begins an item
 * on standard output, so an item ends where an attribute comes again.
 */
export function parseSearch(text: string): string[] {
  const names = new Set<string>();
  let item: { service?: string; account?: string } = {};
  const flush = () => {
    if (item.service !== undefined && item.account !== undefined) {
      const name = `${item.service}/${item.account}`;
      if (isSecretName(name)) names.add(name);
    }
    item = {};
  };
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("[")) {
      flush();
      continue;
    }
    const match = /^attribute\.(service|account) = (.*)$/.exec(line);
    if (match === null) continue;
    const key = match[1] as "service" | "account";
    // A second value for the same attribute begins the next item.
    if (item[key] !== undefined) flush();
    item[key] = match[2] ?? "";
  }
  flush();
  return [...names];
}

export class SecretServiceKeychain implements Keychain {
  readonly label = LABEL;

  constructor(private readonly run: ToolRunner) {}

  #fail(result: ToolResult, secret?: string): KeychainError {
    return toolFailure(LABEL, TOOL, result, {
      ...(NO_SERVICE.test(result.stderr) && { code: "unavailable" as const }),
      ...(secret !== undefined && { secret }),
    });
  }

  async get(
    name: SecretName,
    options: KeychainReadOptions = {},
  ): Promise<string | undefined> {
    const result = await this.run(TOOL, ["lookup", ...attributes(name)], {
      timeoutMs: TOOL_TIMEOUT_MS,
      ...(options.signal !== undefined && { signal: options.signal }),
    });
    if (result.code === 0)
      // A terminal gets a line break after the value; a pipe may not.
      return result.stdout.replace(/\r?\n$/, "");
    // Nothing matched: exit 1 and not a word.
    if (result.code === 1 && result.stderr.trim() === "") return undefined;
    throw this.#fail(result);
  }

  async set(name: SecretName, value: string): Promise<void> {
    const result = await this.run(
      TOOL,
      [
        "store",
        `--label=Instant MCP: ${formatSecretName(name)}`,
        "application",
        MARKER,
        ...attributes(name),
      ],
      { stdin: value, timeoutMs: TOOL_TIMEOUT_MS },
    );
    if (result.code !== 0) throw this.#fail(result, value);
  }

  async delete(name: SecretName): Promise<boolean> {
    const result = await this.run(TOOL, ["clear", ...attributes(name)], {
      timeoutMs: TOOL_TIMEOUT_MS,
    });
    // Nothing matched: exit 1 and not a word, as for lookup.
    if (result.code === 1 && result.stderr.trim() === "") return false;
    if (result.code !== 0) throw this.#fail(result);
    return true;
  }

  async list(): Promise<readonly string[]> {
    const result = await this.run(
      TOOL,
      ["search", "--all", "application", MARKER],
      { timeoutMs: TOOL_TIMEOUT_MS },
    );
    // No match is exit 0 and no output.
    if (result.code !== 0) throw this.#fail(result);
    return [
      ...new Set([
        ...parseSearch(result.stdout),
        ...parseSearch(result.stderr),
      ]),
    ].sort();
  }
}
