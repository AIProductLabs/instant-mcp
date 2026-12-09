# Feature Specification: Manager tools, to add and configure an API from inside the agent session

**Feature Branch**: `fv/50-work`
**Created**: 2026-12-08
**Status**: Implemented for a local server over stdio. The hosted form is not in this change.
**Input**: Issue #50

Setup happens outside the conversation today: write a configuration, register the server, restart
the client. With `serve --manage` the server also has four tools through which an agent finds an
API, searches its operations and proposes a set of read operations. A person approves the proposal,
and the new tools are served in the same session. `docs/architecture.md` and
`docs/product-direction.md` name this as the optional "builder MCP".

The agent configuring its own access removes the review a person does today. Everything below is
written to keep that review.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - From an API URL to a new tool, with one approval (Priority: P1)

A person has started `instant-mcp serve --manage --config ./instant-mcp.yaml` from their client and
asks the agent to "connect the weather API". The agent finds the description, searches it, and
proposes two read operations. The person approves once. The two tools are in the tool list without
a restart, and the agent calls one.

**Independent test**: `test/manage.test.ts`, "adds a read operation after one approval by code,
without a restart".

**Acceptance scenarios**:

1. **Given** a server started with `--manage` and no configuration file, **when** the client lists
   the tools, **then** it gets the four manager tools and nothing else.
2. **Given** a proposal a person approved, **when** `apply_proposal` runs, **then** the
   configuration and the description are written, the server sends
   `notifications/tools/list_changed`, `tools/list` includes the new tools, and a call to one
   reaches the API.
3. **Given** the file that was written, **when** `instant-mcp validate --config` reads it,
   **then** it is accepted, the description is pinned by `api.source.sha256`, and no operation has
   `allowWrite`.

### User Story 2 - Nothing changes without a person (Priority: P1)

**Acceptance scenarios**:

1. **Given** a proposal nobody approved, **when** the agent calls `apply_proposal` (with no code,
   with a wrong code, or where the person declines, cancels or leaves the box unticked), **then**
   the call fails, no file is written, the tool list is unchanged and no notification is sent.
2. **Given** three wrong codes, **then** the proposal is discarded and the right code no longer
   applies it.
3. **Given** a proposal older than ten minutes, **then** it cannot be applied.
4. **Given** an approval, **then** it applies once: a second `apply_proposal` fails.
5. **Given** the configuration file changed between the proposal and the approval, **then**
   nothing is applied: what was approved is not what would happen.

### User Story 3 - What the agent cannot ask for (Priority: P1)

**Acceptance scenarios**:

1. **Given** a write operation among those proposed, **then** the proposal is refused.
2. **Given** an argument the tools do not have (`allowWrite`, `allowPrivateNetwork`, `baseUrl`,
   `token`), **then** the call is refused, and the argument's name and value are not repeated.
3. **Given** `tokenEnv` that is not the name of a variable set where the server runs (a token, for
   example), **then** the proposal is refused and the value is not repeated, in the answer or on
   stderr.
4. **Given** a server started without `--allow-private-network`, **when** `find_api` is given a
   plain `http:` URL, a loopback address or the metadata address, **then** it is refused and no
   request is made.

### User Story 4 - The person sees what they approve (Priority: P1)

**Acceptance scenarios**:

1. **Given** a proposal, **then** the approval text names the origin calls go to, each operation
   with its method and path, the description's URL and SHA-256, the variable a credential is read
   from, whether private addresses are allowed, the file that is written, and the operations that
   stop being exposed.
2. **Given** a client that declared the elicitation capability, **then** the text is shown in the
   client's dialog when `apply_proposal` is called, and no code exists.
3. **Given** a client without it, **then** the text and a one-time code are printed on the
   server's stderr when the proposal is made, and the code is not in any tool result.

### User Story 5 - Off unless asked for (Priority: P1)

**Acceptance scenarios**:

1. **Given** `serve` without `--manage`, **then** no manager tool is listed, calling one is an
   unknown tool, and the server does not declare `tools.listChanged`.

## Requirements *(mandatory)*

### The tools

