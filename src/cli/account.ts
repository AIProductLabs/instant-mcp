// The parts of `serve`, `validate` and `refresh` for one account's sign-in
// (`credentials.type: oauth2-refresh-token`,
// specs/316-account-refresh-token). The code that renews it is loaded here
// and by nothing a configuration without the type runs.
import type { Account } from "../auth-server/account.js";
import { commandLine } from "../clients/shared.js";
import {
  ACCOUNT_CREDENTIALS,
  LOGIN_CREDENTIALS,
  credentialKeychainPlaces,
  UPSTREAM_AUTH,
  type AccountCredentialsRef,
  type CredentialsRef,
  type HttpSettings,
  type RuntimeConfig,
} from "../config/index.js";
import {
  credentialProviderFor,
  unavailableMessage,
  type CredentialProvider,
} from "../executor/index.js";
import { systemKeychain } from "../keychain/index.js";
import type { Runtime } from "../runtime/index.js";
import { FileSecretStore, readStoreKeys, StoreError } from "../store/index.js";
import type { CliDeps } from "./run.js";
import { unusedMs } from "./store.js";

type Env = Readonly<Record<string, string | undefined>>;

/** How long `validate --check-credentials` tries to store what it was given. */
const STORE_WAIT_MS = 30_000;

/** Runs `use` with the account's credential, on a store that is open. */
export async function withAccount<T>(
  ref: AccountCredentialsRef,
  http: Pick<HttpSettings, "allowPrivateNetwork">,
  store: FileSecretStore,
  env: Env,
  notify: (line: string) => void,
  use: (account: Account) => Promise<T>,
): Promise<T> {
  const { openAccount } = await import("../auth-server/account.js");
  const account = openAccount({
    ref,
    allowPrivateNetwork: http.allowPrivateNetwork,
    store,
    env,
    notify,
  });
  try {
    return await use(account);
  } finally {
    // Before the store is closed: a renewal may still have to be stored.
    await account.credentials.close();
  }
}

/** As {@link withAccount}, for a command that opens the store itself. Rejects with a `StoreError`. */
async function withStoredAccount<T>(
  ref: AccountCredentialsRef,
  config: RuntimeConfig,
  http: Pick<HttpSettings, "allowPrivateNetwork">,
  env: Env,
  notify: (line: string) => void,
  use: (account: Account) => Promise<T>,
): Promise<T> {
  const settings = config.store;
  // The loader requires a store with the type.
  if (settings === undefined) throw new StoreError("io", "there is no store");
  const keys = readStoreKeys(settings.keyEnv, env);
  const store = await FileSecretStore.open({
    path: settings.path,
    keys,
    unusedMs: unusedMs(settings),
    // A server may be running on this store.
    shared: true,
  });
  try {
    // Nothing is sent when what the store has cannot be read: the answer
    // would be written beside it, with another key.
    if (store.unreadable().some(({ code }) => code === "unknown-key"))
      throw new StoreError(
        "unknown-key",
        `the store ${store.path} has records that were encrypted with a key that is not in store.keyEnv, so nothing was requested. Set the variable that holds that key`,
      );
    return await withAccount(ref, http, store, env, notify, use);
  } finally {
    await store.close();
  }
}

/** What `validate` and `serve` say when the server is reached over HTTP. */
export function sharedAccountWarning(
  config: RuntimeConfig,
  runtime: Runtime,
): string | undefined {
  const ref = config.credentials;
  if (ref?.type !== ACCOUNT_CREDENTIALS && ref?.type !== LOGIN_CREDENTIALS)
    return undefined;
  const writes = runtime.catalog.tools.filter(
    ({ operation }) => operation.isWrite,
  ).length;
  const also =
    writes === 0
      ? ""
      : `, also in the ${writes} write operation(s) that are allowed`;
  // An API with a login of its own has no sign-in for each person to offer.
  if (ref.type === LOGIN_CREDENTIALS)
    return `every caller acts as the one account that credentials.request signs in${also}`;
  return (
    `every caller acts as the one account that signed in at ${ref.provider.name}${also}` +
    `. For each person's own access use server.auth.type: ${UPSTREAM_AUTH}`
  );
}

/**
 * What `validate` says when a call would find no usable sign-in. A warning:
 * a configuration is also validated where nobody signs in, such as in CI.
 * Undefined also when it cannot be told, without the store's key.
 */
