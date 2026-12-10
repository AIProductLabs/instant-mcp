# Tasks: The upstream MCP client and a local test MCP server

**Input**: [spec.md](spec.md), [plan.md](plan.md)

- [x] T001 [US1] `src/executor/types.ts`, `node-http-client.ts`: `StreamingHttpClient`,
  `HttpStreamResponse`, `NodeHttpClient.open`
- [x] T002 [US1] `test/executor/node-http-client-open.test.ts`
- [x] T003 [US2] `src/mcp-upstream`: `UpstreamClient`, `UpstreamError`, `parseUpstreamUrl`,
  `EventStreamReader`, `redactJson`
- [x] T004 [US2] `src/mcp-upstream/post.ts`: one bounded `POST`, the credential, the 401,
  redirects, statuses, a JSON answer or an event stream; the `DELETE` that ends a session
- [x] T005 [US2] `src/transport/upstream`: `PostTransport`, `McpUpstreamClient` (the handshake,
  the session, the list in pages, a call, cancelling, closing)
- [x] T006 [US2] `test/helpers/mcp-upstream.ts`: the local test MCP server
- [x] T007 [US2] `test/mcp-upstream/units.test.ts`, `client.test.ts`
- [x] T008 [US3] `test/mcp-upstream/network.test.ts`
- [x] T009 [US4] `test/mcp-upstream/secrets.test.ts`
- [x] T010 Coverage floors for `src/mcp-upstream` and `src/transport/upstream`
  (`vitest.config.ts`, `CONTRIBUTING.md`)
- [x] T011 `docs/architecture.md`, `docs/roadmap.md`; `specs/137-mcp-upstream/tasks.md` T014, T015
