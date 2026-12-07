// Adding Instant MCP to an MCP client's configuration (see
// specs/028-install-command).
export {
  CLIENT_IDS,
  CLIENTS,
  isClientId,
  type Client,
  type ClientEnvironment,
  type ClientId,
  type CommandClient,
  type FileClient,
  type ServerCommand,
} from "./clients.js";
export {
  ClientConfigError,
  hasEntry,
  parseClientDocument,
  withEntry,
  withoutEntry,
  type ClientDocument,
} from "./edit.js";
export {
  cmdSpecialCharacter,
  DEFAULT_SERVER_NAME,
  isServerName,
  quoteArg,
  serveCommand,
  serverNameFromTitle,
  UnsafeCommandError,
  type ServeCommandOptions,
} from "./entry.js";
