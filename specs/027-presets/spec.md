# Feature Specification: Ready-made configurations for common APIs (`instant-mcp init <name>`)

**Feature Branch**: `fv/27-work` (issue AIProductLabs/instant-mcp#27)

**Created**: 2026-12-09

**Status**: Implemented. What was left out is listed under "Not done here" in [plan.md](plan.md).

**Input**: "`init` from a URL works when an API publishes a loadable OpenAPI description at a
findable address, and it can only propose a mechanical starter allowlist. For popular APIs we can
do better: a maintained configuration with a curated set of operations that a person chose for
being useful to an agent. This is also the answer for very large APIs (GitHub has about 1,300
operations), where 'pick a meaningful handful' is the hard part."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A person gets a working configuration by naming an API (Priority: P1)

`instant-mcp init <name>`, where the name is a preset's and not a URL or a file, copies the
preset's configuration into the target directory, downloads the description the preset names,
checks it against the hash the preset pins, and prints what `init` from a URL prints: the summary
`validate` gives, the variable to set, and the client setup.

**Independent Test**: `init nws` and `init github` against a local HTTP server that serves the
description, then `validate` on the result.

**Acceptance Scenarios**:

1. **Given** `init nws --out <dir>`, **Then** `validate` accepts the configuration with no edits,
   and the file is the preset's, byte for byte.
2. **Given** `init github --out <dir>` and `GITHUB_TOKEN` set, **Then** `validate` accepts the
   configuration and it exposes only the curated read operations: no other read, no write.
3. **Given** a name that is no preset and no file, **Then** `init` fails and lists the presets.
4. **Given** a file in the current directory with a preset's name, **Then** it is read as a file,
   as before.
5. **Given** a configuration or a description already in the target directory and no `--force`,
   **Then** nothing is downloaded and nothing is replaced.

### User Story 2 - The API has moved on since the preset was checked (Priority: P1)

A preset pins the description it was checked against, and the description is not shipped. When the
download is another one, `init <name>` warns that it is newer than the one the preset was checked
against, and continues only if the preset's whole allowlist still holds.

**Acceptance Scenarios**:

1. **Given** a changed description that still has every allowlisted operation as a read, **Then**
   `init` succeeds with the warning `preset-description-changed`, and the configuration pins the
   downloaded description and differs from the preset's file in the hash alone.
2. **Given** a description that no longer has an allowlisted operation, **Then** `init` fails with
   `preset-out-of-date` and writes nothing.
3. **Given** a description in which an allowlisted read is now a write, **Then** the same.

### User Story 3 - A person sees which presets there are (Priority: P2)

`instant-mcp presets` lists the preset names with a one-line description; `--json` prints the list
in the shared format.

### User Story 4 - Maintainers learn that an upstream changed (Priority: P2)

A scheduled job runs every preset against its real upstream and opens an issue when a description
changed or a preset no longer works. It gates no pull request.

## Requirements *(mandatory)*

- **FR-001**: A preset MUST be a directory under `presets/` holding `instant-mcp.yaml` and
  `README.md`, and nothing else. The OpenAPI description MUST NOT be committed or shipped.
- **FR-002**: The packed npm tarball MUST contain each preset's two files and no OpenAPI
  description. `init <name>` MUST read presets from the installed package, with no other lookup.
- **FR-003**: `init <name>` MUST download the description through the code `fetch` uses: https
  only, no credentials sent, private addresses refused, redirects and DNS revalidated, a size
  limit. A preset MUST NOT be able to relax these.
- **FR-004**: `init <name>` MUST NOT read, ask for, print or write a credential value.
- **FR-005**: `init <name>` MUST write either the preset's whole allowlist or nothing. It MUST NOT
  drop an operation, and MUST NOT enable a write, to make a changed description fit.
- **FR-006**: The shipped presets MUST enable no write operation.
- **FR-007**: The options that decide what a generated configuration contains (`--operations`,
  `--tag`, `--max-operations`, `--base-url`, `--token-env`, `--keychain`) MUST be refused with a
  preset, with a message that says where the answer is.
- **FR-008**: Existing behaviour MUST NOT change for a URL, for a path, or for a plain name that is
  a file.
- **FR-009**: Preset tests MUST run against local fixtures with no outside network access. The
  upstream check MUST be a separate, scheduled job that is not a required check.
- **FR-010**: A README per preset MUST say what it exposes, how to get a token and the least access
  it needs, and who last verified it and when. The contribution guide MUST state the rules for a
  new preset.

## Success Criteria *(mandatory)*

- **SC-001**: `instant-mcp init nws --out <dir>` produces a configuration `validate` accepts with
  no edits.
- **SC-002**: `instant-mcp init github --out <dir>` with `GITHUB_TOKEN` set produces a
  configuration `validate` accepts, exposing only the curated reads.
- **SC-003**: `instant-mcp presets` lists both.
- **SC-004**: `npm run smoke:pack` passes with the presets' configuration and README in the
  tarball, and fails on any other file under `presets/`.

## Open question, and the answer taken

The issue asks whether `init <name>` should continue with a warning or stop when the upstream
description has changed since the preset was verified. This implements **continue with a
warning**, as the issue proposes, narrowed by FR-005: it continues only when every allowlisted
operation is still present and still allowed as the preset allows it, and stops otherwise. Stopping
on any change would leave the GitHub preset broken most days, since GitHub publishes a new
description most days. The maintainer can reverse this in one place (`initPresetCommand`, where
`verified` is false).
