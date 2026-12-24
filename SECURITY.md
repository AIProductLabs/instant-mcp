# Security policy

## Reporting a vulnerability

Report vulnerabilities privately through GitHub:
[open a private vulnerability report](https://github.com/AIProductLabs/instant-mcp/security/advisories/new),
or go to the repository's **Security** tab and choose **Report a vulnerability**.

Please do not open a public issue, pull request, or discussion for a suspected vulnerability. A
public report gives everyone the details before a fix is available.

If you are not sure whether something is a vulnerability, report it privately anyway.

## What to include

- The Instant MCP version (`instant-mcp --version`), the Node.js version, and the operating system.
- The smallest configuration file and OpenAPI document that reproduce the problem (with
  `api.mcp`: the configuration and the snapshot of the tool definitions). Replace real
  credentials, host names, and customer data with placeholders.
- The steps to reproduce it, what you expected, and what happened instead.
- What an attacker gains, and what they need to control to get it: the tool arguments, the OpenAPI
  document, the upstream API's responses, the tool definitions or the results of an upstream MCP
  server, or the configuration file.

## What to expect

Instant MCP is maintained by a small team, so these are targets, not guarantees.

| Step | Target |
| --- | --- |
| Acknowledgement of your report | within 7 days |
| First assessment: accepted, declined, or more information needed | within 14 days |
| Fix released for an accepted report | within 90 days |

If a fix needs longer than 90 days, we tell you why and agree a new date with you. We keep you
informed through the private report until the fix is released, then publish a GitHub security
advisory. The advisory credits you unless you ask us not to.

Please give us the chance to release a fix before you publish details.

## Supported versions

Until 1.0, only the latest release on npm receives security fixes. A fix is released as a new
version; older versions are not patched.

## In scope

A report is in scope when Instant MCP fails to enforce a limit it documents. Examples:

- Calling an operation that is not in the operation allowlist.
- Calling a write operation (any method other than GET, HEAD, or OPTIONS) whose entry does not set
  `allowWrite: true`.
- Making Instant MCP send a request to a host other than the one in `api.baseUrl`.
- Reaching a private, loopback, link-local, or cloud-metadata address while
  `http.allowPrivateNetwork` is off, or while `--allow-private-network` is not given to
  `instant-mcp fetch` or `instant-mcp refresh`.
- Disclosure of a credential in logs, error messages, or tool results.
- Calling a tool over HTTP without the token while `server.auth` is configured, or making the
  HTTP transport listen beyond loopback without `server.auth`.
- With `server.auth.type: oauth`: having a token accepted that is expired, forged, signed with
  an algorithm that is not public-key, or issued by another issuer or for another audience; or
  making Instant MCP send a caller's access token to the upstream API; or, with
  `server.auth.writeScopes`, calling a write tool with a token that lacks one of those scopes, or with a shared token of
  `server.auth.tokens` while `tokens.allowWrite` is not `true`.
- Code execution, or exhaustion of memory, CPU, or disk, caused by a crafted OpenAPI document.
- With an MCP server as the upstream (`api.mcp`):
  - Calling a tool of the MCP server that is not in the allowlist, or a tool whose entry has
    neither `access: read` nor `allowWrite: true`.
  - Having a tool count as a read because of what the MCP server says of it (`readOnlyHint`),
    without `access: read` in its entry.
  - Showing a client a title, a description or an input schema of a tool that is not the pinned
    one; or serving a snapshot whose hash is not `api.mcp.sha256`.
  - Having a `tools/call` sent for a listed tool whose definition on the MCP server is not the
    pinned one, when the comparison `api.mcp.verifySeconds` asks for would have shown it; or
    having a tool that was refused with `definition-changed` called again before a restart.
  - Making Instant MCP send a request to an address other than `api.mcp.url`, through a tool
    argument, a tool definition, a result or a redirect.
  - Sending a caller's token to the MCP server, or disclosing the upstream credential or the
    session id the MCP server assigned.
  - Sending a write a second time.
  - Code execution, or exhaustion of memory, CPU, or disk, caused by a crafted tool list or
    result.

The limits are described in [docs/configuration.md](docs/configuration.md); those of an MCP server
as the upstream in
[An MCP server as the upstream](docs/configuration.md#an-mcp-server-as-the-upstream).

## The operator's responsibilities

Instant MCP enforces the limits above. These are decided by the person who deploys it:

- **Which operations are allowlisted,** and which of them may write.
- **Which tools of an MCP server are reads,** with `api.mcp`. `access: read` is your statement,
  and nothing checks it: a tool marked so is offered to clients as read-only whatever it does.
- **Whether the text of a tool is fit for an agent,** with `api.mcp`. The descriptions and
  schemas in the snapshot are written by whoever runs the MCP server. Instant MCP pins them and
  cleans them of control and invisible characters; it does not judge what they say. Read them
  before you list a tool, and read what `instant-mcp refresh` shows before you pin a change.
- **Who holds the shared token,** with `server.auth.type: bearer`.
- **Who can sign in,** with `server.auth.type: oauth`. Anyone your identity provider will give a
  token for the configured audience can call every tool, with the deployment's upstream
  credential, unless `server.auth.allow` limits who is admitted. If the provider allows self
  sign-up and lets clients register themselves, that is anyone on the internet. Set `allow`, or
  restrict sign-in at the provider, before the server is reachable; see
  [Decide who can sign in](docs/how-to/sign-in-with-oauth.md#3-decide-who-can-sign-in).

## Out of scope

- Harm from an operation that the operator chose to allowlist. If the configuration allows a
  dangerous operation, an agent can call it.
- With `server.auth.type: oauth`: a call made with a valid token that the identity provider
  issued to someone the operator did not mean to admit. Who can get a token is configured at the
  provider.
- The behavior of the upstream API, including vulnerabilities in it and the data it returns.
- With `api.mcp`: the behavior of the upstream MCP server, and what it writes. A description
  that was pinned, and the text of a result, can hold instructions meant for the agent; a result
  is passed on as untrusted text, as an API response is.
- With `api.mcp`: a definition that changes between a comparison and a call. The comparison
  and the call are two requests, so the pin is not enforced atomically: a tool can run with a
  definition the MCP server changed after it answered the comparison. The window is documented.
  It is as long as `api.mcp.verifySeconds`; `verifySeconds: 0` makes one comparison for each
  call, which shortens it to the time between those two requests and does not remove it.
- With `api.mcp`: one caller's effect on another through the session of the MCP server, which
  all callers share. Tools that keep state in the session should not be listed.
- A vulnerability in a dependency that cannot be reached through Instant MCP. Report it to that
  project.
