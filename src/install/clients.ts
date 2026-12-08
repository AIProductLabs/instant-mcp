// The MCP clients `install` can change. What is known about each is in its
// own file under src/clients, which `connect` reads too.
export {
  CLIENT_IDS,
  CLIENTS,
  isClientId,
  type ClientEnvironment,
  type ClientId,
  type CommandClient,
  type FileClient,
  type InstallableClient as Client,
  type ServerCommand,
} from "../clients/index.js";
