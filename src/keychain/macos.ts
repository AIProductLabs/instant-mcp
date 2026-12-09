// The macOS Keychain, through /usr/bin/security. Reading and deleting take
// only names as arguments. Storing would take the secret as one, so the
// command is given to `security -i`, which reads commands from standard
// input: the secret is in no process's arguments.
import { MARKER, TOOL_TIMEOUT_MS, toolFailure } from "./failure.js";
import type { ToolResult, ToolRunner } from "./run.js";
import {
  isSecretName,
  KeychainError,
  type Keychain,
  type KeychainReadOptions,
  type SecretName,
} from "./types.js";

const TOOL = "/usr/bin/security";
const LABEL = "the macOS Keychain";

/** Exit codes of `security`: the low byte of the keychain's own status. */
const NOT_FOUND = 44;
/** No session to ask in, or no keychain: nothing a retry would change. */
const UNAVAILABLE: Readonly<Record<number, string>> = {
  36: "user interaction is not allowed: the keychain is locked, or this is not a desktop session",
  37: "there is no default keychain",
  50: "the keychain could not be found",
};
const REFUSED: Readonly<Record<number, string>> = {
  51: "the keychain refused access to the entry",
};

/** `security -i` reads lines of at most this many bytes. */
const MAX_LINE_BYTES = 4000;

/**
 * One argument of a line for `security -i`. Inside double quotes a
 * backslash makes the next character literal and nothing else is special,
 * so a value of printable characters comes out as it went in.
 */
export function quoteForSecurity(text: string): string {
  return `"${text.replace(/["\\]/g, "\\$&")}"`;
}

/** The value of one attribute line of `dump-keychain`, when it is plain text. */
function attribute(block: string, tag: string): string | undefined {
  const match = new RegExp(`^ {4}"${tag}"<blob>="(.*)"$`, "m").exec(block);
  return match?.[1];
}

/**
 * The names in the output of `security dump-keychain`: the generic
 * passwords whose kind is the marker `set` gives them. The dump holds
 * attributes only, never a password.
 */
export function parseDump(text: string): string[] {
  const names = new Set<string>();
  for (const block of text.split(/^(?=keychain: )/m)) {
    if (!/^class: "genp"$/m.test(block)) continue;
    if (attribute(block, "desc") !== MARKER) continue;
    const name = `${attribute(block, "svce") ?? ""}/${attribute(block, "acct") ?? ""}`;
    if (isSecretName(name)) names.add(name);
  }
  return [...names];
}

export class MacosKeychain implements Keychain {
  readonly label = LABEL;

  constructor(private readonly run: ToolRunner) {}

  #fail(result: ToolResult, secret?: string): KeychainError {
    const code = result.code ?? -1;
    const reason = UNAVAILABLE[code] ?? REFUSED[code];
    // `find-generic-password` gives these codes without a word.
    if (reason !== undefined && result.stderr.trim() === "")
      return new KeychainError(
        UNAVAILABLE[code] !== undefined ? "unavailable" : "failed",
        `${LABEL} cannot be used: ${reason} (security exited with ${code})`,
      );
    return toolFailure(LABEL, "security", result, {
      ...(UNAVAILABLE[code] !== undefined && { code: "unavailable" as const }),
      ...(secret !== undefined && { secret }),
    });
  }

  async get(
    name: SecretName,
    options: KeychainReadOptions = {},
  ): Promise<string | undefined> {
    const result = await this.run(
      TOOL,
      ["find-generic-password", "-s", name.service, "-a", name.account, "-w"],
      {
        timeoutMs: TOOL_TIMEOUT_MS,
        ...(options.signal !== undefined && { signal: options.signal }),
      },
    );
    if (result.code === NOT_FOUND) return undefined;
    if (result.code !== 0) throw this.#fail(result);
    // The password and one line break.
    return result.stdout.replace(/\r?\n$/, "");
  }

  async set(name: SecretName, value: string): Promise<void> {
    // -U replaces an entry of the same service and account.
    const line = [
      "add-generic-password",
      "-U",
      "-s",
      name.service,
      "-a",
      name.account,
      "-D",
      quoteForSecurity(MARKER),
      "-w",
      quoteForSecurity(value),
    ].join(" ");
    // A longer line would be cut, and its end read as another command.
    if (Buffer.byteLength(line) > MAX_LINE_BYTES || /[\r\n]/.test(value))
      throw new KeychainError(
        "failed",
        `the value is too long for ${LABEL}'s command-line tool, which takes about ${MAX_LINE_BYTES - 300} characters`,
      );
    const result = await this.run(TOOL, ["-i"], {
      stdin: `${line}\n`,
      timeoutMs: TOOL_TIMEOUT_MS,
    });
    if (result.code !== 0) throw this.#fail(result, value);
  }

  async delete(name: SecretName): Promise<boolean> {
    const result = await this.run(
      TOOL,
      ["delete-generic-password", "-s", name.service, "-a", name.account],
      { timeoutMs: TOOL_TIMEOUT_MS },
    );
    if (result.code === NOT_FOUND) return false;
    if (result.code !== 0) throw this.#fail(result);
    return true;
  }

  async list(): Promise<readonly string[]> {
    const result = await this.run(TOOL, ["dump-keychain"], {
      timeoutMs: TOOL_TIMEOUT_MS,
    });
    if (result.code !== 0) throw this.#fail(result);
    return parseDump(result.stdout).sort();
  }
}
