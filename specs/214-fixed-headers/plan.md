# Implementation Plan: Fixed, non-secret headers with every API request

**Spec**: [spec.md](spec.md)

## Design

- **Configuration** (`src/config/schema.ts`, `src/config/loader.ts`): the map and its rules. The
  comparison with `credentials.header` needs both sections, so the loader makes it. `__proto__`,
  which the record parser drops silently, is refused like in the other free mappings.
- **Catalog** (`src/catalog/index.ts`): `fixedHeaders` removes matching header parameters from the
  operation the tool is made from. The tool keeps that operation, so its input schema, search mode
  and the executor's argument check all agree.
- **Executor** (`src/executor/executor.ts`): the headers are set after the parameters and before
  the credential, so the credential wins whatever a library caller passes. Redirects need nothing
  new: one that leaves the base is never followed. The token endpoint has a client of its own.
- **Warning** (`src/openapi/security.ts`, `src/cli/header-check.ts`): the normalizer keeps the
  headers each `security` alternative needs, as it keeps the documented response, and only
  `validate` reads them. The alternative the configuration comes closest to is reported.

## Constitution check

- **II**: no new destination. Tool arguments cannot set a fixed header.
- **III**: the values are configuration, not secrets; `Authorization` and the credential's header
  are refused, and no error quotes a value.
- **VI**: the allowed and the refused paths have tests, with the redirect and the token endpoint.

No deviation.

## Decision

`User-Agent` and `Accept` are refused because Instant MCP sends its own. Allowing one later would
not break a configuration; refusing one later would.
