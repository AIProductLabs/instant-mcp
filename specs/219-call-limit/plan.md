# Implementation Plan: A limit of calls per minute

**Spec**: [spec.md](spec.md)

## Decision: a sliding window

The issue named a fixed window and a token bucket and left the choice to this specification.

- **Fixed window**: lets twice the limit pass around its border.
- **Token bucket** with room for the limit: refills while it is used, so it lets a fourth call pass
  within a minute at a limit of 3, which the acceptance criteria exclude, and up to twice the limit
  in one minute.
- **Sliding window** (chosen): the time of each call of the last 60 seconds is kept. The rule is
  exact and short to describe, a burst up to the limit is allowed, and the time to wait is known.
  Its cost is one number for each call, at most 10000.

The clock is `performance.now()`, so a change of the time of day neither blocks nor frees calls.

## Design

- **`CallLimiter`** (`src/executor/call-limit.ts`): `take()` gives room or the message of the
  refusal, synchronously. The room is held until `use()` or `release()`.
- **Runtime** (`src/runtime/runtime.ts`): makes one limiter and gives it to the executor.
- **API** (`src/executor/executor.ts`): room for each attempt, before the credential.
- **MCP server** (`src/mcp-upstream/executor.ts`): room before the comparison. The client tells the
  executor before it repeats a call (`beforeRepeat`), as it does before each request.

## Constitution check

No new destination and no secret in the message: it has two numbers and the field's name. A write
is still never sent twice. No deviation.
