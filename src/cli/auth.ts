import { PersonStore, type UpstreamGrant } from "../auth-server/store.js";
import {
  describeUpstreamProblem,
  UpstreamClient,
  type UpstreamProblem,
} from "../auth-server/upstream.js";
import {
  ACCOUNT_CREDENTIALS,
  ConfigError,
  LocalFileConfigProvider,
  UPSTREAM_AUTH,
  type RuntimeConfig,
} from "../config/index.js";
import { FileSecretStore, readStoreKeys, StoreError } from "../store/index.js";
import {
  ACCOUNT_ACTIONS,
  accountAuthCommand,
  type AccountAction,
} from "./account-auth.js";
import type { CliDeps, CliIo } from "./run.js";
import { exact, time, unusedMs } from "./store.js";

export const AUTH_ACTIONS = [
  ...ACCOUNT_ACTIONS,
  "list",
  "remove",
  "rotate-key",
] as const;
export type AuthAction = (typeof AUTH_ACTIONS)[number];

export function isAuthAction(value: string): value is AuthAction {
  return (AUTH_ACTIONS as readonly string[]).includes(value);
}

export interface AuthArgs {
  readonly action: AuthAction;
  readonly config: string;
  /** `remove`: whom. */
  readonly subject?: string;
  /** `rotate-key`: withdraw the old key at once. */
  readonly now?: boolean;
  /** `login`: do not start a browser. */
  readonly noBrowser?: boolean;
}

function isAccountAction(action: AuthAction): action is AccountAction {
  return (ACCOUNT_ACTIONS as readonly string[]).includes(action);
}

const MINUTE_MS = 60_000;

function table(rows: readonly (readonly string[])[]): string[] {
  const widths = rows.reduce<number[]>(
    (acc, row) => row.map((cell, i) => Math.max(acc[i] ?? 0, cell.length)),
    [],
  );
  return rows.map((row) =>
    row
      .map((cell, i) => cell.padEnd(widths[i] ?? 0))
      .join("  ")
      .trimEnd(),
  );
}

/**
 * `instant-mcp auth <action>`. `login`, `status` and `logout` are for one
 * account's sign-in (./account-auth.ts). The others are who has signed in,
 * removing one of them, and replacing the key that signs access tokens, for
 * a configuration with `server.auth.type: upstream`. Each works with or without a server running
 * on the same store; a running server sees a change at its next request. No
 * action prints a token or a key.
 */
