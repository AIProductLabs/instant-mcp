/**
 * `credentials.type: oauth2-refresh-token`: one account's sign-in, renewed
 * by the code of per-person sign-in with one fixed subject
 * (specs/316-account-refresh-token). Every call acts as the account.
 */
import type { AccountCredentialsRef } from "../config/index.js";
import type { CredentialUnavailable } from "../executor/index.js";
import type { FileSecretStore } from "../store/index.js";
import { ACCOUNT_SUBJECT, AccountStore } from "./account-store.js";
import { PersonCredentialProvider } from "./credential.js";
import { UpstreamClient } from "./upstream.js";

export interface AccountOptions {
  readonly ref: AccountCredentialsRef;
  /** `http.allowPrivateNetwork`: the provider's address goes by the same rule. */
  readonly allowPrivateNetwork: boolean;
  /** Opened as a shared store. */
  readonly store: FileSecretStore;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** One line for the operator. Never a token or a secret. */
  readonly notify: (line: string) => void;
}

export interface Account {
  readonly credentials: PersonCredentialProvider;
  /**
   * Why there is no token to send or to renew with. Undefined: there is one.
   * Rejects with a `StoreError` when the store cannot be read.
   */
  missing(): Promise<CredentialUnavailable | undefined>;
  /** The client secret and the given token, to redact. */
  secrets(): readonly string[];
}

/** The credential of the account a configuration names. Makes no request. */
export function openAccount(options: AccountOptions): Account {
  const { ref, env } = options;
  const provider = { ...ref.provider, scopes: [], authorizationParams: {} };
  const upstream = new UpstreamClient(
    { provider, allowPrivateNetwork: options.allowPrivateNetwork },
    env,
  );
  // Own keys only, as the configuration's own check reads it.
  const givenToken = () =>
    Object.hasOwn(env, ref.refreshTokenEnv)
      ? env[ref.refreshTokenEnv]
      : undefined;
  const ended = (): CredentialUnavailable => {
    const env = ref.refreshTokenEnv;
    const given = givenToken();
    return given === undefined || given === ""
      ? { unavailable: "env-unset", env }
      : { unavailable: "sign-in-ended", provider: ref.provider.name, env };
  };
  const store = new AccountStore(options.store, { provider, givenToken });
  return {
    credentials: new PersonCredentialProvider({
      store,
      upstream,
      account: ACCOUNT_SUBJECT,
      ended,
      notify: options.notify,
    }),
    missing: async () =>
      (await store.grant()) === undefined ? ended() : undefined,
    secrets: () => {
      const given = givenToken();
      return [
        ...upstream.secrets(),
        ...(given === undefined || given === "" ? [] : [given]),
      ];
    },
  };
}
