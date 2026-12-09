# Preset: GitHub REST API

```sh
npx instant-mcp init github --out github
```

Last verified: 2026-12-09, by the Instant MCP maintainers, against API version 1.1.4
(description SHA-256 `b256445d4feaf9e3357d7017d66207c23c09a5f7099f437901adc18351c9dab9`). Verified
means: `init github` and `validate` were run against GitHub's published description. No request
was made to api.github.com with a token for this check; the four operations this preset shares
with [`examples/github`](../../examples/github) were called there.

The REST API of github.com at <https://api.github.com>. GitHub's description has about 1,300
operations, more than 600 of them writes. This preset is not affiliated with or endorsed by GitHub.

## What it exposes

Eight operations, all reads: enough for an agent to look at a repository, its issues and its pull
requests.

| Tool                              | Request                                                    |
| --------------------------------- | ---------------------------------------------------------- |
| `repos_get`                       | `GET /repos/{owner}/{repo}`                                |
| `issues_list-for-repo`            | `GET /repos/{owner}/{repo}/issues`                         |
| `issues_get`                      | `GET /repos/{owner}/{repo}/issues/{issue_number}`          |
| `issues_list-comments`            | `GET /repos/{owner}/{repo}/issues/{issue_number}/comments` |
| `pulls_list`                      | `GET /repos/{owner}/{repo}/pulls`                          |
| `pulls_get`                       | `GET /repos/{owner}/{repo}/pulls/{pull_number}`            |
| `pulls_list-files`                | `GET /repos/{owner}/{repo}/pulls/{pull_number}/files`      |
| `search_issues-and-pull-requests` | `GET /search/issues`                                       |

The tool list takes about 6,200 tokens of an agent's context. Every other operation, including
every write, is never listed to the agent and cannot be called by name. The allowlist uses GitHub's
operationIds as written (`repos/get`); a tool name cannot contain `/`, so the tool is `repos_get`.

## Credentials: a token in `GITHUB_TOKEN`

The configuration names the variable and never holds the token. Create a fine-grained personal
access token with the least access that covers what you want the agent to read:

1. Open <https://github.com/settings/personal-access-tokens/new>.
2. Give it a name and a short expiration.
3. **For public repositories only:** under **Repository access** choose **Public repositories**
   and add no permissions. This token can read what anyone can read and can change nothing.
4. **For private repositories:** choose **Only select repositories**, pick them, and under
   **Repository permissions** set these to **Read-only** and nothing else:
   - **Metadata** (GitHub adds it itself)
   - **Issues**, for the three `issues_*` tools and the search
   - **Pull requests**, for the three `pulls_*` tools and the search
5. Generate the token and copy it. GitHub shows it once.

Give no write permission. The preset has no write operation, and a read-only token is a second
limit on top of that: an operation added to the allowlist by mistake could still change nothing.

```sh
export GITHUB_TOKEN=github_pat_...
npx instant-mcp validate --config github/instant-mcp.yaml
```

`validate` checks that the variable is set. It does not contact GitHub.

## The description

`init github` downloads GitHub's description from the `main` branch of
[github/rest-api-description](https://github.com/github/rest-api-description) (MIT license; about
14.5 MB), saves it as `api.github.com.json` next to the configuration, and pins it by its SHA-256.
The configuration sets `api.maxDocumentBytes` to 20 MiB, because the default limit is 5 MiB.

GitHub updates that file most days, so the download is usually newer than the one this preset was
checked against. `init` says so, and goes on only if all eight operations are still in it and are
still reads. Your configuration pins the file you downloaded; to move to a newer one later, run
`npx instant-mcp refresh --config github/instant-mcp.yaml`, which lists what changed.

## Things to know

- GitHub's responses are large. Agents usually pass `per_page` to keep results small; see
  [Return only the fields an agent needs](../../docs/how-to/shape-a-response.md) to cut them down.
- `GET /repos/{owner}/{repo}/issues` returns pull requests as well as issues. Entries with a
  `pull_request` field are pull requests.
- GitHub limits search to 30 requests a minute for a token. Past the limit the agent sees GitHub's
  `HTTP 403` or `HTTP 429` answer as a tool error. Instant MCP does not retry.

[`examples/github`](../../examples/github) walks through a smaller version of this configuration
by hand, with what an agent's run looks like.
