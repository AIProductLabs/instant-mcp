# Implementation Plan: Fetch an OpenAPI description from a URL and pin it

**Branch**: `fv/22-work` | **Date**: 2026-12-06 | **Spec**: [spec.md](spec.md)

## Summary

Two commands (`fetch`, `refresh`) download a description on request. An optional `api.source`
records the URL and a SHA-256. The loader checks the hash. The serving path gains no network
access.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Compliant. Neither command changes the allowlist or enables writes. `refresh` reports allowlisted operations that changed and leaves the decision to the operator. |
| II. Fixed, validated upstream destinations | Compliant. The download reuses `NodeHttpClient`, whose address check runs inside the socket's DNS lookup, so it applies to every connection, including after redirects. The downloaded document goes through the normal loader before it is saved. API calls are unchanged. |
| III. Secrets out of config, logs, output | Compliant. No credential is sent or read. `api.source.url` rejects user info. Messages show origin and path only. |
| IV. Small internal interfaces | Compliant. `downloadDescription` takes the existing `HttpClient` interface. |
| V. Portable core | Not affected. |
| VI. Safety boundaries are tested | Compliant. Tests cover the allowed and refused path for private addresses, plain http, redirects, the size cap, and the hash pin. |

No deviations.

## Design decisions

- **Module layout.** `src/fetch/` holds the download (`download.ts`) and the comparison
  (`diff.ts`). It imports from `executor` (HTTP client) and `openapi` (types); neither imports it.
  The command code is `src/cli/fetch.ts`. `src/runtime/` and `src/transport/` do not import
  `src/fetch/`, which is what keeps `serve` and `validate` off the network.
- **Hash over the parsed bytes.** `OpenApiFileSource` reads the file once, hashes those bytes, and
  parses the same bytes, so the file cannot be swapped between the check and the load. A mismatch
  is an `OpenApiLoadError` with code `hash-mismatch`, so `validate` and `serve` report it and exit
  1 through the existing path.
- **Size cap.** The download passes the limit as `maxResponseBytes`. The client stops reading and
  closes the connection once the body is longer, and reports `truncated`, which the download turns
  into an error.
- **Redirects.** Cross-origin redirects are allowed, because descriptions are often served from
  another host and no credential is sent. Each target must be `https` (or `http` with
  `--allow-private-network`) and passes the address check when it is connected to.
- **`--allow-private-network` is a flag, not `http.allowPrivateNetwork`.** The configuration
  setting is about the API. Reaching a private address to download a file is a separate decision,
  made on the command line each time.
- **`fetch` does not overwrite by default.** A pinned, reviewed file should not be replaced by a
  mistyped command. `--force` replaces it. This flag is not in the issue.
- **`refresh` compares with the local file, not with the pin.** If the local file was edited and
  no longer matches the pin, `refresh` still shows the difference from upstream and `--write`
  restores a consistent state.
- **Writing.** The new configuration text is computed first. Both files are then written to
  temporary files next to their targets before either target is replaced, so an unwritable
  destination is found while the document and its pin still agree. The document is renamed into
  place first; if renaming the configuration then fails, the previous document is put back.
- **Editing the configuration.** YAML is edited through the `yaml` document model, which keeps
  comments and layout. JSON is parsed and re-serialized.
- **`refresh` and credentials.** The configuration loader gets `requireCredentialEnv` (default
  true). `refresh` turns it off, since it never calls the API.
- **Options per command.** The CLI now rejects an option that does not belong to the command, so
  `serve --write` is an error instead of being ignored.

## Verified

- `npm run lint`, `npm run typecheck`, `npm test`, `npm run smoke:pack`.
- Against the live NWS URL on 2026-12-06: `fetch` saved a file with the same SHA-256 as the
  committed `examples/nws/openapi.json`, and `refresh --config examples/nws/instant-mcp.yaml`
  reported no change.

## Release note

`examples/nws/instant-mcp.yaml` now contains `api.source`. Version 0.1.0 on npm rejects unknown
fields, so the getting-started guide (clone `main`, run `npx instant-mcp`) fails with 0.1.0 until
a version with this change is published.
