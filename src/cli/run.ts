import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { CatalogError } from "../catalog/index.js";
import {
  ACCOUNT_CREDENTIALS,
  BASIC_CREDENTIALS,
  AWS_CREDENTIALS,
  DIGEST_CREDENTIALS,
  WSS_USERNAME_CREDENTIALS,
  ConfigError,
  credentialKeychainPlaces,
  DEFAULT_MAX_DOCUMENT_BYTES,
  MAX_DOCUMENT_BYTES_LIMIT,
  MAX_PORT,
  LOGIN_CREDENTIALS,
  OAUTH_CLIENT_CREDENTIALS,
  OAUTH_JWT_BEARER,
  PERSON_CREDENTIALS,
  SIGNED_JWT,
  TOGETHER_CREDENTIALS,
  UPSTREAM_AUTH,
  SERVER_TRANSPORTS,
  sharesStore,
  importOrigin,
  isEnvVarName,
  MAX_IMPORT_ORIGINS,
  type ConfigIssue,
  type RuntimeConfig,
  type ServerTransport,
  type UpstreamAuthRef,
} from "../config/index.js";
// The public functions of the package (docs/library.md). `validate` and
// `serve` load the configuration and build the runtime through them, so the
// CLI and a program that imports the package cannot come to differ.
import {
  createRuntime,
  loadConfig,
  type ConfigResult,
  type ToolCallLogger,
} from "../index.js";
import {
  credentialProviderFor,
  LoginProvider,
  unavailableMessage,
} from "../executor/index.js";
import {
  isSecretName,
  systemKeychain,
  type Keychain,
} from "../keychain/index.js";
import { createServedRuntime, runtimeState } from "../lib/runtime.js";
import type { FileSecretStore } from "../store/index.js";
import { DEFAULT_MAX_OPERATIONS, OpenApiLoadError } from "../openapi/index.js";
import type { Runtime } from "../runtime/index.js";
import {
  createManagedServer,
  createMcpServer,
  managerNameConflict,
  DEFAULT_MAX_TOOL_TOKENS,
  MAX_TOOL_TOKENS_LIMIT,
  currentRequestToken,
  generateToken,
  BindRefusedError,
  HttpListenError,
  HttpTransportAdapter,
  InboundAuthError,
  requestTimeoutFor,
  requireUpstreamSecrets,
  resolveBearerTokens,
  resolveInboundAuth,
  sharedTokenNotice,
  SharedTokenOrSignInAuth,
  StdioTransportAdapter,
  toolListSize,
  toolListWarning,
  type HttpRoutes,
  type InboundAuth,
  type TransportAdapter,
} from "../transport/index.js";
import {
  DEFAULT_MAX_SELECTED_OPERATIONS,
  normalizeBaseUrl,
} from "../init/index.js";
import {
  AUTH_MODES,
  commandLine,
  CONNECT_CLIENT_IDS,
  isAuthMode,
  isConnectClientId,
} from "../clients/index.js";
import { CLIENT_IDS, isClientId, isServerName } from "../install/index.js";
import {
  connectCommand,
  PUBLIC_URL_ENV,
  publicUrl,
  reachableUrl,
} from "./connect.js";
import {
  checkAccount,
  missingSignInWarning,
  serveAccount,
  sharedAccountWarning,
} from "./account.js";
import { parseOrigin } from "../har/index.js";
import { exists, fetchCommand, refreshCommand } from "./fetch.js";
import {
  DEFAULT_IMPORT_FILE,
  IMPORT_FORMATS,
  importCommand,
  isImportFormat,
} from "./import.js";
import { MANAGER_TOOL_NAMES } from "../manage/index.js";
import { DEFAULT_USERNAME_ENV, initCommand } from "./init.js";
import {
  initPresetCommand,
  presetsCommand,
  presetsDir,
  unknownPresetMessage,
} from "./preset.js";
import { PRESET_NAME, readPreset } from "../presets/index.js";
import {
  DEFAULT_LOG_MAX_BYTES,
  LogFileError,
  MAX_LOG_MAX_BYTES,
  MIN_LOG_MAX_BYTES,
  RotatingLogFile,
  rotatedPath,
} from "./log-file.js";
import { operationsCommand } from "./operations.js";
import {
  catalogIssues,
  CommandOutput,
  configIssues,
  failureDocument,
  type OutputIssue,
} from "./output.js";
import {
  isSecretAction,
  keychainProblem,
  SECRET_ACTIONS,
  SECRET_NAME_RULE,
  secretCommand,
} from "./secret.js";
import { statsCommand } from "./stats.js";
import {
  isStoreAction,
  openServeStore,
  STORE_ACTIONS,
  storeCommand,
} from "./store.js";
import {
  installCommand,
  listClients,
  uninstallCommand,
  type CommandRunner,
} from "./install.js";
import {
  ALLOW_PRIVATE_NETWORK_ENV,
  API_ENV,
  API_SHA256_ENV,
  DEFAULT_TOKEN_ENV,
  MAX_DOCUMENT_BYTES_ENV,
  NAME_ENV,
  OPERATIONS_ENV,
  prepareApi,
  TAGS_ENV,
} from "./serve-api.js";
import {
  ENV_ONLY_VARIABLES,
  envCommand,
  envValue,
  HOST_ENV,
  OAUTH_AUDIENCE_ENV,
  OAUTH_ISSUER_ENV,
  readServeEnv,
  TRANSPORT_ENV,
} from "./serve-env.js";
import { CONFIG_FILE_NAME, URL_SCHEME } from "./init.js";
import { DEFAULT_SERVER_TOKEN_ENV } from "./connect.js";
import {
  checkSigningKey,
  signingKeyFields,
  signingKeyLine,
  trySigning,
  type CheckedKey,
} from "./signing-key.js";
import { modeCosts, summaryJson, summaryLines } from "./summary.js";
import {
  credentialInUrlWarning,
  missingHeaderWarnings,
} from "./header-check.js";
import {
  describedCallWarnings,
  responsePathWarnings,
} from "./response-check.js";
import { readVersion } from "./version.js";

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

/** Process-level dependencies, injectable for tests. */
export interface CliDeps {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly cwd?: string;
  /** The stdio transport. Default: stdio on the current process. */
  readonly transport?: () => TransportAdapter;
  /** Stops `serve` over HTTP, or with a logout, when aborted, as SIGTERM and SIGINT do. */
  readonly signal?: AbortSignal;
  /** Time limit for one description download by `init`. Default 30 seconds. */
  readonly downloadTimeoutMs?: number;
  /** Where presets are read from. Default: the presets/ of this package. */
  readonly presetsDir?: string;
  /** Operating system `install` finds client files for. Default: this one. */
  readonly platform?: NodeJS.Platform;
  /** The user's home directory, for `install`. Default: os.homedir(). */
  readonly home?: string;
  /** Runs a client's own command (`claude mcp add`) for `install`. */
  readonly exec?: CommandRunner;
  /** The time, for the name of a backup file. */
  readonly now?: () => Date;
  /** The keychain `credentials.keychain` and `secret` use. Default: this system's. */
  readonly keychain?: Keychain;
  /**
   * Reads the value for `secret set`; undefined when the person gave up.
   * Default: a hidden prompt on a terminal, otherwise all of standard input.
   */
  readonly readSecret?: (prompt: string) => Promise<string | undefined>;
  /** What `import <format> -` and `auth login --no-browser` read. Default: standard input. */
  readonly stdin?: AsyncIterable<Uint8Array | string>;
  /** Opens an address for `auth login`, and resolves to whether it could. */
  readonly openBrowser?: (
    url: string,
    env: Readonly<Record<string, string | undefined>>,
  ) => Promise<boolean>;
}

const defaultIo: CliIo = {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
};

const HELP = `Usage: instant-mcp <command> [options]

Turn an API you already have into a small, safe set of tools for an AI agent.

Commands:
  init             Create a configuration from an API URL, an OpenAPI document,
                   a preset (a ready-made configuration for a common API),
                   an MCP server (--mcp), a GraphQL endpoint (--graphql),
                   or a SOAP service (--wsdl)
  presets          List the presets "init <name>" takes
  serve            Run the MCP server for a configuration, straight from
                   an API URL (--api), or from environment variables alone
  operations       List every operation of an API, every tool of an MCP
                   server (--mcp), the operations of a GraphQL document
                   (--graphql), or those of a SOAP service (--wsdl), to
                   choose from; writes nothing
  validate         Check a configuration and list the tools it exposes
  fetch            Download an OpenAPI document, check it, and print its SHA-256
  refresh          Download api.source.url again, or read an MCP server's
                   tool list, a GraphQL schema or a WSDL again, and show
                   what changed
  import           Write an OpenAPI document from a Postman or Bruno
                   collection, an Insomnia export, a HAR file or a curl
                   command, with schemas guessed from its examples, for
                   you to review
  token            Print a new random token for server.auth
  install          Add a configuration to an MCP client (Claude Desktop,
                   Claude Code, Cursor, VS Code)
  uninstall        Remove it from an MCP client
  connect          Print the steps to add a server to each MCP client, for a
                   configuration or the URL of a running server
  env              Print the environment variables equivalent to a read-only
                   configuration, to run it on a host with no file
  stats            Report, from a server's log, how often each allowlisted
                   operation was called and which were never used
  store            Make a key for the encrypted store, list what it keeps,
                   replace its key, or delete one owner's records
  secret           Store an API token in the operating system's keychain,
                   delete it, or list the names stored
  auth             Sign in at the API's provider as the one account a server
                   uses, see that sign-in, or end it. With per-person
                   sign-in: list who has signed in, remove a person, or
                   replace the key that signs access tokens

init, presets, operations, validate, fetch, refresh and import take --json: stdout is
then one JSON document, also on failure (see docs/json-output.md).

Options:
  -h, --help       Show help
  -v, --version    Show version
`;

const SERVE_HELP = `Usage: instant-mcp serve --config <path> [--transport stdio|http]
                         [--host <host>] [--port <n>] [--max-document-bytes <n>]
                         [--log-file <path>] [--log-max-bytes <n>]
       instant-mcp serve --manage --config <path> [--allow-private-network]
       instant-mcp serve --api <url-or-file> [--operations <id>,<id>...]
                         [--tag <name>] [--max-operations <n>]
                         [--token-env <NAME>] [--username-env <NAME>]
                         [--base-url <url>] [--refresh]
                         [--print-config] [--allow-private-network]
                         [--max-document-bytes <n>]
       ${API_ENV}=<url-or-file> instant-mcp serve [--transport stdio|http]
                         [--host <host>] [--port <n>] [--max-document-bytes <n>]

Run the MCP server for a configuration, or with --api for an API with no
configuration file, or with neither for a server configured from environment
variables alone. Logs go to stderr. With --log-file, the JSON line of each tool
call is also appended to a file, which "instant-mcp stats" reads.

With --api, the argument is what init takes: an API base URL, the URL of an
OpenAPI document, or a local file. The description is downloaded on the first
start, pinned by its SHA-256 in a per-user cache, and read from there on later
starts, which make no network request. Only read operations (GET, HEAD,
OPTIONS, QUERY) are exposed, over stdio. When the API has more read operations than
the limit and neither --operations nor --tag is given, the server does not
start and the choices are printed. When the description declares a bearer
token or an API key, its value is read from the variable
--token-env names (default ${DEFAULT_TOKEN_ENV}). For HTTP Basic that is the
password, and the username is read from the variable --username-env names
(default ${DEFAULT_USERNAME_ENV}). No value is written anywhere.

Over stdio (the default), stdout carries the MCP protocol. Over http, the
server answers Streamable HTTP on http://<host>:<port>/mcp and a health check
on /healthz. Without server.auth in the configuration it accepts every caller,
so it only listens on a loopback address. With server.auth, callers of /mcp
must send "Authorization: Bearer <token>" (a shared token, or an OAuth access
token from the configured issuer), and --host may be any address.

With --manage, the server also has four manager tools, through which an agent
can find an API, search its operations and propose read operations to expose.
A proposal changes nothing until a person approves it: in a dialog of the
client where it has one, otherwise with a one-time code printed on stderr.
The approved configuration is written to --config, which need not exist when
the server starts, and its tools are served without a restart. A proposal
cannot enable a write, name a secret's value or allow private addresses. Over
stdio only.

With neither --config nor --api, the server is configured from the
environment, for a host that sets variables and mounts no file. It is --api
with its arguments in variables: only read operations are exposed, and more
read operations than the limit without a selection stops startup. The
description is downloaded at every start and its SHA-256 is printed;
${API_SHA256_ENV} stops startup when it differs. These variables are
read only without --config and --api; ${API_ENV} together with either is
an error.

  ${API_ENV}                 What --api takes
  ${OPERATIONS_ENV}          operationIds to expose, separated by commas
  ${TAGS_ENV}                OpenAPI tags to expose, separated by commas
  ${API_SHA256_ENV}          The SHA-256 the description must have
  ${DEFAULT_TOKEN_ENV}               The API's credential, when it declares one
  ${DEFAULT_USERNAME_ENV}            The username, when it declares HTTP Basic
  ${TRANSPORT_ENV}           stdio (default) or http
  ${HOST_ENV}, PORT          Where http listens
  ${DEFAULT_SERVER_TOKEN_ENV}        The token callers of /mcp must send, or
  ${OAUTH_ISSUER_ENV} and ${OAUTH_AUDIENCE_ENV}
                                  the identity provider whose access tokens
                                  are accepted and the audience they carry
  ${ALLOW_PRIVATE_NETWORK_ENV}=true
                                  Allow plain http, and private, loopback and
                                  link-local addresses
  ${MAX_DOCUMENT_BYTES_ENV}  Largest OpenAPI document to load, in bytes

${NAME_ENV} is read with --config and --api as well: it sets the name
the server gives itself to a client (server.name; default instant-mcp).

Options:
  -c, --config <path>             Configuration file (YAML or JSON)
      --api <url-or-file>         Run from an API URL, an OpenAPI document
                                  URL, or a local file (not with --config)
      --transport <name>          stdio or http (overrides server.transport;
                                  default stdio)
      --host <host>               Address to listen on over http (overrides
                                  server.host; default 127.0.0.1; loopback
                                  only unless server.auth is set)
      --port <n>                  Port to listen on over http (overrides PORT
                                  and server.port; default 3000)
      --max-document-bytes <n>    Largest OpenAPI document to load, in bytes
                                  (overrides api.maxDocumentBytes; at most
                                  ${MAX_DOCUMENT_BYTES_LIMIT})
      --log-file <path>           Also append the JSON line of each tool call
                                  to this file, readable by its owner only
      --log-max-bytes <n>         Size at which the log file is moved to
                                  <path>.1, replacing the previous one, and
                                  started again (default ${DEFAULT_LOG_MAX_BYTES})
      --manage                    Add the manager tools (off by default; with
                                  --config, over stdio)
  -h, --help                      Show help

Options with --api only:
      --operations <id>,<id>...   Expose exactly these operationIds
      --tag <name>                Expose the read operations with this tag
                                  (may be repeated)
      --max-operations <n>        Most read operations to expose when neither
                                  --operations nor --tag is given (default ${DEFAULT_MAX_SELECTED_OPERATIONS})
      --token-env <NAME>          Environment variable that holds the token,
                                  or the password of HTTP Basic
                                  (default ${DEFAULT_TOKEN_ENV})
      --username-env <NAME>       Send HTTP Basic, with the username from this
                                  variable (default, when the description asks
                                  for HTTP Basic: ${DEFAULT_USERNAME_ENV})
      --base-url <url>            Where the API is served. Default: the
                                  document's first absolute servers entry,
                                  then the URL argument
      --refresh                   Download the description again and use it
                                  from now on
      --print-config              Print the generated configuration, save a
                                  copy of the description in the current
                                  directory for it to refer to, and exit
      --allow-private-network     Allow plain http, and private, loopback and
                                  link-local addresses (for a local server).
                                  Also with --manage, for what is proposed
`;

