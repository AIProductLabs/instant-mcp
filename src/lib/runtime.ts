// Library entry: the runtime (see docs/library.md). The same wiring `serve`
// uses: configuration -> description -> catalog -> policy -> executor.
import { PERSON_CREDENTIALS, type RuntimeConfig } from "../config/index.js";
import {
  credentialProviderFor,
  type CredentialProvider,
} from "../executor/index.js";
import type { Keychain } from "../keychain/index.js";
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
   * A description `loadApiDescription` or `loadToolSnapshot` returned, to
   * use in place of the file `config.api.openapi` or `config.api.mcp.tools`
   * names. That file is then not read, and `api.source.sha256` is not
   * checked: pass `sha256` to `loadApiDescription` for that.
   */
  readonly description?: ApiDescription<Operation>;
}

/** What this package keeps about a runtime it made. */
export interface RuntimeState {
  readonly config: RuntimeConfig;
  /** Inbound tokens, redacted from every log entry. Filled in by whatever accepts them. */
  readonly secrets: string[];
  /**
   * With `credentials.type: person`: the provider of each person's own
   * upstream token, set by the server of per-person sign-in once it has
   * opened the store. Until then a call has no credential.
   */
  personCredential?: CredentialProvider;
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
 * Rejects with `OpenApiLoadError` when the description cannot be loaded and
 * with `CatalogError` when the configuration cannot be applied to it.
 */
export async function createRuntime(
  config: RuntimeConfig,
  options: CreateRuntimeOptions = {},
): Promise<Runtime> {
  const { description, logger } = options;
  if (description !== undefined) assertLoaded(description);
  const secrets: string[] = [];
  const state: RuntimeState = { config, secrets };
  const runtime = await wireRuntime({
    config,
    ...(description !== undefined && {
      source: { load: () => Promise.resolve(description) },
    }),
    ...(config.credentials !== undefined && {
      credentialProvider:
        config.credentials.type === PERSON_CREDENTIALS
          ? personCredential(
              state,
              credentialProviderFor(config.credentials, options.env ?? {}),
            )
          : credentialProviderFor(
              config.credentials,
              options.env ?? {},
              options.keychain,
              { http: config.http },
            ),
    }),
    ...(logger !== undefined && {
      logger: redactingLogger((entry) => logger.log(entry), secrets),
    }),
  });
  states.set(runtime, state);
  return runtime;
}

/**
 * The credential of a runtime in per-person sign-in: whatever provider the
 * server gave its state, asked at each call, and `none` (no credential, and
 * the call says so) for as long as there is none.
 */
function personCredential(
  state: RuntimeState,
  none: CredentialProvider,
): CredentialProvider {
  const now = () => state.personCredential ?? none;
  return {
    resolve: (context) => now().resolve(context),
    invalidate: (context) =>
      now().invalidate?.(context) ?? Promise.resolve(false),
    secrets: (context) => now().secrets(context),
  };
}
