# Implementation Plan: A separate OAuth scope for write operations

**Branch**: `fv/91-work` | **Date**: 2026-12-09 | **Spec**: [spec.md](spec.md)

## Summary

`server.auth.writeScopes` names scopes a token needs, on top of `requiredScopes`, to call a tool
whose operation is a write. The token is judged where it is validated; the refusal is sent where
the tool becomes known, as an HTTP 403 with a challenge a client can act on.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Compliant. The catalog is unchanged; `allowWrite` still decides whether a write is a tool at all. This narrows who may call it. |
| II. Fixed, validated upstream destinations | Compliant. Nothing new is fetched. |
| III. Secrets out of config, logs, output | Compliant. The new log entry holds the tool, the operation and the subject. A test checks that no part of the token is on stderr. |
| IV. Small internal interfaces | Compliant. One optional field on `AuthDecision`, one optional callback on the request handler, one method on `Runtime`. |
| V. Portable core on the official SDK | Compliant. The runtime learns no protocol: it answers "is this name a write tool" and logs the refusal. |
| VI. Safety boundaries are tested | Compliant. Both enforcement points, a batch, search mode, and names that are not tools have tests. |

No deviations.

## Where the rule is enforced

The issue asks for enforcement "inside the MCP server built for the request" and for an HTTP 403.
Both cannot be done in one place: the SDK's HTTP transport writes the response for a handler, with
status 200, so a tool handler cannot choose the status. So there are two places, and one decision.

1. **The decision, in `OAuthTokenAuth.authenticate`.** It has the token's scopes and the
   hierarchy. For a token that lacks a write scope it returns `ok` with `writeChallenge`, the
   complete `WWW-Authenticate` value. The scopes themselves do not leave the authenticator.
2. **The request context** carries the challenge next to the subject and the token.
3. **The 403, in `McpRequestHandler`,** after the body is parsed and before a server is built. It
   reads the tool names of every `tools/call` in the body, one or a batch, and asks `refuseWrite`
   about each. The body it reads is the object handed to the SDK transport, so the two cannot
   disagree about what is called. It looks only at `method` and `params.name`: anything the SDK
   would run as a tool call has both.
4. **The same rule in `callRuntimeTool`,** which every MCP server here calls. With a challenge in
   the context, a write tool is answered with a tool error and does not reach the runtime's
   `callTool`. Over HTTP it is not reached, because of 3; it holds the rule for a host that
   connects the server to the handler in another way.
5. **`Runtime.refuseWrite(name)`** says whether the name is a tool whose operation is a write, and
   logs the refusal when it is. The name is enough: in search mode a write is always a tool of its
   own (`exposeTools`), and `call_operation` reaches only reads. A test holds that.

Authentication still runs before the body is read. A caller without a valid token makes the
server parse nothing.

## Other decisions

- **`refuseWrite` is called only for a caller with a challenge,** so a deployment without
  `writeScopes`, a shared token, and stdio take the path they took before.
- **A batch is refused whole.** An HTTP response has one status. Answering the read calls and
  failing the write inside a 200 would hide the challenge.
- **The log entry carries both `tool` and `operationId`.** `tool` is what the caller asked for;
  `operationId` lets `instant-mcp stats` count the refusal under the operation. The error code is
  `insufficient-scope`.
- **The 403's JSON body is the one the other 403 has** (`forbidden`, id `null`): the request was
  not handed to the MCP server, so there is no JSON-RPC answer to give.
- **A scope in both lists is refused.** Every accepted token carries a required scope, so as a
  write scope it would limit nobody, and the operator would believe it did.
- **The startup notice names the write scopes,** so the operator sees the rule is on.

## Files

| File | Change |
| --- | --- |
| `src/config/schema.ts` | `writeScopes`, its rules, `OAuthAuthRef.writeScopes` |
| `src/transport/auth.ts` | `AuthDecision.writeChallenge` |
| `src/transport/oauth.ts` | the decision, the challenge, `scopes_supported` |
| `src/transport/request-context.ts` | `currentWriteChallenge` |
| `src/transport/http.ts` | the 403, `refuseWrite` option |
| `src/transport/server.ts` | the rule at the call |
| `src/runtime/runtime.ts` | `refuseWrite` |
| `src/transport/inbound.ts` | the notice |
| `src/cli/run.ts`, `src/lib/server.ts` | pass `refuseWrite` |
| `src/cli/serve-env.ts` | `env` refuses `writeScopes` |