const VALIDATE_HELP = `Usage: instant-mcp validate --config <path> [--json] [--max-tool-tokens <n>]
                            [--max-document-bytes <n>] [--check-credentials]

Load a configuration and its OpenAPI document, then list the tools it exposes.
Exits non-zero if anything is invalid. For a configuration with api.mcp, the
snapshot of the MCP server's tools is read in place of an OpenAPI document,
and the server is not contacted. For one with api.graphql, the schema
snapshot and your document are read, each operation is validated against the
snapshot, and the endpoint is not contacted. For one with api.soap, the
snapshot of the WSDL is read, and the service is not contacted. A
configuration whose operations have a request has no other file: each request
is checked, and the API is not contacted.

Each tool is listed with the size of its entry in the tools/list result an MCP
client receives, in bytes, and the approximate number of tokens that takes in
the agent's context (bytes divided by 4, rounded up; an estimate, not a
tokenizer). A total above --max-tool-tokens prints a warning on stderr; the
exit status stays 0.

A response.select or response.omit path that matches nothing in the response
the OpenAPI document describes for its operation prints a warning on stderr
too.

Options:
  -c, --config <path>             Configuration file (YAML or JSON)
      --json                      Print the result as one JSON document, also
                                  when the configuration is invalid
      --max-tool-tokens <n>       Warn when the tool list is estimated above
                                  this many tokens (default ${DEFAULT_MAX_TOOL_TOKENS})
      --max-document-bytes <n>    Largest OpenAPI document to load, in bytes
                                  (overrides api.maxDocumentBytes; at most
                                  ${MAX_DOCUMENT_BYTES_LIMIT})
      --check-credentials         For credentials of type
                                  oauth2-client-credentials: ask the token
                                  endpoint for a token. For type
                                  oauth2-refresh-token: renew the sign-in and
                                  store the result. Exit non-zero if no token
                                  is given. Nothing else validate does uses
                                  the network; the API itself is not called,
                                  and no token is printed
  -h, --help                      Show help
`;

const INIT_HELP = `Usage: instant-mcp init <url-or-file> [--out <dir>] [--base-url <url>]
                        [--token-env <NAME>] [--username-env <NAME>]
                        [--operations <id>,<id>...]
                        [--tag <name>] [--max-operations <n>] [--force]
                        [--allow-private-network] [--max-document-bytes <n>]
                        [--dry-run] [--json]
       instant-mcp init <preset> [--out <dir>] [--force] [--dry-run] [--json]
       instant-mcp init --mcp <url> [--out <dir>] [--token-env <NAME>]
                        [--operations <name>,<name>...] [--force]
                        [--allow-private-network] [--max-document-bytes <n>]
                        [--dry-run] [--json]
       instant-mcp init --graphql <url> [--schema-url <url>] [--out <dir>]
                        [--token-env <NAME>] [--force]
                        [--allow-private-network] [--max-document-bytes <n>]
                        [--dry-run] [--json]
       instant-mcp init --wsdl <url-or-file> [--base-url <url>] [--out <dir>]
                        [--import-origin <origin>]... [--soap-port <name>]
                        [--token-env <NAME>] [--username-env <NAME>] [--force]
                        [--allow-private-network] [--max-document-bytes <n>]
                        [--dry-run] [--json]

Create instant-mcp.yaml from an API. The argument is a local OpenAPI file, the
URL of an OpenAPI document, or an API base URL; for a base URL the document is
looked for at /openapi.json, /openapi.yaml, /swagger.json, /v3/api-docs and
/api-docs. A downloaded document is saved next to the configuration and
pinned by its SHA-256.

Only read operations (GET, HEAD, OPTIONS, QUERY) are selected. Every other operation
is written as a comment. When the API has more read operations than the limit
and neither --operations nor --tag is given, none is selected and the choices
are printed. No credential value is read or written; --token-env only names
the environment variable, and --keychain the entry in the operating system's
keychain that "instant-mcp secret set" fills.

With the name of a preset ("instant-mcp presets" lists them) in place of a URL
or a file, init writes that preset's configuration as it is: operations a
person chose for being useful to an agent, all reads, and the name of the
variable the token is read from. The description is downloaded from the
address the preset names and pinned by its SHA-256. When it is not the one the
preset was checked against, init says so and goes on if every operation the
preset allowlists is still in it. A preset takes --out, --force, --dry-run,
--json, --allow-private-network and --max-document-bytes; what the other
options decide is in the preset, and the file can be edited afterwards. A
file with the same name as a preset is read as a file.

With --mcp <url>, the upstream is an MCP server (Streamable HTTP) in place of
an API. init asks it for its tool list, saves the definitions next to the
configuration as a snapshot, pins the snapshot by its SHA-256, and writes
every tool as a comment, each with its class. Nothing is selected unless
--operations names it, and only a tool the server itself marks read-only is
selected. A tool is a write unless its entry says "access: read", whatever
the server says of it; init writes "access: read" for the tools the server
marks read-only, so that you see and approve it. The token named by
--token-env or --keychain is sent, as a bearer token, to that address only.
With --mcp, init takes --out, --token-env, --keychain, --operations, --force,
--allow-private-network, --max-document-bytes, --dry-run and --json.

With --graphql <url>, the upstream is a GraphQL endpoint. init obtains its
schema, by the introspection query sent to that address with the token named
by --token-env or --keychain, or, with --schema-url, by downloading a
published schema without a credential. It saves the schema next to the
configuration as a snapshot (SDL, sorted by name), pins it by its SHA-256, and
writes an empty document for your queries and mutations, with one commented
example (an existing one is kept). No operation is listed: you write each one,
and list its name under operations. A query is a read; a mutation is a write.
With --graphql, init takes --schema-url, --out, --token-env, --keychain,
--force, --allow-private-network, --max-document-bytes, --dry-run and --json.

With --wsdl <url-or-file>, the upstream is a SOAP service, described by a WSDL
1.1 (document/literal). init reads the WSDL and every file it loads, from its
own origin and from each --import-origin, or, for a local WSDL, from its
folder. No credential is sent. It saves them together as one snapshot, pins it
by its SHA-256, and writes every operation as a comment. An operation is a
write unless you give its entry "access: read": a WSDL cannot say it. Calls go
to the address in the WSDL, when it can be used, or to --base-url, which is
kept exactly as written. With --wsdl, init takes
--base-url, --import-origin, --soap-port, --out, --token-env, --username-env,
--keychain, --force, --allow-private-network, --max-document-bytes, --dry-run
and --json.

Options:
  -o, --out <dir>                 Directory to write to (default: the current
                                  directory)
      --mcp <url>                 The address of an MCP server to use as the
                                  upstream, in place of <url-or-file>
      --graphql <url>             The address of a GraphQL endpoint to use as
                                  the upstream, in place of <url-or-file>
      --schema-url <url>          With --graphql: download the schema from
                                  this published file, without a credential,
                                  in place of introspection
      --wsdl <url-or-file>        The WSDL of a SOAP service to use as the
                                  upstream, in place of <url-or-file>
      --import-origin <origin>    With --wsdl <url>: another origin its files
                                  may be downloaded from (may be repeated)
      --soap-port <name>          With --wsdl: the port to use, when the WSDL
                                  has several
      --base-url <url>            Where the API is served. Default: the
                                  document's first absolute servers entry,
                                  then the URL argument
      --token-env <NAME>          Environment variable that holds the token,
                                  or the password of HTTP Basic
      --username-env <NAME>       Send HTTP Basic, with the username from this
                                  variable (default, when the description asks
                                  for HTTP Basic: ${DEFAULT_USERNAME_ENV})
      --keychain <service>/<account>
                                  Read the token from this entry of the
                                  operating system's keychain instead of a
                                  variable (not with --token-env)
      --operations <id>,<id>...   Select exactly these operationIds
      --tag <name>                Select the read operations with this tag
                                  (may be repeated)
      --max-operations <n>        Most read operations to select when neither
                                  --operations nor --tag is given (default ${DEFAULT_MAX_SELECTED_OPERATIONS})
      --force                     Replace existing files
      --allow-private-network     Allow plain http, and private, loopback and
                                  link-local addresses (for a local server);
                                  also written to the configuration
      --max-document-bytes <n>    Largest document to load, in bytes
                                  (default ${DEFAULT_MAX_DOCUMENT_BYTES}; at most
                                  ${MAX_DOCUMENT_BYTES_LIMIT})
      --dry-run                   Do everything except write, and print the
                                  configuration that would be written
      --json                      Print the result as one JSON document, with
                                  the configuration's text
  -h, --help                      Show help
`;

const PRESETS_HELP = `Usage: instant-mcp presets [--json]

List the presets: ready-made configurations for common APIs, each with a
small set of read operations a person chose and checked. Create a
configuration from one with "instant-mcp init <name> --out <dir>". Nothing is
downloaded or written.

Options:
      --json       Print the list as one JSON document
  -h, --help       Show help
`;

const OPERATIONS_HELP = `Usage: instant-mcp operations <url-or-file> [--json] [--base-url <url>]
                              [--allow-private-network]
                              [--max-document-bytes <n>]
       instant-mcp operations --mcp <url> [--json] [--token-env <NAME>]
                              [--keychain <service>/<account>]
                              [--allow-private-network]
                              [--max-document-bytes <n>]
       instant-mcp operations --graphql <url> [--documents <file>]
                              [--schema-url <url>] [--json]
                              [--token-env <NAME>]
                              [--keychain <service>/<account>]
                              [--allow-private-network]
                              [--max-document-bytes <n>]
       instant-mcp operations --wsdl <url-or-file> [--json]
                              [--import-origin <origin>]...
                              [--soap-port <name>] [--allow-private-network]
                              [--max-document-bytes <n>]

List every operation of an API, to choose which to expose. The argument is
what init takes: a local OpenAPI file, the URL of an OpenAPI document, or an
API base URL. The description is loaded exactly as init loads it. Nothing is
written.

Each operation is listed with its operationId, whether it is a read or a
write, the approximate number of tokens its tool takes in an agent's context,
its method and its path. With --json the list also has the MCP tool name, the
tags, the summary, and whether a tool can be made from the operation; and the
document has the API's title and version, the base URL init would use, the
credential scheme the description declares (its type and header name; no
value is read), and the document's URL and SHA-256.

With --mcp <url>, every tool of an MCP server is listed in place of the
operations of an API: its name, the class init --mcp would write for it
("read" only when the server's own definition says readOnlyHint: true), the
approximate number of tokens, and its title. A tool that cannot be listed in
a configuration is shown with the reason. The server is asked for its tool
list and for nothing else.

With --graphql <url>, the endpoint's schema is obtained as init --graphql
obtains it. With --documents <file>, every named operation of that document
is checked against the schema and listed: its name, read (a query) or write
(a mutation), and the approximate number of tokens; one that cannot be listed
is shown with the reason. Without it, the root fields of the schema are
listed, to write operations from.

With --wsdl <url-or-file>, the WSDL of a SOAP service is read as init --wsdl
reads it, and every operation of its port is listed: its name, the approximate
number of tokens, and the first line of its documentation. One that cannot be
listed in a configuration is shown with the reason.

Options:
      --mcp <url>                 The address of an MCP server, in place of
                                  <url-or-file>
      --token-env <NAME>          With --mcp: the environment variable that
                                  holds the bearer token the server needs
      --keychain <service>/<account>
                                  With --mcp: read that token from this
                                  entry of the operating system's keychain
      --graphql <url>             The address of a GraphQL endpoint, in place
                                  of <url-or-file>; --token-env and
                                  --keychain name its token, as with --mcp
      --documents <file>          With --graphql: the document of operations
                                  to check and list
      --schema-url <url>          With --graphql: download the schema from
                                  this published file, without a credential
      --wsdl <url-or-file>        The WSDL of a SOAP service, in place of
                                  <url-or-file>
      --import-origin <origin>    With --wsdl <url>: another origin its files
                                  may be downloaded from (may be repeated)
      --soap-port <name>          With --wsdl: the port to use, when the WSDL
                                  has several
      --json                      Print the result as one JSON document
      --base-url <url>            Where the API is served. Default: the
                                  document's first absolute servers entry,
                                  then the URL argument
      --allow-private-network     Allow plain http, and private, loopback and
                                  link-local addresses (for a local server)
      --max-document-bytes <n>    Largest document to load, in bytes
                                  (default ${DEFAULT_MAX_DOCUMENT_BYTES}; at most
                                  ${MAX_DOCUMENT_BYTES_LIMIT})
  -h, --help                      Show help
`;

const FETCH_HELP = `Usage: instant-mcp fetch <url> [--out <file>] [--force]
                         [--allow-private-network] [--max-document-bytes <n>]
                         [--json]

Download an OpenAPI document once, check that it loads, save it, and print its
title, version, operation count and SHA-256. Nothing is saved if the document
does not load. No credentials are sent.

Options:
  -o, --out <file>                Where to save it. Default: the file name in
                                  the URL, or openapi.json / openapi.yaml
      --force                     Replace the file if it exists
      --allow-private-network     Allow plain http, and private, loopback and
                                  link-local addresses (for a local server)
      --max-document-bytes <n>    Largest document to download, in bytes
                                  (default ${DEFAULT_MAX_DOCUMENT_BYTES}; at most
                                  ${MAX_DOCUMENT_BYTES_LIMIT})
      --json                      Print the result as one JSON document
  -h, --help                      Show help
`;

