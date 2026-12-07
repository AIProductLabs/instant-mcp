# Implementation Plan: Inbound authentication for the HTTP transport (static bearer token)

**Branch**: `fv/33-work` | **Date**: 2026-12-06 | **Spec**: [spec.md](spec.md)

## Summary

Add `server.auth` to the configuration, a `BearerTokenAuth` check in `src/transport/auth.ts`, and
an `auth` option on `HttpTransportAdapter`. With the option set, the adapter answers 401 on `/mcp`
unless the request carries a configured token, and it may bind an address that is not loopback.
The CLI reads the tokens from the environment when it starts the HTTP transport and adds a `token`
command. The runtime and the executor are unchanged.

## Technical Context

**Language/Version**: TypeScript 5.9, Node.js ≥ 22.12 (ESM)
**Primary Dependencies**: `node:crypto` (`timingSafeEqual`, `createHash`, `randomBytes`). No new
dependencies.
**Testing**: Vitest. The check and the environment lookup are unit-tested; the adapter is tested
in process; the CLI is tested in process on port 0; the end-to-end test spawns the built CLI on
`0.0.0.0`.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Compliant. Authentication is checked before a request reaches the MCP server; the catalog and policy are unchanged. |
| II. Fixed, validated upstream destinations | Compliant. Unchanged executor. |
| III. Secrets out of config, logs, output | Compliant. The file names environment variables. Tokens are read once at startup; the adapter keeps only their SHA-256 digests, and the CLI keeps the values only to redact them. Error messages name variables, never values. The stderr logger and the MCP server redact the tokens. Inbound and upstream authentication stay separate: the inbound header is never forwarded, and tests assert it. |
| IV. Small internal interfaces | Compliant. The adapter takes one optional `auth` object with a `check(header)` method. |
| V. Portable core on the official SDK | Compliant. The check runs in front of the SDK transport and does not change it. |
| VI. Safety boundaries are tested | Compliant. Each refused form (no header, wrong token, wrong scheme, query string, other header) and each accepted form has a test, as do the minimum length and the loopback rule with and without authentication. |

No deviations.

## Design decisions

- **`env` is a name or a list of names,** normalized to a list. A caller is accepted with the
  value of any listed variable. A listed variable that is unset or empty is skipped, so the second
  variable can stay in the file between rotations; at least one must be set. Skipping only makes
  fewer tokens valid, so it cannot open the server.
- **Tokens are read when `serve` starts the HTTP transport,** not when the configuration loads.
  `validate`, `refresh`, and `serve` over stdio have no caller to authenticate and must work
  without the secret. The configuration schema therefore only checks names.
- **Minimum length is enforced twice:** by `resolveBearerTokens`, whose message names the
  variable, and by the `BearerTokenAuth` constructor, so nothing can build a check with a weak
  token. A token must also be visible ASCII without spaces; otherwise no header could match it.
- **Constant-time comparison.** The presented token and each configured token are hashed with
  SHA-256 and the digests compared with `timingSafeEqual`. Digests have one length, so the length
  of a token is not revealed, and every configured token is compared whether or not an earlier one
  matched.
- **The adapter enforces authentication and the loopback rule together.** `auth` set is the only
  thing that lets `listen` bind a non-loopback address, so nothing that constructs the adapter can
  expose it unauthenticated.
- **The check comes first on `/mcp`:** before the method check and before the body is read. An
  unauthenticated caller learns nothing about the endpoint and cannot make the server read 4 MiB.
  Paths other than `/mcp` and `/healthz` stay 404 for everyone.
- **Only the `Authorization` header is read.** Tokens in URLs end up in proxy logs and browser
  history, so `?token=` and `?access_token=` are ignored rather than accepted.
- **401 responses.** `WWW-Authenticate: Bearer` when no credential was sent and
  `Bearer error="invalid_token"` when one was (RFC 6750). The body is the JSON-RPC error the other
  refusals use, with the fixed message `unauthorized`.
- **`Host` and `Origin` are checked only while bound to loopback.** They exist to stop DNS
  rebinding against an unauthenticated local server. On another address the server is reached by
  a proxy's or a DNS name it cannot know, and every request to `/mcp` needs the token, which a
  page on another site does not have. `/healthz` reveals only the version and tool count.
- **Refused requests are not logged.** Nothing about them is trusted, and a log line per request
  would let anyone fill the log. Logging and rate limiting belong to the proxy in front.
- **Redaction.** The inbound header is never logged or forwarded, so the token can reach output
  only if a caller puts it in a tool call. `createMcpServer` takes `redact` and replaces the
  tokens in tool results and in the unknown-tool error; the CLI's stderr logger replaces them in
  each log line. Both are single choke points, so the executor's own redaction of the upstream
  credential is untouched.
- **Redaction is encoding-aware.** A token may contain any visible ASCII character, so it can
  appear percent-encoded (a path or query argument) or JSON-escaped (a quoted value). Both forms
  are replaced as well as the literal one (`encodedForms`). The log fields are redacted before the
  line is serialized and the path is also checked percent-decoded. A tool name is redacted before
  it is looked up, which is before it is quoted, cut to length, or logged.
- **`instant-mcp token`** prints 32 random bytes as base64url (43 characters) and saves nothing.
- **Startup line.** `serve` prints whether callers must send a token and how many are accepted,
  never a value.
