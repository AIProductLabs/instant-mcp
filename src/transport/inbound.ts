import {
  UPSTREAM_AUTH,
  type ServerAuthRef,
  type UpstreamAuthRef,
} from "../config/index.js";
import {
  BearerTokenAuth,
  InboundAuthError,
  resolveBearerTokens,
  type InboundAuthenticator,
} from "./auth.js";
import { OAuthTokenAuth } from "./oauth.js";

/** The check on callers of /mcp, and the shared tokens it accepts, if any. */
export interface InboundAuth {
  /** Shared secrets, to redact. Empty for OAuth. */
  readonly tokens: readonly string[];
  readonly check: InboundAuthenticator;
  /** For the operator, once the server listens. Never contains a secret. */
  readonly notice: string;
  /** Said after the notice when the check is wider than it may look. */
  readonly warning?: string;
}

type Env = Readonly<Record<string, string | undefined>>;

/**
 * What `upstream` mode reads from the environment at startup, besides the
 * store's key, which the store checks when it is opened: the secret of the
 * client registered at the provider. Throws `InboundAuthError` when the
 * variable has no value. The message names the variable, never a value.
 */
export function requireUpstreamSecrets(ref: UpstreamAuthRef, env: Env): void {
  const name = ref.provider.clientSecretEnv;
  // Own keys only, as for every other secret.
  const value: unknown = Object.hasOwn(env, name) ? env[name] : undefined;
  if (typeof value !== "string" || value === "")
    throw new InboundAuthError(
      `server.auth.provider.clientSecretEnv: environment variable ${name} is not set`,
    );
}

/**
 * Build the check a `server.auth` section describes. A shared token is read
 * from `env`; for OAuth the issuer's metadata and keys are read now, so a
 * wrong issuer stops startup instead of refusing every caller later. Throws
 * `InboundAuthError` when the check cannot be set up.
 */
export async function resolveInboundAuth(
  ref: ServerAuthRef,
  env: Env,
): Promise<InboundAuth> {
  if (ref.type === UPSTREAM_AUTH) {
    requireUpstreamSecrets(ref, env);
    // The mode keeps a store on disk, serves pages and runs as one
    // instance: `instant-mcp serve` starts its authorization server
    // (src/auth-server) with the store it opened. A handler made from the
    // library, and the Lambda entry, answer a request and keep nothing, so
    // the mode stays closed there.
    throw new InboundAuthError(
      `server.auth.type: ${UPSTREAM_AUTH} is served by \`instant-mcp serve\` only: per-person sign-in keeps a store on disk and runs as one instance, which a request handler or a function does not`,
    );
  }
  if (ref.type === "oauth") {
    const check = new OAuthTokenAuth(ref);
    await check.start();
    const { allow } = ref;
    const limited = allow !== undefined && allow.anyone !== true;
    return {
      tokens: [],
      check,
      notice:
        `callers of /mcp must send an access token from ${ref.issuer}` +
        (ref.writeScopes.length > 0
          ? `; a write tool also needs ${ref.writeScopes.length === 1 ? "scope" : "scopes"} ${ref.writeScopes.join(" ")}`
          : "") +
        (limited ? ", and only those server.auth.allow admits are served" : ""),
      // Without `allow` nothing here checks who the person is, and without a
      // required scope the issuer and the audience are all that limit access.
      ...(allow?.anyone === true && {
        warning: `server.auth.allow.anyone: everyone ${ref.issuer} gives a token for ${ref.audience} is admitted; restrict who can sign in at the identity provider`,
      }),
      ...(allow === undefined &&
        ref.requiredScopes.length === 0 && {
          warning: `no requiredScopes: every token ${ref.issuer} issues for ${ref.audience} is accepted; restrict who can sign in at the identity provider`,
        }),
    };
  }
  const tokens = resolveBearerTokens(ref, env);
  return {
    tokens,
    check: new BearerTokenAuth(tokens),
    notice: `callers of /mcp must send a bearer token (${tokens.length} accepted)`,
  };
}
