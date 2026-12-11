# Implementation Plan: The snapshot, the pin and the configuration of an MCP upstream

**Spec**: [spec.md](spec.md)

## Layout

```text
src/config/
  schema.ts            api.mcp, operations.<id>.access and .description; OpenApiSettings,
                       McpApiSettings, McpUpstreamSettings, openApiSettings
  loader.ts            an API or an MCP server; the rules that go with api.mcp
  pin.ts               setMcpSha256
src/mcp-upstream/      no SDK
  snapshot.ts          the file format, canonical JSON, the fingerprint
  source.ts            McpSnapshotSource; the checks on untrusted definitions; reads and writes
  diff.ts              two tool lists compared, for refresh
src/catalog/index.ts   the entry's description replaces the tool's
src/runtime/runtime.ts the source by configuration; no API executor for api.mcp
src/init/render-mcp.ts the configuration init --mcp writes
src/cli/mcp.ts         init --mcp, operations --mcp, refresh for api.mcp
src/cli/run.ts         --mcp; serve stops and validate warns for api.mcp
src/lib/description.ts loadToolSnapshot
schema/instant-mcp.v1.schema.json   generated
test/mcp-config.test.ts, test/mcp-cli.test.ts
test/mcp-upstream/snapshot.test.ts, source.test.ts
test/property/mcp-fingerprint.property.test.ts
```

## How it fits

```text
init --mcp / operations --mcp / refresh
  └ McpUpstreamClient.listTools (#177) ─ snapshotOf ─ renderSnapshot ─ file + sha256
validate / createRuntime
  └ McpSnapshotSource.load ─ read, hash, parseSnapshot, same address
       └ describeSnapshot(entries) ─ operationOf for each definition
            ├ unusable and listed   → CatalogError
            ├ unusable, not listed  → warning
            └ McpOperation, isWrite = entry.access !== "read"
  └ buildToolCatalog (176) ─ allowlist, policy, the entry's description
```

- The snapshot source is given the allowlist, because whether a tool is a write is read from its
  entry. The policy provider is unchanged: it reads `isWrite` and `allowWrite`.
- `cleanSchema` walks an input schema once. It knows which keywords hold data (`enum`, `const`,
  `default`, `examples`) and which hold a map of names to schemas (`properties`, `$defs`, ...), so
  a property named `description` is a schema and a `description` keyword is text.
- The validator is Ajv 2020, with the settings of the argument validator. It is given no way to
  load a schema, so a reference outside the schema cannot be followed even if the check on `$ref`
  missed a way to write one: compilation fails.
- `src/cli/mcp.ts` and `src/mcp-upstream/source.ts` are imported dynamically, where `--mcp` or
  `api.mcp` is found.

## Constitution Check

| Principle | Result |
| --- | --- |
| I. Explicit, allowlisted exposure | Holds, tested. Nothing is exposed that is not listed by name. A tool is a write unless the operator's entry says `access: read`; no annotation of the upstream is relied on. `init --mcp` selects nothing unless named, and never a tool the server does not mark read-only. The annotations given to clients are made from the class and enforce nothing. |
| II. Fixed, validated upstream destinations | Holds, tested. One URL from validated configuration; the address checks are #177's. Definitions are untrusted and are checked before they are in a catalog: names, sizes, depth, references, compilation, text. A snapshot written for another address is refused. |
| III. Secrets | Holds, tested. The snapshot holds no secret. `init` and `refresh` send the credential to the configured address only (137, decision 7) and print none; the client redacts it from definitions. Messages about a configuration never repeat a value. |
| IV. Small internal interfaces | A second `ApiDescriptionSource`. One library function, `loadToolSnapshot`. No public extension point. |
| V. Portable core on the official SDK | The SDK is imported only under `src/transport` and `src/cli`; `src/mcp-upstream` knows none. `validate` and the start of a runtime stay offline. |
| VI. Safety boundaries are tested | The write rule in both directions, the allowlist, the pin (`hash-mismatch`, another address), each check on a definition, the private address, and the credential's destination each have the allowed and the refused case. |

## Checks

- `npm run typecheck`, `npm run lint`, `npm test`, `npm run test:coverage`.
- `npm run schema` leaves `schema/instant-mcp.v1.schema.json` as committed.
