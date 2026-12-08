// Pieces several client files use.
import { join } from "node:path";
import { isIP } from "node:net";
import { isBlockedAddress } from "../executor/address.js";
import type {
  ClientEnvironment,
  RemoteServer,
  ServerCommand,
  Steps,
} from "./types.js";

function ownEnv(where: ClientEnvironment, name: string): string | undefined {
  if (!Object.hasOwn(where.env, name)) return undefined;
  const value = where.env[name];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** The per-user application settings directory of the operating system. */
export function appData(where: ClientEnvironment): string {
  if (where.platform === "darwin")
    return join(where.home, "Library", "Application Support");
  if (where.platform === "win32")
    return ownEnv(where, "APPDATA") ?? join(where.home, "AppData", "Roaming");
  return ownEnv(where, "XDG_CONFIG_HOME") ?? join(where.home, ".config");
}

export function stdioEntry(command: ServerCommand): Record<string, unknown> {
  return {
    command: command.command,
    args: [...command.args],
    ...(Object.keys(command.env).length > 0 && { env: { ...command.env } }),
  };
}

/** One argument, quoted for display in a command the user can paste. */
export function quoteArg(arg: string, platform: NodeJS.Platform): string {
  if (/^[A-Za-z0-9_@+=:,./-]+$/.test(arg)) return arg;
  return platform === "win32"
    ? // cmd and PowerShell both read a doubled quote inside quotes as one.
      `"${arg.replace(/"/g, '""')}"`
    : `'${arg.replace(/'/g, "'\\''")}'`;
}

/** A command line to paste, each argument quoted for the platform's shell. */
export function commandLine(
  args: readonly string[],
  platform: NodeJS.Platform,
): string {
  return args.map((arg) => quoteArg(arg, platform)).join(" ");
}

/** The entry as it is shown: `{ "<name>": { ... } }`. */
export function entryText(name: string, entry: unknown): string {
  return JSON.stringify({ [name]: entry }, null, 2);
}

/** The host of a URL, without the brackets of an IPv6 address. */
function hostOf(url: string): string {
  return new URL(url).hostname.replace(/^\[(.*)\]$/, "$1");
}

/** Whether the URL names this machine: localhost, or a loopback address. */
export function isLoopbackUrl(url: string): boolean {
  const host = hostOf(url);
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    /^127\./.test(host) ||
    host === "::1"
  );
}

/**
 * Whether the URL can be reached from a vendor's servers: https, and not
 * this machine or an address off the public internet (private, link-local,
 * and the other ranges the executor refuses). A name is not resolved, so a
 * name that leads to a private address is not detected.
 */
export function isPublicHttps(url: string): boolean {
  if (new URL(url).protocol !== "https:" || isLoopbackUrl(url)) return false;
  const host = hostOf(url);
  return isIP(host) === 0 || !isBlockedAddress(host);
}

/**
 * Why a client that connects from its vendor's servers cannot use this
 * server, if it cannot. Such clients offer OAuth or no authentication.
 */
export function hostedProblem(
  label: string,
  server: RemoteServer,
): Extract<Steps, { ok: false }> | undefined {
  if (!isPublicHttps(server.url))
    return {
      ok: false,
      reason:
        `${label} connects from its vendor's servers, not from your machine, so it needs an https URL on the public internet; ` +
        `${server.url} is not one. Pass the public address with --url.`,
    };
  if (server.auth === "bearer")
    return {
      ok: false,
      reason:
        `${label} has no field for a bearer token: it connects with OAuth or with no authentication. ` +
        "Use server.auth.type: oauth for it.",
    };
  return undefined;
}
