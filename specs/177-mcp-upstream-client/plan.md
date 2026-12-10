# Implementation Plan: The upstream MCP client and a local test MCP server

**Spec**: [spec.md](spec.md)

## Layout

```text
src/executor/
  types.ts              HttpStreamResponse, StreamingHttpClient
  node-http-client.ts   NodeHttpClient.open
src/mcp-upstream/       no SDK
  types.ts              UpstreamClient, UpstreamError, the list and result types, the bounds
  url.ts                parseUpstreamUrl
  sse.ts                EventStreamReader
  redact.ts             redactJson, redactText
  post.ts               UpstreamPoster: one bounded POST, the credential, redirects, the answer
src/transport/upstream/ the SDK
  post-transport.ts     PostTransport: an SDK Transport over UpstreamPoster
  client.ts             McpUpstreamClient: the handshake, the session, the list, a call
test/helpers/mcp-upstream.ts          the local test MCP server
test/mcp-upstream/                    units, client, network, secrets
test/executor/node-http-client-open.test.ts
```

## How a call runs

```text
callTool ─ run: limits and secrets of the call
            └ request: connection (shared handshake), then send; once more after a lost session
               └ SDK Client.request ─ PostTransport.send ─ UpstreamPoster.post
                                                            ├ credential from the provider
                                                            ├ POST through StreamingHttpClient.open
                                                            ├ redirect, 401, 403, 404/400, other
                                                            └ read JSON or an event stream, stop at the answer
```

- `UpstreamPoster.post` gives each JSON value of the answer to the transport. The transport
  checks that it is a JSON-RPC message, hands requests and notifications of the upstream to the
  SDK (which answers a request with "method not found" and drops a notification), and stops at
  the answer to its own request. An answer with another id is `invalid-response`.
- A 401 is handled in the poster: the same body is sent again with the new credential. A lost
  session is handled in the client: the next request goes through a new SDK client.
- `NodeHttpClient.open` resolves with the status and the headers. A failure before that rejects
  it; a failure after ends the body, after what had arrived. One timer covers both.

## The test server

`startUpstream(switches)` listens on a loopback port. Behind it is the SDK's `Server` with
`StreamableHTTPServerTransport`: one for each session, or one for each request without sessions.
In front of it a handler records every request and applies the switches: `session`, `json`,
`pageSize`, `token`, `oauthChallenge`, `forgottenStatus`, `instructions`, and `intercept`, where a
test writes an answer itself (a redirect, a body that is not JSON-RPC, a stream left open, too
long, too slow). `tools` and `handlers` can be changed while it runs, which is how a definition
changes on command; `forgetSessions` is an upstream that restarted. Its tools: `get_item` (a
read, with `icons` and `_meta`), `delete_item`, `fail` (a result with `isError`), `rpc_error`,
`whoami` (says the request's credential and session back), `noisy` (notifications and a request
before the answer), `slow`, `big`, `media` (an image, a link, structured content), and filler
tools to make forty.

## Constitution Check

| Principle | Result |
| --- | --- |
| I. Explicit, allowlisted exposure | Not touched: nothing is exposed. The client is given a tool name by a caller that has checked policy (#179). |
| II. Fixed, validated upstream destinations | Holds, tested. One URL, checked when the client is made. Arguments travel in the body; no argument reaches the URL or a header. The address checks are `NodeHttpClient`'s, on the address connected to, for `open` as for `send`. A redirect leaves the origin never. Definitions are returned as untrusted values; they are validated where a catalog is made (#178). |
| III. Secrets | Holds, tested. The credential comes from the provider for each request and goes only to the configured origin. The session id is treated as a secret. Results, definitions and errors are redacted; the client logs nothing; the body of a refusal is not read. The caller's token is not given to the client. |
| IV. Small internal interfaces | One new interface, `UpstreamClient`, and one widening, `StreamingHttpClient`. No public extension point; nothing is exported from the library entry. |
| V. Portable core on the official SDK | The protocol is the SDK's `Client`. The transport under it is ours, for the reasons in 137's plan. The upstream session is state in memory for each process, as 137 states. The SDK is imported only under `src/transport`. |
| VI. Safety boundaries are tested | The private address, the destination, redirects, the limits, the write that is not sent twice (after a 401 and after a lost session) and redaction each have the allowed and the refused case. Each was checked by removing the rule and seeing the test fail. |

## Checks

- `npm run typecheck`, `npm run lint`, `npm test`, `npm run test:coverage`.
- `git diff --stat origin/main -- test` shows new files only.
