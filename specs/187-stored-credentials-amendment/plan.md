# Implementation Plan: Constitution amendment for stored credentials

**Branch**: `fv/187-work` | **Date**: 2026-12-10 | **Spec**: [spec.md](spec.md)

## Summary

One document changes: `.specify/memory/constitution.md` gains a rule in principle III, a clause in
its rationale, an item in principle VI's list, and a new version line. One row of the plan of spec
136 points at the amendment it proposed. No code and no test changes.

## Constitution Check

Against version 1.0.0, the version this change amends.

| Principle | Status |
| --- | --- |
| I-II | Not affected. |
| III. Secrets out of config, logs, output | Amended: a fifth rule, for credentials that are stored. The four existing rules are unchanged. |
| IV-V | Not affected. |
| VI. Safety boundaries are tested | Amended: the list names the new boundary. The existing store already has the tests (see "Migration"). |

Governance: the amendment is a pull request that updates the file, states the reason ([spec.md](spec.md),
"Why") and notes the migration (below). The version rule gives MINOR: guidance is materially
expanded and no principle is removed or redefined.

## Design decisions

- **A rule in principle III, not a seventh principle.** The plan of spec 136 placed it there, the
  principle is already the one about secrets, and principle VI's "Principles I–III" then covers it
  without a second edit of scope.
- **Scoped to what Instant MCP obtains or creates and keeps in its own storage.** A wider wording
  ("credentials that are stored") would also have described the operating system's keychain and
  `install --copy-env`, which Instant MCP writes to at the operator's request and does not own.
  Those would have become violations the day the amendment merged, or exceptions to argue about.
- **The outcome is stated** ("a copy of the store without the key MUST NOT yield a credential"),
  so that a scheme that encrypts values but leaves, say, a bearer token in a file name or an index
  does not pass on the letter. It is also the form a test can assert.
- **"Not kept with them" is spelled out** as not in the store and not in an ordinary configuration
  document, which is where principle III's first rule already keeps secrets out of. Where the key
  does come from (an environment variable today) stays a design decision.
- **No cipher is named.** A constitution that names AES-256-GCM needs an amendment to change it.
- **Principle VI's list is extended** rather than left to its general clause, because reviewers
  read the list.
- **The title of principle III is kept.** Earlier plans cite it by title.
- **No sync report comment in the file.** The file has none today; the reason and the migration
  are recorded here and in the pull request, which is what the governance section asks for.

## Migration

- **Code**: none. The only storage of this kind is `src/store` (spec 135): values sealed with
  AES-256-GCM, the key from the variables named by `store.keyEnv`, a key in the configuration
  refused as an unknown field. Its tests assert the allowed and the rejected path
  (`test/store/file-store.test.ts`, `test/store/redaction.test.ts`, `test/store-cli.test.ts`).
- **Specs**: `specs/136-per-person-upstream/plan.md`, the row for principle III, now says the
  proposed amendment was made and where. Earlier plans were checked against 1.0.0 and none
  introduced a store other than spec 135, which meets the rule.
- **Templates**: `.specify/templates/plan-template.md` reads its gates from the constitution file
  and names no version. Nothing to change.
- **Documentation**: `docs/architecture.md` already records the secret store as "each record
  encrypted with a key from the environment". It agrees with the amended text.
- **Issue #183** (the per-person store) is built against 1.1.0: spec 136, FR-007 and D-19 are the
  rule applied, and user story 6 ("a stolen store is not a stolen set of accounts") is its test.

## Not verified here

- That the per-person store of #183 meets the rule. It is not built yet; its pull request carries
  the constitution check.
