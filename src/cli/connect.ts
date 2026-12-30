// The `connect` command: print what to do in each MCP client to add a
// server, for a configuration or for the URL of a running server (see
// specs/039-connect-instructions). It changes nothing and reads no secret.
import { homedir } from "node:os";
import { CatalogError } from "../catalog/index.js";
import {
  ConfigError,
  LocalFileConfigProvider,
  MAX_PORT,
  UPSTREAM_AUTH,
  type RuntimeConfig,
  type ServerTransport,
  stdioEnvNames,
} from "../config/index.js";
import {
  commandLine,
  CONNECT_CLIENT_IDS,
  CONNECT_CLIENTS,
  connectSteps,
  isLoopbackUrl,
  type AuthMode,
  type ClientEnvironment,
  type ConnectClientId,
  type ConnectTarget,
  type Steps,
} from "../clients/index.js";
import {
  DEFAULT_SERVER_NAME,
  serveCommand,
  serverNameFromTitle,
  UnsafeCommandError,
} from "../install/index.js";
import { OpenApiLoadError } from "../openapi/index.js";
import { createRuntime } from "../runtime/index.js";
import { signInCommand } from "./account.js";
import type { CliDeps, CliIo } from "./run.js";
import { readVersion } from "./version.js";

/** The server's address as clients reach it, when it is not the one it listens on. */
export const PUBLIC_URL_ENV = "INSTANT_MCP_PUBLIC_URL";

/** Where the instructions read a bearer token from when no configuration names a variable. */
export const DEFAULT_SERVER_TOKEN_ENV = "INSTANT_MCP_SERVER_TOKEN";

export interface ConnectArgs {
  /** Default: every client. */
  readonly client?: ConnectClientId;
  readonly config?: string;
  readonly url?: string;
  /** Only without a configuration, which states it in server.auth. */
  readonly auth?: AuthMode;
  readonly name?: string;
  readonly transport?: ServerTransport;
}

/**
 * The MCP endpoint a person gave, as a client is to be given it: an http or
 * https URL without credentials or a fragment. A URL with no path gets /mcp,
 * the path the server answers on.
 */
export function publicUrl(text: string): string | undefined {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  if (url.username !== "" || url.password !== "" || url.hash !== "")
    return undefined;
  if (url.pathname === "/" && url.search === "") url.pathname = "/mcp";
  return url.href;
}

/**
 * The address a server that listens on `listening` is reached at from this
 * machine: an address that means "every interface" is not one to connect to.
 */
export function reachableUrl(listening: string): string {
  const url = new URL(listening);
  if (url.hostname === "0.0.0.0" || url.hostname === "[::]")
    url.hostname = "127.0.0.1";
  return url.href;
}

const URL_RULE =
  "must be an http(s) URL without credentials or a fragment, such as https://mcp.example.com/mcp";