const REFRESH_HELP = `Usage: instant-mcp refresh --config <path> [--write]
                           [--allow-private-network] [--max-document-bytes <n>]
                           [--json]

Download the document at api.source.url again and compare it with the local
file. Prints the operationIds that were added, removed, or changed method or
path, and which allowlisted operations are affected. Without --write, nothing
is written.

For a configuration with api.mcp, the MCP server is asked for its tool list
again, with the configured credential, which is sent to api.mcp.url only.
Prints the tools that were added and removed, which fields of a changed tool
changed, and for each listed tool that changed, its title and description
before and now. --write saves the new snapshot and sets api.mcp.sha256;
nothing under operations is changed.

For a configuration with api.graphql, the schema is obtained again: by
introspection at api.graphql.url, with the configured credential, or from
api.graphql.schemaUrl without one. Prints, for each listed operation, whether
it still validates, which of its variables' types changed, and which fields
it selects became deprecated or changed type; other changes are counted.
--write saves the new snapshot and sets api.graphql.sha256; your document
and the operations are never changed.

For a configuration with api.soap, the WSDL at api.soap.source and the files it
loads are downloaded again, without a credential. Prints, for each listed
operation, whether it can still be used, which fields are now required, and
whether its input, its answer or its action changed; other changes are
counted. --write saves the new snapshot and sets api.soap.sha256.

A configuration whose operations have a request has no description, so there
is nothing to download and refresh says so.

Options:
  -c, --config <path>             Configuration file (YAML or JSON)
      --write                     Save the new document and set
                                  api.source.sha256 in the configuration
                                  (for api.mcp, api.graphql and api.soap:
                                  the snapshot and its sha256)
      --allow-private-network     Allow plain http, and private, loopback and
                                  link-local addresses (for a local server)
      --max-document-bytes <n>    Largest document to download, in bytes
                                  (overrides api.maxDocumentBytes; at most
                                  ${MAX_DOCUMENT_BYTES_LIMIT})
      --json                      Print the result as one JSON document
  -h, --help                      Show help
`;

const IMPORT_HELP = `Usage: instant-mcp import postman <file> [--out <file>] [--force]
                         [--host <host>[,<host>...]] [--max-document-bytes <n>]
                         [--json]
       instant-mcp import insomnia <file> [the options of postman]
       instant-mcp import bruno <folder or file> [the options of postman]
       instant-mcp import curl <file> [--out <file>] [--force]
                         [--max-document-bytes <n>] [--json]
       instant-mcp import har <file> --origin <origin> [--out <file>]
                         [--force] [--max-document-bytes <n>] [--json]

Write an OpenAPI document from a Postman collection (format 2.1), an Insomnia
export (version 4 or 5), a Bruno collection (its folder, or the YAML file that
Bruno exports), one curl command or a HAR file (a recorded browser session),
once. None has types or says what is required, so the schemas are guessed from
the examples and marked x-inferred: review the file before use.

Nothing is run: no script, no template tag, and not the curl command.
Credentials, saved variables, example values and example responses are not
copied. A {{variable}} in a path, or a $VARIABLE of a curl command, becomes a
parameter. The document does not say where the API is: give init the base URL.
Prints what was left out and what to check.

A <file> of - is standard input. A curl command is read as bash would read it,
and no file that it names is opened. From a HAR file only the requests to
--origin are imported. The rest is read only to remove its values from the
document, and no other site in it is printed.

Options:
  -o, --out <file>                Where to write it. Default: ${DEFAULT_IMPORT_FILE}.
                                  A .json file is written as JSON, anything
                                  else as YAML
      --force                     Replace the file if it exists
      --origin <origin>           Only for har, and required: the scheme and
                                  host of the API, such as
                                  https://api.example.com
      --host <host>[,<host>...]   Not for curl and har: import only the requests
                                  to these hosts, as the collection writes them,
                                  such as api.example.com or {{baseUrl}}.
                                  Needed when they go to more than one
      --max-document-bytes <n>    Largest file to read, in bytes
                                  (default ${DEFAULT_MAX_DOCUMENT_BYTES}; at most
                                  ${MAX_DOCUMENT_BYTES_LIMIT})
      --json                      Print the result as one JSON document
  -h, --help                      Show help
`;

const TOKEN_HELP = `Usage: instant-mcp token

Print a new random token (43 characters) for the HTTP transport. Put it in the
environment variable that server.auth.env names, on the server, and give it to
the clients that may connect. It is not saved anywhere.

Options:
  -h, --help                      Show help
`;

const INSTALL_HELP = `Usage: instant-mcp install <client> --config <path> [--name <name>]
                           [--dry-run] [--copy-env] [--force]
       instant-mcp install --list

Add a server entry for a configuration to an MCP client, so the client starts
"npx -y instant-mcp@<this version> serve --config <absolute path>".

Clients: ${CLIENT_IDS.join(", ")}. For claude-desktop, cursor and
vscode the entry is written to the client's own configuration file: only that
entry changes, and the previous file is copied beside it first, as
<file>.<time>.bak. A file that is not valid JSON is left alone. For
claude-code, "claude mcp add" is run if the claude command is on PATH;
otherwise the command is printed.

A credential value is not copied. If the configuration names a credential
variable, the entry gets that variable with an empty value, and the command
says where to put it. If it names a keychain entry (credentials.keychain),
the entry needs no variable: the server reads the keychain when it runs.

Options:
  -c, --config <path>             Configuration file (YAML or JSON)
      --name <name>               Name of the server in the client (letters,
                                  digits, - and _). Default: from the API's
                                  title
      --dry-run                   Print the entry and the file it would
                                  change; write nothing
      --copy-env                  Write the current value of the credential
                                  variable into the client's configuration,
                                  which is plain text
      --force                     Replace an entry with the same name
      --list                      List the clients and whether each was found
  -h, --help                      Show help
`;

const UNINSTALL_HELP = `Usage: instant-mcp uninstall <client> --name <name> [--dry-run]

Remove a server entry from an MCP client. Nothing else in the client's
configuration file changes, and the previous file is copied beside it first,
as <file>.<time>.bak. For claude-code, "claude mcp remove" is run.

Clients: ${CLIENT_IDS.join(", ")}.

Options:
      --name <name>               Name of the server in the client
      --dry-run                   Say what would be removed; write nothing
  -h, --help                      Show help
`;

const CONNECT_HELP = `Usage: instant-mcp connect --config <path> [--client <name>] [--name <name>]
                           [--transport stdio|http] [--url <url>]
       instant-mcp connect --url <url> [--auth none|bearer|oauth]
                           [--client <name>] [--name <name>]

Print what to do in each MCP client to add a server: the command to run, the
entry to put in the client's file, or the settings screen and the values to
enter, and an install link for a client that has them. Nothing is changed, and
no token is read or printed.

With --config, the steps are for that configuration. If it serves over stdio,
they make the client start "npx -y instant-mcp@<this version> serve --config
<absolute path>". If it serves over http, they give the client the server's
URL and say which authentication it will use, from server.auth. The URL is
--url, then ${PUBLIC_URL_ENV}, then server.auth.resource (OAuth),
then the address the server listens on, which only this machine reaches.

With --url alone, the steps are for a server that is already running there.

Clients: ${CONNECT_CLIENT_IDS.join(", ")}.
claude-web and chatgpt connect from their vendor's servers: they need an https
URL on the public internet, and OAuth or no authentication. Which clients have
been checked against which transport and authentication is in docs/clients.md.

Options:
  -c, --config <path>             Configuration file (YAML or JSON)
      --url <url>                 The server's MCP URL as clients reach it,
                                  such as https://mcp.example.com/mcp
                                  (default: ${PUBLIC_URL_ENV})
      --auth <mode>               ${AUTH_MODES.join(", ")}: what the server at
                                  --url requires (default none). Not with
                                  --config, which states it
      --client <name>             Print the steps for one client
      --name <name>               Name of the server in the client (letters,
                                  digits, - and _). Default: from the API's
                                  title, or instant-mcp
      --transport <name>          stdio or http: print the steps for this
                                  transport, whatever server.transport is
  -h, --help                      Show help
`;

const ENV_HELP = `Usage: instant-mcp env --config <path>

Print the environment variables that make "instant-mcp serve", with no
--config, expose what a read-only configuration exposes: one NAME=value line
each, on stdout. Use it to move from a local file to a host that is configured
with variables.

No secret is read or printed. stderr names the variables to put the API's
credential and the callers' token in. ${API_SHA256_ENV} is the hash of
the local OpenAPI document, so the hosted server stops if the document it
downloads is another one.

A configuration that says something no variable can say is refused, and
nothing is printed: an operation with allowWrite: true, a response, wait or
continuesIn section, an accept or a name of its own, api.headers, api.accept,
http.maxCallsPerMinute, server.cors, several server.auth tokens, OAuth
requiredScopes, writeScopes, impliedScopes, tokens, allow or resource,
per-person sign-in (server.auth.type: upstream), a store section, or a
credential sent another way than the OpenAPI document declares.

Options:
  -c, --config <path>             Configuration file (YAML or JSON)
  -h, --help                      Show help
`;

const STATS_HELP = `Usage: instant-mcp stats --config <path> --log <file> [--log <file>...]
                         [--json]

Report what a server's log says about each operation in the allowlist: calls,
errors by kind (HTTP error, invalid arguments, timeout, call limit,
other), median duration, and median response size. Operations with no call are
listed as unused. Names the agent asked for that are not tools of the server
are listed too: they show what it looked for and did not find.

The log is what "serve" writes to stderr, or to the file --log-file names.
Lines that are not tool calls are skipped. A rotated file is read by naming
it as well: --log calls.log.1 --log calls.log.

Only the configuration file and the logs are read: not the OpenAPI document,
not a credential, and nothing over the network. The report ends with
suggestions; nothing is changed, and nothing leaves this machine.

Options:
  -c, --config <path>             Configuration file (YAML or JSON)
      --log <file>                A log file (may be repeated)
      --json                      Print the report as JSON
  -h, --help                      Show help
`;

const STORE_HELP = `Usage: instant-mcp store key
       instant-mcp store list --config <path>
       instant-mcp store rotate --config <path>
       instant-mcp store delete --config <path> --owner <subject>

Look after the encrypted store that the store section of a configuration
names: the file where secrets Instant MCP obtains while it runs are kept
between restarts. No action prints a record's value or a key that is in use.

  key       Print a new random key (32 bytes, base64url). Put it in the
            environment variable that store.keyEnv names. It is not saved
            anywhere.
  list      Print each record's kind, owner, name, key id and times. Reads
            the file only: it needs no key, and works while a server runs.
  rotate    Encrypt every record with the first key of store.keyEnv, so that
            the other keys can be removed. All records or none.
  delete    Delete every record of one owner. Needs no key.

rotate and delete change the file, so the server that uses it must be
stopped first. With per-person sign-in (server.auth.type: upstream) they run
beside the server, as instant-mcp auth does; a server that runs through a
rotate needs the old key and the new one in store.keyEnv.

Options:
  -c, --config <path>             Configuration file (YAML or JSON)
      --owner <subject>           delete: the owner, as list prints it without
                                  the quotes. "" is the server itself. list
                                  prints a JSON string: where it shows \\", \\\\
                                  or \\uXXXX, give the character it stands for
  -h, --help                      Show help
`;

const AUTH_HELP = `Usage: instant-mcp auth login --config <path> [--no-browser]
       instant-mcp auth status --config <path>
       instant-mcp auth logout --config <path>
       instant-mcp auth list --config <path>
       instant-mcp auth remove <subject> --config <path>
       instant-mcp auth rotate-key --config <path> [--now]

Look after the sign-ins that the encrypted store keeps. No action prints a
token or a key. Each needs the store's key in the environment
(store.keyEnv), and works with or without a server running on the same
store: a running server sees a change at its next request.

For one account that every call acts as (credentials.type:
oauth2-refresh-token):

  login       Open the provider's sign-in page in the browser, wait up to
              five minutes, and store the sign-in in place of any there. The
              answer comes back to a loopback address of this computer. Not
              with credentials.refreshTokenEnv.
  status      Print whether there is a sign-in, since when, for which
              account and scopes, and when the access token expires. Asks
              nothing of the provider, and reads only.
  logout      Delete the sign-in, and revoke it at the provider when
              credentials.provider.revocationEndpoint is set. The token in
              credentials.refreshTokenEnv is not used again either.

For per-person sign-in (server.auth.type: upstream): each person's upstream
tokens, their sign-ins, and the key that signs the access tokens Instant MCP
issues:

  list        Print the subject of everyone whose tokens are kept, when they
              signed in, when their tokens were last used, and how many
              sign-ins of theirs have not ended. Reads only.
  remove      Delete one person's upstream tokens and end their sign-ins.
              Their next request is refused, whatever time is left on their
              access token. It does not stop them signing in again: take
              them off server.auth.allow for that.
  rotate-key  Make a new signing key. The old one stays published for one
              access-token lifetime (server.auth.tokens.accessTokenMinutes),
              so tokens in use work until they expire. With --now it is
              withdrawn at once and every access token in use is refused:
              use that when the store or its key may have been copied.

With per-person sign-in one server instance uses a store. These commands
beside it are not a second instance.

Options:
  -c, --config <path>             Configuration file (YAML or JSON)
      --no-browser                login: print the address to open, and take
                                  the address the browser ended at, pasted
                                  here, for a browser on another computer
      --now                       rotate-key: withdraw the old key at once
  -h, --help                      Show help
`;

const SECRET_HELP = `Usage: instant-mcp secret set <service>/<account> [--key <file>]
       instant-mcp secret delete <service>/<account>
       instant-mcp secret list

Keep an API token in the operating system's keychain instead of an
environment variable: the macOS Keychain, Windows Credential Manager, or the
Secret Service on Linux (GNOME Keyring, KWallet; needs the secret-tool
command). A configuration then names the entry:

  credentials:
    type: bearer
    keychain: instant-mcp/github

and the MCP client's entry needs no "env" with the token in it.

  set       Store a value under the name, in place of any it had. The value
            is typed at a prompt that does not show it, or read from standard
            input when that is not a terminal:
              instant-mcp secret set instant-mcp/github < token.txt
            It is never taken from an argument, which the shell would keep
            in its history. Printable ASCII, at most 2048 characters.
            With --key, a private key that signs tokens is stored instead,
            for credentials.jwt.key.keychain.
  delete    Remove the entry.
  list      Print the names that set stored. Never a value.

For a server on your own machine. Where there is no keychain (a container,
CI, a server without a desktop session) every action fails and says so: use
credentials.env there.

Options:
      --key <file>                set: store the private key in this file (a
                                  PEM, a JWK or a Google key file) as one
                                  line. An RSA key of 3072 bits or more is
                                  too long for a keychain entry
  -h, --help                      Show help
`;

type OptionName =
  | "config"
  | "no-browser"
  | "owner"
  | "max-document-bytes"
  | "transport"
  | "host"
  | "origin"
  | "port"
  | "out"
  | "force"
  | "write"
  | "allow-private-network"
  | "base-url"
  | "mcp"
  | "graphql"
  | "schema-url"
  | "documents"
  | "wsdl"
  | "import-origin"
  | "soap-port"
  | "token-env"
  | "username-env"
  | "keychain"
  | "operations"
  | "tag"
  | "max-operations"
  | "name"
  | "dry-run"
  | "copy-env"
  | "check-credentials"
  | "list"
  | "max-tool-tokens"
  | "json"
  | "api"
  | "refresh"
  | "print-config"
  | "client"
  | "url"
  | "auth"
  | "log"
  | "log-file"
  | "log-max-bytes"
  | "manage"
  | "now"
  | "key";

