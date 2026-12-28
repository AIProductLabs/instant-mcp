# Use an MCP server as the upstream

**Goal:** give an agent a few tools of an MCP server that already exists, in place of all of them,
with writes off and with the text of each tool fixed at what you read and approved.

An agent connected straight to an MCP server gets every tool the server lists, the writes with the
reads, and descriptions the server can change tomorrow. With `api.mcp`, Instant MCP stands between
them. The MCP server takes the place of the API and of its OpenAPI description; everything else is
what you know from an API:

- **The allowlist.** Only the tools you list are shown to the agent. Under `operations`, the keys
  are the names of the server's tools. The documentation says "operation" for both: an operation
  is one request to an API, or one call to a tool of an MCP server.
- **Writes are off.** A tool is a write unless you say `access: read`, and a write is exposed only
  with `allowWrite: true`.
- **The pin.** The server's tool definitions are saved to a file when you set up, and pinned by
  hash. The agent is shown that text and no other. A tool whose definition on the server is no
  longer the pinned one is not called until you have read the change and pinned it.

Use it for a service that publishes an MCP server and no API description, or when the MCP server
is the supported way in. When the service has an OpenAPI description, [start from that](start-from-an-api-url.md):
an API call has a method that says whether it writes, and nothing between you and the API.

This is in the repository and in no release yet: 0.7.0 does not have it. To try it before the next
release, clone the repository, run `npm ci` and `npm run build` in it, and write
`node <clone>/dist/cli/main.js` where this guide writes `npx instant-mcp`.