function readEnv(where: ClientEnvironment, name: string): string | undefined {
  if (!Object.hasOwn(where.env, name)) return undefined;
  const value = where.env[name];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** The address `serve` listens on for this configuration, as this machine reaches it. */
function localUrl(
  config: RuntimeConfig,
  where: ClientEnvironment,
): string | { readonly problem: string } {
  let port = config.server.port;
  // As in serve: a host's PORT wins over the file.
  const fromEnv = readEnv(where, "PORT");
  if (fromEnv !== undefined) {
    if (!/^[0-9]{1,5}$/.test(fromEnv) || Number(fromEnv) > MAX_PORT)
      return { problem: `PORT must be an integer from 0 to ${MAX_PORT}` };
    port = Number(fromEnv);
  }
  if (port === 0)
    return {
      problem:
        "the port is 0, so it is chosen when the server starts; pass the address serve prints with --url",
    };
  const { host } = config.server;
  const literal =
    host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  return reachableUrl(`http://${literal}:${port}/mcp`);
}

const AUTH_LINES: Readonly<Record<AuthMode, string>> = {
  none: "Authentication: none. The server accepts every caller, so a client sends nothing.",
  bearer:
    'Authentication: a bearer token. A client sends "Authorization: Bearer <token>" with a token the server accepts.',
  oauth:
    "Authentication: OAuth. A client sends the person to the identity provider to sign in the first time it connects.",
};

function render(label: string, id: string, steps: Steps): string {
  const lines = [`${label} (${id})`];
  if (!steps.ok) {
    lines.push(`  Not possible: ${steps.reason}`);
  } else {
    for (const step of steps.steps) {
      lines.push(`  ${step.text}`);
      if (step.copy !== undefined)
        lines.push(
          "",
          ...step.copy.split("\n").map((line) => `    ${line}`),
          "",
        );
    }
  }
  while (lines.at(-1) === "") lines.pop();
  return lines.join("\n");
}

export async function connectCommand(
  args: ConnectArgs,
  io: CliIo,
  deps: CliDeps,
): Promise<number> {
  const fail = (message: string) => {
    io.stderr(`instant-mcp connect: ${message}\n`);
    return 1;
  };
  const where: ClientEnvironment = {
    platform: deps.platform ?? process.platform,
    home: deps.home ?? homedir(),
    env: deps.env ?? process.env,
  };

  let config: RuntimeConfig | undefined;
  let title: string | undefined;
  if (args.config !== undefined) {
    // The same checks as `validate`, so the steps are for a server that
    // loads. No credential is needed for that, and none is read here.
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
  }

  let given: string | undefined;
  let givenBy = "--url";
  if (args.url !== undefined) {
    given = publicUrl(args.url);
    if (given === undefined) return fail(`--url ${URL_RULE}`);
  } else {
    const fromEnv = readEnv(where, PUBLIC_URL_ENV);
    if (fromEnv !== undefined) {
      given = publicUrl(fromEnv);
      givenBy = PUBLIC_URL_ENV;
      if (given === undefined) return fail(`${PUBLIC_URL_ENV} ${URL_RULE}`);
    }
  }

  const transport: ServerTransport =
    args.transport ??
    (given !== undefined || config === undefined
      ? "http"
      : config.server.transport);
  const name =
    args.name ??
    (title === undefined ? DEFAULT_SERVER_NAME : serverNameFromTitle(title));

  let target: ConnectTarget;
  const header: string[] = [];
  if (transport === "stdio") {
    if (config === undefined)
      return fail("--transport stdio needs a configuration: pass --config");
    if (args.url !== undefined)
      return fail(
        "--url is the address of a server over http; it is not used with --transport stdio",
      );
    const { source } = config;
    const { names: credentialEnvs } = stdioEnvNames(config);
    const signIn = signInCommand(config, where.platform);
    const command = (value: (name: string) => string) =>
      serveCommand({
        version: readVersion(),
        configPath: source,
        forceStdio: config.server.transport !== "stdio",
        env: Object.fromEntries(
          credentialEnvs.map((name) => [name, value(name)]),
        ),
        platform: where.platform,
      });
    let shown;
    try {
      shown = command(() => "");
    } catch (error) {
      if (!(error instanceof UnsafeCommandError)) throw error;
      return fail(
        `${error.message}. On Windows a client starts the server through cmd. ` +
          "Move or rename the configuration so that its path has none of & | < > ^ % !, and run connect again.",
      );
    }
    target = {
      transport,
      name,
      command,
      credentialEnvs,
      ...(signIn !== undefined && { signIn }),
      install: (client) =>
        commandLine(
          [
            "npx",
            "instant-mcp",
            "install",
            client,
            "--config",
            source,
            "--name",
            name,
          ],
          where.platform,
        ),
    };
    header.push(
      `"${name}" over stdio: the client starts ${commandLine([shown.command, ...shown.args], where.platform)}`,
    );
  } else {
    let url = given;
    let source: string | undefined = given === undefined ? undefined : givenBy;
    if (url === undefined && config?.server.auth?.type === "oauth") {
      // The address tokens are issued for is the address clients use.
      url = publicUrl(config.server.auth.resource);
      source = "server.auth.resource";
    }
    if (url === undefined && config?.server.auth?.type === UPSTREAM_AUTH) {
      url = publicUrl(config.server.auth.publicUrl);
      source = "server.auth.publicUrl";
    }
    if (url === undefined) {
      // Reached only with a configuration: without one, a URL was given.
      if (config === undefined) return fail("--config or --url is required");
      const local = localUrl(config, where);
      if (typeof local !== "string") return fail(local.problem);
      url = local;
    }
    // Wherever it came from: serve suggests --url with the address it
    // listens on, which is as local as the one in the configuration.
    const note = isLoopbackUrl(url)
      ? "This is the address on this machine. For a server that other machines reach, " +
        `pass its public address with --url, or set ${PUBLIC_URL_ENV}.`
      : undefined;
    if (config !== undefined && args.auth !== undefined)
      return fail(
        "--auth is not used with --config: the configuration states it in server.auth",
      );
    const settings = config?.server.auth;
    // A client cannot tell who issues the tokens: to it, signing in at this
    // server is OAuth like any other.
    const auth: AuthMode =
      settings?.type === UPSTREAM_AUTH
        ? "oauth"
        : (settings?.type ?? args.auth ?? "none");
    target = {
      transport,
      name,
      server: {
        url,
        auth,
        tokenEnv:
          (settings?.type === "bearer" ? settings.env[0] : undefined) ??
          DEFAULT_SERVER_TOKEN_ENV,
      },
    };
    header.push(
      `"${name}" over http at ${url}${source === undefined ? "" : ` (from ${source})`}`,
    );
    if (note !== undefined) header.push(note);
    header.push(
      settings?.type === "oauth"
        ? `${AUTH_LINES.oauth} The identity provider is ${settings.issuer}.`
        : settings?.type === UPSTREAM_AUTH
          ? `Authentication: OAuth. A client sends the person to this server, which sends them on to ${settings.provider.name} to sign in.`
          : settings?.type === "bearer"
            ? `${AUTH_LINES.bearer} The server reads the tokens it accepts from ${settings.env.join(", ")}.`
            : config === undefined && args.auth === undefined
              ? `${AUTH_LINES.none} If the server requires a token or OAuth, say so with --auth bearer or --auth oauth.`
              : AUTH_LINES[auth],
    );
  }

  if (args.client !== undefined) {
    const client = CONNECT_CLIENTS[args.client];
    const steps = connectSteps(client, target, where);
    if (!steps.ok) return fail(`${client.label}: ${steps.reason}`);
    io.stdout(
      `${header.join("\n")}\n\n${render(client.label, client.id, steps)}\n`,
    );
    return 0;
  }
  const sections = CONNECT_CLIENT_IDS.map((id) => {
    const client = CONNECT_CLIENTS[id];
    return render(client.label, id, connectSteps(client, target, where));
  });
  io.stdout(`${header.join("\n")}\n\n${sections.join("\n\n")}\n`);
  return 0;
}