/** What `serve` takes with --api and refuses with --config. */
const API_ONLY_OPTIONS = [
  "refresh",
  "print-config",
  "allow-private-network",
  "base-url",
  "token-env",
  "username-env",
  "operations",
  "tag",
  "max-operations",
] as const satisfies readonly OptionName[];

/** What `init` and `operations` take for an API and refuse with --mcp. */
const MCP_REFUSED_OPTIONS = [
  "base-url",
  "tag",
  "max-operations",
] as const satisfies readonly OptionName[];

/**
 * What `init` and `operations` take for an API and refuse with --graphql:
 * an endpoint has no base URL but its own address, no tags, and init lists
 * no operation, since you write them.
 */
const GRAPHQL_REFUSED_OPTIONS = [
  "base-url",
  "tag",
  "max-operations",
  "operations",
] as const satisfies readonly OptionName[];

/**
 * What `init` and `operations` take for an API and refuse with --wsdl: a WSDL
 * has no tags, and cannot say which operations only read, so init lists none.
 */
const SOAP_REFUSED_OPTIONS = [
  "tag",
  "max-operations",
  "operations",
] as const satisfies readonly OptionName[];

/** What `init` takes for a URL or a file and refuses for a preset. */
const PRESET_REFUSED_OPTIONS = [
  "base-url",
  "token-env",
  "username-env",
  "keychain",
  "operations",
  "tag",
  "max-operations",
] as const satisfies readonly OptionName[];

/** True when a regular file is at the path. */
async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

interface CommandSpec {
  readonly help: string;
  /** Options the command accepts, besides --help. */
  readonly options: readonly OptionName[];
  /** Name of the first positional argument, when the command takes one. */
  readonly positional?: string;
  /** The command takes a second positional argument. */
  readonly secondPositional?: boolean;
  /** The command checks --config and its positional argument itself. */
  readonly checksOwnArguments?: boolean;
}

const COMMANDS: Readonly<Record<string, CommandSpec>> = {
  init: {
    help: INIT_HELP,
    options: [
      "out",
      "force",
      "allow-private-network",
      "max-document-bytes",
      "base-url",
      "token-env",
      "username-env",
      "keychain",
      "operations",
      "tag",
      "max-operations",
      "dry-run",
      "json",
      "mcp",
      "graphql",
      "schema-url",
      "wsdl",
      "import-origin",
      "soap-port",
    ],
    positional: "url-or-file",
  },
  presets: { help: PRESETS_HELP, options: ["json"] },
  operations: {
    help: OPERATIONS_HELP,
    options: [
      "allow-private-network",
      "max-document-bytes",
      "base-url",
      "json",
      "mcp",
      "token-env",
      "keychain",
      "graphql",
      "schema-url",
      "documents",
      "wsdl",
      "import-origin",
      "soap-port",
    ],
    positional: "url-or-file",
  },
  serve: {
    help: SERVE_HELP,
    options: [
      "config",
      "max-document-bytes",
      "transport",
      "host",
      "port",
      "api",
      "log-file",
      "log-max-bytes",
      "manage",
      ...API_ONLY_OPTIONS,
    ],
  },
  validate: {
    help: VALIDATE_HELP,
    options: [
      "config",
      "max-document-bytes",
      "max-tool-tokens",
      "check-credentials",
      "json",
    ],
  },
  fetch: {
    help: FETCH_HELP,
    options: [
      "out",
      "force",
      "allow-private-network",
      "max-document-bytes",
      "json",
    ],
    positional: "url",
  },
  refresh: {
    help: REFRESH_HELP,
    options: [
      "config",
      "write",
      "allow-private-network",
      "max-document-bytes",
      "json",
    ],
  },
  import: {
    help: IMPORT_HELP,
    options: ["out", "force", "host", "origin", "max-document-bytes", "json"],
    positional: "format",
    secondPositional: true,
    checksOwnArguments: true,
  },
  token: { help: TOKEN_HELP, options: [] },
  install: {
    help: INSTALL_HELP,
    options: ["config", "name", "dry-run", "copy-env", "force", "list"],
    positional: "client",
    checksOwnArguments: true,
  },
  uninstall: {
    help: UNINSTALL_HELP,
    options: ["name", "dry-run"],
    positional: "client",
  },
  connect: {
    help: CONNECT_HELP,
    options: ["config", "url", "auth", "client", "name", "transport"],
    checksOwnArguments: true,
  },
  env: { help: ENV_HELP, options: ["config"] },
  stats: { help: STATS_HELP, options: ["config", "log", "json"] },
  store: {
    help: STORE_HELP,
    options: ["config", "owner"],
    positional: "action",
    checksOwnArguments: true,
  },
  auth: {
    help: AUTH_HELP,
    options: ["config", "now", "no-browser"],
    positional: "action",
    secondPositional: true,
    checksOwnArguments: true,
  },
  secret: {
    help: SECRET_HELP,
    options: ["key"],
    positional: "action",
    secondPositional: true,
    checksOwnArguments: true,
  },
};

/**
 * The commands whose --json is the shared format of docs/json-output.md.
 * `stats --json` is older and prints its report alone.
 */
const JSON_COMMANDS: readonly string[] = [
  "init",
  "presets",
  "operations",
  "validate",
  "fetch",
  "refresh",
  "import",
];

/** Runs the CLI with the given arguments (excluding node and script path) and resolves to an exit code. */
export async function run(
  argv: readonly string[],
  io: CliIo = defaultIo,
  deps: CliDeps = {},
): Promise<number> {
  const asked: JsonRequest = {};
  try {
    return await runCommand(argv, io, deps, asked);
  } catch (error) {
    // Without --json this is reported by the caller, as it always was.
    if (asked.command === undefined) throw error;
    // With --json stdout still gets its one document. A command writes its
    // own only as its last step, so none has been written when it throws.
    // The message is the error's own, as the caller prints it: no stack.
    const message = `unexpected error: ${error instanceof Error ? error.message : "unknown error"}`;
    io.stderr(`instant-mcp ${asked.command}: ${message}\n`);
    io.stdout(
      failureDocument(asked.command, [{ code: "unexpected-error", message }]),
    );
    return 1;
  }
}

/** Set once the arguments say a command was run with --json. */
interface JsonRequest {
  command?: string;
}