export async function authCommand(
  args: AuthArgs,
  io: CliIo,
  deps: CliDeps,
): Promise<number> {
  const fail = (message: string) => {
    io.stderr(`instant-mcp auth ${args.action}: ${message}\n`);
    return 1;
  };
  const env = deps.env ?? process.env;
  let config: RuntimeConfig;
  try {
    config = await new LocalFileConfigProvider({
      path: args.config,
      env,
      ...(deps.cwd !== undefined && { cwd: deps.cwd }),
      // Nothing is called, and no credential's value is needed.
      requireCredentialEnv: false,
    }).load();
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return fail(error.message);
  }
  const { credentials } = config;
  if (isAccountAction(args.action)) {
    if (credentials?.type !== ACCOUNT_CREDENTIALS)
      return fail(
        `${config.source} does not use one account's sign-in (credentials.type: ${ACCOUNT_CREDENTIALS})${
          config.server.auth?.type === UPSTREAM_AUTH
            ? ". With per-person sign-in each person signs in from their own client; `instant-mcp auth list` shows who has"
            : ", so there is nobody to sign in"
        }`,
      );
    return accountAuthCommand(
      {
        action: args.action,
        ...(args.noBrowser !== undefined && { noBrowser: args.noBrowser }),
      },
      config,
      credentials,
      io,
      deps,
    );
  }
  const auth = config.server.auth;
  const settings = config.store;
  if (auth?.type !== UPSTREAM_AUTH || settings === undefined)
    return fail(
      `${config.source} does not use per-person sign-in (server.auth.type: ${UPSTREAM_AUTH}), so there is nobody to list and no signing key${
        credentials?.type === ACCOUNT_CREDENTIALS
          ? ". For its one account use auth login, status or logout"
          : ""
      }`,
    );

  let store: FileSecretStore | undefined;
  try {
    // Subjects and keys are encrypted, so every action needs the key.
    const keys = readStoreKeys(settings.keyEnv, env);
    store = await FileSecretStore.open({
      path: settings.path,
      keys,
      unusedMs: unusedMs(settings),
      // A server may be running on this store.
      shared: true,
      // Listing takes no lock and writes nothing.
      readOnly: args.action === "list",
    });
    if (args.action !== "list") {
      // A key that is not the store's would be written beside the one that
      // is, and the server reads with one of them.
      const lost = store
        .unreadable()
        .filter((unreadable) => unreadable.code === "unknown-key");
      if (lost.length > 0)
        return fail(
          `${lost.length} record(s) in the store ${store.path} were encrypted with a key that is not in store.keyEnv (key id ${[
            ...new Set(lost.map((unreadable) => unreadable.record.keyId)),
          ].join(
            ", ",
          )}), so nothing was changed. Set the variable that holds that key`,
        );
    }
    const people = new PersonStore(store);

    if (args.action === "list") {
      if (!store.existed) {
        io.stdout(
          `Store ${store.path}: the file does not exist yet; nobody has signed in\n`,
        );
        return 0;
      }
      const { people: found, unreadable } = await people.people();
      const lines = [`Store ${store.path}: ${found.length} person(s)`];
      if (found.length > 0)
        lines.push(
          "",
          ...table([
            ["SUBJECT", "SIGNED IN", "LAST USED", "SIGN-INS"],
            ...found.map((person) => [
              exact(person.subject),
              time(person.signedInAt),
              time(person.lastUsedAt),
              String(person.signIns),
            ]),
          ]),
        );
      if (unreadable > 0)
        lines.push(
          "",
          `${unreadable} more record(s) of a person do not decrypt with the key(s) set: \`instant-mcp store list\` shows which key each needs`,
        );
      io.stdout(`${lines.join("\n")}\n`);
      return 0;
    }

    if (args.action === "remove") {
      const subject = args.subject ?? "";
      const upstream = new UpstreamClient(auth, env);
      // The refresh token when there is one: ending it ends the grant.
      const revoke = (grant: UpstreamGrant) =>
        grant.refreshToken !== undefined
          ? upstream.revoke(grant.refreshToken, "refresh_token")
          : upstream.revoke(grant.accessToken, "access_token");
      // Revoked first, so that tokens are not deleted here and left working
      // at the provider by a command that stopped half way.
      let revoked:
        | {
            readonly grant: UpstreamGrant;
            readonly result: true | UpstreamProblem;
          }
        | undefined;
      if (upstream.canRevoke) {
        let kept: UpstreamGrant | undefined;
        try {
          kept = await people.grant(subject);
        } catch (error) {
          // A record that cannot be read is removed all the same.
          if (!(error instanceof StoreError)) throw error;
        }
        if (kept !== undefined)
          revoked = { grant: kept, result: await revoke(kept) };
      }
      const removed = await people.removePerson(subject);
      if (removed === undefined)
        return fail(
          `nobody with the subject ${exact(subject)} has anything in ${store.path}; \`instant-mcp auth list\` prints the subjects`,
        );
      const lines = [
        `Removed ${exact(subject)} from ${store.path}: ${
          removed.grant === undefined
            ? "no upstream tokens were kept"
            : "their upstream tokens are deleted"
        }, and ${removed.signIns} sign-in(s) ended.`,
        "A running server refuses their next request.",
      ];
      if (removed.grant !== undefined) {
        const { name } = auth.provider;
        const until =
          "work there until they expire, or until the grant is revoked at the provider.";
        if (!upstream.canRevoke) {
          // The configuration names no endpoint to revoke them at.
          lines.push(`The tokens were not revoked at ${name}: they ${until}`);
        } else {
          // A renewal between the two steps stored other tokens: those are
          // the ones that were deleted, and the ones to revoke.
          const result =
            revoked !== undefined &&
            revoked.grant.accessToken === removed.grant.accessToken &&
            revoked.grant.refreshToken === removed.grant.refreshToken
              ? revoked.result
              : await revoke(removed.grant);
          lines.push(
            result === true
              ? `The tokens were revoked at ${name}.`
              : `The tokens were not revoked at ${name}: ${describeUpstreamProblem(result, name)}. They ${until}`,
          );
        }
      }
      lines.push(
        "This does not stop them signing in again: take them off server.auth.allow for that.",
      );
      io.stdout(`${lines.join("\n")}\n`);
      return 0;
    }

    const at = Date.now();
    const lifetime = auth.tokens.accessTokenMinutes * MINUTE_MS;
    const { current, kept, withdrawn } = await people.rotateSigningKey(
      args.now ? at : at + lifetime,
    );
    const lines = [
      `New signing key ${current.kid} in ${store.path}. A running server signs with it from its next request.`,
    ];
    for (const key of kept)
      lines.push(
        `Key ${key.kid} is published until ${time(key.withdrawAt ?? at)}, so access tokens it signed work until they expire.`,
      );
    if (withdrawn > 0)
      lines.push(
        `${withdrawn} key(s) withdrawn at once: every access token they signed is refused from the server's next request.` +
          " Clients get a new one with their refresh token.",
      );
    io.stdout(`${lines.join("\n")}\n`);
    return 0;
  } catch (error) {
    if (!(error instanceof StoreError)) throw error;
    return fail(error.message);
  } finally {
    await store?.close();
  }
}