export async function missingSignInWarning(
  config: RuntimeConfig,
  env: Env,
): Promise<string | undefined> {
  const { credentials: ref, store: settings } = config;
  if (ref?.type !== ACCOUNT_CREDENTIALS || settings === undefined)
    return undefined;
  let store: FileSecretStore | undefined;
  try {
    let keys;
    try {
      keys = readStoreKeys(settings.keyEnv, env);
    } catch (error) {
      if (!(error instanceof StoreError)) throw error;
    }
    store = await FileSecretStore.open({
      path: settings.path,
      ...(keys !== undefined && { keys }),
      unusedMs: unusedMs(settings),
      shared: true,
      readOnly: true,
    });
    if (
      store.existed &&
      (keys === undefined ||
        store.unreadable().some(({ code }) => code === "unknown-key"))
    )
      return undefined;
    const { openAccount } = await import("../auth-server/account.js");
    const missing = await openAccount({
      ref,
      allowPrivateNetwork: config.http.allowPrivateNetwork,
      store,
      env,
      notify: () => undefined,
    }).missing();
    return missing === undefined ? undefined : unavailableMessage(missing);
  } catch (error) {
    if (!(error instanceof StoreError)) throw error;
    return undefined;
  } finally {
    await store?.close();
  }
}

/**
 * The command that signs the account in, for what `install` and `connect`
 * print. Undefined when the configuration has nobody to sign in here.
 */
export function signInCommand(
  config: RuntimeConfig,
  platform: NodeJS.Platform,
): string | undefined {
  const ref = config.credentials;
  if (ref?.type !== ACCOUNT_CREDENTIALS || ref.refreshTokenEnv !== undefined)
    return undefined;
  return commandLine(
    ["npx", "instant-mcp", "auth", "login", "--config", config.source],
    platform,
  );
}

/** `serve` on the store it opened: the account's credential for the runtime. */
export async function serveAccount(
  ref: AccountCredentialsRef,
  config: RuntimeConfig,
  store: FileSecretStore,
  env: Env,
  notify: (line: string) => void,
  start: (account: Account) => Promise<number>,
): Promise<number> {
  return withAccount(ref, config.http, store, env, notify, async (account) => {
    // The server starts all the same: an MCP client shows one that stops as
    // broken, without the reason, and each call says what to do.
    try {
      const missing = await account.missing();
      if (missing !== undefined)
        notify(
          `warning: ${unavailableMessage(missing)}. Until then every call fails`,
        );
    } catch (error) {
      if (!(error instanceof StoreError)) throw error;
      notify(
        `warning: the sign-in at ${ref.provider.name} cannot be read: ${error.message}`,
      );
    }
    return start(account);
  });
}

/**
 * `validate --check-credentials`: renews once, as a call would, and stores
 * the result. Dropping it would end the sign-in at a provider that replaces
 * refresh tokens. Undefined: it worked. Otherwise the reason.
 */
export async function checkAccount(
  ref: AccountCredentialsRef,
  config: RuntimeConfig,
  env: Env,
  notify: (line: string) => void,
  storeWaitMs = STORE_WAIT_MS,
): Promise<string | undefined> {
  try {
    const result = await withStoredAccount(
      ref,
      config,
      config.http,
      env,
      notify,
      (account) => account.credentials.renewNow(storeWaitMs),
    );
    if (result === "renewed") return undefined;
    return result === "not-stored"
      ? `${ref.provider.name} gave new tokens, and they could not be stored, so the sign-in may be lost. Make the store writable. If the next check fails, ${
          ref.refreshTokenEnv === undefined
            ? 'run "instant-mcp auth login"'
            : `put a new refresh token in ${ref.refreshTokenEnv}`
        }`
      : unavailableMessage(result);
  } catch (error) {
    if (!(error instanceof StoreError)) throw error;
    return error.message;
  }
}

/**
 * The credential for a command that makes one request of its own, such as
 * `refresh` with an MCP server: any type, one account's sign-in included.
 * Rejects with a `StoreError` when the account's store cannot be opened.
 */
export async function withCredential<T>(
  credentials: CredentialsRef | undefined,
  /** Absent: `credentials` came from the command line, not from a file. */
  config: RuntimeConfig | undefined,
  http: HttpSettings,
  notify: (line: string) => void,
  deps: CliDeps,
  use: (provider: CredentialProvider | undefined) => Promise<T>,
): Promise<T> {
  const env = deps.env ?? process.env;
  if (credentials === undefined) return use(undefined);
  if (credentials.type === ACCOUNT_CREDENTIALS && config !== undefined)
    return withStoredAccount(credentials, config, http, env, notify, (a) =>
      use(a.credentials),
    );
  return use(
    credentialProviderFor(
      credentials,
      env,
      credentialKeychainPlaces(credentials).length === 0
        ? undefined
        : (deps.keychain ?? systemKeychain()),
      { http, ...(config !== undefined && { api: config.api }) },
    ),
  );
}
