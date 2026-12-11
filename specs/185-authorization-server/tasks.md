# Tasks: The built-in authorization server

- [x] T001 Settle whether the upstream sign-in fits the library's interaction with the state made
  only after consent (spec.md, "The question this change starts with")
- [x] T002 `oidc-provider` pinned; types for the part used; the configuration; loaded on demand
- [x] T003 The storage the library is given: pending values in bounded memory, refresh tokens and
  grants in the store; a sign-in found by its id
- [x] T004 Metadata documents: the bounded download with the address guard, what a document may say
- [x] T005 The consent page, its form, the callback, who is admitted
- [x] T006 The check of an access token at `/mcp`
- [x] T007 `routes` on the HTTP transport; `serve` starts the server and gives the runtime the
  person credential; `validate` no longer warns
- [x] T008 One test per defense, D-01 to D-20, written as the attack
- [x] T009 Each test seen to fail with its defense taken out (checklist.md)
- [x] T010 End to end through `instant-mcp serve`, with `auth remove` and `auth rotate-key` as
  separate processes, and across a restart
- [x] T011 `docs/configuration.md`, `docs/how-to/fix-common-errors.md`, `docs/architecture.md`,
  `docs/json-output.md`, `docs/roadmap.md`
- [x] The guide: [specs/186-per-person-guide](../186-per-person-guide/spec.md)
- [ ] A person at a real provider, a real browser and real clients: #186
