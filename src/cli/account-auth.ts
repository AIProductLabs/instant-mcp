// `instant-mcp auth login`, `status` and `logout`: one account's sign-in
// (`credentials.type: oauth2-refresh-token`,
// specs/316-account-refresh-token). No action prints a token, a code or a
// secret.
import { once } from "node:events";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import {
  AccountStore,
  type EndedAccount,
} from "../auth-server/account-store.js";
import {
  LoopbackError,
  openLoopback,
  type Loopback,
} from "../auth-server/loopback.js";
import {
  describeUpstreamProblem,
  UpstreamClient,
  type UpstreamProblem,
  type UpstreamTokens,
} from "../auth-server/upstream.js";
import {
  credentialEnvPlaces,
  type AccountCredentialsRef,
  type RuntimeConfig,
} from "../config/index.js";
import { FileSecretStore, readStoreKeys, StoreError } from "../store/index.js";
import { openBrowser } from "./browser.js";
import type { CliDeps, CliIo } from "./run.js";
import { exact, time, unusedMs } from "./store.js";

export const ACCOUNT_ACTIONS = ["login", "status", "logout"] as const;
export type AccountAction = (typeof ACCOUNT_ACTIONS)[number];

export interface AccountAuthArgs {
  readonly action: AccountAction;
  /** `login`: print the address, and take the one the browser ended at. */
  readonly noBrowser?: boolean;
}

/** How long a person has to sign in. */
export const SIGN_IN_MS = 5 * 60_000;
/** How long storing a new sign-in is tried, and how often. */
export const STORE_WAIT_MS = 30_000;
const STORE_RETRY_MS = 1_000;

const SETTINGS = {
  network: "http.allowPrivateNetwork",
  provider: "credentials.provider",
};

/** Limits, for tests. */
export interface AccountAuthLimits {
  readonly signInMs?: number;
  readonly storeWaitMs?: number;
  readonly storeRetryMs?: number;
}

type Env = Readonly<Record<string, string | undefined>>;

function valueOf(env: Env, name: string | undefined): string | undefined {
  // Own keys only, as the configuration's own check reads it.
  const value =
    name !== undefined && Object.hasOwn(env, name) ? env[name] : undefined;
  return value === "" ? undefined : value;
}

/** A failure that is reported as it is. */
class Failure extends Error {}

export async function accountAuthCommand(
  args: AccountAuthArgs,
  config: RuntimeConfig,
  ref: AccountCredentialsRef,
  io: CliIo,
  deps: CliDeps,
  limits: AccountAuthLimits = {},
): Promise<number> {
  const fail = (message: string) => {
    io.stderr(`instant-mcp auth ${args.action}: ${message}\n`);
    return 1;
  };
  const env = deps.env ?? process.env;
  const settings = config.store;
  // The loader requires one with the type.
  if (settings === undefined) return fail(`${config.source} has no store`);
  if (args.action === "login" && ref.refreshTokenEnv !== undefined)
    return fail(
      `the configuration takes the refresh token from ${ref.refreshTokenEnv} (credentials.refreshTokenEnv). Remove that line to sign in here, or put a new token in the variable`,
    );
  const { clientSecretEnv } = ref.provider;
  if (
    args.action === "login" &&
    clientSecretEnv !== undefined &&
    valueOf(env, clientSecretEnv) === undefined
  )
    return fail(
      `environment variable ${clientSecretEnv} is not set (credentials.provider.clientSecretEnv)`,
    );
  let store: FileSecretStore | undefined;
  try {
    store = await FileSecretStore.open({
      path: settings.path,
      keys: readStoreKeys(settings.keyEnv, env),
      unusedMs: unusedMs(settings),
      // A server may be running on this store.
      shared: true,
      readOnly: args.action === "status",
    });
    // A record under another key would be passed over as if it were not
    // there, and one written beside it with this key.
    if (store.unreadable().some(({ code }) => code === "unknown-key"))
      return fail(
        `the store ${store.path} has records that were encrypted with a key that is not in store.keyEnv. Nothing was changed. Set the variable that holds that key`,
      );
    const context: Context = {
      config,
      ref,
      env,
      io,
      deps,
      limits,
      path: store.path,
      account: new AccountStore(store, {
        provider: ref.provider,
        givenToken: () => valueOf(env, ref.refreshTokenEnv),
      }),
    };
    const lines =
      args.action === "login"
        ? await login(context, args.noBrowser ?? false)
        : args.action === "status"
          ? await status(context)
          : await logout(context);
    io.stdout(`${lines.join("\n")}\n`);
    return 0;
  } catch (error) {
    if (
      error instanceof StoreError ||
      error instanceof LoopbackError ||
      error instanceof Failure
    )
      return fail(error.message);
    throw error;
  } finally {
    await store?.close();
  }
}

