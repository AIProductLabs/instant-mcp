# Implementation Plan: JSON output and the `operations` command

**Branch**: `fv/128-work` | **Date**: 2026-12-08 | **Spec**: [spec.md](spec.md)

## Summary

`src/cli/output.ts` holds `CommandOutput`: a command gives it the text for a person, the fields of
its result, its warnings, and the error it ends with. Without `--json` the text is written as it
always was; with `--json` the text is dropped and one document is written when the command ends.
`init`, `fetch`, `refresh` and `validate` report through it. `src/cli/operations.ts` is the new
command: it calls `locateByUrl` / `locateFile` and `resolveBaseUrl` from `src/cli/init.ts`, and
`toolForOperation` from the catalog for each operation's tool name and size. The schema is
`schema/cli-output.v1.schema.json`. No dependency is added.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Supported. `operations` lists, it does not expose: nothing it prints becomes a tool until an operator puts it in a configuration. `init --json` selects exactly what `init` selects, reads only, through the same `buildConfiguration`. A program that applies a preview runs `init`, with its validation. |
| II. Fixed, validated upstream destinations | Compliant. `operations` downloads through `locateByUrl`, the code `init` uses: https only, private addresses refused, redirects and DNS revalidated, a size limit. No new download path. |
| III. Secrets out of config, logs, output | Compliant. None of the commands reads a credential. The output names a variable, a type and a header. Tests run every command with the variable set and check its value is in neither stream. |
| IV. Small internal interfaces | Compliant. One class between a command and stdout. Failures carry a code beside the message they already had (`Outcome.code`, `Selection.code`); nothing else about them changed. |
| V. Portable core | Compliant. CLI only. The runtime and the transports are unchanged. |
| VI. Safety boundaries are tested | Compliant. Tests cover that `operations` and `--dry-run` write nothing, that a write is refused by `init --operations` with a code, that hostile summary text is cleaned, and that no credential value is printed. |

No deviations.

## Design decisions

- **The name is `operations`**, not `init --list`. It writes nothing and decides nothing, so it is
  not a mode of the command that writes a configuration; and its options are a subset of `init`'s.
- **The result fields are at the top level**, beside `ok`, `command`, `warnings` and `errors`,
  not under a `result` key. `validate --json` already printed its fields at the top level; nesting
  would have meant breaking it or having two shapes. `CommandOutput.set` refuses the four names.
- **`validate --json` changes in two ways.** It gains the four shared fields, and an invalid
  configuration prints `{"ok": false, ...}` where stdout used to be empty. A reader that parsed
  stdout only after exit status 0 is not affected.
- **stderr is unchanged with `--json`.** The same sentences go there. Suppressing them would hide
  them from a person watching a CI log, and a program reads stdout.
- **Codes come from where the failure is raised.** `DescriptionFetchError.code` and
  `OpenApiLoadError.code` existed and are passed through. A base URL search that fails on every
  path is `description-not-found`: each path failed for its own reason, listed in the message.
- **Usage errors answer in JSON too**, with `usage` and exit status 2. When the arguments do not
  parse at all, `--json` is looked for in them as typed.
- **`exposable` is about the tool, `access` about policy.** A write is `exposable: true`,
  `access: "write"`: a tool can be made from it, and `init` will not select it.
- **An unknown base URL is a warning for `operations`.** Listing does not need it. `init` still
  fails on it.
- **`init --dry-run` keeps the checks of a real run**, including the one for an existing file, so
  a preview that succeeds is followed by a run that succeeds unless something changed in between.
- **`configuration` is always in `init --json`**, not only with `--dry-run`: one shape, and the
  text is what a caller would otherwise read back from the file.
- **The schema is written by hand** and checked by Ajv in strict mode in the tests. A result's
  fields are required when `ok` is `true` and optional otherwise.

## Not done here

- `stats --json` keeps its own report. It is not in the issue's list, and wrapping it would break
  its readers for no gain to the programs this is for.
- `install`, `uninstall`, `connect`, `env` and `token` have no `--json`.
- `operations` has no `--tag` or `--operations` filter: a reader filters the list.
