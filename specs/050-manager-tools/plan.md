# Implementation Plan: Manager tools

**Branch**: `fv/50-work` | **Date**: 2026-12-08 | **Spec**: [spec.md](spec.md)

## Summary

A new module, `src/manage/`. `Manager` holds the descriptions an agent looked at and the proposals
that wait; `createManagedServer` is an MCP server that lists the four manager tools beside the
tools of the current runtime, and swaps the runtime when a proposal is applied. Finding a
description, choosing the base URL, selecting operations and writing the configuration's text are
the functions `init` and `serve --api` already use (`locateByUrl`, `buildConfiguration`); loading
the written file is the function `serve` starts with. No dependency is added, the configuration
schema is unchanged, and nothing is added to the library entry.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Compliant. This is the "builder workflow" the principle names: a proposal goes through `buildConfiguration` (read operations only, output read back) and then through the loader and the catalog like any file, and it changes the active tool set only after a person approved the exact text. Writes cannot be proposed. |
| II. Fixed, validated upstream destinations | Compliant. No tool takes a base URL. Descriptions are downloaded by `downloadDescription`, which checks the address on every connection and redirect. Private addresses need the command-line option. Returned text is sanitized. |
| III. Secrets out of config, logs, output | Compliant. The only credential argument is a variable's name, checked against the environment and never repeated when refused. Log lines carry the tool's name and outcome only. The approval code is on stderr, never in a result. |
| IV. Small internal interfaces | Compliant. `Manager` takes its approval channel, its loader and its clock as functions; the CLI wires the SDK's elicitation and its own `load`. |
| V. Portable core | Compliant with a limit: stdio only. The stateless HTTP transport is unchanged. |
| VI. Safety boundaries are tested | Compliant. `test/manage.test.ts` has the allowed and the refused path for approval, writes, secrets, private addresses, reserved names and the off switch. |

No deviations.

## Design decisions

- **A proposal is a whole configuration, not an edit.** One function already turns a description
  and a list of read operations into a file that is read back and checked. Editing a file in place
  would need a second path that preserves what it does not understand, including `allowWrite`
  entries, and the approval text would have to describe a merge. The cost: hand-made edits are
  lost when a proposal replaces the file, so the previous file is kept and the approval text lists
  what stops being exposed.
- **Two approval channels, chosen by the client's capability.** With elicitation the answer goes
  from the client's dialog to the server and never through the model. Without it, a code on
  stderr. When the client has a dialog no code is generated at all, so there is nothing to find.
- **The code channel is weaker, and the documentation says so.** An agent that can read the file
  its client keeps the server's stderr in can read the code. The issue names this channel; the
  guide tells the person to prefer a client with elicitation and not to give such an agent the
  log.
- **The dialog needs a ticked box.** `accept` alone is what a client that auto-accepts would send.
- **A token sent as `tokenEnv` is refused by requiring the variable to be set.** A pattern check
  cannot tell `ghp_abc` from a name; the environment can. The refusal does not quote it.
- **Approval is used up before the files are touched**, and the files are compared with what the
  proposal saw. An approval is for one text against one state.
- **Load from the file, then swap.** `activate` reads the file that was just written with the
  loader `serve` uses, so "a file `validate` accepts" is checked by the same code. On failure the
  previous files are put back.
- **`search_api_operations`.** See FR-002.
- **`callRuntimeTool`** is the body of the existing `tools/call` handler, moved out so the managed
  server runs API tools through the same code.
- **stdio only.** One connected client is what both the notification and the dialog need.

## Not done here

- The hosted form, a local approval URL, in-place edits, keychain names: see the spec.
- Checking clients by hand: see "Not verified" in the spec.

## Verified

- `npm run lint`, `npm run typecheck`, `npm run test:coverage` (floors hold; `src/manage` 92%
  statements).
- The built CLI over stdio with the SDK's client, against `https://api.weather.gov`: four tools
  listed; `find_api`, `search_api_operations`, `propose_tools`; `apply_proposal` refused without
  the code and applied with it; one `tools/list_changed` received; `alerts_active_area` called and
  answered 200; `validate` accepted the written file.
