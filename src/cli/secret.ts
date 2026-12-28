// The `secret` command: put an API token in the operating system's
// keychain, take it out, and list what is there (see specs/049-os-keychain).
// A value is read from a hidden prompt or from standard input, never from
// an argument, and is never printed.
import {
  KeychainError,
  parseSecretName,
  secretValueProblem,
  systemKeychain,
  type Keychain,
} from "../keychain/index.js";
import type { CliDeps, CliIo } from "./run.js";

export const SECRET_ACTIONS = ["set", "delete", "list"] as const;
export type SecretAction = (typeof SECRET_ACTIONS)[number];

export function isSecretAction(value: string): value is SecretAction {
  return (SECRET_ACTIONS as readonly string[]).includes(value);
}

export interface SecretArgs {
  readonly action: SecretAction;
  /** `set` and `delete`: the entry, as `<service>/<account>`. */
  readonly name?: string;
}

export const SECRET_NAME_RULE =
  "<name> must be <service>/<account>, such as instant-mcp/github: two names of letters, digits, '.', '_' or '-', each starting with a letter or digit and at most 64 long";

/** Said wherever a keychain could not be used: what to do without one. */
export const NO_KEYCHAIN_ADVICE =
  "Where there is no keychain (a container, CI, a server without a desktop session), keep the secret in an environment variable and name it with credentials.env";

/** What a value is read from: the terminal, or a pipe or file. */
export interface SecretInput extends NodeJS.ReadableStream {
  readonly isTTY?: boolean;
  setRawMode?(mode: boolean): unknown;
}

/** More than any value: reading stops here, and the value is then refused. */
const MAX_INPUT_CHARS = 64 * 1024;

/**
 * Reads one line from a terminal without showing it. Undefined when the
 * person gave up (Ctrl-C, or Ctrl-D on an empty line).
 */
function promptHidden(
  input: SecretInput,
  write: (text: string) => void,
  prompt: string,
): Promise<string | undefined> {
  return new Promise((done) => {
    let value = "";
    const finish = (result: string | undefined) => {
      input.off("data", onData);
      input.off("end", onEnd);
      input.setRawMode?.(false);
      input.pause();
      write("\n");
      done(result);
    };
    const onEnd = () => finish(undefined);
    const onData = (chunk: string | Buffer) => {
      for (const char of chunk.toString("utf8")) {
        if (char === "\r" || char === "\n") return finish(value);
        if (char === "\u0003" || (char === "\u0004" && value === ""))
          return finish(undefined);
        if (char === "\u007f" || char === "\b") value = value.slice(0, -1);
        else if (char === "\u0015") value = "";
        else if (value.length < MAX_INPUT_CHARS) value += char;
      }
    };
    write(prompt);
    // Raw mode: the terminal does not show what is typed, and keys arrive
    // as they are pressed.
    input.setRawMode?.(true);
    input.on("data", onData);
    input.on("end", onEnd);
    input.resume();
  });
}

/** Everything on a pipe or file, less the line break that ends it. */
async function readPiped(input: SecretInput): Promise<string> {
  let text = "";
  for await (const chunk of input) {
    if (text.length < MAX_INPUT_CHARS)
      text += typeof chunk === "string" ? chunk : chunk.toString("utf8");
  }
  return text.replace(/\r?\n$/, "");
}

/**
 * The value for `secret set`: typed at a hidden prompt when standard input
 * is a terminal, read whole otherwise. Undefined when the prompt was left.
 */
export function readSecret(
  input: SecretInput,
  write: (text: string) => void,
  prompt: string,
): Promise<string | undefined> {
  return input.isTTY === true && input.setRawMode !== undefined
    ? promptHidden(input, write, prompt)
    : readPiped(input);
}

/** A keychain's failure, with what to do where there is none. */
export function keychainFailure(error: KeychainError): string {
  return `${error.message}. ${NO_KEYCHAIN_ADVICE}`;
}

/**
 * Why a server whose configuration names `credentials.keychain` cannot
 * start, or undefined when the entry is there. The value is read and
 * dropped: only its presence is used, and what `check` says of it.
 */
export async function keychainProblem(
  name: string,
  keychain: Keychain,
  check?: (value: string) => string | undefined,
): Promise<string | undefined> {
  const parsed = parseSecretName(name);
  // The schema checked the name; this is for a configuration built in code.
  if (parsed === undefined) return "is not a keychain entry name";
  try {
    const value = await keychain.get(parsed);
    if (value === undefined || value === "")
      return `${keychain.label} has no entry named ${name}. Store the secret with: instant-mcp secret set ${name}`;
    const problem = check?.(value);
    return problem === undefined
      ? undefined
      : `the value of the keychain entry ${name} ${problem}`;
  } catch (error) {
    if (!(error instanceof KeychainError)) throw error;
    return keychainFailure(error);
  }
}

/** `instant-mcp secret <action>`. No action prints a value. */
export async function secretCommand(
  args: SecretArgs,
  io: CliIo,
  deps: CliDeps,
): Promise<number> {
  const fail = (message: string) => {
    io.stderr(`instant-mcp secret ${args.action}: ${message}\n`);
    return 1;
  };
  const keychain = deps.keychain ?? systemKeychain();
  try {
    if (args.action === "list") {
      const names = await keychain.list();
      io.stdout(
        names.length === 0
          ? `No secret stored by instant-mcp in ${keychain.label}.\n`
          : `${names.join("\n")}\n`,
      );
      return 0;
    }
    const text = args.name ?? "";
    const name = parseSecretName(text);
    if (name === undefined) return fail(SECRET_NAME_RULE);
    if (args.action === "delete") {
      io.stdout(
        (await keychain.delete(name))
          ? `Deleted ${text} from ${keychain.label}.\n`
          : `${keychain.label} has no entry named ${text}; nothing was changed.\n`,
      );
      return 0;
    }
    // Before anything is asked for: a keychain that cannot be used says so
    // now, not after the value was typed.
    const replaces = (await keychain.get(name)) !== undefined;
    const value = await (deps.readSecret ?? defaultReadSecret)(
      `Value for ${text} (what you type is not shown): `,
    );
    if (value === undefined) return fail("cancelled; nothing was stored");
    const problem = secretValueProblem(value);
    if (problem !== undefined) return fail(`${problem}; nothing was stored`);
    await keychain.set(name, value);
    // Read back, so "stored" is said of what the keychain now returns.
    if ((await keychain.get(name)) !== value)
      return fail(
        `${keychain.label} did not return the value that was stored. Run the command again; if it repeats, use credentials.env`,
      );
    io.stdout(
      `${replaces ? "Replaced" : "Stored"} ${text} in ${keychain.label}.\n` +
        "To send it to the API, name it in the configuration in place of env:\n\n" +
        `  credentials:\n    type: bearer\n    keychain: ${text}\n`,
    );
    return 0;
  } catch (error) {
    if (!(error instanceof KeychainError)) throw error;
    return fail(keychainFailure(error));
  }
}

function defaultReadSecret(prompt: string): Promise<string | undefined> {
  // The prompt goes to stderr, so stdout holds only the command's answer.
  return readSecret(
    process.stdin,
    (text) => process.stderr.write(text),
    prompt,
  );
}