async function runCommand(
  argv: readonly string[],
  io: CliIo,
  deps: CliDeps,
  asked: JsonRequest,
): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
        config: { type: "string", short: "c" },
        "max-document-bytes": { type: "string" },
        out: { type: "string", short: "o" },
        force: { type: "boolean" },
        write: { type: "boolean" },
        "allow-private-network": { type: "boolean" },
        transport: { type: "string" },
        host: { type: "string" },
        origin: { type: "string" },
        port: { type: "string" },
        "base-url": { type: "string" },
        mcp: { type: "string" },
        graphql: { type: "string" },
        "schema-url": { type: "string" },
        documents: { type: "string" },
        wsdl: { type: "string" },
        "import-origin": { type: "string", multiple: true },
        "soap-port": { type: "string" },
        "token-env": { type: "string" },
        "username-env": { type: "string" },
        keychain: { type: "string" },
        operations: { type: "string", multiple: true },
        tag: { type: "string", multiple: true },
        "max-operations": { type: "string" },
        name: { type: "string" },
        "dry-run": { type: "boolean" },
        "copy-env": { type: "boolean" },
        "check-credentials": { type: "boolean" },
        list: { type: "boolean" },
        "max-tool-tokens": { type: "string" },
        json: { type: "boolean" },
        api: { type: "string" },
        refresh: { type: "boolean" },
        "print-config": { type: "boolean" },
        client: { type: "string" },
        url: { type: "string" },
        auth: { type: "string" },
        log: { type: "string", multiple: true },
        "log-file": { type: "string" },
        "log-max-bytes": { type: "string" },
        owner: { type: "string" },
        manage: { type: "boolean" },
        now: { type: "boolean" },
        "no-browser": { type: "boolean" },
        key: { type: "string" },
      },
    });
  } catch (err) {
    const message = (err as Error).message;
    io.stderr(`instant-mcp: ${message}\n\n${HELP}`);
    // The arguments did not parse, so --json is looked for as it was typed.
    if (argv.includes("--json"))
      io.stdout(failureDocument(undefined, [{ code: "usage", message }]));
    return 2;
  }

  const { values, positionals } = parsed;
  const [command, ...rest] = positionals;

  if (values.version && command === undefined) {
    io.stdout(`${readVersion()}\n`);
    return 0;
  }

  if (command === undefined) {
    if (values.help) {
      io.stdout(HELP);
      return 0;
    }
    io.stderr(HELP);
    return 2;
  }

  const spec = Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : undefined;
  if (spec === undefined) {
    const message = `unknown command '${command}'`;
    io.stderr(`instant-mcp: ${message}\n\n${HELP}`);
    if (values.json)
      io.stdout(failureDocument(undefined, [{ code: "usage", message }]));
    return 2;
  }
  const { help } = spec;
  if (values.help) {
    io.stdout(help);
    return 0;
  }
  // With --json a command that takes it answers with one document, whatever
  // went wrong; the exit status and stderr are the same without it.
  const json = (values.json ?? false) && JSON_COMMANDS.includes(command);
  if (json) asked.command = command;
  const usage = (message: string) => {
    io.stderr(`instant-mcp ${command}: ${message}\n\n${help}`);
    if (json) io.stdout(failureDocument(command, [{ code: "usage", message }]));
    return 2;
  };
  for (const name of Object.keys(values)) {
    if (name !== "version" && !spec.options.includes(name as OptionName))
      return usage(`option --${name} is not valid here`);
  }
  const extra =
    rest[
      (spec.positional === undefined ? 0 : 1) + (spec.secondPositional ? 1 : 0)
    ];
  if (extra !== undefined) return usage(`unexpected argument '${extra}'`);
  const positional = rest[0];
  // --mcp, --graphql and --wsdl stand in the place of the URL or the file.
  const mcpUrl = values.mcp;
  const graphqlUrl = values.graphql;
  if (mcpUrl !== undefined && graphqlUrl !== undefined)
    return usage(
      "--mcp and --graphql cannot be used together: each names the upstream",
    );
  const { wsdl } = values;
  if (wsdl !== undefined && (mcpUrl !== undefined || graphqlUrl !== undefined))
    return usage(
      `--wsdl and --${mcpUrl !== undefined ? "mcp" : "graphql"} cannot be used together: each names the upstream`,
    );
  if (wsdl === undefined) {
    for (const name of ["import-origin", "soap-port"] as const) {
      if (values[name] !== undefined)
        return usage(`--${name} is only used with --wsdl`);
    }
  }
  const importOrigins: string[] = [];
  if (graphqlUrl === undefined) {
    for (const name of ["schema-url", "documents"] as const) {
      if (values[name] !== undefined)
        return usage(`--${name} is only used with --graphql`);
    }
  }
  if (wsdl !== undefined) {
    if (wsdl === "") return usage("--wsdl must not be empty");
    if (positional !== undefined)
      return usage(
        `--wsdl names the upstream, so <${spec.positional ?? "argument"}> is not used with it`,
      );
    for (const name of SOAP_REFUSED_OPTIONS) {
      if (values[name] !== undefined)
        return usage(
          `--${name} is not used with --wsdl: a WSDL has no tags and does not say which operations only read, so init lists none`,
        );
    }
    if (command === "operations") {
      for (const name of ["token-env", "keychain", "base-url"] as const) {
        if (values[name] !== undefined)
          return usage(
            `--${name} is not used with operations --wsdl: the WSDL is read without a credential, and nothing is called`,
          );
      }
    }
    if (values["soap-port"] === "")
      return usage("--soap-port must not be empty");
    for (const value of values["import-origin"] ?? []) {
      const origin = importOrigin(value);
      if (origin === undefined)
        return usage(
          "--import-origin must be an origin, such as https://schemas.example.com: no path, no user info",
        );
      if (!importOrigins.includes(origin)) importOrigins.push(origin);
    }
    if (importOrigins.length > MAX_IMPORT_ORIGINS)
      return usage(
        `--import-origin can be given at most ${MAX_IMPORT_ORIGINS} times`,
      );
    if (importOrigins.length > 0 && !URL_SCHEME.test(wsdl))
      return usage(
        "--import-origin is only used when --wsdl is a URL: the files of a local WSDL are read from its folder",
      );
  } else if (graphqlUrl !== undefined) {
    if (graphqlUrl === "") return usage("--graphql must not be empty");
    if (positional !== undefined)
      return usage(
        `--graphql names the upstream, so <${spec.positional ?? "argument"}> is not used with it`,
      );
    for (const name of GRAPHQL_REFUSED_OPTIONS) {
      if (values[name] !== undefined)
        return usage(
          name === "operations"
            ? "--operations is not used with --graphql: the operations are the ones you write in the document, and you list them in the configuration"
            : `--${name} is not used with --graphql: a GraphQL endpoint has no ${name === "base-url" ? "base URL but its own address" : "tags, and init lists no operation"}`,
        );
    }
    const schemaUrl = values["schema-url"];
    if (schemaUrl !== undefined && !/^https?:\/\/[^\s]+$/i.test(schemaUrl))
      return usage("--schema-url must be an http(s) URL");
  } else if (mcpUrl !== undefined) {
    if (mcpUrl === "") return usage("--mcp must not be empty");
    if (positional !== undefined)
      return usage(
        `--mcp names the upstream, so <${spec.positional ?? "argument"}> is not used with it`,
      );
    for (const name of MCP_REFUSED_OPTIONS) {
      if (values[name] !== undefined)
        return usage(
          `--${name} is not used with --mcp: an MCP server has no ${name === "base-url" ? "base URL but its own address" : "tags, and init selects no tool that is not named"}`,
        );
    }
  } else if (command === "operations") {
    for (const name of ["token-env", "keychain"] as const) {
      if (values[name] !== undefined)
        return usage(
          `--${name} is only used with --mcp or --graphql: no credential is sent to read an API description`,
        );
    }
  }
  if (
    spec.positional !== undefined &&
    positional === undefined &&
    mcpUrl === undefined &&
    graphqlUrl === undefined &&
    wsdl === undefined &&
    !spec.checksOwnArguments
  )
    return usage(`<${spec.positional}> is required`);
  const api = values.api;
  const env = deps.env ?? process.env;
  // Without --config and --api, the environment is the configuration. With
  // either, it is not read, and naming an API in both places is refused
  // instead of merged: one place decides what is exposed.
  const envApi = command === "serve" ? envValue(env, API_ENV) : undefined;
  if (envApi !== undefined) {
    const option =
      values.config !== undefined
        ? "--config"
        : api !== undefined
          ? "--api"
          : undefined;
    if (option !== undefined) {
      io.stderr(
        `instant-mcp serve: ${option} and the environment variable ${API_ENV} cannot be used together: ` +
          `a server is configured by ${option === "--config" ? "a file" : "its arguments"} or by the environment, never both. ` +
          `Unset ${API_ENV}, or start without ${option}\n`,
      );
      return 1;
    }
  }
  const fromEnv = envApi !== undefined;
  const manage = command === "serve" && (values.manage ?? false);
  if (manage) {
    // Manager mode writes the file it serves, so it needs to be told where.
    if (api !== undefined || fromEnv)
      return usage(
        `--manage needs --config, the file an approved proposal is written to; it is not used with ${api !== undefined ? "--api" : API_ENV}`,
      );
    // A dialog with a person and a changing tool list need one connected
    // client, which the HTTP transport, a server per request, does not have.
    if (values.transport !== undefined && values.transport !== "stdio")
      return usage("--manage serves over stdio only");
  }
  if (command === "serve" && api !== undefined) {
    if (values.config !== undefined)
      return usage("--api and --config cannot be used together");
    if (api === "") return usage("--api must not be empty");
    // Everything that decides exposure is in the arguments, and there is no
    // server.auth to protect an HTTP listener.
    if (values.transport !== undefined && values.transport !== "stdio")
      return usage(
        "--api serves over stdio only; serving over http needs a configuration file",
      );
    for (const name of ["host", "port"] as const) {
      if (values[name] !== undefined)
        return usage(`--${name} is not used with --api`);
    }
  } else if (fromEnv) {
    for (const name of API_ONLY_OPTIONS) {
      if (values[name] !== undefined)
        return usage(
          `--${name} is only used with --api; with ${API_ENV}, the variables say it`,
        );
    }
  } else if (
    spec.options.includes("config") &&
    !spec.checksOwnArguments &&
    (values.config === undefined || values.config === "")
  ) {
    return usage(
      command === "serve"
        ? `--config or --api is required, or the environment variable ${API_ENV}`
        : "--config is required",
    );
  } else if (command === "serve") {
    for (const name of API_ONLY_OPTIONS) {
      // With --manage it is the operator's one way to allow a local API.
      if (manage && name === "allow-private-network") continue;
      if (values[name] !== undefined)
        return usage(
          `--${name} is only used with --api${name === "allow-private-network" ? " or --manage" : ""}`,
        );
    }
  }

  let maxDocumentBytes: number | undefined;
  const rawMax = values["max-document-bytes"];
  if (rawMax !== undefined) {
    maxDocumentBytes = /^[0-9]+$/.test(rawMax) ? Number(rawMax) : NaN;
    if (
      !Number.isSafeInteger(maxDocumentBytes) ||
      maxDocumentBytes < 1 ||
      maxDocumentBytes > MAX_DOCUMENT_BYTES_LIMIT
    ) {
      return usage(
        `--max-document-bytes must be an integer from 1 to ${MAX_DOCUMENT_BYTES_LIMIT}`,
      );
    }
  }

  let maxToolTokens = DEFAULT_MAX_TOOL_TOKENS;
  const rawToolTokens = values["max-tool-tokens"];
  if (rawToolTokens !== undefined) {
    maxToolTokens = /^[0-9]{1,9}$/.test(rawToolTokens)
      ? Number(rawToolTokens)
      : NaN;
    if (!(maxToolTokens >= 1 && maxToolTokens <= MAX_TOOL_TOKENS_LIMIT))
      return usage(
        `--max-tool-tokens must be an integer from 1 to ${MAX_TOOL_TOKENS_LIMIT}`,
      );
  }

  const logFile = values["log-file"];
  if (logFile === "") return usage("--log-file must not be empty");
  let logMaxBytes = DEFAULT_LOG_MAX_BYTES;
  const rawLogMax = values["log-max-bytes"];
  if (rawLogMax !== undefined) {
    if (logFile === undefined)
      return usage("--log-max-bytes is only used with --log-file");
    logMaxBytes = /^[0-9]{1,12}$/.test(rawLogMax) ? Number(rawLogMax) : NaN;
    if (!(logMaxBytes >= MIN_LOG_MAX_BYTES && logMaxBytes <= MAX_LOG_MAX_BYTES))
      return usage(
        `--log-max-bytes must be an integer from ${MIN_LOG_MAX_BYTES} to ${MAX_LOG_MAX_BYTES}`,
      );
  }

  const transport = values.transport;
  if (transport !== undefined && !isServerTransport(transport))
    return usage("--transport must be stdio or http");
  if (values.host === "") return usage("--host must not be empty");
  let port: number | undefined;
  if (values.port !== undefined) {
    port = parsePort(values.port);
    if (port === undefined)
      return usage(`--port must be an integer from 0 to ${MAX_PORT}`);
  }

  if (command === "import") {
    if (!isImportFormat(positional))
      return usage(`<format> is required: one of ${IMPORT_FORMATS.join(", ")}`);
    const file = rest[1];
    if (file === undefined || file === "") return usage("<file> is required");
    if (values.out === "") return usage("--out must not be empty");
    if (positional === "curl" && values.host !== undefined)
      return usage("--host is not used with curl: a command has one host");
    if (positional === "har" && values.host !== undefined)
      return usage("--host is not used with har: use --origin");
    if (positional !== "har" && values.origin !== undefined)
      return usage("--origin is only used with har");
    const origin = parseOrigin(values.origin ?? "");
    if (positional === "har" && origin === undefined)
      return usage(
        "--origin is required with har: the API's scheme and host, and no path, such as https://api.example.com",
      );
    const hosts = values.host?.split(",").map((host) => host.trim());
    return importCommand(
      {
        format: positional,
        file,
        ...(values.out !== undefined && { out: values.out }),
        force: values.force ?? false,
        ...(hosts !== undefined && { hosts }),
        ...(origin !== undefined && { origin }),
        ...(maxDocumentBytes !== undefined && { maxDocumentBytes }),
        json,
      },
      io,
      deps,
    );
  }

  if (command === "token") {
    io.stdout(`${generateToken()}\n`);
    return 0;
  }

  if (command === "store") {
    if (positional === undefined)
      return usage(`<action> is required: one of ${STORE_ACTIONS.join(", ")}`);
    if (!isStoreAction(positional))
      return usage(
        `unknown action '${positional}'; the actions are ${STORE_ACTIONS.join(", ")}`,
      );
    if (positional === "key") {
      const other = Object.keys(values)[0];
      if (other !== undefined) return usage(`store key takes no --${other}`);
    } else if (values.config === undefined || values.config === "") {
      return usage("--config is required");
    }
    if (positional === "delete" && values.owner === undefined)
      return usage("--owner is required");
    if (positional !== "delete" && values.owner !== undefined)
      return usage("--owner is only used with store delete");
    return storeCommand(
      {
        action: positional,
        ...(values.config !== undefined && { config: values.config }),
        ...(values.owner !== undefined && { owner: values.owner }),
      },
      io,
      deps,
    );
  }

  if (command === "auth") {
    // Loaded here: no other command, and no server in another mode, reads
    // the code of per-person sign-in.
    const { AUTH_ACTIONS, authCommand, isAuthAction } =
      await import("./auth.js");
    if (positional === undefined)
      return usage(`<action> is required: one of ${AUTH_ACTIONS.join(", ")}`);
    if (!isAuthAction(positional))
      return usage(
        `unknown action '${positional}'; the actions are ${AUTH_ACTIONS.join(", ")}`,
      );
    const subject = rest[1];
    if (positional === "remove") {
      if (subject === undefined || subject === "")
        return usage("<subject> is required, as auth list prints it");
    } else if (subject !== undefined) {
      return usage(`auth ${positional} takes no <subject>`);
    }
    if (values.now !== undefined && positional !== "rotate-key")
      return usage("--now is only used with auth rotate-key");
    if (values["no-browser"] !== undefined && positional !== "login")
      return usage("--no-browser is only used with auth login");
    if (values.config === undefined || values.config === "")
      return usage("--config is required");
    return authCommand(
      {
        action: positional,
        config: values.config,
        ...(subject !== undefined && { subject }),
        ...(values.now !== undefined && { now: values.now }),
        ...(values["no-browser"] !== undefined && {
          noBrowser: values["no-browser"],
        }),
      },
      io,
      deps,
    );
  }

  if (command === "secret") {
    if (positional === undefined)
      return usage(`<action> is required: one of ${SECRET_ACTIONS.join(", ")}`);
    if (!isSecretAction(positional))
      return usage(
        `unknown action '${positional}'; the actions are ${SECRET_ACTIONS.join(", ")}`,
      );
    const name = rest[1];
    const keyFile = values.key;
    if (keyFile !== undefined && positional !== "set")
      return usage("--key is only used with secret set");
    if (keyFile === "") return usage("--key must name a file");
    if (positional === "list") {
      if (name !== undefined) return usage("secret list takes no <name>");
    } else if (name === undefined) {
      return usage("<name> is required, as <service>/<account>");
    } else if (!isSecretName(name)) {
      // A value given where the name goes is not repeated on the screen.
      return usage(SECRET_NAME_RULE);
    }
    return secretCommand(
      {
        action: positional,
        ...(name !== undefined && { name }),
        ...(keyFile !== undefined && { keyFile }),
      },
      io,
      deps,
    );
  }

  if (command === "install" || command === "uninstall") {
    if (command === "install" && values.list) {
      const other = Object.keys(values).find((name) => name !== "list");
      if (other !== undefined || positional !== undefined)
        return usage("--list takes no other option or argument");
      return listClients(io, deps);
    }
    if (positional === undefined)
      return usage(`<client> is required: one of ${CLIENT_IDS.join(", ")}`);
    if (!isClientId(positional))
      return usage(
        `unknown client '${positional}'; the clients are ${CLIENT_IDS.join(", ")}`,
      );
    const name = values.name;
    if (name !== undefined && !isServerName(name))
      return usage(
        "--name must be 1 to 64 letters, digits, - or _, and start with a letter or digit",
      );
    const dryRun = values["dry-run"] ?? false;
    if (command === "uninstall") {
      if (name === undefined) return usage("--name is required");
      return uninstallCommand({ client: positional, name, dryRun }, io, deps);
    }
    if (values.config === undefined || values.config === "")
      return usage("--config is required");
    return installCommand(
      {
        client: positional,
        config: values.config,
        ...(name !== undefined && { name }),
        dryRun,
        copyEnv: values["copy-env"] ?? false,
        force: values.force ?? false,
      },
      io,
      deps,
    );
  }

  if (command === "connect") {
    const client = values.client;
    if (client !== undefined && !isConnectClientId(client))
      return usage(
        `unknown client '${client}'; the clients are ${CONNECT_CLIENT_IDS.join(", ")}`,
      );
    const name = values.name;
    if (name !== undefined && !isServerName(name))
      return usage(
        "--name must be 1 to 64 letters, digits, - or _, and start with a letter or digit",
      );
    const auth = values.auth;
    if (auth !== undefined && !isAuthMode(auth))
      return usage(`--auth must be one of ${AUTH_MODES.join(", ")}`);
    if (values.config === "") return usage("--config must not be empty");
    if (
      values.config === undefined &&
      values.url === undefined &&
      envValue(env, PUBLIC_URL_ENV) === undefined
    )
      return usage("--config or --url is required");
    return connectCommand(
      {
        ...(client !== undefined && { client }),
        ...(values.config !== undefined && { config: values.config }),
        ...(values.url !== undefined && { url: values.url }),
        ...(auth !== undefined && { auth }),
        ...(name !== undefined && { name }),
        ...(transport !== undefined && { transport }),
      },
      io,
      deps,
    );
  }

  if (command === "presets") return presetsCommand({ json }, io, deps);

  const allowPrivateNetwork = values["allow-private-network"] ?? false;
  // A name in place of a URL or a file is a preset. A file with that name is
  // still read as a file, as it was before there were presets.
  if (
    command === "init" &&
    positional !== undefined &&
    PRESET_NAME.test(positional) &&
    !(await isFile(resolve(deps.cwd ?? process.cwd(), positional)))
  ) {
    if (readPreset(presetsDir(deps), positional) === undefined) {
      const message = unknownPresetMessage(positional, deps);
      io.stderr(`instant-mcp init: ${message}\n`);
      if (json)
        io.stdout(
          failureDocument("init", [{ code: "unknown-preset", message }]),
        );
      return 1;
    }
    // What these decide is written in the preset.
    for (const name of PRESET_REFUSED_OPTIONS) {
      if (values[name] !== undefined)
        return usage(
          `--${name} is not used with a preset: the preset '${positional}' states its own. Edit ${CONFIG_FILE_NAME} after it is written`,
        );
    }
    return initPresetCommand(
      {
        name: positional,
        ...(values.out !== undefined && { out: values.out }),
        force: values.force ?? false,
        dryRun: values["dry-run"] ?? false,
        json,
        allowPrivateNetwork,
        ...(maxDocumentBytes !== undefined && { maxDocumentBytes }),
      },
      io,
      deps,
    );
  }
  // The options that decide what a generated configuration contains: the
  // same for init and for serve --api.
  let baseUrl: string | undefined;
  // A SOAP service's address is kept as written, and checked with the WSDL.
  if (values["base-url"] !== undefined && wsdl === undefined) {
    baseUrl = normalizeBaseUrl(values["base-url"]);
    if (baseUrl === undefined)
      return usage(
        "--base-url must be an http(s) URL without credentials, query, or fragment",
      );
  }
  const tokenEnv = values["token-env"];
  if (tokenEnv !== undefined && !isEnvVarName(tokenEnv))
    return usage(
      "--token-env must be the name of an environment variable (letters, digits, _), not a token",
    );
  const usernameEnv = values["username-env"];
  if (usernameEnv !== undefined) {
    if (!isEnvVarName(usernameEnv))
      return usage(
        "--username-env must be the name of an environment variable (letters, digits, _), not a username",
      );
    if (mcpUrl !== undefined || graphqlUrl !== undefined)
      return usage(
        `--username-env is not used with --${mcpUrl !== undefined ? "mcp" : "graphql"}: the credential is sent as a bearer token`,
      );
    if (
      command === "init" &&
      tokenEnv === undefined &&
      values.keychain === undefined
    )
      return usage(
        "--username-env needs --token-env or --keychain, which names where the password is",
      );
  }
  const keychainEntry = values.keychain;
  if (keychainEntry !== undefined) {
    if (tokenEnv !== undefined)
      return usage(
        "--keychain and --token-env cannot be used together: the credential comes from one place",
      );
    // What was given is not repeated: it may be a token put in the wrong place.
    if (!isSecretName(keychainEntry))
      return usage(
        "--keychain must be the name of a keychain entry, <service>/<account>, such as instant-mcp/github, not a token",
      );
  }
  let maxOperations = DEFAULT_MAX_SELECTED_OPERATIONS;
  const rawLimit = values["max-operations"];
  if (rawLimit !== undefined) {
    maxOperations = /^[0-9]{1,6}$/.test(rawLimit) ? Number(rawLimit) : NaN;
    if (!(maxOperations >= 1 && maxOperations <= DEFAULT_MAX_OPERATIONS))
      return usage(
        `--max-operations must be an integer from 1 to ${DEFAULT_MAX_OPERATIONS}`,
      );
  }
  const operations = (values.operations ?? [])
    .flatMap((list) => list.split(","))
    .map((id) => id.trim())
    .filter((id) => id !== "");
  if (values.operations !== undefined && operations.length === 0)
    return usage("--operations needs at least one operationId");
  const tags = (values.tag ?? []).map((tag) => tag.trim());
  if (tags.includes("")) return usage("--tag must not be empty");
  const build = {
    allowPrivateNetwork,
    ...(maxDocumentBytes !== undefined && { maxDocumentBytes }),
    ...(baseUrl !== undefined && { baseUrl }),
    ...(tokenEnv !== undefined && { tokenEnv }),
    ...(usernameEnv !== undefined && { usernameEnv }),
    ...(keychainEntry !== undefined && { keychain: keychainEntry }),
    operations,
    tags,
    maxOperations,
  };
  if (wsdl !== undefined) {
    // Loaded here, with the XML parser: no other command reads a WSDL.
    const { initSoapCommand, operationsSoapCommand } =
      await import("./soap.js");
    const port = values["soap-port"];
    const source = {
      wsdl,
      importOrigins,
      ...(port !== undefined && { port }),
      allowPrivateNetwork,
      ...(maxDocumentBytes !== undefined && { maxDocumentBytes }),
    };
    const url = values["base-url"];
    return command === "init"
      ? initSoapCommand(
          {
            ...source,
            ...(url !== undefined && { url }),
            ...(tokenEnv !== undefined && { tokenEnv }),
            ...(usernameEnv !== undefined && { usernameEnv }),
            ...(keychainEntry !== undefined && { keychain: keychainEntry }),
            ...(values.out !== undefined && { out: values.out }),
            force: values.force ?? false,
            dryRun: values["dry-run"] ?? false,
            json,
          },
          io,
          deps,
        )
      : operationsSoapCommand({ ...source, json }, io, deps);
  }
  if (graphqlUrl !== undefined) {
    // Loaded here, with the GraphQL library: no other command reads them.
    const { initGraphqlCommand, operationsGraphqlCommand } =
      await import("./graphql.js");
    const schemaUrl = values["schema-url"];
    const source = {
      url: graphqlUrl,
      ...(schemaUrl !== undefined && { schemaUrl }),
      allowPrivateNetwork,
      ...(maxDocumentBytes !== undefined && { maxDocumentBytes }),
      ...(tokenEnv !== undefined && { tokenEnv }),
      ...(keychainEntry !== undefined && { keychain: keychainEntry }),
    };
    return command === "init"
      ? initGraphqlCommand(
          {
            ...source,
            ...(values.out !== undefined && { out: values.out }),
            force: values.force ?? false,
            dryRun: values["dry-run"] ?? false,
            json,
          },
          io,
          deps,
        )
      : operationsGraphqlCommand(
          {
            ...source,
            json,
            ...(values.documents !== undefined && {
              documents: values.documents,
            }),
          },
          io,
          deps,
        );
  }
  if (mcpUrl !== undefined) {
    // Loaded here: no other command reads the code that talks to an MCP
    // server.
    const { initMcpCommand, operationsMcpCommand } = await import("./mcp.js");
    const source = {
      url: mcpUrl,
      allowPrivateNetwork,
      ...(maxDocumentBytes !== undefined && { maxDocumentBytes }),
      ...(tokenEnv !== undefined && { tokenEnv }),
      ...(keychainEntry !== undefined && { keychain: keychainEntry }),
    };
    return command === "init"
      ? initMcpCommand(
          {
            ...source,
            ...(values.out !== undefined && { out: values.out }),
            force: values.force ?? false,
            dryRun: values["dry-run"] ?? false,
            json,
            operations,
          },
          io,
          deps,
        )
      : operationsMcpCommand({ ...source, json }, io, deps);
  }
  if (command === "init") {
    return initCommand(
      {
        ...build,
        source: positional ?? "",
        ...(values.out !== undefined && { out: values.out }),
        force: values.force ?? false,
        dryRun: values["dry-run"] ?? false,
        json,
      },
      io,
      deps,
    );
  }
  if (command === "operations") {
    return operationsCommand(
      {
        source: positional ?? "",
        allowPrivateNetwork,
        ...(maxDocumentBytes !== undefined && { maxDocumentBytes }),
        ...(baseUrl !== undefined && { baseUrl }),
        json,
      },
      io,
      deps,
    );
  }
  if (command === "fetch") {
    return fetchCommand(
      {
        url: positional ?? "",
        ...(values.out !== undefined && { out: values.out }),
        force: values.force ?? false,
        allowPrivateNetwork,
        ...(maxDocumentBytes !== undefined && { maxDocumentBytes }),
        json,
      },
      io,
      deps,
    );
  }
  const configPath = values.config ?? "";
  if (command === "refresh") {
    return refreshCommand(
      {
        config: configPath,
        write: values.write ?? false,
        allowPrivateNetwork,
        ...(maxDocumentBytes !== undefined && { maxDocumentBytes }),
        json,
      },
      io,
      deps,
    );
  }

  if (command === "env") return envCommand({ config: configPath }, io, deps);

  if (command === "stats") {
    const logs = values.log ?? [];
    if (logs.length === 0) return usage("--log is required");
    if (logs.includes("")) return usage("--log must not be empty");
    return statsCommand(
      { config: configPath, logs, json: values.json ?? false },
      io,
      deps,
    );
  }

  // Filled in just before the server starts, so that a command that stops
  // earlier creates no file.
  const logFiles: RotatingLogFile[] = [];
  const logger = stderrLogger(io, logFiles);
  const openLogFile = (): boolean => {
    if (logFile === undefined) return true;
    const path = resolve(deps.cwd ?? process.cwd(), logFile);
    try {
      logFiles.push(
        new RotatingLogFile(path, logMaxBytes, (reason) =>
          io.stderr(
            `instant-mcp serve: warning: a tool call was not written to --log-file: ${reason}. It is on stderr\n`,
          ),
        ),
      );
    } catch (error) {
      if (!(error instanceof LogFileError)) throw error;
      io.stderr(
        `instant-mcp serve: cannot write --log-file ${path}: ${error.message}\n`,
      );
      return false;
    }
    io.stderr(
      `instant-mcp serve: tool calls are also logged to ${path} (moved to ${rotatedPath(path)} at ${logMaxBytes} bytes)\n`,
    );
    return true;
  };
  if (command === "serve" && !fromEnv) {
    // Said once, so that a variable set on a host is not taken to narrow or
    // widen what a file or the arguments expose.
    const ignored = ENV_ONLY_VARIABLES.filter(
      (name) => envValue(env, name) !== undefined,
    );
    if (ignored.length > 0)
      io.stderr(
        `instant-mcp serve: warning: ${ignored.join(", ")} ${ignored.length === 1 ? "is" : "are"} set and not read: ` +
          `with ${api !== undefined ? "--api, the arguments decide" : "--config, the file decides"}\n`,
      );
  }
  let readConfig: () => Promise<ConfigResult>;
  if (api !== undefined || envApi !== undefined) {
    const printConfig = values["print-config"] ?? false;
    let apiArgs: Parameters<typeof prepareApi>[0];
    let serverSettings: RuntimeConfig["server"] | undefined;
    if (api !== undefined) {
      apiArgs = {
        ...build,
        source: api,
        refresh: values.refresh ?? false,
        printConfig,
      };
    } else {
      const read = readServeEnv(env);
      if (!read.ok) {
        io.stderr(`instant-mcp serve: ${read.message}\n`);
        return 1;
      }
      const settings = read.value;
      // The command line wins over the environment.
      maxDocumentBytes ??= settings.maxDocumentBytes;
      serverSettings = settings.server;
      apiArgs = {
        source: settings.source,
        allowPrivateNetwork: settings.allowPrivateNetwork,
        ...(maxDocumentBytes !== undefined && { maxDocumentBytes }),
        ...(settings.baseUrl !== undefined && { baseUrl: settings.baseUrl }),
        operations: settings.operations,
        tags: settings.tags,
        maxOperations: DEFAULT_MAX_SELECTED_OPERATIONS,
        // A host's disk may not persist, so nothing is taken from an
        // earlier start: the description is downloaded now.
        refresh: URL_SCHEME.test(settings.source),
        printConfig: false,
        ...(settings.sha256 !== undefined && {
          expectedSha256: settings.sha256,
        }),
        fromEnv: true,
      };
    }
    const prepared = await prepareApi(apiArgs, deps);
    if (!prepared.ok) {
      io.stderr(`instant-mcp serve: ${prepared.message}\n`);
      return 1;
    }
    const { text, notes } = prepared.value;
    // The generated configuration has no server section: with --api there
    // is nothing to state, and from the environment the variables state it.
    const config: RuntimeConfig =
      serverSettings === undefined
        ? prepared.value.config
        : { ...prepared.value.config, server: serverSettings };
    // stdout carries the configuration or the MCP protocol, so everything
    // else goes to stderr.
    for (const note of notes) io.stderr(`instant-mcp serve: ${note}\n`);
    if (printConfig) {
      io.stdout(text);
      return 0;
    }
    readConfig = () => Promise.resolve({ ok: true, config });
  } else {
    readConfig = () =>
      loadConfig(configPath, {
        env,
        ...(deps.cwd !== undefined && { cwd: deps.cwd }),
      });
  }
  if (manage)
    return serveManaged(
      {
        configPath: resolve(deps.cwd ?? process.cwd(), configPath),
        allowPrivateNetwork,
        ...(maxDocumentBytes !== undefined && { maxDocumentBytes }),
        load: () =>
          load(command, readConfig, io, deps, logger, maxDocumentBytes, true),
        logger,
        openLogFile,
      },
      io,
      deps,
    );
  const loaded = await load(
    command,
    readConfig,
    io,
    deps,
    logger,
    maxDocumentBytes,
  );
  if ("failed" in loaded) {
    if (json) io.stdout(failureDocument(command, loaded.failed));
    return 1;
  }

  if (command !== "serve")
    return validate(loaded, io, maxToolTokens, json, {
      check: values["check-credentials"] ?? false,
      env,
    });

  if (loaded.signingKey?.exposed !== undefined)
    io.stderr(`instant-mcp serve: warning: ${loaded.signingKey.exposed}\n`);

  // The store is opened last before the server starts, and released when
  // it stops, however it stops.
  const settings = loaded.config.server;
  const withStore = async (
    start: (store: FileSecretStore | undefined) => Promise<number>,
  ): Promise<number> => {
    const kept = loaded.config.store;
    if (kept === undefined) return start(undefined);
    const opened = await openServeStore(
      kept,
      io,
      deps,
      sharesStore(loaded.config),
    );
    if (opened === undefined) return 1;
    try {
      return await start(opened.store);
    } finally {
      await opened.close();
    }
  };
  // With api.mcp, the pinned definitions are compared with what the MCP
  // server lists now, once, without waiting: the server starts whether or
  // not the MCP server answers, and a call compares again when it must.
  // What the comparison finds is a warning on stderr. When the server
  // stops, the session the MCP server assigned is ended.
  const running = async (
    store: FileSecretStore | undefined,
    start: () => Promise<number>,
  ): Promise<number> => {
    const { credentials } = loaded.config;
    if (credentials?.type !== ACCOUNT_CREDENTIALS) return answering(start);
    // The loader requires a store with the type.
    if (store === undefined) return 1;
    const notify = (line: string) => io.stderr(`instant-mcp serve: ${line}\n`);
    return serveAccount(
      credentials,
      loaded.config,
      store,
      env,
      notify,
      (account) => {
        const state = runtimeState(loaded.runtime);
        state.storedCredential = account.credentials;
        // The logger redacts them from here on.
        state.secrets.push(...account.credentials.secrets({}));
        return answering(start);
      },
    );
  };
  const answering = async (start: () => Promise<number>): Promise<number> => {
    void loaded.runtime.checkUpstream().catch(() => undefined);
    try {
      return await start();
    } finally {
      await loaded.runtime.close();
    }
  };
  if ((transport ?? settings.transport) === "stdio") {
    // The file cannot say this (the loader requires server.transport: http
    // with the sign-in mode); --transport stdio can.
    if (loaded.config.credentials?.type === PERSON_CREDENTIALS) {
      io.stderr(
        `instant-mcp serve: credentials.type: ${PERSON_CREDENTIALS} needs the HTTP transport: over stdio nobody signs in, so there is no person to call the API as\n`,
      );
      return 1;
    }
    for (const name of ["host", "port"] as const) {
      if (values[name] !== undefined)
        return usage(`--${name} is only used with --transport http`);
    }
    if (!openLogFile()) return 1;
    return withStore((store) => running(store, () => serve(loaded, io, deps)));
  }
  // Read before anything listens. Over stdio there is no caller to
  // authenticate, so server.auth is not read there.
  let auth: InboundAuth | undefined;
  let sharedTokens: readonly string[] = [];
  const signIn =
    settings.auth?.type === UPSTREAM_AUTH ? settings.auth : undefined;
  if (signIn !== undefined) {
    // The authorization server is started further down, with the store.
    try {
      requireUpstreamSecrets(signIn, env);
      if (signIn.tokens.env !== undefined)
        sharedTokens = resolveBearerTokens({ env: signIn.tokens.env }, env);
    } catch (error) {
      if (!(error instanceof InboundAuthError)) throw error;
      io.stderr(`instant-mcp serve: ${error.message}\n`);
      return 1;
    }
  } else if (settings.auth !== undefined) {
    try {
      auth = await resolveInboundAuth(settings.auth, env, (line) =>
        io.stderr(`instant-mcp serve: ${line}\n`),
      );
      // The logger redacts them from here on.
      runtimeState(loaded.runtime).secrets.push(...auth.tokens);
    } catch (error) {
      if (!(error instanceof InboundAuthError)) throw error;
      io.stderr(`instant-mcp serve: ${error.message}\n`);
      return 1;
    }
  }
  // Hosts set PORT; it wins over the file, and --port wins over both.
  if (port === undefined) {
    const hostPort = env["PORT"];
    if (typeof hostPort === "string" && hostPort !== "") {
      port = parsePort(hostPort);
      if (port === undefined) {
        io.stderr(
          `instant-mcp serve: PORT must be an integer from 0 to ${MAX_PORT}\n`,
        );
        return 1;
      }
    }
  }
  if (!openLogFile()) return 1;
  const listen = {
    host: values.host ?? settings.host,
    port: port ?? settings.port,
  };
  return withStore(async (store) => {
    if (signIn === undefined) {
      const shared = sharedAccountWarning(loaded.config, loaded.runtime);
      if (shared !== undefined)
        io.stderr(`instant-mcp serve: warning: ${shared}\n`);
      return running(store, () =>
        serveHttp(loaded, listen, auth, io, deps, fromEnv),
      );
    }
    // The loader requires a store with the mode.
    if (store === undefined) return 1;
    const started = await startSignIn(
      loaded,
      signIn,
      sharedTokens,
      store,
      env,
      io,
    );
    if (started === undefined) return 1;
    try {
      return await serveHttp(
        loaded,
        listen,
        started.auth,
        io,
        deps,
        fromEnv,
        started.routes,
      );
    } finally {
      await started.close();
    }
  });
}