- **FR-001** `serve --manage` adds four tools beside the API's own:

  | Tool | What it does |
  | --- | --- |
  | `find_api` | Given a URL (an API's base URL or its OpenAPI document), downloads and loads the description. Returns an id, the title and version, the document's URL, size and SHA-256, the origin calls would go to, the number of read and write operations, and the tags of the read operations. |
  | `search_api_operations` | Searches that description's operations by text. Returns ids, methods, paths and summaries; a write is marked `write: true`. |
  | `propose_tools` | Records a proposed set of read operations and returns the exact configuration that would be written. |
  | `apply_proposal` | Applies a proposal a person has approved. |

- **FR-002** The search tool is named `search_api_operations`, not `search_operations` as the issue
  has it: `search_operations` is the name of a search-mode tool (`tools.mode: search`), which a
  managed configuration may use.
- **FR-003** The manager tools' names are reserved. A proposal that would give an operation one of
  them (or the name of a search-mode tool) is refused, and a configuration that does is not served
  with `--manage`.
- **FR-004** `find_api` takes a URL only. It does not read local files, and there are no preset
  names: the project has no presets.

### Approval

- **FR-010** A proposal changes nothing. Only `apply_proposal` writes, and only after an approval.
- **FR-011** Where the client declared the form elicitation capability, `apply_proposal` asks the
  person in the client's dialog. The change is applied only when the answer is `accept` with the
  box `approve` ticked. `decline`, or `accept` without the box, ends the proposal; `cancel`, no
  answer within five minutes, or a failed request leaves it to be asked again.
- **FR-012** Otherwise, `propose_tools` prints the change and a one-time code on the server's
  stderr, and `apply_proposal` takes the code. The code has eight characters from an alphabet of 31,
  is compared in constant time, is valid for the proposal it was printed with, and is never in a
  tool result. Three wrong codes discard the proposal.
- **FR-013** A proposal lives ten minutes and is applied at most once. The ten minutes are measured
  when the approval arrives, not when it was asked for: a dialog answered after the proposal
  expired approves nothing. At most eight wait at a
  time; applying one discards the others.
- **FR-014** The approval text states: the API's title and version; the description's URL and
  SHA-256; the origin calls go to; each operation's method, path and id; that no write is enabled;
  the credential (the variable's name and how it is sent, never a value); whether private
  addresses are allowed; the file written and whether it replaces one; and the operations that are
  exposed now and would not be.
- **FR-015** `apply_proposal` refuses when the configuration file, the place the description
  goes, or the address calls go to is not as it was when the proposal was made.
- **FR-016** What is approved is what is loaded. The proposal's text is read as the server reads
  the file, with the environment's overrides applied, before it is offered. When
  `INSTANT_MCP_BASE_URL` is set where the server runs, the approval text and the tool's answer
  give that address as where calls go, and say that it replaces the description's. A text that
  would not load there is not proposed.

### What cannot be proposed

- **FR-020** A proposal is built by `buildConfiguration`, the function `init` and `serve --api`
  use: it selects read operations only and reads its own output back, refusing a result that
  selects anything else or enables a write. `allowWrite` remains a manual edit to the file.
- **FR-021** No tool has an argument for a secret's value. `tokenEnv` is the name of an
  environment variable; a name that is not set where the server runs is refused, so a token sent
  in its place is refused too, and it is never repeated. A credential the operations require whose
  variable is not set refuses the proposal.
- **FR-022** No tool has an argument for the base URL or for `allowPrivateNetwork`. The origin
  comes from the description (its first absolute `servers` entry) or from the URL given to
  `find_api`, and is in the approval text. Private, loopback, link-local and metadata addresses,
  and plain `http:`, are refused unless the person started the server with
  `--allow-private-network`; the approval text then says so and the file has
  `http.allowPrivateNetwork: true`.
- **FR-023** Unknown arguments are refused without being repeated.

### What is written

- **FR-030** An applied proposal writes the configuration to `--config` and the description next
  to it, pinned by `api.source.url` and `api.source.sha256`. The configuration is loaded from the
  file by the code `serve` starts with; if it does not load, the previous files are put back and
  the tools are unchanged.
- **FR-031** A proposal replaces the whole configuration. The file it replaces is kept as
  `<config>.previous`. A description file with other content is never replaced: the new one gets
  a name with part of its hash. The same holds when the description's own file name is the
  configuration's or that of `<config>.previous`, whether or not those files exist yet.
- **FR-032** `--config` need not exist when a managed server starts. Its name must end in
  `.yaml`, `.yml` or `.json`, the formats the loader reads. A `.json` file is written as JSON
  (values only: JSON has no comments), and the text returned by `propose_tools` is that JSON.

### Untrusted text

- **FR-040** Titles, summaries, tags and paths returned by the manager tools are single lines with
  control and invisible characters removed, cut to 200 characters (titles 120). The tools'
  descriptions and results say that text from a description is data, not instructions.

### The server

- **FR-050** In manager mode the server declares `tools: { listChanged: true }` and sends
  `notifications/tools/list_changed` after a proposal is applied. Without `--manage` neither
  happens.
- **FR-051** `--manage` requires `--config`, is refused with `--api`, with `INSTANT_MCP_API`, and
  with the HTTP transport (on the command line or in the configuration).
- **FR-052** Each manager call writes one `tool-call` log line with the tool's name, the outcome
  and an error code; never an argument. Proposals, approvals and refusals are also said on stderr.

## Out of scope

- **The hosted form** (Claude on the web, ChatGPT): one hosted server to which APIs are added in
  chat. The HTTP transport builds a server per request and has no connected client to notify or to
  ask, and the applied configuration would need storage on the host and a rule for who may
  approve. Not in this change; `--manage` is refused over HTTP.
- An approval shown at a local URL. The dialog and the code on stderr are the two channels.
- Editing a configuration in place (adding one operation and keeping hand-made edits). A proposal
  replaces the file; the previous one is kept.
- More than one API on a server: a configuration has one `api`.
- Names of keychain entries: credentials are read from environment variables.
- Deploying a hosted instance from chat; multi-user management.

## Not verified

- **No client was driven by hand.** The flow was run with the SDK's client over stdio against the
  built CLI and the weather API, with the code channel. Which clients act on
  `tools/list_changed` mid-session and which support elicitation is recorded in
  `docs/clients.md` as Unverified, with what each client's documentation says.
