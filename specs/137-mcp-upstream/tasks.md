# Tasks: An existing MCP server as the upstream

**Input**: [spec.md](spec.md), [plan.md](plan.md)

Issue #137 is for a specification and a decision. Phases 1 to 3 are that work and are done. Phase
4 is the decision. Phase 5 is the implementation, which starts only if the decision is to build;
each group there becomes a follow-up issue with a spec directory of its own.

## Phase 1: Read

- [x] T001 The seams in the code: `ApiDescriptionSource`, the catalog, the policy provider, the
  runtime's invocation path, `HttpClient`, `CredentialProvider`, search mode, `refresh`, the usage
  report, the library entry
- [x] T002 The MCP specification, revisions 2025-11-25 and 2026-07-28: the transports, the
  lifecycle, tools, and the 2026-07-28 changelog; the sentences the specification depends on are
  quoted in spec.md
- [x] T003 The MCP SDK (1.32.2): the client, its HTTP transport and its options, the example
  servers

## Phase 2: Prototype (not merged)

- [x] T004 `prototype.mjs`: a stateless and a session-assigning upstream, the SDK's client with
  its own transport, plain requests, and the SDK's client over a `POST`-only transport
- [x] T005 A definition changed after it was read, with and without the annotations in the
  fingerprint
- [x] T006 Commit `d0f3731` adds the prototype; the next commit removes it

## Phase 3: Write

- [x] T007 spec.md: the catalog source, pinning, reads and writes, untrusted text, what is
  proxied, sessions, transports and the rules for stdio, credentials, network rules, existing
  features, several upstreams, errors, testing, the smallest first version
- [x] T008 plan.md: the recommendation and the order, the prototype's results and findings, the
  design decisions, the constitution check, the layout, the follow-up issues
- [x] T009 `docs/roadmap.md`: the item, as planned and awaiting a decision

## Phase 4: Decide

- [ ] T010 Review of spec.md and plan.md, and the eight decisions listed in spec.md, "Decisions
  for the reviewer"
- [ ] T011 The decision recorded in #137
- [ ] T012 Follow-up issues opened, or #137 closed with the reason

## Phase 5: Build (only if the decision is to build)

Each group is one follow-up issue; plan.md, "Follow-up issues", gives the order.

- [x] T013 An operation has a kind: the types, the catalog, the runtime, search, the usage report,
  `--json`, the library types; no new behavior (#176,
  [`specs/176-operation-kind`](../176-operation-kind/spec.md))
- [x] T014 `HttpClient` hands over a body as it arrives; the `POST`-only transport; the handshake
  and the session; `tools/list` in pages; the local test MCP server in `test/helpers` (#177,
  [`specs/177-mcp-upstream-client`](../177-mcp-upstream-client/spec.md))
- [x] T015 The network-rule tests and the secret tests for the upstream MCP connection, each with
  its allowed and its refused case (#177)
- [x] T016 `api.mcp`, `access` and `description` in the schema and the JSON schema; the snapshot,
  its canonical form and the fingerprint, with property tests; the checks on untrusted definitions
  (#178, [`specs/178-mcp-snapshot-config`](../178-mcp-snapshot-config/spec.md))
- [x] T017 `init --mcp`, `operations --mcp`, `refresh` for an MCP upstream, with `--json`;
  `validate` offline (#178)
- [x] T018 The executor: argument validation, the fingerprint check, `definition-changed`, the
  call, the error table, results as text (#179,
  [`specs/179-mcp-calls`](../179-mcp-calls/spec.md))
- [x] T019 The test the issue names: a changed definition is refused until refreshed; the same for
  a schema, an annotation and a removal (#179)
- [x] T020 Response shaping, search mode, the log line and `stats` on proxied tools (#179)
- [x] T021 The guide, `docs/configuration.md`, `docs/architecture.md`, `SECURITY.md`, the README's
  status table (#180, [`specs/180-mcp-upstream-docs`](../180-mcp-upstream-docs/spec.md))
- [x] T022 One real server, run by hand and recorded in the guide with the date: five public
  servers on 2026-12-11, none with a credential or a write (#180)
