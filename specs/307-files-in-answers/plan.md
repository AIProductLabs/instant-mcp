# Implementation Plan: Return files and images from an API

**Spec**: [spec.md](spec.md)

## Design

- **`src/executor/file.ts`**: the rule of an operation, and whether an answer meets it.
- **`src/executor/result.ts`**: a body that is not text goes there when the operation has a rule.
- **`src/transport/server.ts`**: a file becomes MCP content here only, and is searched for the caller's
  token.
- **`src/config`**: `files` and `maxFileBytes`, refused with `api.mcp` and `api.graphql`.
- **`src/discovery`, `src/catalog`**: a method that can answer with content is marked when it is read. The
  catalog, which knows the configuration, adds `alt`.

## Constitution check

- **I**: off by default, per operation and per type. `alt=media` needs the same opt-in.
- **II**: no address in an answer is followed. `alt` has two fixed values.
- **III**: a file with a credential is left out. The log has sizes only.
- **IV**: the executor's result names no protocol.
- **VI**: the type, both limits and the credential have tests of both outcomes.

No deviation.
