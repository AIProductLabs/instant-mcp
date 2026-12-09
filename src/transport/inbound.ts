import type { ServerAuthRef } from "../config/index.js";
import {
  BearerTokenAuth,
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

/**
 * Build the check a `server.auth` section describes. A shared token is read
 * from `env`; for OAuth the issuer's metadata and keys are read now, so a
 * wrong issuer stops startup instead of refusing every caller later. Throws
 * `InboundAuthError` when the check cannot be set up.
 */
export async function resolveInboundAuth(
  ref: ServerAuthRef,
  env: Readonly<Record<string, string | undefined>>,
): Promise<InboundAuth> {
  if (ref.type === "oauth") {
    const check = new OAuthTokenAuth(ref);
    await check.start();
    return {
      tokens: [],
      check,
      notice:
        `callers of /mcp must send an access token from ${ref.issuer}` +
        (ref.writeScopes.length > 0
          ? `; a write tool also needs ${ref.writeScopes.length === 1 ? "scope" : "scopes"} ${ref.writeScopes.join(" ")}`
          : ""),
      // Instant MCP does not check who the person is. Without a required
      // scope the issuer and the audience are all that limit access.
      ...(ref.requiredScopes.length === 0 && {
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
