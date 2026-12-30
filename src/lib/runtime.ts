// Library entry: the runtime (see docs/library.md). The same wiring `serve`
// uses: configuration -> description -> catalog -> policy -> executor.
import {
  ACCOUNT_CREDENTIALS,
  ConfigError,
  PERSON_CREDENTIALS,
  type McpUpstreamSettings,
  type RuntimeConfig,
} from "../config/index.js";
import {
  credentialProviderFor,
  type CredentialProvider,
} from "../executor/index.js";
import type { Keychain } from "../keychain/index.js";
import type { UpstreamClient } from "../mcp-upstream/types.js";
import type { ApiDescription, Operation } from "../openapi/index.js";
import {
  createRuntime as wireRuntime,
  type Runtime,
} from "../runtime/index.js";
import { redactingLogger, type ToolCallLogEntry } from "../transport/log.js";
import type { Env } from "./config.js";
import { assertLoaded } from "./description.js";

/** Receives one entry per tool call. Entries hold no secret and no body. */
export interface ToolCallLogger {
  log(entry: ToolCallLogEntry): void;
}

export interface CreateRuntimeOptions {
  /**
   * Where the upstream credential is read from, on every call: the variable
   * `credentials.env` names, or the two an `oauth2-client-credentials`
   * section names. Default: none, and `process.env` is not read,
   * so with a `credentials` section every call answers
   * `credential-unavailable` until an `env` is passed. The object is read
   * when a tool is called, so a value changed in it later is used.
   */
  readonly env?: Env;
  /**
   * The keychain an entry named by `credentials.keychain` is read from,
   * when a tool is called: pass `systemKeychain()` for what the CLI does.
   * Default: none, and no keychain is touched, so with such a section every
   * call answers `credential-unavailable`.
   */
  readonly keychain?: Keychain;
  /** Default: nothing is logged. Nothing is written to stdout or stderr. */
  readonly logger?: ToolCallLogger;
  /**
   * A description `loadApiDescription`, `loadToolSnapshot`,
   * `loadGraphqlOperations` or `loadDescribedOperations` returned, to
   * use in place of the file `config.api.openapi` or `config.api.mcp.tools`
   * names. That file is then not read, and `api.source.sha256` is not
   * checked: pass `sha256` to `loadApiDescription` for that.
   */
  readonly description?: ApiDescription<Operation>;
  /**
   * With `api.mcp`: told, as one line of text, when a tool is found to be
   * defined otherwise by the MCP server than it was pinned (once for each
   * tool; calls to it are then refused with `definition-changed`). The line
   * names the tool and the fields that changed, and holds no text of the
   * MCP server. Default: nothing is told.
   */
  readonly notify?: (message: string) => void;
}

/** What this package keeps about a runtime it made. */
export interface RuntimeState {
  readonly config: RuntimeConfig;
  /** Inbound tokens, redacted from every log entry. Filled in by whatever accepts them. */
  readonly secrets: string[];
  /**
   * With `credentials.type: person` or `oauth2-refresh-token`: the provider
   * of the tokens kept in the store, set by `serve` once it has opened it.
   * Until then a call has no credential.
   */
  storedCredential?: CredentialProvider;
}

const states = new WeakMap<Runtime, RuntimeState>();

/** Not part of the public entry. Throws for a runtime `createRuntime` did not make. */
export function runtimeState(runtime: Runtime): RuntimeState {
  const state = states.get(runtime);
  if (state === undefined)
    throw new TypeError("the runtime must be one createRuntime returned");
  return state;
}

