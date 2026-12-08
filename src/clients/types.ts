// What is known about an MCP client: how `install` changes its configuration
// and what `connect` tells a person to do. Each client has one file in this
// directory, and both commands read it, so they cannot disagree.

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

/** How a caller of the HTTP transport proves it may call. */
export const AUTH_MODES = ["none", "bearer", "oauth"] as const;
export type AuthMode = (typeof AUTH_MODES)[number];

export function isAuthMode(value: string): value is AuthMode {
  return (AUTH_MODES as readonly string[]).includes(value);
}

/** A server a client reaches by URL. */
export interface RemoteServer {
  /** The MCP endpoint, as the client reaches it. */
  readonly url: string;
  readonly auth: AuthMode;
  /**
   * With `bearer`: the environment variable the instructions read the token
   * from on the client's machine. Never the token.
   */
  readonly tokenEnv: string;
}

/** One thing to do. `copy` is a command, a JSON entry or a link to paste. */
export interface Step {
  readonly text: string;
  readonly copy?: string;
}

export interface RemoteRequest {
  readonly name: string;
  readonly server: RemoteServer;
  readonly where: ClientEnvironment;
}

/** The steps, or why the client cannot connect to this server. */
export type Steps =
  | { readonly ok: true; readonly steps: readonly Step[] }
  | { readonly ok: false; readonly reason: string };

interface ClientBase {
  readonly id: string;
  readonly label: string;
  /** What the user does for the client to see the change. */
  readonly afterChange: string;
  /** How to add a server the client reaches by URL. */
  remote(request: RemoteRequest): Steps;
}

/** A client that reads its servers from a JSON file. */
export interface FileClient extends ClientBase {
  readonly kind: "file";
  /** The configuration file for this user. */
  path(where: ClientEnvironment): string;
  /** The top-level field that holds the server entries, by name. */
  readonly serversKey: string;
  /** One stdio server entry, as the client expects it. */
  entry(command: ServerCommand): Record<string, unknown>;
  /** A link that asks the client to add `entry`, when it has such links. */
  link?(name: string, entry: Record<string, unknown>): string;
}

/** A client that is changed through its own command. */
export interface CommandClient extends ClientBase {
  readonly kind: "command";
  /** The executable to look for on PATH. */
  readonly executable: string;
  addArgs(name: string, command: ServerCommand): string[];
  removeArgs(name: string): string[];
}

/**
 * A client that runs on its vendor's servers. It is set up in its settings
 * screen, reaches a server by URL only, and `install` cannot change it.
 */
export interface HostedClient extends ClientBase {
  readonly kind: "hosted";
}

export type InstallableClient = FileClient | CommandClient;
export type Client = InstallableClient | HostedClient;