/**
 * Starts the authorization server of per-person sign-in on the store
 * `serve` opened, and gives the runtime each person's own credential. The
 * code of the mode, and the protocol library it uses, are loaded here and
 * by nothing a configuration without the mode runs. Undefined when the
 * server must not start; stderr then says why.
 */
async function startSignIn(
  { runtime }: Loaded,
  auth: UpstreamAuthRef,
  /** Accepted beside the tokens this server issues. May be empty. */
  sharedTokens: readonly string[],
  store: FileSecretStore,
  env: Readonly<Record<string, string | undefined>>,
  io: CliIo,
): Promise<
  | {
      readonly auth: InboundAuth;
      readonly routes: HttpRoutes;
      /** Before the store is closed. */
      readonly close: () => Promise<void>;
    }
  | undefined
> {
  const { AuthorizationServer } = await import("../auth-server/server.js");
  let server;
  try {
    server = await AuthorizationServer.start({
      auth,
      store,
      env,
      apiTitle: runtime.description.title,
      notify: (line) => io.stderr(`instant-mcp serve: ${line}\n`),
    });
  } catch (error) {
    // A store that cannot be written, or a registered client the protocol
    // library refuses. Neither message holds a secret.
    io.stderr(
      `instant-mcp serve: per-person sign-in cannot start: ${
        error instanceof Error ? error.message : "unexpected error"
      }\n`,
    );
    return undefined;
  }
  const state = runtimeState(runtime);
  state.storedCredential = server.credentials;
  // The logger redacts the client secret and the shared tokens from here on.
  state.secrets.push(...server.secrets(), ...sharedTokens);
  const { allow, provider } = auth;
  return {
    auth: {
      tokens: sharedTokens,
      // A shared token names no person, so its caller has no credential at
      // the API: it lists the tools, and each call says so.
      check:
        sharedTokens.length === 0
          ? server.check
          : new SharedTokenOrSignInAuth(sharedTokens, server.check),
      notice:
        `callers of /mcp sign in at ${provider.name} through this server, and each calls the API as themselves; ` +
        `their tokens are kept in the store ${store.path}. Run one instance on a store` +
        (sharedTokens.length === 0
          ? ""
          : sharedTokenNotice(
              sharedTokens.length,
              "can list the tools and not call them",
            )),
      ...(allow.anyone === true && {
        warning: `server.auth.allow.anyone: everyone ${provider.name} signs in is admitted, and gets what the API gives their own account`,
      }),
    },
    routes: server,
    close: () => server.close(),
  };
}

