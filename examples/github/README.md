# GitHub REST API example

A large, real API that needs a token. GitHub's published OpenAPI description has 1,288 operations,
619 of them writes. This example gives an agent four reads:

| Tool                              | Request                            |
| --------------------------------- | ---------------------------------- |
| `repos_get`                       | `GET /repos/{owner}/{repo}`        |
| `pulls_list`                      | `GET /repos/{owner}/{repo}/pulls`  |
| `issues_list-for-repo`            | `GET /repos/{owner}/{repo}/issues` |
| `search_issues-and-pull-requests` | `GET /search/issues`               |

The other 1,284 operations are never listed to the agent and cannot be called by name.

This example is not affiliated with or endorsed by GitHub.

To get a configuration like this one in one command, without the steps below, use the preset:
`npx instant-mcp init github --out github` (see
[Start from a preset](../../docs/how-to/start-from-a-preset.md)). This page does the same by hand,
which shows what each part is for.

## Before you start

- Follow [Getting started, step 1](../../docs/getting-started.md#1-install) to install Node.js and
  clone this repository. As in that guide, run the commands below from the directory that contains
  the `instant-mcp` clone.
- You need `instant-mcp` 0.3.0 or later. Version 0.1.0 cannot load this configuration: it has no
  `api.maxDocumentBytes` or `api.source`, and no `fetch` command. Check with
  `npx instant-mcp --version`. If npm does not have 0.3.0 yet,
  [build from source](../../docs/getting-started.md#build-from-source) and use
  `node instant-mcp/dist/cli/main.js` wherever this page says `npx instant-mcp`.
- You need a GitHub account to create a token.

## 1. Download the API description

The description is about 14.5 MB, so it is not committed. Download it next to the configuration:

```sh
npx instant-mcp fetch \
  https://raw.githubusercontent.com/github/rest-api-description/b92256ce46b5b43d8b43e016c9a8158167a23b0a/descriptions/api.github.com/api.github.com.json \
  --out instant-mcp/examples/github/api.github.com.json \
  --max-document-bytes 20971520
```

```text
instant-mcp fetch: the document loads with 2 warnings; 'instant-mcp validate' lists them
Saved: /path/to/instant-mcp/examples/github/api.github.com.json (14548958 bytes)
API: GitHub v3 REST API 1.1.4
Operations: 1288
SHA-256: b3bed8edc0032a53f48c0ee90aa4f99a5895bf1b2123193f17e7554aadf0d6ec
```

The URL names one commit of
[github/rest-api-description](https://github.com/github/rest-api-description) (MIT license), so
everyone downloads the same file. [`instant-mcp.yaml`](instant-mcp.yaml) records that URL and the
SHA-256 above under `api.source`, and `validate` and `serve` stop if the file does not match. The
download sends no credentials. `curl -L -o` with the same URL and path works too.

`--max-document-bytes` is needed because the default limit is 5 MiB. The configuration sets
`api.maxDocumentBytes` for the same reason. The file is listed in `.gitignore`.

## 2. Create a read-only token

Create a fine-grained personal access token with the least access GitHub offers:

1. Open <https://github.com/settings/personal-access-tokens/new> (Settings, Developer settings,
   Personal access tokens, Fine-grained tokens, Generate new token).
2. Give it a name and a short expiration.
3. Under **Repository access**, choose **Public repositories**. This is read-only access to public
   repositories.
4. Add no permissions. Leave every repository and account permission as it is.
5. Generate the token and copy it. GitHub shows it once.

This token can read what anyone can read on github.com and can change nothing. That is a second
limit on top of the allowlist: even an operation you allowlisted by mistake could not write.

The configuration holds only the variable's name:

```yaml
credentials:
  type: bearer # sends "Authorization: Bearer <value of GITHUB_TOKEN>"
  env: GITHUB_TOKEN
```

The token is the value of `GITHUB_TOKEN` in the server's environment. Do not write it in the
configuration (an inline secret is rejected), and keep it out of commits, issues, and logs.

## 3. Check the configuration

Put the token in your shell for the commands on this page:

```sh
export GITHUB_TOKEN=github_pat_...
```

On Windows PowerShell: `$env:GITHUB_TOKEN = "github_pat_..."`.

```sh
npx instant-mcp validate --config instant-mcp/examples/github/instant-mcp.yaml
```

```text
instant-mcp validate: warning: POST /markdown/raw: optional requestBody has no application/json media type and was ignored
instant-mcp validate: warning: POST /repos/{owner}/{repo}/releases/{release_id}/assets: optional requestBody has no application/json media type and was ignored
Configuration: /path/to/instant-mcp/examples/github/instant-mcp.yaml
API: GitHub v3 REST API 1.1.4
Description format: OpenAPI 3.0
Upstream: https://api.github.com

Tools (4):                                                                  bytes  approx. tokens
  issues_list-for-repo             read   GET /repos/{owner}/{repo}/issues   4491            1123
  pulls_list                       read   GET /repos/{owner}/{repo}/pulls    3306             827
  repos_get                        read   GET /repos/{owner}/{repo}          1551             388
  search_issues-and-pull-requests  read   GET /search/issues                 4586            1147
                                                                     total  13934            3485

Tool list by mode (tools.mode):
  direct  4 tool(s)  13934 bytes  approx. 3485 tokens  (in use)
  search  3 tool(s)   1992 bytes  approx.  499 tokens
```

The two warnings are about operations that are not allowlisted and can be ignored. The allowlist
uses GitHub's operationIds as written (`repos/get`); a tool name cannot contain `/`, so the tool is
`repos_get`.

`validate` checks that `GITHUB_TOKEN` is set. It does not contact GitHub.

## 4. Connect a client

Pass the token through the client, which starts the server with its own environment. With Claude
Code:

```sh
claude mcp add github -e GITHUB_TOKEN=github_pat_... -- npx -y instant-mcp serve --config /path/to/instant-mcp/examples/github/instant-mcp.yaml
```

Clients that use the `mcpServers` JSON shape, including Claude Desktop and Cursor:

```json
{
  "mcpServers": {
    "github": {
      "command": "npx",
      "args": [
        "-y",
        "instant-mcp",
        "serve",
        "--config",
        "/path/to/instant-mcp/examples/github/instant-mcp.yaml"
      ],
      "env": { "GITHUB_TOKEN": "github_pat_..." }
    }
  }
}
```

Use an absolute path for the configuration. The client's file now holds the token, so keep it out
of version control. [Getting started, step 5](../../docs/getting-started.md#5-connect-an-mcp-client)
covers clients in more detail, and
[Add an API key or token](../../docs/how-to/add-credentials.md) covers rotating the token.

## 5. Ask the agent

Restart or reload the client, then ask about any public repository:

> What are the open pull requests in modelcontextprotocol/typescript-sdk, and which issues mention
> them?

A typical run:

1. `pulls_list` with `{ "owner": "modelcontextprotocol", "repo": "typescript-sdk", "state": "open" }`.
   The result is a JSON array of pull requests with their numbers and titles.
2. `search_issues-and-pull-requests` once for each pull request, with a query such as
   `{ "q": "repo:modelcontextprotocol/typescript-sdk is:issue 3283" }`. The result has a
   `total_count` and the matching issues under `items`. An empty `items` list means no issue
   mentions that number.
3. Sometimes `issues_list-for-repo` or `repos_get` for more detail.

Each tool result is text: the HTTP status line, the `Content-Type`, and the response body.

Three things about GitHub's API show up in practice:

- GitHub's responses are large: three pull requests are about 57 KB. Agents usually pass `per_page`
  to keep results small. A body over `http.maxResponseBytes` (5 MiB by default) is cut off and the
  tool result says so.
- `GET /repos/{owner}/{repo}/issues` returns pull requests as well as issues. Entries with a
  `pull_request` field are pull requests.
- GitHub limits search to 30 requests a minute for a token. Past the limit, the agent sees
  GitHub's `HTTP 403` or `HTTP 429` answer as a tool error. Instant MCP does not retry.

## What the agent cannot do

The agent's tool list has four entries. Creating an issue, merging a pull request, deleting a
repository, and the rest of the 1,284 other operations are not in it. Naming one anyway is rejected
before any request is made to GitHub. To see this, send the messages by hand (macOS, Linux, WSL, or
Git Bash, with `GITHUB_TOKEN` set as in step 3):

```sh
(
  echo '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"by-hand","version":"0"}}}'
  echo '{"jsonrpc":"2.0","method":"notifications/initialized"}'
  echo '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"issues_create","arguments":{"owner":"octocat","repo":"Hello-World","body":{"title":"hello"}}}}'
  sleep 5
) | npx instant-mcp serve --config instant-mcp/examples/github/instant-mcp.yaml
```

The answer is an error, and the log line on stderr shows that nothing was sent:

```text
{"jsonrpc":"2.0","id":2,"error":{"code":-32602,"message":"MCP error -32602: unknown tool \"issues_create\""}}
{"event":"tool-call","tool":"issues_create","outcome":"rejected","errorCode":"unknown-tool","durationMs":0}
```

Replace the third line with
`{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"repos_get","arguments":{"owner":"octocat","repo":"Hello-World"}}}`
to run a read the same way. A result that starts with `HTTP 200 OK` means GitHub accepted the
token.

To expose a write, you would have to add its operationId to `operations` with `allowWrite: true`
and use a token that is allowed to write. Neither happens by accident. See
[Allow a write operation safely](../../docs/how-to/allow-a-write.md).

## Following GitHub's updates

GitHub updates its description often. To move to the newest one, change `api.source.url` in
`instant-mcp.yaml` to the `main` branch:

```text
https://raw.githubusercontent.com/github/rest-api-description/main/descriptions/api.github.com/api.github.com.json
```

Then see what changed, and save it:

```sh
npx instant-mcp refresh --config instant-mcp/examples/github/instant-mcp.yaml
npx instant-mcp refresh --config instant-mcp/examples/github/instant-mcp.yaml --write
```

`refresh` lists the operationIds that were added, removed, or changed, and says whether any of the
four allowlisted ones are affected. `--write` saves the new file and its hash. See
[Downloading and pinning a description](../../docs/configuration.md#downloading-and-pinning-a-description).
