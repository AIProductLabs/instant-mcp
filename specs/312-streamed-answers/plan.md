# Implementation Plan: Read an answer that arrives as a stream

**Spec**: [spec.md](spec.md)

## Design

- **`src/executor/event-stream.ts`**: the reader of server-sent events, moved from `src/mcp-upstream`, on
  a reader of lines that both formats use. It searches each piece once.
- **`src/executor/stream.ts`**: an `HttpClient` around the configured one that reads a stream item by
  item, so that the credential, the redirects and the retry after a 401 stay in `exchange.ts` as they
  are. Also the list, its redaction and its notes.
- **`src/executor/result.ts`**: a response that was read as a stream goes there.
- **`src/config`**: `response.stream`, refused with `api.mcp` and `api.graphql`.

A library's `HttpClient` without `open` still works: the items are taken from the whole body.

## Constitution check

- **I**: off by default, per operation.
- **II**: the same client and the same destination checks. Nothing in an item is followed.
- **III**: redaction covers a secret split between pieces and items. The log has sizes only.
- **IV**: the executor's result names no protocol.
- **VI**: the limits, the single request and the redaction have tests.

No deviation.
