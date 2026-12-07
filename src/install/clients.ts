// The MCP clients `install` knows: where each keeps its configuration on
// each operating system, and the shape of one server entry in it.
import { join } from "node:path";

export const CLIENT_IDS = [
  "claude-desktop",
  "claude-code",
  "cursor",
  "vscode",
] as const;

export type ClientId = (typeof CLIENT_IDS)[number];

export function isClientId(value: string): value is ClientId {
  return (CLIENT_IDS as readonly string[]).includes(value);
}

/** What decides a file location. Injected, so tests never use the real ones. */
export interface ClientEnvironment {
  readonly platform: NodeJS.Platform;
  readonly home: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}

/** The process a client starts for a stdio server. */
export interface ServerCommand {
  readonly command: string;
  readonly args: readonly string[];
  /** Environment variables the entry sets. Values may be empty placeholders. */
  readonly env: Readonly<Record<string, string>>;
}

/** A client that reads its servers from a JSON file. */
export interface FileClient {
  readonly kind: "file";
  readonly id: ClientId;
  readonly label: string;
  /** The configuration file for this user. */
  path(where: ClientEnvironment): string;
  /** The top-level field that holds the server entries, by name. */
  readonly serversKey: string;
  /** One server entry, as the client expects it. */
  entry(command: ServerCommand): Record<string, unknown>;
  /** What the user does for the client to see the change. */
  readonly afterChange: string;
}

/** A client that is changed through its own command. */
export interface CommandClient {
  readonly kind: "command";
  readonly id: ClientId;
  readonly label: string;
  /** The executable to look for on PATH. */
  readonly executable: string;
  addArgs(name: string, command: ServerCommand): string[];
  removeArgs(name: string): string[];
  readonly afterChange: string;
}

export type Client = FileClient | CommandClient;

function ownEnv(where: ClientEnvironment, name: string): string | undefined {
  if (!Object.hasOwn(where.env, name)) return undefined;
  const value = where.env[name];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** The per-user application settings directory of the operating system. */
function appData(where: ClientEnvironment): string {
  if (where.platform === "darwin")
    return join(where.home, "Library", "Application Support");
  if (where.platform === "win32")
    return ownEnv(where, "APPDATA") ?? join(where.home, "AppData", "Roaming");
  return ownEnv(where, "XDG_CONFIG_HOME") ?? join(where.home, ".config");
}

function stdioEntry(command: ServerCommand): Record<string, unknown> {
  return {
    command: command.command,
    args: [...command.args],
    ...(Object.keys(command.env).length > 0 && { env: { ...command.env } }),
  };
}

export const CLIENTS: Readonly<Record<ClientId, Client>> = {
  "claude-desktop": {
    kind: "file",
    id: "claude-desktop",
    label: "Claude Desktop",
    path: (where) =>
      join(appData(where), "Claude", "claude_desktop_config.json"),
    serversKey: "mcpServers",
    entry: stdioEntry,
    afterChange:
      "Quit Claude Desktop completely and open it again to load the change.",
  },
  "claude-code": {
    kind: "command",
    id: "claude-code",
    label: "Claude Code",
    executable: "claude",
    addArgs: (name, command) => [
      "mcp",
      "add",
      name,
      // Options go after the name: `-e` takes several values and would
      // otherwise take the name as one of them.
      ...Object.entries(command.env).flatMap(([key, value]) => [
        "-e",
        `${key}=${value}`,
      ]),
      "--",
      command.command,
      ...command.args,
    ],
    removeArgs: (name) => ["mcp", "remove", name],
    afterChange: "Start a new Claude Code session to load the server.",
  },
  cursor: {
    kind: "file",
    id: "cursor",
    label: "Cursor",
    path: (where) => join(where.home, ".cursor", "mcp.json"),
    serversKey: "mcpServers",
    entry: stdioEntry,
    afterChange:
      "Restart Cursor, or open its MCP settings and refresh, to load the change.",
  },
  vscode: {
    kind: "file",
    id: "vscode",
    label: "VS Code",
    path: (where) => join(appData(where), "Code", "User", "mcp.json"),
    serversKey: "servers",
    entry: (command) => ({ type: "stdio", ...stdioEntry(command) }),
    afterChange:
      "No restart is needed: run 'MCP: List Servers' in VS Code and start the server.",
  },
};