The example is the [Microsoft Learn MCP server](https://learn.microsoft.com/api/mcp), which
searches and fetches Microsoft's documentation and needs no token. Every output on this page was
printed by a run against it on 2026-12-11, with paths shortened; see [What has been run](#what-has-been-run).

## What you need

- The address of the MCP server. It must speak **Streamable HTTP** and be reached by `https`. A
  server that runs as a local program (stdio) cannot be the upstream, and neither can one that
  only speaks the older HTTP+SSE transport.
- If the server needs a credential: **one token or key for the whole deployment**, in an
  environment variable. A server that asks each person to sign in with OAuth, and offers no token
  you can create yourself, cannot be used yet.

## Steps

### 1. See what the server offers

```sh
npx instant-mcp operations --mcp https://learn.microsoft.com/api/mcp
```

```text
MCP server: Microsoft Learn MCP Server 1.0.0
Address: https://learn.microsoft.com/api/mcp
Protocol revision: 2025-11-25

Tools (3: 3 the server marks read-only, 0 it does not):
  microsoft_code_sample_search  read   433  Microsoft Code Sample Search
  microsoft_docs_fetch          read   363  Microsoft Docs Fetch
  microsoft_docs_search         read   289  Microsoft Docs Search

read: the server's own definition says readOnlyHint: true, so init --mcp would write access: read for it. Everything else is a write.
The figure is the approximate number of tokens the tool takes in an agent's context.
Nothing was written.
```

The server is asked for its tool list and for nothing else. For a server that needs a token, add
`--token-env <NAME>`: the value of that variable is sent as a bearer token, to that address only.

### 2. Create the configuration

In an empty directory, name the tools the agent may use:

```sh
npx instant-mcp init --mcp https://learn.microsoft.com/api/mcp \
  --operations microsoft_docs_search,microsoft_docs_fetch
```

```text
MCP server: Microsoft Learn MCP Server 1.0.0
Address: https://learn.microsoft.com/api/mcp
Credential: none
Snapshot: saved to .../learn.microsoft.com.tools.json (SHA-256 84d6264974a997feb8ac4c52f9082a09045f531db32f730bb22e8d7e695fb9b0)
Wrote: .../instant-mcp.yaml

Tools (3: 3 the server marks read-only, 0 it does not):
  microsoft_code_sample_search  read   433  Microsoft Code Sample Search
  microsoft_docs_fetch          read   363  Microsoft Docs Fetch
  microsoft_docs_search         read   289  Microsoft Docs Search

Selected 2 tools; the others are in .../instant-mcp.yaml as comments. Check it with: instant-mcp validate --config .../instant-mcp.yaml
A tool is a write unless its entry says access: read, and a write needs allowWrite: true. What the server says of its own tools is a hint: read each description before you select it.
```

Two files are written. `learn.microsoft.com.tools.json` is the **snapshot**: the definitions of
all the server's tools as it sent them. `instant-mcp.yaml` names it and its hash. Without its
comments:

```yaml
version: 1

api:
  mcp:
    url: "https://learn.microsoft.com/api/mcp"
    tools: "./learn.microsoft.com.tools.json"
    sha256: 84d6264974a997feb8ac4c52f9082a09045f531db32f730bb22e8d7e695fb9b0

operations:
  # microsoft_code_sample_search: { access: read } # Microsoft Code Sample Search
  microsoft_docs_fetch: { access: read } # Microsoft Docs Fetch
  microsoft_docs_search: { access: read } # Microsoft Docs Search
```

Keep both files together, and in version control if the configuration is: the snapshot holds no
secret, and a change to it is then a change somebody reviews.

Without `--operations`, every tool is written as a comment and none is selected. `init` selects
only tools the server itself marks read-only, also when `--operations` names another: that one
stays a comment, with a warning.

### 3. Read what you are approving

Open the snapshot and read the `description` and the `inputSchema` of each tool you selected. This
text is written by whoever runs the MCP server, and it is what the model will read as an
instruction on how and when to use the tool. Instant MCP removes control characters and
invisible characters (Unicode tag characters among them) from it and limits its size; it does not judge what it says. The pin means
that the text you read now is the text the agent gets later. It does not make the text
trustworthy.

If you would rather the agent read your own words, give the entry a `description`; it replaces the
server's:

```yaml
operations:
  microsoft_docs_search:
    access: read
    description: Search Microsoft's documentation. Returns up to ten excerpts.
```

The descriptions inside the input schema stay the server's. A `name` in the entry gives the tool
another name in the same way; the server is still called with its own.

### 4. Decide what is a read

A tool is a **write** unless its entry says `access: read`. Nothing the server says of its own
tool makes it a read: `readOnlyHint` is the server's word, and a server can be wrong or can lie.
`init` writes `access: read` for the tools the server marks read-only so that you see it and
decide. Remove it and the tool is a write again.

A tool the server does not mark comes out as a write. DeepWiki's server, for example, marks none
of its three tools, although all three only read:

```yaml
operations:
  # The server does not mark these 3 as read-only, so each is a write.
  # init never selects these. If you know that one only reads, give it
  # { access: read } in place of { allowWrite: true }.
  # ask_wiki_question: { allowWrite: true } # Ask Wiki Question
  # read_wiki_contents: { allowWrite: true } # Read Wiki Contents
  # read_wiki_structure: { allowWrite: true } # Read Wiki Structure
```

For each one you select, you choose:

| The tool | Entry | Effect |
| --- | --- | --- |
| Only reads, and you have checked | `{ access: read }` | Exposed, and marked read-only to the client |
| Changes something, and the agent may | `{ allowWrite: true }` | Exposed, and marked as a write to the client; many clients then ask before each call |
| Changes something, listed without the opt-in | `{}` | Not exposed |

`access: read` on a tool that writes takes away the client's question before a call, and nothing
checks it: there is no HTTP method to go by. `validate` warns in one case, when the entry says
`access: read` and the server's own definition says `destructiveHint: true`. See
[Allow a write operation safely](allow-a-write.md) for the rest of what a write means.

### 5. Add the credential, if the server needs one

```sh
npx instant-mcp init --mcp https://mcp.example.com/mcp --token-env EXAMPLE_TOKEN
```

writes

```yaml
credentials:
  type: bearer
  env: EXAMPLE_TOKEN
```

and from then on `refresh` and `serve` send the value of `EXAMPLE_TOKEN` with every request to
`api.mcp.url`, and nowhere else. A key in another header is `type: header`, and a token from a
token endpoint is `type: oauth2-client-credentials`; see [Add an API key or token](add-credentials.md)
and [Call an API that issues short-lived tokens](use-oauth-client-credentials.md).

It is one credential for the deployment: every caller acts at the MCP server as that one identity.
The token a client presents to Instant MCP is never sent on. `credentials.type: person` and
`server.auth.type: upstream` are refused with `api.mcp`.

A server that wants each person to sign in answers without a usable token like this:

```text
instant-mcp operations: cannot read the tool list of the MCP server: the upstream MCP server asks each person to sign in (OAuth); that is not supported yet
```

### 6. Check it

```sh
npx instant-mcp validate --config instant-mcp.yaml
```

```text
Configuration: .../instant-mcp.yaml
API: Microsoft Learn MCP Server 1.0.0
Description format: MCP tool list
Upstream: https://learn.microsoft.com/api/mcp

Tools (2):                     bytes  approx. tokens
  microsoft_docs_fetch   read   1449             363
  microsoft_docs_search  read   1155             289
                        total   2604             652

Tool list by mode (tools.mode):
  direct  2 tool(s)  2604 bytes  approx. 652 tokens  (in use)
  search  3 tool(s)  1992 bytes  approx. 499 tokens
```

`validate` reads the two files and contacts nothing. It stops when the snapshot does not have the
pinned hash (`hash-mismatch`), was written for another address, or when a listed tool cannot be a
tool: see [What is checked](../configuration.md#an-mcp-server-as-the-upstream).

### 7. Run it and call a tool

Add the server to a client as any other: [Add the server to an MCP client](connect-a-client.md).
To try one call by hand first:

```sh
(
  printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"check","version":"0"}}}'
  printf '%s\n' '{"jsonrpc":"2.0","method":"notifications/initialized"}'
  printf '%s\n' '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"microsoft_docs_fetch","arguments":{"url":"https://example.com/"}}}'
  sleep 4
) | npx instant-mcp serve --config instant-mcp.yaml
```

```text
instant-mcp serve: serving 2 tool(s) over stdio
{"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"instant-mcp","version":"0.7.0"}},"jsonrpc":"2.0","id":1}
{"event":"tool-call","operationId":"microsoft_docs_fetch","durationMs":678,"outcome":"ok","responseBytes":69,"truncated":false}
{"result":{"content":[{"type":"text","text":"The provided URL is not a valid Microsoft documentation webpage link."}]},"jsonrpc":"2.0","id":2}
```

The tool list comes from the snapshot, so listing the tools costs no request. A call:

1. is refused if the tool is not listed, or is a write without `allowWrite`: the agent is told the
   tool does not exist, and nothing is sent;
2. has its arguments checked against the pinned input schema; a call that does not fit is
   `invalid-arguments`, and nothing is sent;
3. waits until the tool's definition on the server has been compared with the pinned one ([below](#when-the-server-changes-a-tool));
4. is sent as one `tools/call`, by `POST` to `api.mcp.url`, within `http.timeoutMs`.

The agent is given **text**: the text of the result; the JSON of its structured content when
there is no text; and one line such as `(image of 3 bytes omitted, image/png)` in place of an
image, audio, a link or an embedded resource. A result the tool marks as an error stays an error,
with its text. The text is cut at `http.maxResponseBytes`.

A result is untrusted text, as an API response is. A server can write instructions into it, and
the pin does nothing about that: it covers definitions, not results. List the tools of servers you
would let an agent read from.

## When the server changes a tool

The snapshot says what you approved. The server can change a tool afterwards: reword the
description, add an argument, or turn "read-only" on. So before a tool is called, its definition
on the server is compared with the pinned one, over all of its fields. `serve` fetches the
server's tool list when it starts and again when the last comparison is older than
`api.mcp.verifySeconds` (default 300) at the time of a call.

A listed tool that is no longer what was pinned, or is gone, is **refused** until you pin the new
definition and restart. The other tools are served. On stderr, once for each tool:

```text
instant-mcp serve: warning: the tool "microsoft_docs_search" changed at the MCP server since it was pinned (description). Calls to it are refused with definition-changed. Run 'instant-mcp refresh' to see the change, 'instant-mcp refresh --write' to pin it, and restart
```

The agent gets, for each call to it:

```text
Error (definition-changed): the tool "microsoft_docs_search" is not defined by the MCP server as it was when it was approved, so it was not called. The operator must run 'instant-mcp refresh' to see what changed, and restart the server with the new pin
```

The tool stays in the client's tool list, with its pinned text; neither message holds any text of
the server's. A tool that is refused stays refused while the process runs, also when the server
puts the old definition back.

To read the change:

```sh
npx instant-mcp refresh --config instant-mcp.yaml
```

```text
Changed: the MCP server does not list what the local snapshot holds.
SHA-256: 698b28ee9786e7b96450f01093f19c2b0b7b2a9d24e0bf69034a054773d9fb6e -> 84d6264974a997feb8ac4c52f9082a09045f531db32f730bb22e8d7e695fb9b0
Tools: 3 -> 3

Changed (1):
  microsoft_docs_search  description

Listed tool microsoft_docs_search changed:
  description, before:
      Search the official Microsoft/Azure documentation to find the most relevant ...
  description, now:
      Search official Microsoft/Azure documentation to find the most relevant ...

Review these entries under 'operations' before serving the new definitions.

Nothing was written. Run again with --write to save the snapshot and its hash.
```

(The descriptions are printed whole; they are cut here.) Read the new text as you read the first.
If you accept it, `refresh --config instant-mcp.yaml --write` saves the new snapshot and sets
`api.mcp.sha256`, and changes nothing under `operations`. Then restart the server. If you do not
accept it, remove the tool from `operations`.

Two things to know:

- **The window.** A definition can change between a comparison and a call, for up to
  `verifySeconds`. `verifySeconds: 0` compares before every call, at the cost of one more request
  each time. That makes the window short and does not close it: the comparison and the call are
  two requests, and a server can change a tool between answering the one and running the other.
  The agent has still read only the pinned text.
- **A server that is down at startup** does not stop `serve`: it says so on stderr and starts.
  A call then fails with the error of the server, and nothing is called without a comparison.

Run `refresh` on a schedule, or when the server's maintainers announce a release, so that you
read a change before an agent runs into the refusal.

## What works as it does for an API

| Feature | With an MCP server |
| --- | --- |
| [Search mode](serve-a-large-api.md) | The same three tools. A search result has `id` and `summary`, and no `method` or `path`. |
| [A `response` section](shape-a-response.md) | Applies to a result that is JSON: its structured content, or a single text that parses as JSON. `validate` checks the paths against the tool's output schema when the server gives one. |
| [The log](read-the-logs.md) and [`stats`](see-which-tools-are-used.md) | One line for each call, without `method`, `path` and `status`. A result the tool marks as an error has the outcome `tool-error`. |
| [`server.auth`](require-a-token.md), `bearer` or `oauth` | Unchanged: it decides who may call Instant MCP. |
| [`http.allowPrivateNetwork`](private-network.md) | Needed for a server on your own network, or one reached by plain `http`. |
| [`--json`](../json-output.md#an-mcp-server-as-the-upstream) and the [library](../library.md#loadtoolsnapshot) | `operations --mcp`, `init --mcp`, `refresh`, `validate`; `loadToolSnapshot` and `createRuntime`. |

For example, `microsoft_docs_search` returns about 25 KB for a query. With

```yaml
operations:
  microsoft_docs_search:
    access: read
    response:
      select: ["results[].title", "results[].contentUrl"]
```

the agent was given 1791 bytes of the 24566 the server sent.

## What is not passed on

Instant MCP proxies **tools**, and gives **text** back. From the MCP server, none of this reaches
the agent:

- Resources, resource templates and prompts.
- Requests the server makes of the client: sampling, elicitation, roots. Instant MCP declares none
  of these to the server. A tool that needs to ask the person something fails, usually with a
  tool error from the server.
- Tasks, and results that ask for input: `upstream-unsupported`. A tool that can only be run as a
  task cannot be listed.
- Progress, log messages and "the tool list changed" notifications.
- `structuredContent` as a structure, and the tool's output schema: the agent gets the JSON as
  text.
- Images and audio, and the address of a resource link: one line says that something was left
  out.
- The server's own `instructions`.

Also not available with `api.mcp`: more than one MCP server in a configuration (run one Instant
MCP for each), a stdio or HTTP+SSE server as the upstream, `serve --api`, `serve --manage`, and a
configuration from environment variables alone.

## One session for everyone

Some MCP servers assign a session when a client connects. Instant MCP holds **one** session for
the process, and every caller's calls go through it, with the one credential.

A tool whose result depends on an earlier call in the same session (a "current project" that one
tool sets and another reads, a cursor the server keeps) then behaves as if all your agents were
one client: one agent's call changes what another's returns. Several replicas each have a session
of their own, so the same tool also breaks the other way. **Do not list such tools.** Tools that
take everything they need as arguments are not affected.

When the server forgets the session, the next read starts a new one and is sent again. A write is
not sent twice: it fails with `upstream-session-ended`, and the call after it finds the new
session.

## Errors

The codes an agent and the log can show, beside those of an API call
([Fix common errors](fix-common-errors.md#tool-errors)):

| Code | Meaning |
| --- | --- |
| `definition-changed` | The tool is not defined as it was pinned. Nothing was sent. [See above](#when-the-server-changes-a-tool). |
| `upstream-refused` | The server answered 401 or 403. Check the credential. When the message says the server asks each person to sign in, it cannot be used yet. |
| `upstream-http` | Another error status. |
| `upstream-error` | A JSON-RPC error, with its code and its message as one line. |
| `upstream-session-ended` | The server forgot the session and the call is a write, which is not sent twice. Call again. |
| `upstream-protocol`, `invalid-response` | The server answered something that is not an MCP answer. |
| `upstream-unsupported` | The result is a task or asks for input. |
| `response-too-large`, `timeout` | The limits of `http.maxResponseBytes` and `http.timeoutMs`. For a write, a timeout says whether the tool may have run. |
| `call-limit` | The limit of [`http.maxCallsPerMinute`](../configuration.md#a-limit-of-calls-per-minute) is reached. The message says in how many seconds to try again. |

A result with the outcome `tool-error` in the log is not one of these: the tool ran and said that
it failed, and the agent has its text. No message holds the body of a refusal or a credential.

## What has been run

On 2026-12-11, with the CLI built from the repository after 0.7.0, on Linux with Node.js 22, by
hand: the commands of this page, and a script that played the MCP client over stdio.

| What | With | What happened |
| --- | --- | --- |
| `operations --mcp`, `init --mcp`, `validate`, `refresh` | Microsoft Learn (`https://learn.microsoft.com/api/mcp`, "Microsoft Learn MCP Server 1.0.0", revision 2025-11-25; assigns a session, answers with an event stream) | As shown on this page. `refresh` right after `init`: "No change". |
| `serve`, and calls to `microsoft_docs_search` and `microsoft_docs_fetch` | The same | Results of 25 KB and 33 KB as text, in 0.2 to 1.4 s. A number for `query`: `invalid-arguments`, in 0 ms, nothing sent. The third tool, not listed: `unknown tool`. |
| A definition that is not the pinned one | The same. The server did not change; one word was added to the description of `microsoft_docs_search` in a copy of the snapshot, and that copy was pinned | The warning and the refusal shown above. `microsoft_docs_fetch` was still called. `refresh` showed the description before and now; `refresh --write` restored the server's snapshot and its hash. |
| `response.select`, `tools.mode: search` with `direct`, `verifySeconds: 0`, `stats` | The same | 1791 of 24566 bytes returned; `microsoft_docs_fetch` found, described and called through the three tools; `stats` counted the calls, with `definition-changed` under "Other error". |
| `init --mcp`, `access: read` set by hand, two calls | DeepWiki (`https://mcp.deepwiki.com/mcp`, "DeepWiki 4.0.2"; no session; marks no tool read-only) | The outline of a repository as text. A repository it does not know: a result marked as an error, passed on with its text, outcome `tool-error`. |
| `init --mcp` and one or two calls each | Cloudflare's documentation server (`https://docs.mcp.cloudflare.com/mcp`), Context7 (`https://mcp.context7.com/mcp`), Hugging Face (`https://huggingface.co/mcp`; assigns a session, answers with JSON) | Each call answered with text. |
| `operations --mcp` without a token | GitHub (`https://api.githubcopilot.com/mcp/`) and Notion (`https://mcp.notion.com/mcp`) | Refused: "the upstream MCP server asks each person to sign in (OAuth); that is not supported yet". |

Not run:

- **A server with a credential.** No call was made with a real token, so `credentials` with
  `api.mcp` has been run against the local test server only.
- **A write.** None of the five servers has a tool that was called as a write.
- **A real change at a real server.** The refusal was produced by changing the pinned copy.
- **A session a real server forgot**, a list in several pages, and a result with an image.
- **An MCP client in front** (Claude, Cursor, VS Code), and `serve --transport http`. The calls
  were made by a script over stdio.
- **A server written to attack**: instructions in a description or in a result. The automated
  tests cover what Instant MCP does with them; nobody has watched a model read them.

## Related

- [An MCP server as the upstream](../configuration.md#an-mcp-server-as-the-upstream) in the
  configuration reference: every field and rule.
- [Choose which operations to expose](choose-operations.md) and
  [Allow a write operation safely](allow-a-write.md).
- [`specs/137-mcp-upstream`](../../specs/137-mcp-upstream/spec.md): why it is built this way, and
  what waits.