function isServerTransport(value: string): value is ServerTransport {
  return (SERVER_TRANSPORTS as readonly string[]).includes(value);
}

function parsePort(text: string): number | undefined {
  if (!/^[0-9]{1,5}$/.test(text)) return undefined;
  const port = Number(text);
  return port <= MAX_PORT ? port : undefined;
}

interface Loaded {
  readonly config: RuntimeConfig;
  readonly runtime: Runtime;
  /** Only when the configuration signs tokens. */
  readonly signingKey?: CheckedKey;
  /** Only when the configuration reads something from it. */
  readonly keychain?: Keychain;
}

/** Load config, the API description, and the catalog; report failures on stderr. */
async function load(
  command: string,
  readConfig: () => Promise<ConfigResult>,
  io: CliIo,
  deps: CliDeps,
  logger: ToolCallLogger,
  maxDocumentBytes: number | undefined,
  /** `serve --manage`, which is for an API. */
  manage = false,
): Promise<Loaded | { readonly failed: readonly OutputIssue[] }> {
  let mcpUpstream = false;
  let graphqlUpstream = false;
  let soapUpstream = false;
  try {
    const read = await readConfig();
    if (!read.ok) throw new ConfigError(read.source, read.issues);
    const loaded = read.config;
    mcpUpstream = loaded.api.mcp !== undefined;
    graphqlUpstream = loaded.api.graphql !== undefined;
    soapUpstream = loaded.api.soap !== undefined;
    // The command-line flag wins over the configuration file.
    const config: RuntimeConfig =
      maxDocumentBytes === undefined
        ? loaded
        : { ...loaded, api: { ...loaded.api, maxDocumentBytes } };
    // The manager proposes configurations for an API description, and what
    // it serves is not compared with a pin when it starts or ended when it
    // stops.
    if (manage && config.api.mcp !== undefined) {
      const message =
        "a configuration with api.mcp cannot be served with --manage: the manager sets up an API from its description. Run it with serve --config";
      io.stderr(`instant-mcp ${command}: ${message}\n`);
      return { failed: [{ code: "mcp-upstream-not-managed", message }] };
    }
    // Nor is a GraphQL endpoint: its operations are a document the operator
    // wrote, and a builder must not write one.
    if (manage && config.api.graphql !== undefined) {
      const message =
        "a configuration with api.graphql cannot be served with --manage: its operations are the document you wrote, which the manager does not write. Run it with serve --config";
      io.stderr(`instant-mcp ${command}: ${message}\n`);
      return { failed: [{ code: "graphql-upstream-not-managed", message }] };
    }
    if (manage && config.api.soap !== undefined) {
      const message =
        "a configuration with api.soap cannot be served with --manage: the manager sets up an API from its description. Run it with serve --config";
      io.stderr(`instant-mcp ${command}: ${message}\n`);
      return { failed: [{ code: "soap-upstream-not-managed", message }] };
    }
    // Nor calls described by hand: a builder must not write a request.
    if (
      manage &&
      config.api.mcp === undefined &&
      config.api.graphql === undefined &&
      config.api.openapi === undefined
    ) {
      const message =
        "a configuration whose operations have a request cannot be served with --manage: the calls are the ones you wrote, which the manager does not write. Run it with serve --config";
      io.stderr(`instant-mcp ${command}: ${message}\n`);
      return { failed: [{ code: "described-calls-not-managed", message }] };
    }
    // Nor one account's sign-in: a builder must not decide whose account
    // every call acts as, and what it proposes has no store.
    if (manage && config.credentials?.type === ACCOUNT_CREDENTIALS) {
      const message = `a configuration with credentials.type: ${ACCOUNT_CREDENTIALS} cannot be served with --manage. Run it with serve --config`;
      io.stderr(`instant-mcp ${command}: ${message}\n`);
      return { failed: [{ code: "one-account-not-managed", message }] };
    }
    // Nor a login the operator wrote, for the same reasons.
    if (manage && config.credentials?.type === LOGIN_CREDENTIALS) {
      const message = `a configuration with credentials.type: ${LOGIN_CREDENTIALS} cannot be served with --manage. Run it with serve --config`;
      io.stderr(`instant-mcp ${command}: ${message}\n`);
      return { failed: [{ code: "login-not-managed", message }] };
    }
    // A keychain entry is looked for now, as a credential's variable is
    // when the file is read: a server that cannot call the API does not
    // start. Nothing touches a keychain unless the configuration names one.
    const entries = credentialKeychainPlaces(config.credentials);
    const keychain =
      entries.length === 0 ? undefined : (deps.keychain ?? systemKeychain());
    if (keychain !== undefined) {
      const issues: ConfigIssue[] = [];
      for (const { path, name, problem } of entries) {
        const message = await keychainProblem(name, keychain, problem);
        if (message !== undefined) issues.push({ path, message });
      }
      if (issues.length > 0) throw new ConfigError(config.source, issues);
    }
    // So is a private key, wherever it is.
    const signingKey = await checkSigningKey(
      config,
      deps.env ?? process.env,
      keychain,
    );
    // Credentials resolve from the same environment the configuration was
    // checked against, so an injected env is never mixed with process.env.
    // The library refuses the one type that needs the store `serve` opens.
    const build =
      config.credentials?.type === ACCOUNT_CREDENTIALS
        ? createServedRuntime
        : createRuntime;
    const runtime = await build(config, {
      env: deps.env ?? process.env,
      ...(keychain !== undefined && { keychain }),
      logger,
      // With api.mcp: a tool that changed at the MCP server since it was
      // pinned, once for each tool.
      notify: (message) =>
        io.stderr(`instant-mcp ${command}: warning: ${message}\n`),
    });
    for (const warning of runtime.description.warnings) {
      const where =
        warning.operation === undefined ||
        warning.message.includes(warning.operation)
          ? ""
          : ` (${warning.operation})`;
      io.stderr(
        `instant-mcp ${command}: warning: ${warning.message}${where}\n`,
      );
    }
    return {
      config,
      runtime,
      ...(signingKey !== undefined && { signingKey }),
      ...(keychain !== undefined && { keychain }),
    };
  } catch (error) {
    if (error instanceof ConfigError || error instanceof CatalogError) {
      io.stderr(`instant-mcp ${command}: ${error.message}\n`);
      return {
        failed:
          error instanceof ConfigError
            ? configIssues(error)
            : catalogIssues(error),
      };
    }
    if (error instanceof OpenApiLoadError) {
      const message = `cannot load the ${
        graphqlUpstream
          ? "GraphQL schema snapshot or document"
          : soapUpstream
            ? "snapshot of the WSDL"
            : mcpUpstream
              ? "snapshot of the MCP server's tools"
              : "OpenAPI document"
      }: ${error.message}`;
      io.stderr(`instant-mcp ${command}: ${message}\n`);
      return { failed: [{ code: error.code, message }] };
    }
    throw error;
  }
}

/**
 * What `validate --check-credentials` found, as one line and as fields.
 * Four types have something to ask. With `login` one sign-in is made and
 * its tokens are dropped. With `oauth2-client-credentials` and
 * `oauth2-jwt-bearer` a token is requested as a tool call would request it,
 * and dropped. With `oauth2-refresh-token` the sign-in is renewed, and the
 * result stored.
 */
async function checkCredentials(
  { config, signingKey, keychain }: Loaded,
  env: Readonly<Record<string, string | undefined>>,
  notify: (line: string) => void,
): Promise<
  | { readonly line: string; readonly fields: Record<string, unknown> }
  | { readonly failed: string }
> {
  const ref = config.credentials;
  if (ref === undefined)
    return {
      line: "Credentials: none to check (the configuration has no credentials section)",
      fields: { checked: false },
    };
  if (ref.type === PERSON_CREDENTIALS)
    return {
      line: "Credentials: each person's own token, obtained when they sign in. There is nothing to check before someone does",
      fields: { type: ref.type, checked: false },
    };
  if (ref.type === ACCOUNT_CREDENTIALS) {
    const failed = await checkAccount(ref, config, env, notify);
    if (failed !== undefined) return { failed };
    return {
      line: `Credentials: the sign-in at ${ref.provider.name} was renewed, and the new tokens are in the store`,
      fields: { type: ref.type, checked: true, provider: ref.provider.name },
    };
  }
  if (ref.type === LOGIN_CREDENTIALS) {
    const provider = credentialProviderFor(ref, env, keychain, {
      http: config.http,
      api: config.api,
    });
    const answer = await provider.resolve({
      signal: AbortSignal.timeout(config.http.timeoutMs),
    });
    if ("unavailable" in answer) return { failed: unavailableMessage(answer) };
    const line = "Credentials: the login gave every token. It was one sign-in";
    const fields = { type: ref.type, checked: true };
    if (ref.logout === undefined || !(provider instanceof LoginProvider))
      return { line: `${line}, and the tokens are dropped`, fields };
    await provider.close();
    const { logoutStatus } = provider;
    return {
      line: `${line}, and the logout ${
        logoutStatus === undefined
          ? "got no answer"
          : `answered ${logoutStatus}`
      }${
        logoutStatus !== undefined && logoutStatus < 400
          ? ""
          : ", so the session may not have ended"
      }`,
      fields: { ...fields, logoutStatus: logoutStatus ?? null },
    };
  }
  if (ref.type === SIGNED_JWT) {
    if (signingKey !== undefined) await trySigning(signingKey);
    return {
      line: "Credentials: a token was signed, and not sent. Whether the API accepts it shows when a tool is called",
      fields: { type: ref.type, checked: false },
    };
  }
  if (ref.type === BASIC_CREDENTIALS || ref.type === WSS_USERNAME_CREDENTIALS)
    return {
      line: "Credentials: the username and the password are there. They are sent as they are, so there is nothing more to check without calling the API",
      fields: { type: ref.type, checked: false },
    };
  if (ref.type === AWS_CREDENTIALS)
    return {
      line: `Credentials: the AWS keys are there, to sign requests for ${ref.service} in ${ref.region}. Whether AWS accepts them shows at the first call`,
      fields: { type: ref.type, checked: false },
    };
  if (ref.type === DIGEST_CREDENTIALS)
    return {
      line: "Credentials: the username and the password are there. Whether the API accepts them shows at the first call: HTTP Digest answers a challenge of the API",
      fields: { type: ref.type, checked: false },
    };
  if (ref.type === TOGETHER_CREDENTIALS)
    return {
      line: `Credentials: all ${ref.all.length} are there. Their values are sent as they are, so there is nothing more to check without calling the API`,
      fields: { type: ref.type, checked: false },
    };
  if (ref.type !== OAUTH_CLIENT_CREDENTIALS && ref.type !== OAUTH_JWT_BEARER)
    return {
      line:
        ref.keychain !== undefined
          ? `Credentials: read from the keychain entry ${ref.keychain}. Its value is sent as it is, so there is nothing more to check without calling the API`
          : `Credentials: ${ref.env} is set. Its value is sent as it is, so there is nothing more to check without calling the API`,
      fields: { type: ref.type, checked: false },
    };
  const endpoint = new URL(ref.tokenUrl);
  const where = `${endpoint.origin}${endpoint.pathname}`;
  const answer = await credentialProviderFor(ref, env, keychain, {
    http: config.http,
  }).resolve({ signal: AbortSignal.timeout(config.http.timeoutMs) });
  if ("unavailable" in answer) return { failed: unavailableMessage(answer) };
  return {
    line: `Credentials: the token endpoint ${where} gave an access token`,
    fields: { type: ref.type, checked: true, tokenUrl: where },
  };
}

