// The MCP clients Instant MCP knows, one data file each. `install` uses the
// ones whose configuration it can change; `connect` prints the steps for all
// of them (see specs/039-connect-instructions).
import { chatgpt } from "./chatgpt.js";
import { claudeCode } from "./claude-code.js";
import { claudeDesktop } from "./claude-desktop.js";
import { claudeWeb } from "./claude-web.js";
import { cursor } from "./cursor.js";
import type { Client, InstallableClient } from "./types.js";
import { vscode } from "./vscode.js";

/** The clients `install` can change. */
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

export const CLIENTS: Readonly<Record<ClientId, InstallableClient>> = {
  "claude-desktop": claudeDesktop,
  "claude-code": claudeCode,
  cursor,
  vscode,
};

/** The clients `connect` has steps for, in the order it prints them. */
export const CONNECT_CLIENT_IDS = [
  "claude-code",
  "claude-desktop",
  "claude-web",
  "chatgpt",
  "cursor",
  "vscode",
] as const;

export type ConnectClientId = (typeof CONNECT_CLIENT_IDS)[number];

export function isConnectClientId(value: string): value is ConnectClientId {
  return (CONNECT_CLIENT_IDS as readonly string[]).includes(value);
}

export const CONNECT_CLIENTS: Readonly<Record<ConnectClientId, Client>> = {
  ...CLIENTS,
  "claude-web": claudeWeb,
  chatgpt,
};

export { connectSteps, type ConnectTarget } from "./connect.js";
export {
  appData,
  commandLine,
  entryText,
  isLoopbackUrl,
  isPublicHttps,
  quoteArg,
} from "./shared.js";
export {
  AUTH_MODES,
  isAuthMode,
  type AuthMode,
  type Client,
  type ClientEnvironment,
  type CommandClient,
  type FileClient,
  type HostedClient,
  type InstallableClient,
  type RemoteServer,
  type ServerCommand,
  type Step,
  type Steps,
} from "./types.js";
