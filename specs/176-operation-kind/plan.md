# Implementation Plan: An operation has a kind

**Spec**: [spec.md](spec.md)

## Types (`src/openapi/types.ts`)

```ts
interface NormalizedOperation { kind?: "http"; /* as before */ }
interface McpOperation {
  kind: "mcp";
  operationId: string;
  title?: string;
  description?: string;
  inputSchema: McpInputSchema; // { type: "object", ...any keywords }
  outputSchema?: JsonSchema;
  isWrite: boolean;
  destructive?: boolean;
  idempotent?: boolean;
}
type Operation = NormalizedOperation | McpOperation;
interface ApiDescription<O extends Operation = NormalizedOperation> { operations: readonly O[] }
interface ApiDescriptionSource { load(): Promise<ApiDescription<Operation>> }
```

`operationKind` and `isHttpOperation` read the kind; no `kind` is `http`.

## What changes

| Place | Change |
| --- | --- |
| `src/catalog` | `CatalogTool<O>` is the tool of an API operation (schema made from parameters, bindings) or of an `mcp` operation (the operation's schema, no bindings). `buildToolCatalog` and `toolForOperation` are generic in the kind; the allowlist and name checks are the same lines as before. `ListedTool` is what the two have in common. |
| `src/runtime` | `OperationExecutor<O>`; `executorByKind`; the default executor is the API executor behind it. `callTool` groups arguments only for an API tool, and logs a method only when there is one. `refuseWrite` the same. |
| `src/search` | A match has `method`, `path` and `tags` only for an API operation. The index uses the title where an API operation has a summary; the tag and path fields are empty. |
| `src/cli/summary.ts` | `validate`: the row ends after the class; `--json` writes `kind: "mcp"` in the place of `method` and `path`. |
| `src/cli/operations.ts` | `listOperations` takes either kind. |
| `src/cli/response-check.ts` | An `mcp` operation has no documented response: no warning. |
| `src/lib/catalog.ts` | `ExposedTool.operation.kind`; `method` and `path` optional. |
| `src/policy`, `src/executor`, `src/stats`, `src/transport` | Unchanged. Policy reads `operationId` and `isWrite`. A log entry's `method` was already optional, and the usage report reads neither it nor the path. |
| `src/openapi` loader, `src/init`, `src/fetch`, `src/manage`, `src/cli/preset.ts` | Unchanged: they hold `NormalizedOperation`, which is still the API operation. |

## Constitution Check

| Principle | Result |
| --- | --- |
| I. Explicit, allowlisted exposure | Holds. One allowlist and one policy check for both kinds, tested for `mcp`: unlisted, a write without `allowWrite`, and policy asked again at the call. Hints are made from the class and enforce nothing. |
| II. Fixed, validated upstream destinations | Holds. No request is added. An `mcp` operation without an executor is refused before anything is sent, with a test that the HTTP client is not reached. |
| III. Secrets | Unchanged. |
| IV. Small internal interfaces | Holds. No new interface: `OperationExecutor` gains a type parameter. |
| V. Portable core | Unchanged. |
| VI. Safety boundaries are tested | The allowed and the refused case for the allowlist, the write rule and the call without an executor are in `test/operation-kind.test.ts`. |

## Checks

- `npm run typecheck`, `npm run lint`, `npm test`, `npm run test:coverage`.
- `git diff --stat origin/main -- test` shows one new file and no changed file.
