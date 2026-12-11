# Tasks: Each person calls the upstream API as themselves

**Input**: [spec.md](spec.md), [plan.md](plan.md)

Issue #136 is for a specification and a decision. Phases 1 to 3 are that work and are done. Phase
4 is the decision. Phase 5 is the implementation, which starts only if option 3 is chosen; each
group there becomes a follow-up issue with a spec directory of its own.

## Phase 1: Read

- [x] T001 The MCP authorization pages and security best practices, revision 2026-07-28: every
  requirement on a proxy server and on an authorization server, quoted in spec.md
- [x] T002 GitHub's and Google's OAuth documentation: registration, PKCE, token lifetimes, refresh,
  revocation, identity
- [x] T003 Token exchange at Microsoft Entra ID, Auth0, Okta, Keycloak and Google
- [x] T004 Libraries: `oidc-provider`, the MCP SDK's server helpers, `@node-oauth/oauth2-server`,
  `oauth4webapi`; published advisories against MCP OAuth proxies

## Phase 2: Prototype (not merged)

- [x] T005 `prototype.mjs`: a fake upstream provider, a hand-written authorization server, the real
  runtime and HTTP transport, the MCP SDK's client, a scripted browser
- [x] T006 The confused-deputy attack and the consent bypass, each run with its defense on and off
- [x] T007 `adopt-oidc-provider.mjs`: `oidc-provider` with a Client ID Metadata Document, checked
  by `OAuthTokenAuth` unchanged
- [x] T008 Commit `04c0c98` adds the prototype; the next commit removes it

## Phase 3: Write

- [x] T009 spec.md: roles, defenses D-01 to D-20, registration, tokens, the store, who may sign
  in, composition, configuration with two providers, state, compatibility, testing, the smallest
  first version
- [x] T010 plan.md: the three options compared, the prototype's results and findings, build or
  adopt, the constitution check, follow-up issues
- [x] T011 `docs/roadmap.md`: the item, as planned and awaiting a decision

## Phase 4: Decide

- [ ] T012 Review of spec.md and plan.md, and the six decisions listed in spec.md, "Decisions for
  the reviewer"
- [ ] T013 The decision recorded in #136
- [ ] T014 Follow-up issues opened for the chosen option, or #136 closed with the reason

## Phase 5: Build (only if option 3 is chosen)

Each group is one follow-up issue; plan.md, "Follow-up issues", gives the order.

- [x] T015 `CredentialProvider.invalidate` is given the refused credential; a provider may renew
  before expiry (`src/executor`)
  ([specs/181-refused-credential](../181-refused-credential/spec.md))
- [x] T016 `server.auth.type: upstream` and `credentials.type: person` in the schema, the JSON
  schema and the startup checks; `instant-mcp env` refuses the mode
  ([specs/182-per-person-config](../182-per-person-config/spec.md), which also settles the field
  names)
- [x] T017 The encrypted file store, its lock and its change counter; sign-in records with
  current and spent refresh token digests; `instant-mcp auth list`, `remove`, `rotate-key`, each
  tested as a child process beside a running server; the constitution amendment for stored
  credentials ([specs/183-per-person-store](../183-per-person-store/spec.md);
  the amendment is [specs/187-stored-credentials-amendment](../187-stored-credentials-amendment/spec.md))
- [x] T018 The offline test provider in `test/helpers`; the upstream OAuth client; the `person`
  credential provider with one renewal at a time
  ([specs/184-upstream-client](../184-upstream-client/spec.md))
- [x] T019 Settle whether the upstream sign-in fits `oidc-provider`'s interaction with the state
  made only after consent; if not, write the server. It fits
  ([specs/185-authorization-server](../185-authorization-server/spec.md), "The question this
  change starts with")
- [x] T020 The authorization server, the consent page, the callback, the HTTP routes
  ([specs/185-authorization-server](../185-authorization-server/spec.md))
- [x] T021 One test per defense, D-01 to D-20, and the checklist that records each was seen to
  fail without its defense; D-13 and D-18 also across a restart and across processes
  ([checklist](../185-authorization-server/checklist.md))
- [x] T022a The guide, `docs/how-to/call-the-api-as-each-person.md`, with GitHub and Google as
  worked examples, each run against the provider's real endpoints as far as that goes without an
  account there; `docs/configuration.md`, `docs/how-to/fix-common-errors.md`
  ([specs/186-per-person-guide](../186-per-person-guide/spec.md))
- [ ] T022b A person signs in at GitHub and at Google with a registered client, and the guide
  records it with the date. Needs an account at each provider, a public https address and a
  browser (#186)
- [ ] T023 Real clients: Claude (web, desktop), Claude Code, ChatGPT, VS Code, each recorded with
  the date. The guide has the table, every cell "Not run" (#186)