interface Context {
  readonly config: RuntimeConfig;
  readonly ref: AccountCredentialsRef;
  readonly env: Env;
  readonly io: CliIo;
  readonly deps: CliDeps;
  readonly limits: AccountAuthLimits;
  readonly path: string;
  readonly account: AccountStore;
}

function clientFor(
  { config, ref, env }: Context,
  redirectUri?: string,
): UpstreamClient {
  return new UpstreamClient(
    {
      provider: ref.provider,
      allowPrivateNetwork: config.http.allowPrivateNetwork,
      ...(redirectUri !== undefined && { redirectUri }),
    },
    env,
  );
}

async function login(
  context: Context,
  noBrowser: boolean,
): Promise<readonly string[]> {
  const { ref, limits, path, account } = context;
  const { provider } = ref;
  const { name } = provider;
  // What would fail after the person signed in is looked at before.
  await account.checkWritable();

  const loopback = await openLoopback(provider.redirectUri).catch(
    (error: unknown) => {
      if (
        error instanceof LoopbackError &&
        error.code === "EADDRINUSE" &&
        provider.redirectUri !== undefined
      )
        throw new Failure(
          `${error.message}: another program uses the port of credentials.provider.redirectUri. Stop it, or register another port at ${name}`,
        );
      throw error;
    },
  );
  let signedIn: { readonly tokens: UpstreamTokens; readonly account?: string };
  try {
    signedIn = await signIn(context, loopback, noBrowser);
  } finally {
    await loopback.close();
  }
  const { refreshToken } = signedIn.tokens;
  if (refreshToken === undefined)
    throw new Failure(
      `${name} gave no refresh token, so nothing was stored. Usually a scope is missing from credentials.provider.scopes (often offline_access). Google needs credentials.provider.authorizationParams with access_type: offline and prompt: consent`,
    );
  // An answer that names no scopes granted what was asked for (RFC 6749, 5.1).
  const scopes = signedIn.tokens.scopes ?? provider.scopes;
  await storeSignIn(
    context,
    () =>
      account.putSignIn(
        { ...signedIn.tokens, refreshToken, scopes },
        signedIn.account,
      ),
    limits,
  );
  return [
    `Signed in at ${name}${signedIn.account === undefined ? "" : ` as account ${exact(signedIn.account)}`}. The sign-in is in ${path}.`,
    `Scopes: ${scopesText(scopes)}`,
    "Every call of a server with this configuration now acts as this account. A running server uses it from its next call.",
  ];
}

function scopesText(scopes: readonly string[]): string {
  return scopes.length === 0 ? "none named" : scopes.map(exact).join(", ");
}

