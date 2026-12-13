# Implementation Plan: Choose the name of a tool in the configuration

**Spec**: [spec.md](spec.md)

## Design

- **One rule for names.** `TOOL_NAME_PATTERN` moves to `src/catalog/tool-name.ts`, which imports
  nothing, so `src/config/schema.ts` can check with it without importing the catalog.
- **The catalog applies the name** (`buildToolCatalog`), for both kinds of operation. Everything
  after it (search mode, the runtime, the transports, the library) already reads `tool.name`.
  `operation.operationId` is left alone, which is what policy, the executors, the MCP upstream
  and the log use.
- **A name used twice is found in the catalog**, by the check that was there, because a set name
  can clash with a derived one. Its message now also says that `name` is a way out.
- **A list of operations to choose from** (`operations`, the manager's proposals) shows the
  derived name: there is no configuration yet.

## Not done

- No environment variable: `serve` from the environment has no per-operation options.
