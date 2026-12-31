# Add an API key or token

**Goal:** have Instant MCP send a secret with every request, without writing the secret in the
configuration file.

The configuration names an environment variable. The secret is the variable's value, and you give
it to the server through your MCP client. The agent never sees it.

## Steps

### 1. Name the variable in the configuration

For an API that expects `Authorization: Bearer <token>`:

```yaml
credentials:
  type: bearer
  env: MY_API_TOKEN
```

For an API that expects a key in a header of its own:

```yaml
credentials:
  type: header
  header: X-API-Key
  env: MY_API_TOKEN
```

For an API that signs in with a username and a password (HTTP Basic), often an account id and a
key:

```yaml
credentials:
  type: basic
  username: my-account
  env: MY_API_PASSWORD
```

`username` is in the file as it is. If it is a secret too, name a variable that holds it with
`usernameEnv` in place of `username`. Some APIs take the key as the username and no password; say
so with `emptyPassword`:

```yaml
credentials:
  type: basic
  usernameEnv: MY_API_KEY
  emptyPassword: true
```

Store the username and the password as they are: Instant MCP joins and encodes them. See
[Username and password](../configuration.md#username-and-password).

For an API that takes them with HTTP Digest, as many devices and cameras do, use `digest`. The
password is never sent, only a hash made from it:

```yaml
credentials:
  type: digest
  username: my-account
  env: MY_API_PASSWORD
```

If a call then answers that the API offers MD5 only, add `allowMd5: true` after reading
[HTTP Digest](../configuration.md#http-digest).

For AWS, which wants each request signed with an access key, use `aws-sigv4`: see
[Call an AWS service](call-an-aws-service.md).

For an API that accepts its key only in the URL (`?api_key=...`):

```yaml
credentials:
  type: query
  parameter: api_key
  env: MY_API_KEY
```

**Use this last.** A key in the URL can be written to the logs of the API and of any proxy in
between, and Instant MCP cannot prevent that. Look in the API's documentation for a header first;
many APIs accept both. Instant MCP keeps the key out of its own log, errors and results, does not
offer the parameter to the agent, and `validate` warns about it. If you use it, choose a key with
the least access the API offers, and replace it from time to time. See
[A key in the query](../configuration.md#a-key-in-the-query).

For an API that reads its key or session from a cookie:

```yaml
credentials:
  type: cookie
  cookie: session_id
  env: MY_API_SESSION
```

Store the cookie's value alone, without `session_id=`. Instant MCP does not keep the cookies the API
sets, so a session that ends has to be replaced in the variable. Use a key or a token instead if the
API offers one. If the API has a login call that sets the cookie, the server can make it:
[Call an API that you sign in to with a password](sign-in-with-a-login-call.md). See [A secret in a cookie](../configuration.md#a-secret-in-a-cookie).

For an API that gives you a client id and secret and issues short-lived tokens, use
`type: oauth2-client-credentials`:
[Call an API that issues short-lived tokens](use-oauth-client-credentials.md).

For an API that takes a token you sign with your own private key, such as App Store Connect, use
`type: signed-jwt`. For one that exchanges such a token for an access token, as for a Google service
account, use `type: oauth2-jwt-bearer`. Both are in
[Call an API that wants a token signed with a private key](sign-in-with-a-private-key.md).

For an API that you sign in to in a browser, use `type: oauth2-refresh-token`:
[Call the API as one account that signs in](sign-in-as-one-account.md).

For an API that has only a login call with a username and a password, use `type: login`:
[Call an API that you sign in to with a password](sign-in-with-a-login-call.md).

`env` is the variable's name; choose any name. The value is sent as it is, so store only the token
or key, without a `Bearer` or `Basic` prefix. It is sent with every operation.

For an API that asks for two secrets in one request, such as an application id and a key, write a
list. Every entry is sent, and each names its own variable:

```yaml
credentials:
  - type: header
    header: X-App-Id
    env: MY_APP_ID
  - type: header
    header: X-App-Key
    env: MY_APP_KEY
```

An entry is `bearer`, `header`, `query` or `cookie`, in any combination. Pass every variable in the next step;
`validate` names the one that is missing, as `credentials[1].env` for the second. See
[Several credentials together](../configuration.md#several-credentials-together).

Do not put the secret itself in the file. A field such as `token` or `value` is rejected as an
unknown field.

If the API also needs a header that is not a secret, such as the name of the client or the version
of the API, add it under `api.headers`:

```yaml
api:
  openapi: ./openapi.json
  baseUrl: https://api.example.com
  headers:
    X-Client-Name: my-agent
```

The value is in the file as it is, so never put a key or token there. `validate` warns when the
description asks for a second header that the configuration does not send. See
[Fixed headers](../configuration.md#fixed-headers).

### 2. Pass the variable from your client

Most clients do not forward your shell environment to the servers they start, so setting the
variable in your terminal is not enough.

Clients that use the `mcpServers` JSON shape, including Claude Desktop and Cursor, take an `env`
object:

```json
{
  "mcpServers": {
    "my-api": {
      "command": "npx",
      "args": ["-y", "instant-mcp", "serve", "--config", "/path/to/instant-mcp.yaml"],
      "env": { "MY_API_TOKEN": "..." }
    }
  }
}
```

Claude Code takes `-e` before the `--`:

```sh
claude mcp add my-api -e MY_API_TOKEN=... -- npx -y instant-mcp serve --config /path/to/instant-mcp.yaml
```

When you run `validate` or `serve` yourself, set the variable in the shell:

```sh
MY_API_TOKEN=... npx instant-mcp validate --config instant-mcp.yaml
```

On Windows PowerShell: `$env:MY_API_TOKEN = "..."`, then the command on the next line.

The client's file now holds the secret. Keep it out of version control and out of anything you
share. On your own machine the secret can stay out of that file altogether:
[Keep an API token in the keychain](keep-a-token-in-the-keychain.md).

### 3. Rotate it

The server reads the variable from its own environment, which is fixed when the client starts it.
To change the secret:

1. Create the new key or token at the API provider.
2. Replace the value in the client's `env` (or run `claude mcp remove my-api` and add it again).
3. Restart or reload the client so it starts the server again.
4. Revoke the old key at the provider.

The configuration file does not change.

## Check it worked

`validate` confirms that the variable is set. It does not send it anywhere.

```sh
npx instant-mcp validate --config instant-mcp.yaml
```

Without the variable it stops with:

```text
instant-mcp validate: Invalid configuration in /path/to/instant-mcp.yaml:
  - credentials.env: environment variable MY_API_TOKEN is not set
```

To confirm that the API accepts the secret, run one read by hand as described in
[Check a configuration](check-a-configuration.md#3-run-a-tool-call-by-hand). You can try this with
the [pet store setup](README.md#before-you-start), whose token is `example-token`. A result that
starts with `HTTP 200` means the secret was accepted. With a wrong value, the API's own refusal
comes back as a tool error:

```text
HTTP 401 Unauthorized
Content-Type: application/json

{"error":"missing or wrong bearer token"}
```

If the API repeats the secret in a response, the tool result shows `[REDACTED]` in its place. The
secret is not written to the logs.

## Related

- [GitHub REST API example](../../examples/github/README.md): a bearer token with a real API, from
  creating a read-only token to a working tool call
- [Keep an API token in the keychain](keep-a-token-in-the-keychain.md): the same credential,
  read from the macOS Keychain, Windows Credential Manager or the Secret Service
- [`credentials` fields](../configuration.md#fields)
- [Getting started, step 5](../getting-started.md#5-connect-an-mcp-client): client configuration in
  full
