# Implementation Plan: Return chosen response headers

**Spec**: [spec.md](spec.md)

## Design

- **`src/config/response-header.ts`**: which names are refused.
- **`src/config`**: `response.headers`, refused with `api.mcp` and `api.graphql` and for the header of the
  credential.
- **`src/executor/headers.ts`**: the listed headers of an answer, redacted and cut.
- **`src/transport/server.ts`**: a line for each, under the `Content-Type`.

## Constitution check

- **I**: off by default, per operation and per header.
- **II**: no address in a header is requested.
- **III**: names that carry credentials are refused, values are redacted, and the log has neither.
- **IV**: the executor's result names no protocol.
- **VI**: the refusals and the redaction have tests.

No deviation.
