# Implementation Plan: A supported library entry point

**Branch**: `fv/129-work` | **Date**: 2026-12-08 | **Spec**: [spec.md](spec.md)

## Summary

`src/index.ts` becomes the package's one entry, named by `exports` in `package.json`. It exports
seven functions from a new `src/lib/`, which are thin: each calls the code the CLI already runs
and changes only the defaults a library needs (no `process.env`, no output). The HTTP transport
is split into the request handling and the listener, so that a host's own server can use the
first. `validate` and `serve` are rebuilt on `loadConfig` and `createRuntime`.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Kept. The catalog and the runtime are built by the same code from the same configuration; no option adds an operation or allows a write. |
| II. Fixed, validated upstream destinations | Kept. Origin pinning and the private-address rule are the executor's, driven by the configuration. Description downloads use `downloadDescription` unchanged. A description is untrusted input, so `buildCatalog` and `createRuntime` accept only the object `loadApiDescription` returned (a `WeakSet`), not a copy or a hand-made one. |
| III. Secrets out of config, logs, output | Strengthened for embedders. Nothing reads `process.env` by default. The logger a host passes is wrapped: inbound tokens and the request's access token are replaced before an entry is handed over, by the code that did it for the CLI. |
| IV. Small internal interfaces | **Checked with care: this feature makes something public.** What becomes public is functions and plain values, not the provider interfaces. A host passes an `env` object and a logger; it cannot supply a `CredentialProvider`, a `PolicyProvider`, an `HttpClient` or an `InboundAuthenticator`. See "The credential resolver" below. |
| V. Portable core | Kept. No new dependency. The serverless adapter (#38) can be built on `createHttpHandler` outside the core. |
| VI. Safety boundaries are tested | The loopback-only rule for a handler without `server.auth`, the `process.env` rule, token redaction, the private-network refusal and the allowlist each have a test that asserts the refusal. |

One deviation from the issue's text, stated here: see "The credential resolver".

## Design decisions

- **One entry, and nothing else.** `exports` has `"."` only, with `types` and `default`. Not even
  `./package.json`: nothing in the repository resolves it as a module (the extension, the
  Dockerfile and the smoke tests read it as a file). `bin` is not subject to `exports`.
- **Is closing deep imports acceptable in a minor version?** Yes, before 1.0. No path under
  `dist/` was ever documented, the package had no `main`, and the changelog already says a minor
  version may change the configuration schema until 1.0. The pull request is titled `feat!:` so
  that the release notes mark it, and the changelog's introduction says it.
- **The public functions live in `src/lib/`,** one file per subject. They are the only place
  where library defaults differ from CLI defaults, which keeps the difference readable:
  `env ?? {}` instead of `process.env`, and no logger instead of stderr.
- **A configuration that is not valid is returned.** `ConfigResult` is
  `{ ok: true, config } | { ok: false, source, issues }`. `ConfigError` is not exported: the
  public functions never throw it. The CLI rebuilds one from a failed result, so its message is
  byte for byte what it was.
- **`env` decides two things for a configuration at once:** the overrides are applied from it,
  and the credential's variable must be set in it. Without `env` neither happens, which is what a
  form that checks a configuration wants. `requireCredentialEnv` separates them when needed.
- **`loadApiDescription` takes the document's own URL.** `init` and `operations` probe common
  paths under a base URL and report failures in CLI terms; that search stays in the CLI.
  Format: a file by its extension, as the CLI; text and downloads by their first character.
- **`buildCatalog` returns a public shape,** `Catalog` and `ExposedTool`, not the internal
  `ToolCatalog`: no `bindings`, and an `operation` of four fields. In search mode `tools` is what
  a client is given (the three tools and the direct ones) and `searchable` is what they reach.
- **`Runtime` is exported as a type only,** and its `catalog` and `exposure` getters are marked
  `@internal` and removed from the declarations (`stripInternal`). The CLI uses them from source.
- **The runtime remembers its configuration** (a `WeakMap` in `src/lib/runtime.ts`), so
  `createHttpHandler(runtime, options)` reads `server.auth`, `server.cors` and `http.timeoutMs`
  from the configuration the runtime was built from, and cannot be given a different one.
- **The HTTP transport is split.** `McpRequestHandler` (routing, authentication, CORS, limits,
  request id) and `HttpTransportAdapter` (address, loopback-only rule at bind, shutdown). The
  handler asks a callback how the connection is addressed, so the DNS-rebinding check works for
  both: the adapter answers from what it bound, `createHttpHandler` from the socket's local
  address.
- **The loopback-only rule moves from the listener to the connection.** `serve` refuses to bind
  a non-loopback address without `server.auth`. A handler does not bind, so it refuses each
  connection whose local address is not loopback. The local address is the listener's and cannot
  be set by a caller. `allowUnauthenticated: true` is the explicit opt-out, for a host that
  authenticates in front; the configuration file has none because `serve` has nothing in front.
- **`createHttpHandler` is asynchronous** because OAuth reads the issuer's metadata and keys
  before the first request, as `serve` does at startup.
- **Shared, not copied:** `resolveInboundAuth` (`src/transport/inbound.ts`) and
  `redactingLogger` (`src/transport/log.ts`) are the CLI's code moved to where both can use it.
- **Error codes.** `OpenApiLoadError` and `DescriptionFetchError` had them. `CatalogError`
  (`invalid-catalog`, as `--json` reports it), `InboundAuthError` (`invalid-server-auth`) and
  `UnknownToolError` (`unknown-tool`, as the log reports it) get one fixed code each.

## The credential resolver

The issue says functions "take an `env` object or a credential resolver". This feature ships the
`env` object and not a resolver. A resolver would make `CredentialProvider` a public extension
point one day after it was introduced (#134), with one implementation; principle IV asks for
several before a contract is published. `env` meets the requirement the sentence is there for
(secrets are passed in, not read), and because the object is read on every call, a host that
rotates a secret changes the value in the object. Per-caller credentials need #41 first. Adding
an option later is not a breaking change; removing one would be.

## Files

- `package.json`, `tsconfig.build.json`
- `src/index.ts`, `src/lib/{config,description,catalog,runtime,server}.ts`
- `src/transport/{http,inbound,log,index,auth}.ts`, `src/runtime/runtime.ts`,
  `src/catalog/index.ts`, `src/config/{loader,index}.ts`, `src/cli/run.ts`
- `test/library.test.ts`, `test/library-exports.json`, `test/e2e/serve.test.ts`
- `scripts/smoke-lib.mjs`, `scripts/pack-smoke.mjs`
- `docs/library.md`, `docs/architecture.md`, `docs/how-to/README.md`,
  `docs/how-to/fix-common-errors.md`, `README.md`, `CONTRIBUTING.md`, `CHANGELOG.md`