/** The person's part: the page, and the answer that comes back from it. */
async function signIn(
  context: Context,
  loopback: Loopback,
  noBrowser: boolean,
): Promise<{ readonly tokens: UpstreamTokens; readonly account?: string }> {
  const { config, ref, env, io, deps, limits } = context;
  const { provider } = ref;
  const { name } = provider;
  const failed = (problem: UpstreamProblem) =>
    new Failure(
      `${describeUpstreamProblem(problem, name, SETTINGS)}. Nothing was stored`,
    );
  const upstream = clientFor(context, loopback.redirectUri);
  const started = await upstream.begin();
  if ("problem" in started) throw failed(started);
  const answer = loopback.answer(started.state);

  const say = (text: string) => io.stderr(`${text}\n`);
  let opened = false;
  if (!noBrowser) {
    // The browser gets none of the secrets this configuration names.
    const secret = new Set([
      ...credentialEnvPlaces(ref).map((place) => place.name),
      ...(config.store?.keyEnv ?? []),
    ]);
    const visible = Object.fromEntries(
      Object.entries(env).filter(([key]) => !secret.has(key)),
    );
    opened = await (deps.openBrowser ?? openBrowser)(started.url, visible);
  }
  if (opened)
    say(
      `Sign in at ${name} in the browser window that opened. If none did, stop this command and run it with --no-browser.`,
    );
  else
    say(
      [
        ...(noBrowser ? [] : ["No browser could be started here.", ""]),
        `Open this address in a browser and sign in at ${name}:`,
        "",
        started.url,
        "",
        "If the browser then shows an error page, because it runs on another computer, copy the address it ended at, paste it here and press Enter.",
      ].join("\n"),
    );

  const stop = new AbortController();
  const signal = AbortSignal.any([
    stop.signal,
    ...(deps.signal === undefined ? [] : [deps.signal]),
  ]);
  try {
    if (!opened) void readPasted(loopback, deps.stdin, say, signal);
    const query = await Promise.race([
      answer,
      sleep(limits.signInMs ?? SIGN_IN_MS, "late" as const, { signal }).catch(
        () => "stopped" as const,
      ),
    ]);
    if (query === "stopped")
      throw new Failure("stopped before anyone signed in. Nothing was stored");
    if (query === "late")
      throw new Failure(
        "nobody signed in within five minutes. Nothing was stored",
      );
    if (provider.identity === undefined) {
      const tokens = await upstream.exchange(query, started);
      if ("problem" in tokens) throw failed(tokens);
      return { tokens };
    }
    const person = await upstream.complete(query, started);
    if ("problem" in person) throw failed(person);
    return { tokens: person.tokens, account: person.subject };
  } finally {
    stop.abort();
  }
}

/** Reads lines until one is the address that is waited for. Never rejects. */
async function readPasted(
  loopback: Loopback,
  from: CliDeps["stdin"],
  say: (text: string) => void,
  signal: AbortSignal,
): Promise<void> {
  const input = from === undefined ? process.stdin : Readable.from(from);
  const lines = createInterface({ input, terminal: false });
  // An input that ends or fails leaves the listener waiting.
  input.on("error", () => lines.close());
  lines.on("line", (line) => {
    if (line.trim() === "") return;
    // What was pasted is not repeated: it can hold a code.
    const wrong = loopback.paste(line);
    if (wrong === "address")
      say(
        `That is not the address the sign-in ends at. It begins with ${loopback.redirectUri}`,
      );
    else if (wrong === "state")
      say(
        "That address is from another sign-in. Use the one this sign-in ended at.",
      );
  });
  if (!signal.aborted) await once(signal, "abort");
  lines.close();
  // Otherwise the process waits for the terminal.
  input.destroy();
}

/**
 * There is no later call that could store it, so it is tried until it
 * works, for a while.
 */
async function storeSignIn(
  { io, ref }: Context,
  put: () => Promise<void>,
  { storeWaitMs = STORE_WAIT_MS, storeRetryMs = STORE_RETRY_MS },
): Promise<void> {
  for (let waited = 0; ; waited += storeRetryMs) {
    try {
      return await put();
    } catch (error) {
      if (!(error instanceof StoreError)) throw error;
      if (waited >= storeWaitMs)
        throw new Failure(
          `${error.message}. You signed in at ${ref.provider.name}, but the sign-in could not be stored and is lost. Make the store writable and sign in again`,
        );
      if (waited === 0)
        io.stderr(
          `instant-mcp auth login: ${error.message}. Trying again for ${Math.ceil(storeWaitMs / 1000)} seconds: stopping now would lose the sign-in\n`,
        );
      await sleep(storeRetryMs);
    }
  }
}

