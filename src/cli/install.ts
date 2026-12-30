// The `install` and `uninstall` commands: add Instant MCP to an MCP client's
// configuration, or take it out (see specs/028-install-command). Only one
// entry of the client's file changes, a backup is written first, and a
// credential value is written only when --copy-env asks for it.
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import {
  access,
  copyFile,
  mkdir,
  readFile,
  realpath,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { CatalogError } from "../catalog/index.js";
import {
  ConfigError,
  credentialEnvNames,
  stdioEnvNames,
  credentialKeychainPlaces,
  LocalFileConfigProvider,
} from "../config/index.js";
import {
  ClientConfigError,
  CLIENT_IDS,
  CLIENTS,
  hasEntry,
  parseClientDocument,
  quoteArg,
  serveCommand,
  serverNameFromTitle,
  UnsafeCommandError,
  withEntry,
  withoutEntry,
  type ClientEnvironment,
  type ClientId,
  type CommandClient,
  type FileClient,
  type ServerCommand,
} from "../install/index.js";
import { OpenApiLoadError } from "../openapi/index.js";
import { createRuntime } from "../runtime/index.js";
import { exists, replaceFile } from "./fetch.js";
import { KEYCHAIN_PLATFORMS } from "./init.js";
import { signInCommand } from "./account.js";
import type { CliDeps, CliIo } from "./run.js";
import { readVersion } from "./version.js";

export interface InstallArgs {
  readonly client: ClientId;
  readonly config: string;
  /** Default: derived from the API's title. */
  readonly name?: string;
  readonly dryRun: boolean;
  readonly copyEnv: boolean;
  readonly force: boolean;
}

export interface UninstallArgs {
  readonly client: ClientId;
  readonly name: string;
  readonly dryRun: boolean;
}

export interface CommandResult {
  /** The exit code; `undefined` when the command could not be started. */
  readonly code: number | undefined;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs a client's own command. Injectable, so tests never run a real one. */
export type CommandRunner = (
  file: string,
  args: readonly string[],
) => Promise<CommandResult>;

const runCommand: CommandRunner = (file, args) =>
  new Promise((done) => {
    execFile(
      file,
      [...args],
      { windowsHide: true },
      (error, stdout, stderr) => {
        const code = error === null ? 0 : error.code;
        done({
          code: typeof code === "number" ? code : undefined,
          stdout,
          stderr,
        });
      },
    );
  });

function environment(deps: CliDeps): ClientEnvironment {
  return {
    platform: deps.platform ?? process.platform,
    home: deps.home ?? homedir(),
    env: deps.env ?? process.env,
  };
}

function readEnv(where: ClientEnvironment, name: string): string | undefined {
  if (!Object.hasOwn(where.env, name)) return undefined;
  const value = where.env[name];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** `instant-mcp install --list`: the clients, and whether each was found. */
export async function listClients(io: CliIo, deps: CliDeps): Promise<number> {
  const where = environment(deps);
  const lines: string[] = [];
  for (const id of CLIENT_IDS) {
    const client = CLIENTS[id];
    let status: string;
    let location: string;
    if (client.kind === "file") {
      location = client.path(where);
      status = (await exists(location))
        ? "detected"
        : (await exists(dirname(location)))
          ? "detected (no configuration file yet)"
          : "not detected";
    } else {
      const found = await findExecutable(client.executable, where);
      location = found?.path ?? `the '${client.executable}' command`;
      status = found === undefined ? "not detected" : "detected";
    }
    lines.push(`${id.padEnd(16)}${status}`, `${" ".repeat(16)}${location}`);
  }
  io.stdout(`${lines.join("\n")}\n`);
  return 0;
}

export async function installCommand(
  args: InstallArgs,
  io: CliIo,
  deps: CliDeps,
): Promise<number> {
  const fail = (message: string) => {
    io.stderr(`instant-mcp install: ${message}\n`);
    return 1;
  };
  const where = environment(deps);

  // The same checks as `validate`, so the entry starts a server that loads.
  // No credential is needed for that, and none is read here.
  let config;
  let title: string;
  try {
    config = await new LocalFileConfigProvider({
      path: args.config,
      env: where.env,
      ...(deps.cwd !== undefined && { cwd: deps.cwd }),
      requireCredentialEnv: false,
    }).load();
    title = (await createRuntime({ config })).description.title;
  } catch (error) {
    if (error instanceof ConfigError || error instanceof CatalogError)
      return fail(error.message);
    if (error instanceof OpenApiLoadError)
      return fail(`cannot load the OpenAPI document: ${error.message}`);
    throw error;
  }

  const name = args.name ?? serverNameFromTitle(title);
  // One variable for a bearer or header credential, two for OAuth client
  // credentials or a username and password, none for a keychain entry. And
  // the keys of the store, without which the server does not start.
  const { names: envNames, optional } = stdioEnvNames(config);
  const credentialEnvs =
    config.credentials === undefined
      ? []
      : credentialEnvNames(config.credentials);
  const credentialEnv =
    envNames.length === 0 ? undefined : envNames.join(" and ");
  const several = envNames.length > 1;
  const keychainEntries = credentialKeychainPlaces(config.credentials).map(
    ({ name }) => name,
  );
  // A username may be in a variable and its password in the keychain: then
  // there is a value to copy.
  if (keychainEntries.length > 0 && envNames.length === 0 && args.copyEnv)
    return fail(
      `--copy-env: the configuration reads its credential from the keychain ${keychainEntries.length > 1 ? "entries" : "entry"} ${keychainEntries.join(" and ")}, not from a variable, so there is nothing to copy. Run install without --copy-env`,
    );
  const signIn = signInCommand(config, where.platform);
  const signInNote =
    signIn === undefined
      ? ""
      : `Sign in once, if you have not, in a shell with the same variables set: ${signIn}\n`;
  let secrets: Map<string, string> | undefined;
  if (envNames.length > 0 && args.copyEnv) {
    secrets = new Map();
    for (const name of envNames) {
      const value = readEnv(where, name);
      // An old key of the store that is no longer needed.
      if (value === undefined && optional.has(name)) continue;
      if (value === undefined)
        return fail(
          `--copy-env: environment variable ${name} is not set, so there is no value to copy`,
        );
      secrets.set(name, value);
    }
  }
  const copied = secrets;
  const command = (value: (name: string) => string): ServerCommand =>
    serveCommand({
      version: readVersion(),
      configPath: config.source,
      forceStdio: config.server.transport !== "stdio",
      env: Object.fromEntries(envNames.map((name) => [name, value(name)])),
      platform: where.platform,
    });
  let written: ServerCommand;
  try {
    written = command((name) => copied?.get(name) ?? "");
  } catch (error) {
    if (!(error instanceof UnsafeCommandError)) throw error;
    // The entry would start another command, or the server with a cut-off
    // path, so none is written or printed.
    return fail(
      `${error.message}. On Windows a client starts the server through cmd. ` +
        "Move or rename the configuration so that its path has none of & | < > ^ % !, and run install again; nothing was changed.",
    );
  }
  const client = CLIENTS[args.client];
  // What is printed never holds the value, with --copy-env or without. A
  // file gets an empty value to fill in; a printed command gets a marker.
  const shown = command((name) =>
    copied === undefined && client.kind === "file" ? "" : `<value of ${name}>`,
  );

  if (client.kind === "command") {
    const display = displayCommand(client, client.addArgs(name, shown), where);
    const found = await findExecutable(client.executable, where);
    const reason = args.dryRun
      ? "--dry-run: nothing was run. The command is:"
      : credentialEnv !== undefined && copied === undefined
        ? `The server reads ${credentialEnv}. Put the value${several ? "s" : ""} in this command and run it, or run install again with --copy-env:`
        : found === undefined
          ? `The '${client.executable}' command was not found on PATH. Run this where ${client.label} is installed:`
          : !found.direct
            ? `'${found.path}' is a script that cannot be started from here. Run:`
            : undefined;
    if (reason !== undefined || found === undefined) {
      io.stdout(
        `${reason ?? ""}\n\n  ${display}\n${signInNote === "" ? "" : `\n${signInNote}`}`,
      );
      return 0;
    }
    const run = deps.exec ?? runCommand;
    const redact = (text: string) =>
      // Longest first: when one value contains another (a secret that
      // starts with the client id), replacing the shorter one first would
      // leave the rest of the longer one in the text.
      [...(copied?.values() ?? [])]
        .sort((a, b) => b.length - a.length)
        .reduce((shown, secret) => shown.split(secret).join("***"), text);
    // `claude mcp add` refuses a name that exists; --force replaces it.
    if (args.force) await run(found.path, client.removeArgs(name));
    const result = await run(found.path, client.addArgs(name, written));
    if (result.code !== 0) {
      return fail(
        `'${display}' failed${result.code === undefined ? "" : ` (exit code ${result.code})`}; ` +
          `pass --force to replace an entry named "${name}".\n${redact(result.stderr.trim() || result.stdout.trim())}`,
      );
    }
    io.stdout(
      `Added "${name}" to ${client.label} with:\n\n  ${display}\n\n` +
        (copied === undefined
          ? ""
          : `The value${several ? "s" : ""} of ${credentialEnv} ${several ? "were" : "was"} copied into ${client.label}'s configuration, which is plain text.\n`) +
        keychainNote(keychainEntries, credentialEnvs) +
        signInNote +
        `${client.afterChange}\n`,
    );
    return 0;
  }

  let target;
  try {
    target = await readClientFile(client, where);
    if (hasEntry(target.doc, client.serversKey, name) && !args.force) {
      return fail(
        `${target.path} already has a server named "${name}"; nothing was changed. ` +
          "Pass --force to replace it, or choose another name with --name.",
      );
    }
  } catch (error) {
    if (!(error instanceof ClientConfigError)) throw error;
    return fail(error.message);
  }
  const { path, doc } = target;
  const entryText = JSON.stringify({ [name]: client.entry(shown) }, null, 2);
  if (args.dryRun) {
    io.stdout(
      `--dry-run: nothing was written. This entry would be ${hasEntry(doc, client.serversKey, name) ? "replaced" : "added"} ` +
        `under "${client.serversKey}" in ${path}:\n\n${entryText}\n` +
        credentialNote(
          envNames,
          credentialEnvs,
          copied !== undefined,
          path,
          where.platform,
        ) +
        keychainNote(keychainEntries, credentialEnvs) +
        signInNote,
    );
    return 0;
  }
  const text = withEntry(doc, client.serversKey, name, client.entry(written));
  let backup: string | undefined;
  try {
    backup = await writeClientFile(target, text, deps);
  } catch (error) {
    return fail(`cannot write ${path}: ${errorCode(error)}`);
  }
  io.stdout(
    `Added "${name}" to ${client.label}: ${path}\n` +
      (backup === undefined ? "" : `Backup of the previous file: ${backup}\n`) +
      (target.newDirectory
        ? `${dirname(path)} did not exist and was created. If ${client.label} is not installed here, the file has no effect.\n`
        : "") +
      credentialNote(
        envNames,
        credentialEnvs,
        copied !== undefined,
        path,
        where.platform,
      ) +
      keychainNote(keychainEntries, credentialEnvs) +
      signInNote +
      `${client.afterChange}\n`,
  );
  return 0;
}

export async function uninstallCommand(
  args: UninstallArgs,
  io: CliIo,
  deps: CliDeps,
): Promise<number> {
  const fail = (message: string) => {
    io.stderr(`instant-mcp uninstall: ${message}\n`);
    return 1;
  };
  const where = environment(deps);
  const client = CLIENTS[args.client];
  const { name } = args;

  if (client.kind === "command") {
    const display = displayCommand(client, client.removeArgs(name), where);
    const found = await findExecutable(client.executable, where);
    if (args.dryRun || found === undefined || !found.direct) {
      io.stdout(
        `${args.dryRun ? "--dry-run: nothing was run. The command is:" : `The '${client.executable}' command cannot be started from here. Run:`}\n\n  ${display}\n`,
      );
      return 0;
    }
    const result = await (deps.exec ?? runCommand)(
      found.path,
      client.removeArgs(name),
    );
    if (result.code !== 0)
      return fail(
        `'${display}' failed${result.code === undefined ? "" : ` (exit code ${result.code})`}.\n${result.stderr.trim() || result.stdout.trim()}`,
      );
    io.stdout(`Removed "${name}" from ${client.label}.\n`);
    return 0;
  }

  let target;
  try {
    target = await readClientFile(client, where);
    if (!hasEntry(target.doc, client.serversKey, name))
      return fail(
        `${target.path} has no server named "${name}"; nothing was changed.`,
      );
  } catch (error) {
    if (!(error instanceof ClientConfigError)) throw error;
    return fail(error.message);
  }
  const { path, doc } = target;
  if (args.dryRun) {
    io.stdout(
      `--dry-run: nothing was written. The server "${name}" would be removed from ${path}.\n`,
    );
    return 0;
  }
  let backup: string | undefined;
  try {
    backup = await writeClientFile(
      target,
      withoutEntry(doc, client.serversKey, name),
      deps,
    );
  } catch (error) {
    return fail(`cannot write ${path}: ${errorCode(error)}`);
  }
  io.stdout(
    `Removed "${name}" from ${client.label}: ${path}\n` +
      (backup === undefined ? "" : `Backup of the previous file: ${backup}\n`) +
      `${client.afterChange}\n`,
  );
  return 0;
}

/** Offered wherever a token would otherwise go into a client's plain text file. */
function keychainOffer(platform: NodeJS.Platform): string {
  return KEYCHAIN_PLATFORMS.includes(platform)
    ? 'To keep the token out of that file, store it in the operating system\'s keychain with "instant-mcp secret set <service>/<account>" ' +
        "and name the entry in the configuration as credentials.keychain in place of credentials.env; the entry then needs no token.\n"
    : "";
}

function credentialNote(
  names: readonly string[],
  /** Those that hold a credential. The others hold a key of the store. */
  credentials: readonly string[],
  copied: boolean,
  path: string,
  platform: NodeJS.Platform,
): string {
  const [name] = names;
  if (name === undefined) return "";
  if (names.length === 1)
    return (
      (copied
        ? `The value of ${name} is copied into ${path}, which is a plain text file.\n`
        : `The server reads ${name}, and its value is not copied: the entry has "${name}": "". ` +
          `Put the value there, in "env" in ${path}, before you use the server; or run install again with --copy-env --force.\n`) +
      (credentials.includes(name) ? keychainOffer(platform) : "")
    );
  // Two values, such as a client id and secret: a keychain entry holds one
  // value, so it is not offered.
  const all = names.join(" and ");
  return copied
    ? `The values of ${all} are copied into ${path}, which is a plain text file.\n`
    : `The server reads ${all}, and their values are not copied: the entry has ${names.map((n) => `"${n}": ""`).join(" and ")}. ` +
        `Put the values there, in "env" in ${path}, before you use the server; or run install again with --copy-env --force.\n`;
}

/** For a configuration that names a keychain entry: the client holds no secret. */
function keychainNote(
  entries: readonly string[],
  envs: readonly string[],
): string {
  if (entries.length === 0) return "";
  const run = entries.map((entry) => `instant-mcp secret set ${entry}`);
  const also = envs.length > 0 ? "also " : "";
  return (
    `The configuration ${also}reads its credential from the keychain ${entries.length > 1 ? "entries" : "entry"} ${entries.join(" and ")}, so the entry holds no ${envs.length > 0 ? "password" : "token"}. ` +
    `If you have not stored it yet, run: ${run.join(" and ")}\n`
  );
}

function errorCode(error: unknown): string {
  return (error as NodeJS.ErrnoException).code ?? "unknown error";
}

function displayCommand(
  client: CommandClient,
  args: readonly string[],
  where: ClientEnvironment,
): string {
  return [client.executable, ...args]
    .map((arg) => quoteArg(arg, where.platform))
    .join(" ");
}

interface ClientFile {
  /** The file itself: a symbolic link is followed. */
  readonly path: string;
  readonly existed: boolean;
  readonly newDirectory: boolean;
  readonly doc: ReturnType<typeof parseClientDocument>;
}

/** Read and parse the client's file. Throws {@link ClientConfigError}, with the path. */
async function readClientFile(
  client: FileClient,
  where: ClientEnvironment,
): Promise<ClientFile> {
  let path = client.path(where);
  let text: string | undefined;
  try {
    // Written through a link (a dotfiles directory), not over it.
    path = await realpath(path);
    text = await readFile(path, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT")
      throw new ClientConfigError(
        `cannot read ${path} (${code ?? "unknown error"}); nothing was changed`,
      );
  }
  try {
    return {
      path,
      existed: text !== undefined,
      newDirectory: text === undefined && !(await exists(dirname(path))),
      doc: parseClientDocument(text),
    };
  } catch (error) {
    if (!(error instanceof ClientConfigError)) throw error;
    throw new ClientConfigError(
      `${path} ${error.reason}; nothing was changed. Fix the file, or move it away, and run the command again.`,
    );
  }
}

/** Back the file up, then replace it. Returns the backup's path, if one was made. */
async function writeClientFile(
  file: ClientFile,
  text: string,
  deps: CliDeps,
): Promise<string | undefined> {
  const { path } = file;
  let backup: string | undefined;
  if (file.existed) {
    backup = await writeBackup(path, (deps.now ?? (() => new Date()))());
  } else {
    await mkdir(dirname(path), { recursive: true });
    // The file may come to hold a token: create it readable by its owner
    // only. replaceFile keeps the permission bits of the file it replaces.
    await writeFile(path, "", { flag: "wx", mode: 0o600 });
  }
  await replaceFile(path, new TextEncoder().encode(text));
  return backup;
}

/** Copy the file beside itself as `<name>.<UTC time>.bak`, never over a file. */
async function writeBackup(path: string, now: Date): Promise<string> {
  const stamp = now.toISOString().replace(/[-:]|\.\d+/g, "");
  for (let attempt = 0; ; attempt++) {
    const backup = `${path}.${stamp}${attempt === 0 ? "" : `-${attempt}`}.bak`;
    try {
      // The copy keeps the permission bits of the original.
      await copyFile(path, backup, constants.COPYFILE_EXCL);
      return backup;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || attempt >= 99)
        throw error;
    }
  }
}

interface Executable {
  readonly path: string;
  /** False for a Windows script (.cmd, .bat), which needs a shell to start. */
  readonly direct: boolean;
}

/** Look a command up on PATH, as a shell would. */
async function findExecutable(
  name: string,
  where: ClientEnvironment,
): Promise<Executable | undefined> {
  const windows = where.platform === "win32";
  const dirs = (readEnv(where, "PATH") ?? readEnv(where, "Path") ?? "")
    .split(windows ? ";" : ":")
    .filter((dir) => dir !== "");
  const extensions = windows
    ? (readEnv(where, "PATHEXT") ?? ".COM;.EXE;.BAT;.CMD")
        .split(";")
        .filter((ext) => ext !== "")
    : [""];
  for (const dir of dirs) {
    for (const extension of extensions) {
      const path = resolve(join(dir, name + extension));
      try {
        if (!(await stat(path)).isFile()) continue;
        if (!windows) await access(path, constants.X_OK);
      } catch {
        continue;
      }
      return { path, direct: !windows || /\.(exe|com)$/i.test(extension) };
    }
  }
  return undefined;
}
