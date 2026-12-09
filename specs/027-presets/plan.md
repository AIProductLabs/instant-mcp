# Implementation Plan: Presets

**Branch**: `fv/27-work` | **Date**: 2026-12-09 | **Spec**: [spec.md](spec.md)

## Summary

`presets/<name>/` holds a configuration and a README; `package.json` ships the directory.
`src/presets/index.ts` reads it: `listPresets`, `readPreset`, and the name rule. `src/cli/preset.ts`
holds the two commands. `init <name>` loads the preset's text with `parseConfig`, downloads
`api.source.url` with `downloadDescription`, loads the description, builds the tool catalog from
the preset's allowlist, and writes both files with the code `init` writes with (`targetBlocker` and
`writeFiles`, taken out of `initCommand` unchanged). `src/cli/run.ts` decides that an argument is a
preset. `scripts/check-presets.mjs` and `.github/workflows/presets.yml` are the upstream check. No
dependency is added.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Supported. A preset's allowlist is a file a person wrote and a reviewer read; `init <name>` copies it and adds nothing. It is all or nothing: an allowlisted operation that is missing, or that policy now keeps out because it became a write, stops `init` with nothing written. The shipped presets enable no write, and a test fails on one that does. The person still reviews the tool list `init` prints, and `validate` and `serve` load the file by the same rules as any other. |
| II. Fixed, validated upstream destinations | Compliant. The description is downloaded through `downloadDescription`, the code `fetch` and `refresh` use. `--allow-private-network` is the operator's flag, for the download only; nothing in a preset's file can turn it on for the download. The base URL is the preset's, fixed in the file, and validated by the loader. |
| III. Secrets out of config, logs, output | Compliant. `init <name>` is given an empty environment for loading the preset and reads no credential. The file names a variable. A test runs it with the variable set and checks the value is in no output and no file. |
| IV. Small internal interfaces | Compliant. Presets are read through three functions; the directory is injectable (`CliDeps.presetsDir`), which is how the tests run without the network. No plugin surface: a preset is data, in this repository. |
| V. Portable core | Compliant. CLI only. The runtime, the transports and the configuration schema are unchanged, and a preset is an ordinary version 1 configuration. |
| VI. Safety boundaries are tested | Compliant. Tests cover: only the curated reads are exposed; a removed operation and a read that became a write are refused with nothing written; plain http and loopback are refused for the download without the flag; no credential value is printed; no file is replaced without `--force`; a name cannot leave the presets directory. |

No deviations.

## Design decisions

- **A preset's file is copied, not generated.** The comments a curator wrote reach the person who
  runs `init`. The one change `init` ever makes is the hash, when the download is another
  description, and it replaces the 64 characters where they are so that every other byte stays.
- **What is a preset name.** A plain name (`^[a-z0-9][a-z0-9-]{0,63}$`) that is not a file in the
  current directory. A URL has a scheme and a path usually has a separator or an extension, so
  neither is mistaken for one; a file with a preset's name wins, so nothing that worked changes.
  A plain name that is neither now fails with the list of presets, where it used to fail with
  "file not found".
- **The one-line description is the first line of the configuration**, `# Preset: ...`. The issue
  gives a preset two files; a third for one sentence was not worth it. A test requires the line.
- **The GitHub preset follows the `main` branch** of github/rest-api-description, as the issue
  describes ("download by URL and then pin locally"), not one commit. A commit URL would always
  match its hash, and would hand every user a description that is months old by the time they run
  it. `examples/github` keeps its commit URL: it is a walkthrough whose printed output must match.
- **Changed upstream: warn and continue, if the allowlist still holds.** See the spec's last
  section. "Still holds" means the catalog builds from the preset's allowlist and policy excludes
  none of it. The catalog alone is not enough: it leaves a write without `allowWrite` out quietly,
  which would give the person seven tools where the preset promises eight.
- **Parameters are not compared.** The description a preset was checked against is not kept, so
  there is nothing to compare a changed operation with. The warning says to read the tool list.
- **`nws` is a preset and stays an example.** `examples/nws` has the committed description that
  the getting-started guide, the smoke tests and the library documentation use. The preset has the
  same allowlist and pin, and a test fails when they differ.
- **`init <name> --json` is the `init` document** with a `preset` field, and `preset` as a value
  of `baseUrlFrom` and `selection`. `presets` joins the commands that take `--json`.
- **The upstream check opens one issue and updates it**, since GitHub's description changes most
  weeks. It never fails a pull request.

## Not done here

- A hosted or community registry of presets outside this repository (out of scope in the issue).
- Presets that enable a write (out of scope in the issue).
- A diff of what changed in an allowlisted operation's parameters, for the reason above. It would
  need a record of each operation kept with the preset.
- The upstream check opens an issue, not a pull request: updating a preset includes a real run by
  a person.
- `--token-env` and `--keychain` with a preset. The file can be edited; the output says how.
