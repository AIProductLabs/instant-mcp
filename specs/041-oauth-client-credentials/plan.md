# Implementation Plan: Upstream OAuth client credentials as a credential type

**Branch**: `fv/41-work` | **Date**: 2026-12-08 | **Spec**: [spec.md](spec.md)

## Summary

One more implementation of `CredentialProvider` (specs/134-credential-provider), selected by a
third `credentials.type`. The executor does not change its rules: it already asks the provider
per request, redacts what the provider lists, and holds the one-retry-for-a-read rule. The
provider holds the token, the single token request, and the renewal.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Not affected. `init` proposes the section as a comment only; a token endpoint from an untrusted document never becomes live without the operator's edit. |
| II. Fixed, validated upstream destinations | Extended to a second destination, fixed in validated configuration: `tokenUrl`. It is `https` unless `http.allowPrivateNetwork`, is reached through the same `HttpClient` so the address check runs on the connected address, and a redirect is not followed. No tool argument reaches it. |
| III. Secrets out of config, logs, output | The file names two variables. The secret and the token are in memory only, are listed for redaction, and the token endpoint's answer is reduced to a token, a status code, or a fixed reason. The MCP access token is still never forwarded. |
| IV. Provider boundaries | Used as designed: a new provider behind the credential boundary, wired in `credentialProviderFor`. No new public extension point. |
| V. Portable core | Not affected. No dependency; works over stdio. |
| VI. Safety boundaries are tested | Allowed and refused paths for the private-network rule, plain `http`, redirects, redaction, the no-repeat-for-writes rule, and the malformed answers each have a test. |

Retries (Operational Constraints): one repeat, reads only, unchanged. Token requests are bounded
by a five-second minimum interval on the failure paths.

No deviations.

## Design decisions

- **Client authentication is HTTP Basic** (`client_secret_basic`), the method RFC 6749 section
  2.3.1 requires every authorization server to support. Id and secret are form-encoded before
  they are joined, as the RFC says. `client_secret_post` is left out until an API needs it; it
  would be one optional field.
- **The token request is not tied to the call that started it.** Other calls wait for the same
  answer, so it has its own time limit (`http.timeoutMs`) and ignores the caller's signal. Each
  caller stops waiting on its own through the executor's `bounded` wait.
- **`http` on `tokenUrl` follows `server.auth`**: accepted only with the private-network switch,
  which is also what a local token endpoint needs. The check is in the loader because it spans
  two sections.
- **Renewal margin**: 60 seconds, or a tenth of the lifetime if that is less, so a 30-second
  token is still used for 27 seconds. Without `expires_in` the token is used for 60 seconds. If a
  renewal fails while the old token has not expired, the old token is sent.
- **`invalidate` asks for the new token itself** and returns whether one was given, so the
  executor's retry carries it. A token younger than five seconds is not dropped: either another
  call just renewed it, or the API refuses every token and asking again would not help.
- **A third closed reason, `token-endpoint`**, joins `env-unset` and `not-obtained`, with the
  status code or the transport error code. The executor still owns every message, and
  `validate --check-credentials` prints the same one.
- **A changed client id or secret drops the token.** The library reads `env` on every call, so a
  host that rotates the secret gets a token for the new one.
- **`init` keeps `bearer` as the proposal** and adds the client credentials flow beside it. With
  `--token-env`, with `serve --api` and from the environment, the operator has said there is a
  token in one variable, and those paths are unchanged. Without a variable the commented section
  is the new type. The scopes are those the selected operations' `security` names, not every
  scope the flow declares: a token for read operations should not carry the write scopes.
- **A token's life is counted from when it was asked for**, not from when the answer arrived, so
  a slow token endpoint shortens the time a token is used and never extends it past its expiry. A
  token whose life ended before its answer arrived is refused as a failed request, not sent.
- **A token request belongs to the client that started it.** A call whose client id or secret
  differs waits for it to end and asks for its own token.
- **The token endpoint `init` proposes is the one of the scheme the operations name.** Two OAuth
  schemes send the same thing and can have different token endpoints, so the scheme is chosen by
  its key: one every operation that needs a credential names, else no endpoint is proposed.
- **`install` and `connect` take a list of variables**; with one, every message is unchanged.

## Files

- `src/config/schema.ts`, `loader.ts`, `index.ts`; `schema/instant-mcp.v1.schema.json`
- `src/executor/client-credentials.ts` (new), `types.ts`, `defaults.ts`, `executor.ts`, `index.ts`
- `src/runtime/runtime.ts`, `src/lib/runtime.ts`
- `src/cli/run.ts` (`validate --check-credentials`), `install.ts`, `connect.ts`, `serve-env.ts`,
  `init.ts`, `operations.ts`; `src/clients/connect.ts`; `src/init/document.ts`, `render.ts`
- `test/executor/client-credentials.test.ts`, `test/client-credentials.test.ts`,
  `test/serve-env.test.ts`
- `docs/how-to/use-oauth-client-credentials.md` (new), `docs/configuration.md`,
  `docs/architecture.md`, `docs/json-output.md`, `docs/roadmap.md`, `README.md`, and the how-to
  pages that name the credential types
