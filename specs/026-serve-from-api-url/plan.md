# Implementation Plan: `serve --api`

**Branch**: `fv/26-work` | **Date**: 2026-12-06 | **Spec**: [spec.md](spec.md)

## Summary

`init` is split into the two steps it always had: locate the description (`locateByUrl`,
`locateFile`) and `buildConfiguration`, which works out the base URL, the selection, the
credential reference and the file's text, and reads the text back to check it. `init` writes the
result to the chosen directory. `src/cli/serve-api.ts` runs the same two steps with a cache in
front of the first: it reads the pinned description from the per-user cache or downloads and
saves it, builds the configuration, checks the conditions for an unattended start, and hands a
`RuntimeConfig` to the code path `serve --config` uses (`load`, `createRuntime`, the stdio
transport).

## Technical Context

**Language/Version**: TypeScript, Node.js ≥ 22.12 (ESM)
**Primary Dependencies**: none new.
**Storage**: a per-user cache directory: `INSTANT_MCP_CACHE_DIR`, else `XDG_CACHE_HOME` or
`~/.cache` (Linux), `~/Library/Caches` (macOS), `%LOCALAPPDATA%` (Windows), under `instant-mcp`.
**Testing**: Vitest, in process, with an in-memory MCP client in place of stdio and a local HTTP
server (`test/serve-api.test.ts`). The NWS case uses the copy in `examples/nws`.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Compliant. The allowlist is every read operation of a small API or exactly what `--operations` and `--tag` name. Above the limit nothing starts. No option enables a write. |
| II. Fixed, validated upstream destinations | Compliant. The base URL is fixed at startup as with a file. A credential is not sent to an origin only the description names. The description is pinned by hash. |
| III. Secrets out of config, logs, output | Compliant. The cache holds the name of the variable. A test reads every cached file and the log for the token. |
| IV. Small internal interfaces | Compliant. `buildConfiguration` is the one place a configuration is generated; `serve-api.ts` returns a `RuntimeConfig`. |
| V. Portable core on the official SDK | Compliant. No runtime, executor, or transport change. |
| VI. Safety boundaries are tested | Compliant. Read-only exposure, the write refusal, the token, the origin rule, the tampered cache, and the flag separation each have a test. |

**Deviation, recorded:** the rule that exposure comes only from a reviewed file has one exception,
stated in `docs/getting-started.md` and `docs/configuration.md`: with no file, it comes from the
arguments of the client entry. The flags are refused with `--config`, so a file cannot be widened
from the command line.

## Design decisions

- **The configuration is rebuilt on every start from the pinned description and the arguments.**
  What is pinned is the description. The arguments are the user's, so they apply each time, and
  rebuilding needs no network. The generated text is also saved in the cache entry, as the issue
  asks, but the server runs from the copy in memory: two clients that start the same URL with
  different `--operations` must not hand each other an allowlist through a shared file.
- **The cached document's name carries its hash, and the record is replaced last.** A start that
  reads the entry while `--refresh` writes it sees the old pair or the new one. The record is
  validated before use; a document name that is not `openapi-<16 hex>.(json|yaml)` is not followed.
- **Cached documents are immutable, and nothing outside `serve --api` writes them.**
  `--refresh` saves the new document under its own hash-named file and leaves earlier ones.
  `refresh --write` rewrites `api.openapi` in place, so it refuses a path that is a cached
  document (a hash-named file next to a cache record), wherever the cache directory is.
- **A printed configuration owns its description.** `--print-config` saves a copy in the current
  directory and refers to it by absolute path, so the reviewed file can be refreshed, moved to
  version control, and survives the cache being deleted. An existing file with other content is
  not replaced.
- **The scheme is chosen from the selected operations.** `chooseCredentialScheme` takes each
  operation's effective `security`, keeps the credentials that meet one of its alternatives
  alone, and intersects them. Schemes that are the same on the wire (bearer and OAuth) are one
  credential. An empty intersection is an error in `init` and `serve --api` alike: one
  configuration sends one credential. An operation only an unsupported scheme satisfies does not
  decide the choice.
- **`--print-config` is exempt from the checks that guard a start**: the token's presence and the
  different-origin refusal. It sends nothing; the origin is reported on stderr instead.
- **The origin rule is applied to the effective base URL**, after `INSTANT_MCP_BASE_URL`. The
  override is set by the operator, so it counts as naming the origin, like `--base-url`.
- **Security is read from the resolved document.** A Path Item or a security scheme may be a
  `$ref`; `requiresCredential` and `readSecuritySchemes` resolve it the way the normalizer does.
- **A missing or unreadable record is a cache miss; a hash mismatch is an error.** The first means
  nothing was pinned. The second means what was pinned changed, and starting anyway would defeat
  the pin.
- **The description is cached before the checks that can stop a start.** The usual first start of
  a large API stops with the list of choices; the next attempt, with `--operations`, should not
  download again.
- **A credential is required when the selected operations require one**, by their own `security`
  or the document's. See Clarifications in the spec.
- **A different origin plus a credential stops startup.** `init` prints a line asking the user to
  check; an unattended start has nobody to read it.
- **stdio only.** With no file there is no `server.auth`, and hosting over HTTP is a separate
  issue. `--transport http`, `--host` and `--port` are usage errors with `--api`.
- **A local file is not cached.** It is read on every start, as `api.openapi` is. `--refresh` with
  a file is an error.

## Changes to existing behavior

- `init`: the check that the description's file does not already exist now runs before the base
  URL and selection are worked out. Messages are unchanged except "init only selects read
  operations" (now "Only read operations ... are selected this way") and the two internal
  "please report this" messages.
- `serve` with neither option now says `--config or --api is required`.
- `init`: the credential scheme is the one the selected operations take, where it used to be the
  first one the document declares. Selected operations that need different credentials are an
  error where `init` used to write a file with one of them.
- `refresh --write` refuses a configuration whose `api.openapi` is a document in the
  `serve --api` cache.

## Not verified here

- Windows and macOS cache locations are covered by code, not by a test on those systems; the test
  for the default location runs on Linux only.