async function status(context: Context): Promise<readonly string[]> {
  const { ref, env, account, path } = context;
  const { name } = ref.provider;
  const variable = ref.refreshTokenEnv;
  const { signIn, next } = await account.status();
  const lines: string[] = [];
  if (signIn === undefined) lines.push(`No sign-in at ${name} in ${path}.`);
  else {
    lines.push(
      `Signed in at ${name}. The sign-in is in ${path}.`,
      `Account: ${signIn.account === undefined ? "not known (credentials.provider.identity is not set, or was not when the sign-in began)" : exact(signIn.account)}`,
      `Since: ${signIn.since === undefined ? "not known" : time(signIn.since)}`,
      `Scopes: ${scopesText(signIn.scopes)}`,
      `Access token: ${
        signIn.expiresAt === undefined
          ? `${name} did not say when it expires`
          : signIn.expiresAt > Date.now()
            ? `expires at ${time(signIn.expiresAt)}, and is renewed before that by a call`
            : `expired at ${time(signIn.expiresAt)}. The next call renews it`
      }`,
    );
  }
  if (next === "given")
    lines.push(
      `The token in ${variable} was not used yet. The next call uses it${signIn === undefined ? "" : " in place of this sign-in"}.`,
    );
  else if (next === "refused")
    lines.push(
      `${name} no longer accepts the token in ${variable}, so every call fails. Put a new refresh token in it and restart the server.`,
    );
  else if (next === "logout")
    lines.push(
      `instant-mcp auth logout ended the token in ${variable}, so every call fails. Put a new refresh token in it and restart the server.`,
    );
  else if (variable !== undefined && valueOf(env, variable) === undefined)
    lines.push(
      `${variable} is not set here, so this does not say what a server that has it does.`,
    );
  else if (next === "nothing")
    lines.push('Run "instant-mcp auth login" for this configuration.');
  return lines;
}

async function logout(context: Context): Promise<readonly string[]> {
  const { ref, env, account, path } = context;
  const { name } = ref.provider;
  const variable = ref.refreshTokenEnv;
  const given = valueOf(env, variable);
  if (variable !== undefined && given === undefined) {
    // A server that has the variable would begin again with its token.
    const { given: startedFrom } = (await account.grant()) ?? {};
    if (startedFrom === undefined)
      throw new Failure(
        `environment variable ${variable} is not set here, and its token has to be ended too: a server that has it would use it again. Nothing was changed. Set it to the value the server has and run this again`,
      );
  }
  // Ended here first. Where that cannot be written nothing changes.
  const ended = await account.logout(given);
  const lines: string[] = [];
  if (ended.refreshToken !== undefined)
    lines.push(`The sign-in at ${name} is deleted from ${path}.`);
  if (ended.other)
    lines.push(
      `A sign-in for another provider or client is deleted from ${path}. It was not revoked there.`,
    );
  if (variable !== undefined)
    lines.push(
      `No server on this store sends the token of ${variable} again. Another store does not know of that. Remove the variable where it is set.`,
    );
  if (ended.refreshToken === undefined && ended.given === undefined) {
    if (!ended.other) lines.push(`There was no sign-in at ${name} in ${path}.`);
    return lines;
  }
  lines.push(await revoke(context, ended));
  return lines;
}

/** Revokes what was ended here, and says whether anything is left to do at the provider. */
async function revoke(
  context: Context,
  { refreshToken, given }: EndedAccount,
): Promise<string> {
  const { name } = context.ref.provider;
  const left = `The access can still work there: end it in your account at ${name}.`;
  const upstream = clientFor(context);
  if (!upstream.canRevoke)
    return `Nothing was revoked at ${name}: credentials.provider.revocationEndpoint is not set. ${left}`;
  // Both when they differ: a provider may leave the first token valid after
  // it was replaced.
  const tokens = new Set(
    [refreshToken, given].filter((token) => token !== undefined),
  );
  let problem: UpstreamProblem | undefined;
  for (const token of tokens) {
    const result = await upstream.revoke(token, "refresh_token");
    if (result !== true) problem ??= result;
  }
  return problem === undefined
    ? `The access was revoked at ${name}.`
    : `The access was not revoked at ${name}, or only in part: ${describeUpstreamProblem(problem, name, SETTINGS)}. ${left}`;
}
