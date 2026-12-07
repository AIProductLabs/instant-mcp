// What a client is told to start, and the name it is listed under.
import type { ServerCommand } from "./clients.js";

/** A server name is a JSON field name and a command argument: keep it plain. */
const SERVER_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export const DEFAULT_SERVER_NAME = "instant-mcp";

export function isServerName(value: string): boolean {
  return SERVER_NAME.test(value);
}

/**
 * A server name from an API's title: "Pet Store API v2" becomes
 * "pet-store-api-v2". The title is untrusted text from the API description,
 * so only letters, digits and "-" survive.
 */
export function serverNameFromTitle(title: string): string {
  const slug = title
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return slug === "" ? DEFAULT_SERVER_NAME : slug;
}

export interface ServeCommandOptions {
  /** The released version to run, so the entry keeps meaning the same code. */
  readonly version: string;
  /** Absolute path of the configuration file. */
  readonly configPath: string;
  /** The configuration asks for HTTP; a client entry is always stdio. */
  readonly forceStdio: boolean;
  readonly env: Readonly<Record<string, string>>;
  readonly platform: NodeJS.Platform;
}

/**
 * The first character of `arg` that the Windows command interpreter does not
 * pass on as written, if there is one.
 *
 * On Windows the entry is `cmd /c npx ...`, so cmd reads every argument, and
 * the npx and instant-mcp scripts (.cmd files) read it again. `&`, `|`, `<`
 * and `>` end or redirect the command, `^` is dropped, and `%` and `!` expand
 * variables. No encoding is right in every case: quotes protect an argument
 * only if the client adds them, which it does only for an argument with a
 * space; a caret is needed once per script the argument passes through; and
 * `%NAME%` expands inside quotes too. So such an argument is refused.
 */
export function cmdSpecialCharacter(arg: string): string | undefined {
  return /[&|<>^%!"\r\n]/.exec(arg)?.[0];
}

/** An argument of the entry cannot be passed through cmd on Windows. */
export class UnsafeCommandError extends Error {
  constructor(
    readonly argument: string,
    readonly character: string,
  ) {
    super(
      `'${argument}' contains '${character}', which the Windows command interpreter does not pass on as written`,
    );
    this.name = "UnsafeCommandError";
  }
}

/**
 * `npx -y instant-mcp@<version> serve --config <absolute path>`. On Windows,
 * throws {@link UnsafeCommandError} for an argument cmd would change.
 */
export function serveCommand(options: ServeCommandOptions): ServerCommand {
  const npx = [
    "-y",
    `instant-mcp@${options.version}`,
    "serve",
    "--config",
    options.configPath,
    ...(options.forceStdio ? ["--transport", "stdio"] : []),
  ];
  if (options.platform !== "win32")
    return { command: "npx", args: npx, env: options.env };
  // On Windows npx is a .cmd script, which a client cannot start directly.
  // Everything after /c is read by cmd, whatever quoting the client applies.
  for (const arg of npx) {
    const character = cmdSpecialCharacter(arg);
    if (character !== undefined) throw new UnsafeCommandError(arg, character);
  }
  return { command: "cmd", args: ["/c", "npx", ...npx], env: options.env };
}

/** One argument, quoted for display in a command the user can paste. */
export function quoteArg(arg: string, platform: NodeJS.Platform): string {
  if (/^[A-Za-z0-9_@+=:,./-]+$/.test(arg)) return arg;
  return platform === "win32"
    ? // cmd and PowerShell both read a doubled quote inside quotes as one.
      `"${arg.replace(/"/g, '""')}"`
    : `'${arg.replace(/'/g, "'\\''")}'`;
}
