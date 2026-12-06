# Implementation Plan: Bounded API executor with argument validation and origin pinning

**Branch**: `fv/6-work` | **Date**: 2026-12-06 | **Spec**: [spec.md](spec.md)

## Summary

Implement `src/executor`: argument schema and validation, request building with origin pinning,
a default `node:http` client with connect-time destination checks, credential, cache, and logger
interfaces with simple defaults, and response mapping to MCP tool results. Extend `src/openapi` to
carry parameter `style`/`explode`.

## Technical Context

**Language/Version**: TypeScript 5.9, Node.js ≥ 22.12 (ESM)
**Primary Dependencies**: `ajv` 8 (new; JSON Schema 2020-12 validation). No HTTP library:
`node:http`/`node:https` with a custom `lookup` so the checked address is the connected address.
**Testing**: Vitest; executor tests run a local HTTP server on 127.0.0.1 with
`allowPrivateNetwork: true`, and separate tests assert it is blocked when that is false.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Not enforced here. The executor runs what it is given; the allowlist and write policy are in `src/catalog`/`src/policy` (#5) and run before it. |
| II. Fixed, validated upstream destinations | Compliant. URL built only from `api.baseUrl` and the template; final URL checked; redirects limited to the same origin and base path; DNS answers checked at connect time on every hop. |
| III. Secrets out of config, logs, output | Compliant. Credentials read per call, sent only to the pinned origin, never in results or logs. |
| IV. Small internal interfaces | Compliant. `HttpClient`, `CredentialProvider`, `CacheProvider`, `ExecutionLogger`, each with a default. |
| V. Portable core | Compliant. Node built-ins plus ajv. |
| VI. Safety boundaries are tested | Compliant. Origin pinning, redirects, private-address rejection, timeouts, size cap, no-retry, and redaction each have tests. |

No deviations.

## Design decisions

- **Grouped arguments** (`path`/`query`/`header`/`body`) avoid name collisions between locations
  and between a parameter and the body. `buildInputSchema` is exported so the catalog (#5) can
  publish the same schema the executor validates.
- **Encode, then reject only what a server might decode into a path change.** `:` `@` `?` `#` are
  percent-encoded and so cannot alter the origin; `/`, `\` and `..` are rejected because some
  servers decode `%2F` back into a separator.
- **Destination checks in the socket lookup**, not a separate pre-resolve, so DNS rebinding between
  check and connect is not possible. IP-literal hosts are checked directly. Proxy environment
  variables are not used.
- **Redirects** must stay under the base path as well as the origin, which is stricter than the
  origin rule and keeps redirects from reaching other applications on the same host.
- **No retries at all** in the MVP. The constitution allows bounded retries for safe calls; none
  are needed yet, and none can repeat a write.
- **Unsupported parameter styles**: an optional parameter is dropped with a warning, a required one
  skips the operation; same pattern as unsupported request bodies.
- **Cache**: interface and no-op default only. Wiring needs a per-operation opt-in and a
  credential-identity key, which the configuration does not have yet.
- **ajv and untrusted schemas**: schemas are size-bounded by the loader; `pattern` regexes from the
  description run against agent arguments, which is an accepted ReDoS exposure for the MVP.

## Project Structure

```text
src/executor/
├── index.ts             # public exports for the boundary
├── types.ts             # HttpClient, CredentialProvider, CacheProvider, ExecutionLogger
├── arguments.ts         # buildInputSchema, ArgumentValidator (ajv)
├── request.ts           # parameter serialization, buildRequest, origin/base-path checks
├── address.ts           # isBlockedAddress
├── node-http-client.ts  # default HttpClient
├── defaults.ts          # EnvCredentialProvider, NoopCacheProvider, loggers
├── result.ts            # response and error mapping to CallToolResult
└── executor.ts          # ApiExecutor
test/executor/           # helpers, address, arguments, request, executor tests
```

## Complexity Tracking

None.