/**
 * Load the API description, build the catalog and wire the executor. The
 * safety rules are the configuration's, as for `serve`: only listed
 * operations, writes only with `allowWrite`, requests only to `api.baseUrl`,
 * and a private address only with `http.allowPrivateNetwork`.
 *
 * With `api.mcp` the tools are those of the snapshot, requests go only to
 * `api.mcp.url`, and nothing is requested here: the MCP server is first
 * contacted when a tool is called. Call `close()` on the runtime when it is
 * no longer used, to end the session the MCP server may have assigned, or
 * to send the logout of `credentials.type: login`.
 *
 * Rejects with `OpenApiLoadError` when the description cannot be loaded,
 * with `CatalogError` when the configuration cannot be applied to it, and
 * with `ConfigError` for `credentials.type: oauth2-refresh-token`, which
 * needs the store that only `instant-mcp serve` opens.
 */
export async function createRuntime(
  config: RuntimeConfig,
  options: CreateRuntimeOptions = {},
): Promise<Runtime> {
  if (config.credentials?.type === ACCOUNT_CREDENTIALS)
    throw new ConfigError(config.source, [
      {
        path: "credentials.type",
        message: `${ACCOUNT_CREDENTIALS} is served by \`instant-mcp serve\` only: the renewed tokens are kept in a store on disk, which a program that uses the library does not open`,
      },
    ]);
  return createServedRuntime(config, options);
}

/**
 * Not part of the public entry: {@link createRuntime} for the CLI, which
 * opens the store and sets {@link RuntimeState.storedCredential}.
 */
export async function createServedRuntime(
  config: RuntimeConfig,
  options: CreateRuntimeOptions = {},
): Promise<Runtime> {
  const { description, logger, notify } = options;
  if (description !== undefined) assertLoaded(description);
  const secrets: string[] = [];
  const state: RuntimeState = { config, secrets };
  const credentialProvider =
    config.credentials === undefined
      ? undefined
      : config.credentials.type === PERSON_CREDENTIALS ||
          config.credentials.type === ACCOUNT_CREDENTIALS
        ? storedCredential(
            state,
            credentialProviderFor(config.credentials, options.env ?? {}),
          )
        : credentialProviderFor(
            config.credentials,
            options.env ?? {},
            options.keychain,
            { http: config.http, api: config.api },
          );
  const runtime = await wireRuntime({
    config,
    ...(description !== undefined && {
      source: { load: () => Promise.resolve(description) },
    }),
    ...(credentialProvider !== undefined && { credentialProvider }),
    ...(config.api.mcp !== undefined && {
      upstreamClient: await upstreamClient(
        config.api.mcp,
        config,
        credentialProvider,
      ),
    }),
    ...(notify !== undefined && { notify }),
    ...(logger !== undefined && {
      logger: redactingLogger((entry) => logger.log(entry), secrets),
    }),
  });
  states.set(runtime, state);
  return runtime;
}

/**
 * The client of the MCP server a configuration names. It makes no request
 * until a tool is called. The client, and the SDK it speaks the protocol
 * with, are loaded only for a configuration that has `api.mcp`.
 */
async function upstreamClient(
  mcp: McpUpstreamSettings,
  config: RuntimeConfig,
  credentialProvider: CredentialProvider | undefined,
): Promise<UpstreamClient> {
  const { McpUpstreamClient } = await import("../transport/upstream/index.js");
  return new McpUpstreamClient({
    url: mcp.url,
    http: config.http,
    ...(credentialProvider !== undefined && { credentialProvider }),
    // What a comparison with the pin may read: what the snapshot may be.
    ...(config.api.maxDocumentBytes !== undefined && {
      maxListBytes: config.api.maxDocumentBytes,
    }),
  });
}

/**
 * A credential that is kept in the store: whatever provider the server
 * gave the runtime's state, asked at each call, and `none` (no credential, and
 * the call says so) for as long as there is none.
 */
function storedCredential(
  state: RuntimeState,
  none: CredentialProvider,
): CredentialProvider {
  const now = () => state.storedCredential ?? none;
  return {
    resolve: (context) => now().resolve(context),
    invalidate: (context) =>
      now().invalidate?.(context) ?? Promise.resolve(false),
    secrets: (context) => now().secrets(context),
  };
}
