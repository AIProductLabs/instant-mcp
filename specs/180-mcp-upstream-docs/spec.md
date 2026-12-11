# Feature Specification: The documentation of the MCP upstream, and one real server run by hand

**Feature Branch**: `fv/180-work` (issue AIProductLabs/instant-mcp#180)

**Created**: 2026-12-11

**Status**: Done, with what was not run named below. The guide is written, the other documents
say what is built, and the feature was run by hand against five public MCP servers. None of them
needs a credential, and no write was called.

**Input**: "Part of the build of #137 (MCP server as the upstream). Step 5 of 5. Blocked by #179.
The guide, `docs/configuration.md`, `docs/architecture.md`, `SECURITY.md`, the README status
table, and one real upstream MCP server run by hand and recorded with the date."

Earlier work: [137-mcp-upstream](../137-mcp-upstream/spec.md) specifies the feature, FR-016 ("A
how-to guide MUST ship with the feature, and MUST say what is not proxied, what a shared session
means, and that results are untrusted text") and, under "Testing", "One real server, run by hand
and recorded in the guide with the date". Its plan names the risk this step is for: "Real servers
differ from the SDK's. The first run against one may change details of the client."
[176](../176-operation-kind/spec.md), [177](../177-mcp-upstream-client/spec.md),
[178](../178-mcp-snapshot-config/spec.md) and [179](../179-mcp-calls/spec.md) are the code.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - An operator sets an MCP server up from one page (Priority: P1)

**Independent Test**: follow `docs/how-to/use-an-mcp-server.md` from the top; each command prints
what the page shows.

**Acceptance Scenarios**:

1. **Given** the page, **Then** it says what the feature is for and when an API description is
   the better start, what is needed, and the steps in order: list the tools, create the
   configuration, read the definitions, decide what is a read, add the credential, validate,
   serve and call.
2. **Given** the page, **Then** it says what happens when the server changes a tool, with the
   warning, the refusal and the output of `refresh`, and what to do.
3. **Given** the whole configuration on the page, **Then** it matches the JSON schema and loads
   (`test/config-json-schema.test.ts`, which reads every whole configuration in `docs/how-to`).

### User Story 2 - An operator knows the limits before relying on it (Priority: P1)

**Acceptance Scenarios**:

1. **Given** the page, **Then** it says what is not passed on (FR-016), that all callers share
   one session and which tools not to list for that reason (FR-016), and that descriptions and
   results are untrusted text which the pin fixes and does not vouch for (FR-016).
2. **Given** `access: read`, **Then** the page says that it is the operator's statement, that
   nothing checks it, and the one case `validate` warns about.
3. **Given** `SECURITY.md`, **Then** it names what is in scope with `api.mcp`, what the operator
   decides, and what is out of scope.

### User Story 3 - A reader can tell what was run from what was not (Priority: P1)

**Acceptance Scenarios**:

1. **Given** "What has been run", **Then** each row names what was done, with which server, and
   what happened, with the date; and the list under it names what was not run.
2. **Given** the README's status table and the roadmap, **Then** each says that the feature is in
   no release yet, and what the hand run did not cover.

## Requirements *(mandatory)*

- **FR-001**: `docs/how-to/use-an-mcp-server.md` MUST exist and be linked from
  `docs/how-to/README.md`, `docs/configuration.md`, `docs/roadmap.md` and the README's status
  table.
- **FR-002**: It MUST say what is not proxied, what a shared session means, and that results are
  untrusted text (137, FR-016).
- **FR-003**: Every output it shows MUST be one that was seen, and it MUST record the real
  servers, the date and what was not run.
- **FR-004**: `docs/architecture.md` MUST no longer say that nothing calls a tool.
- **FR-005**: `SECURITY.md` MUST state the limits of `api.mcp` that a report can be about.
- **FR-006**: No code changes.

## What was run on 2026-12-11

With the CLI built from this branch (`main` after #202, version 0.7.0 in `package.json`), on Linux
with Node.js 22.23. The commands were typed; the MCP client in front of `serve` was a script that
used the SDK's client over stdio. No account, token or personal detail was sent to any server.

| Server | What it is | Run |
| --- | --- | --- |
| `https://learn.microsoft.com/api/mcp` | "Microsoft Learn MCP Server 1.0.0", revision 2025-11-25. Assigns a session; answers with an event stream. 3 tools, all marked read-only; two have an output schema and return `structuredContent` beside one text block of the same JSON. | `operations --mcp`, `init --mcp --operations`, `validate`, `refresh`, `serve`, seven calls, `stats`; then a changed pin, `response.select`, search mode, `verifySeconds: 0` |
| `https://mcp.deepwiki.com/mcp` | "DeepWiki 4.0.2". No session; event stream. 3 tools, none marked. | `init --mcp`, `access: read` by hand, `validate`, two calls |
| `https://docs.mcp.cloudflare.com/mcp` | "docs-ai-search 0.5.0". No session; event stream. 2 tools, marked read-only. | `init --mcp`, two calls |
| `https://mcp.context7.com/mcp` | "Context7 4.9.9". No session; event stream. 2 tools, marked read-only. | `init --mcp`, one call |
| `https://huggingface.co/mcp` | "co.huggingface/mcp 0.5.7". Assigns a session; answers with JSON. 3 tools, marked read-only. | `init --mcp`, two calls, anonymous |
| `https://api.githubcopilot.com/mcp/`, `https://mcp.notion.com/mcp` | Need a sign-in | `operations --mcp` without a token |

What happened:

- **Every server's tool list was read and pinned, and every call was answered.** The handshake,
  a session where one is assigned, and an answer as JSON and as an event stream worked against
  all five. Nothing in the client had to change. Whether each server accepted the end of its
  session at shutdown was not looked at.
- **Calls** (Microsoft Learn): results of 25 KB and 33 KB as text in 0.2 to 1.4 seconds. A
  number where the schema wants a string: `invalid-arguments` in 0 ms. The tool that is not
  listed: `unknown tool`. The tool list: 2 to 3 ms, from the snapshot.
- **A definition that is not the pinned one.** No server changed a definition during the run. One
  word was added to the description of `microsoft_docs_search` in a copy of the snapshot, and the
  copy was pinned by its new hash. `serve` wrote the warning once (`changed at the MCP server
  since it was pinned (description)`), refused both calls to that tool with `definition-changed`
  (the second in 0 ms), and called `microsoft_docs_fetch`. `refresh` printed the description
  before and now; `refresh --write` put the server's snapshot and its hash back.
- **Shaping**: `select: ["results[].title", "results[].contentUrl"]` on `microsoft_docs_search`
  returned 1791 of 24566 bytes, with the note. `validate` checked the paths against the tool's
  output schema: a path written without `[]` was warned about, and returned `{}`.
- **Search mode** with `direct: [microsoft_docs_search]`: `microsoft_docs_fetch` was found by
  `search_operations` (`id` and `summary`, no `method` or `path`), described and called.
- **A tool error** (DeepWiki, a repository it does not know): the result came back marked as an
  error, with the server's text, and the log line has `outcome: "tool-error"`.
- **`stats`** counted the calls for each tool, `invalid-arguments` in its column,
  `definition-changed` under "Other error", and named the tool that was asked for and is not
  exposed.
- **GitHub and Notion** without a token: "the upstream MCP server asks each person to sign in
  (OAuth); that is not supported yet". GitHub with a made-up token: "the upstream MCP server
  answered HTTP 400".

## Findings

- **Real servers did not differ from the SDK's in any way the client met.** The risk in 137's
  plan did not show on these five. They are five servers that need no credential; it says nothing
  of the rest.
- **Four of the five servers mark every tool read-only, and one marks none.** DeepWiki's three tools only
  read and carry no `readOnlyHint`, so `init --mcp --operations read_wiki_structure` selects
  nothing and says why. The guide shows this case, because an operator will meet it early.
- **A tool can accept a call that looks wrong.** `microsoft_docs_search` has no required
  argument; `{}` passes the pinned schema and the server answers `{"results":[]}`. And
  `microsoft_docs_fetch` with an address that is not Microsoft's answers with a sentence that is
  not marked as an error. Both are the server's to decide and are passed on as they are.
- **A text block and `structuredContent` with the same JSON** is what the two Microsoft search
  tools return. The agent gets the text; shaping reads the structured content. For the same query the log
  had `responseBytes` 25291 on the call that was not shaped and 24566 on the shaped one; the
  text escapes some characters that the structure, written again, does not. That reading was
  not checked further.
- **A credential's value is redacted from the snapshot too.** With a one-character token (`x`,
  typed to see what `init --token-env` writes), the snapshot of DeepWiki had `ma[REDACTED]` for
  `max` and a renamed `x-fastmcp-wrap-result`, so its hash was another, and a server started
  with that token refused the tools pinned without it as changed. No real token is one
  character, and a longer made-up one gave the same snapshot as none. It is written down because
  the refusal is confusing when it happens: a credential whose value occurs in a definition's
  text changes the definition as Instant MCP sees it. Nothing is changed for it here.
- **`init --mcp` writes the schema address of the version in `package.json`** (`v0.7.0`), whose
  published schema does not have `api.mcp` yet. An editor that reads it marks the file until the
  next release. The same is true of every field added between releases.

## Not run

- A server with a real credential: `bearer`, `header` or `oauth2-client-credentials` with
  `api.mcp` have only met the local test server.
- A write, and with it `upstream-session-ended` and "the tool may have run".
- A definition changed by a real server while `serve` runs.
- A session a real server forgot; a tool list in several pages; a result with an image, audio or
  a link; a redirect.
- An MCP client in front (Claude, Cursor, VS Code) and `serve --transport http`.
- A server written to attack.

None of these blocks the documentation. They are named in the guide, in the README's status
table and in the roadmap.

## Out of scope

Changes to the feature. A preset for an MCP server. What 137 lists under "What waits".
