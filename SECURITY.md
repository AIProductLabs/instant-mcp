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
- The smallest configuration file and OpenAPI document that reproduce the problem. Replace real
  credentials, host names, and customer data with placeholders.
- The steps to reproduce it, what you expected, and what happened instead.
- What an attacker gains, and what they need to control to get it: the tool arguments, the OpenAPI
  document, the upstream API's responses, or the configuration file.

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
  `server.auth.writeScopes`, calling a write tool with a token that lacks one of those scopes.
- Code execution, or exhaustion of memory, CPU, or disk, caused by a crafted OpenAPI document.

The limits are described in [docs/configuration.md](docs/configuration.md).

## The operator's responsibilities

Instant MCP enforces the limits above. These are decided by the person who deploys it:

- **Which operations are allowlisted,** and which of them may write.
- **Who holds the shared token,** with `server.auth.type: bearer`.
- **Who can sign in,** with `server.auth.type: oauth`. Anyone your identity provider will give a
  token for the configured audience can call every tool, with the deployment's upstream
  credential. Instant MCP does not check who the person is. If the provider allows self sign-up
  and lets clients register themselves, that is anyone on the internet. Restrict sign-in at the
  provider before the server is reachable; see
  [Decide who can sign in](docs/how-to/sign-in-with-oauth.md#3-decide-who-can-sign-in).

## Out of scope

- Harm from an operation that the operator chose to allowlist. If the configuration allows a
  dangerous operation, an agent can call it.
- With `server.auth.type: oauth`: a call made with a valid token that the identity provider
  issued to someone the operator did not mean to admit. Who can get a token is configured at the
  provider.
- The behavior of the upstream API, including vulnerabilities in it and the data it returns.
- A vulnerability in a dependency that cannot be reached through Instant MCP. Report it to that
  project.