async function validate(
  loaded: Loaded,
  io: CliIo,
  maxToolTokens: number,
  json: boolean,
  credentials: {
    readonly check: boolean;
    readonly env: Readonly<Record<string, string | undefined>>;
  },
): Promise<number> {
  const { config, runtime, signingKey } = loaded;
  const size = toolListSize(runtime.tools);
  const modes = modeCosts(runtime.catalog, runtime.exposure, config.tools);
  const summary = {
    source: config.source,
    description: runtime.description,
    baseUrl:
      config.api.soap !== undefined
        ? config.api.soap.url
        : config.api.graphql !== undefined
          ? config.api.graphql.url
          : config.api.mcp !== undefined
            ? config.api.mcp.url
            : config.api.baseUrl,
    catalog: runtime.catalog,
    size,
    exposure: runtime.exposure,
    modes,
  };
  // The fields validate --json has always had, in the format every command
  // with --json shares.
  const out = new CommandOutput("validate", io, json);
  out.set(summaryJson(summary, maxToolTokens));
  out.warnLoad(runtime.description);
  if (signingKey !== undefined)
    out.set({ signingKey: signingKeyFields(signingKey) });
  let credentialLine: string | undefined;
  if (credentials.check) {
    const checked = await checkCredentials(loaded, credentials.env, (line) =>
      io.stderr(`instant-mcp validate: ${line}\n`),
    );
    if ("failed" in checked)
      return out.fail("credential-unavailable", checked.failed);
    out.set({ credentials: checked.fields });
    credentialLine = checked.line;
  }
  out.text([
    ...summaryLines(summary),
    ...(signingKey === undefined ? [] : [signingKeyLine(signingKey)]),
    ...(credentialLine === undefined ? [] : [credentialLine]),
  ]);
  const warning = toolListWarning(size, maxToolTokens, "--max-tool-tokens");
  if (warning !== undefined) {
    out.warn({ code: "tool-list-too-large", message: warning });
    io.stderr(`instant-mcp validate: warning: ${warning}\n`);
    // The other way to shrink the list, when it would.
    const search = modes.find((m) => m.mode === "search" && !m.inUse)?.size;
    if (search !== undefined && search.approxTokens < size.approxTokens)
      io.stderr(
        `instant-mcp validate: with tools.mode: search the list would be ${search.tools} tool(s), about ${search.approxTokens} tokens\n`,
      );
  }
  // Loaded with the XML parser, so only for such a configuration.
  const soapPaths =
    config.api.soap === undefined
      ? undefined
      : (await import("../soap/source.js")).answerCanMatch;
  for (const line of responsePathWarnings(
    config,
    runtime.description,
    soapPaths,
  )) {
    out.warn({ code: "response-path-unmatched", message: line });
    io.stderr(`instant-mcp validate: warning: ${line}\n`);
  }
  for (const { code, message } of describedCallWarnings(config)) {
    out.warn({ code, message });
    io.stderr(`instant-mcp validate: warning: ${message}\n`);
  }
  if (signingKey?.exposed !== undefined) {
    out.warn({ code: "key-file-exposed", message: signingKey.exposed });
    io.stderr(`instant-mcp validate: warning: ${signingKey.exposed}\n`);
  }
  const inUrl = credentialInUrlWarning(config);
  if (inUrl !== undefined) {
    out.warn({ code: "credential-in-url", message: inUrl });
    io.stderr(`instant-mcp validate: warning: ${inUrl}\n`);
  }
  const shared =
    config.server.transport === "http"
      ? sharedAccountWarning(config, runtime)
      : undefined;
  if (shared !== undefined) {
    out.warn({ code: "shared-account", message: shared });
    io.stderr(`instant-mcp validate: warning: ${shared}\n`);
  }
  const missing = await missingSignInWarning(config, credentials.env);
  if (missing !== undefined) {
    out.warn({ code: "no-sign-in", message: missing });
    io.stderr(`instant-mcp validate: warning: ${missing}\n`);
  }
  for (const line of missingHeaderWarnings(config, runtime.catalog)) {
    out.warn({ code: "header-not-configured", message: line });
    io.stderr(`instant-mcp validate: warning: ${line}\n`);
  }
  return out.end(0);
}

/** In search mode, how many operations are behind the three tools. */
function searchNote(runtime: Runtime): string {
  const { mode, searchable } = runtime.exposure;
  return mode === "search"
    ? ` (search mode: ${searchable.length} operation(s) through call_operation)`
    : "";
}

/** `server.name`, when the configuration sets it. */
function serverName(config: RuntimeConfig): { readonly name?: string } {
  return config.server.name === undefined ? {} : { name: config.server.name };
}

async function serve(
  { config, runtime }: Loaded,
  io: CliIo,
  deps: CliDeps,
): Promise<number> {
  const server = createMcpServer(runtime, {
    ...serverName(config),
    version: readVersion(),
  });
  const adapter = (deps.transport ?? (() => new StdioTransportAdapter()))();
  io.stderr(
    `instant-mcp serve: serving ${runtime.tools.length} tool(s) over stdio${searchNote(runtime)}\n`,
  );
  // A client may stop the server with a signal alone, which would leave the
  // session at the API open.
  const { credentials } = config;
  const logsOut =
    credentials?.type === LOGIN_CREDENTIALS && credentials.logout !== undefined;
  // An adapter that does not serve yet has nothing to close, so a stop that
  // came before would be lost.
  if (logsOut && deps.signal?.aborted) return 0;
  const off = logsOut ? onStop(deps, () => void adapter.close()) : undefined;
  try {
    await adapter.serve(server);
  } finally {
    off?.();
  }
  return 0;
}

/**
 * Calls `stop` at the first SIGTERM, SIGINT or abort of the caller's signal.
 * A second signal ends the process. Gives what takes it back.
 */
function onStop(deps: CliDeps, stop: () => void): () => void {
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  deps.signal?.addEventListener("abort", stop, { once: true });
  if (deps.signal?.aborted) stop();
  return () => {
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
    deps.signal?.removeEventListener("abort", stop);
  };
}

interface ManagedArgs {
  /** Absolute. The file may not exist yet. */
  readonly configPath: string;
  readonly allowPrivateNetwork: boolean;
  readonly maxDocumentBytes?: number;
  readonly load: () => Promise<
    Loaded | { readonly failed: readonly OutputIssue[] }
  >;
  readonly logger: ToolCallLogger;
  readonly openLogFile: () => boolean;
}

/**
 * `serve --manage`: the manager tools, and the tools of the configuration
 * once it exists. Starting without the file is the normal first start.
 */
async function serveManaged(
  args: ManagedArgs,
  io: CliIo,
  deps: CliDeps,
): Promise<number> {
  const { configPath } = args;
  // The name decides how the file is read, so it is checked before a
  // proposal can be made for a file that could never be loaded.
  if (!/\.(ya?ml|json)$/i.test(configPath)) {
    io.stderr(
      "instant-mcp serve: --config must name a .yaml, .yml or .json file: with --manage, an approved proposal is written to it in that format\n",
    );
    return 1;
  }
  let initial: Loaded | undefined;
  if (await exists(configPath)) {
    const loaded = await args.load();
    if ("failed" in loaded) return 1;
    if (loaded.config.server.transport !== "stdio") {
      io.stderr(
        "instant-mcp serve: --manage serves over stdio only, and the configuration has server.transport: http\n",
      );
      return 1;
    }
    const conflict = managerNameConflict(loaded.runtime);
    if (conflict !== undefined) {
      io.stderr(
        `instant-mcp serve: the tool ${conflict} has the name of a manager tool, so the configuration cannot be served with --manage\n`,
      );
      return 1;
    }
    initial = loaded;
  }
  // With a file, loading it has checked the name. With none yet, it is
  // checked here: the manager applies the variable to every configuration it
  // proposes, so a name that is not valid would refuse every proposal.
  const startName = envValue(deps.env ?? process.env, NAME_ENV);
  if (
    initial === undefined &&
    startName !== undefined &&
    !isServerName(startName)
  ) {
    io.stderr(
      `instant-mcp serve: ${NAME_ENV}: must be 1 to 64 letters, digits, '-' or '_', and start with a letter or digit\n`,
    );
    return 1;
  }
  if (!args.openLogFile()) return 1;
  const kept = initial?.config.store;
  const opened =
    kept === undefined ? undefined : await openServeStore(kept, io, deps);
  if (kept !== undefined && opened === undefined) return 1;
  try {
    const server = createManagedServer({
      // The name is given once, when the client connects: a configuration
      // approved later does not rename a running server. With no file yet,
      // the variable that would override its name is all there is.
      ...(initial !== undefined
        ? serverName(initial.config)
        : startName !== undefined && { name: startName }),
      version: readVersion(),
      configPath,
      env: deps.env ?? process.env,
      allowPrivateNetwork: args.allowPrivateNetwork,
      ...(args.maxDocumentBytes !== undefined && {
        maxDocumentBytes: args.maxDocumentBytes,
      }),
      ...(deps.downloadTimeoutMs !== undefined && {
        downloadTimeoutMs: deps.downloadTimeoutMs,
      }),
      notify: (line) => io.stderr(`instant-mcp serve: ${line}\n`),
      ...(initial !== undefined && { initial: initial.runtime }),
      load: async () => {
        const loaded = await args.load();
        if ("failed" in loaded)
          return {
            ok: false,
            code: loaded.failed[0]?.code ?? "failed",
            message: loaded.failed.map((issue) => issue.message).join("; "),
          };
        return { ok: true, value: loaded.runtime };
      },
      logger: args.logger,
    });
    const adapter = (deps.transport ?? (() => new StdioTransportAdapter()))();
    io.stderr(
      `instant-mcp serve: manager mode: serving ${MANAGER_TOOL_NAMES.length} manager tool(s) and ${initial?.runtime.tools.length ?? 0} API tool(s) over stdio; ` +
        `a proposal a person approves is written to ${configPath}${initial === undefined ? ", which does not exist yet" : ""}\n`,
    );
    await adapter.serve(server);
    return 0;
  } finally {
    await opened?.close();
  }
}

async function serveHttp(
  { config, runtime }: Loaded,
  listen: { readonly host: string; readonly port: number },
  auth: InboundAuth | undefined,
  io: CliIo,
  deps: CliDeps,
  /** Configured from the environment: there is no file to point to. */
  fromEnv: boolean,
  /** The paths of the authorization server, with per-person sign-in. */
  routes?: HttpRoutes,
): Promise<number> {
  const version = readVersion();
  const cors = config.server.cors;
  const adapter = new HttpTransportAdapter({
    createServer: () => {
      // An OAuth access token differs per request. It is redacted like a
      // shared token, should a caller put it in a tool call.
      const token = currentRequestToken();
      const redact = [
        ...(auth?.tokens ?? []),
        ...(token === undefined ? [] : [token]),
      ];
      return createMcpServer(runtime, {
        ...serverName(config),
        version,
        ...(redact.length > 0 && { redact }),
      });
    },
    info: { version, toolCount: runtime.tools.length },
    host: listen.host,
    port: listen.port,
    ...(auth !== undefined && { auth: auth.check }),
    ...(routes !== undefined && { routes }),
    refuseWrite: (toolName) => runtime.refuseWrite(toolName),
    callerRefused: () => runtime.callerRefused(),
    ...(cors !== undefined && { corsOrigins: cors.allowedOrigins }),
    requestTimeoutMs: requestTimeoutFor(config),
  });
  let url: string;
  try {
    url = await adapter.listen();
  } catch (error) {
    if (!(error instanceof HttpListenError)) throw error;
    io.stderr(
      `instant-mcp serve: ${error.message}${
        fromEnv && error instanceof BindRefusedError
          ? ` From the environment, that is ${DEFAULT_SERVER_TOKEN_ENV}, or ${OAUTH_ISSUER_ENV} and ${OAUTH_AUDIENCE_ENV}.`
          : ""
      }\n`,
    );
    return 1;
  }
  io.stderr(
    `instant-mcp serve: serving ${runtime.tools.length} tool(s) over http at ${url}${searchNote(runtime)}\n`,
  );
  // The address clients are given, when a proxy or a host puts another one
  // in front of this listener.
  const env = deps.env ?? process.env;
  const announced = Object.hasOwn(env, PUBLIC_URL_ENV)
    ? env[PUBLIC_URL_ENV]
    : undefined;
  let reached: string | undefined;
  if (announced !== undefined && announced !== "") {
    reached = publicUrl(announced);
    io.stderr(
      reached === undefined
        ? `instant-mcp serve: warning: ${PUBLIC_URL_ENV} is not an http(s) URL and is ignored\n`
        : `instant-mcp serve: clients reach it at ${reached} (${PUBLIC_URL_ENV})\n`,
    );
  }
  // The command names the address of this server as it runs: --port, PORT,
  // --transport and a port of 0 are not in the configuration. The
  // authentication is, and connect reads it from there.
  const connectUrl =
    reached ??
    (config.server.auth?.type === "oauth"
      ? publicUrl(config.server.auth.resource)
      : config.server.auth?.type === UPSTREAM_AUTH
        ? publicUrl(config.server.auth.publicUrl)
        : undefined) ??
    reachableUrl(url);
  // To a client, signing in at this server is OAuth like any other.
  const configured = config.server.auth?.type ?? "none";
  const authMode = configured === UPSTREAM_AUTH ? "oauth" : configured;
  io.stderr(
    `instant-mcp serve: for the steps to add it to a client, run: ${commandLine(
      fromEnv
        ? [
            "instant-mcp",
            "connect",
            "--url",
            connectUrl,
            ...(authMode === "none" ? [] : ["--auth", authMode]),
          ]
        : [
            "instant-mcp",
            "connect",
            "--config",
            config.source,
            "--url",
            connectUrl,
          ],
      deps.platform ?? process.platform,
    )}\n`,
  );
  if (auth !== undefined) io.stderr(`instant-mcp serve: ${auth.notice}\n`);
  if (auth?.warning !== undefined)
    io.stderr(`instant-mcp serve: ${auth.warning}\n`);
  if (auth?.waiting !== undefined)
    io.stderr(`instant-mcp serve: warning: ${auth.waiting}\n`);
  if (cors !== undefined) {
    io.stderr(
      `instant-mcp serve: browser pages on ${cors.allowedOrigins.join(", ")} may call /mcp\n`,
    );
    // Without a token, the listed pages are all that stands between a
    // visitor's browser and the tools.
    if (auth === undefined)
      io.stderr(
        "instant-mcp serve: no server.auth: any script on those pages can call every tool on this machine without a token\n",
      );
  }

  let closing: Promise<number> | undefined;
  const stop = () => {
    if (closing !== undefined) return;
    io.stderr("instant-mcp serve: shutting down\n");
    closing = adapter.close();
  };
  const off = onStop(deps, stop);
  try {
    await adapter.closed();
  } finally {
    off();
  }
  const cutOff = (await closing) ?? 0;
  if (cutOff > 0)
    io.stderr(
      `instant-mcp serve: closed ${cutOff} request(s) that did not finish in time\n`,
    );
  return 0;
}

/**
 * One JSON line per tool call on stderr, and in each of `files` (the
 * --log-file, once it is open). The runtime hands over entries that carry
 * no secret and no body: the inbound tokens and the request's own access
 * token are already replaced (see `redactingLogger`). Over HTTP the line
 * also carries the id of the request and, with OAuth, the subject of the
 * caller's token.
 */
function stderrLogger(
  io: CliIo,
  files: readonly RotatingLogFile[],
): ToolCallLogger {
  return {
    log(entry) {
      const line = `${JSON.stringify({ event: "tool-call", ...entry })}\n`;
      io.stderr(line);
      // The same line, so the file can be read in place of stderr.
      for (const file of files) file.write(line);
    },
  };
}
