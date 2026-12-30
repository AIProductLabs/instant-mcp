# Call an API that issues short-lived tokens

**Goal:** have Instant MCP get its own access token from the API's authorization server, and
replace it before it expires, when the API has no long-lived token to give you.

Many business APIs give you a client id and a client secret, and exchange them for an access token
that lasts an hour or less (the OAuth 2.0 client credentials grant). With `type: bearer` you would
fetch a token by hand and replace it every hour. With `type: oauth2-client-credentials` the
configuration names the token endpoint and the two variables, and the server does the rest.

If the API has no such grant and a person has to sign in, see
[Call the API as one account that signs in](sign-in-as-one-account.md), which also says
[when to choose which](sign-in-as-one-account.md#when-to-choose-which).

This is about how Instant MCP signs in to the API behind it. Who may call Instant MCP is a
separate setting: see [Let people sign in with OAuth](sign-in-with-oauth.md).

## Steps

### 1. Name the token endpoint and the two variables

```yaml
credentials:
  type: oauth2-client-credentials
  tokenUrl: https://auth.example.com/oauth/token
  clientIdEnv: EXAMPLE_CLIENT_ID
  clientSecretEnv: EXAMPLE_CLIENT_SECRET
  scopes: [read:items] # optional
  audience: https://api.example.com # optional, for providers that need it
```

- `tokenUrl` is the authorization server's token endpoint. The API's documentation gives it; it is
  not the API's base URL. It must be `https`.
- `clientIdEnv` and `clientSecretEnv` are the names of the variables, not the values. A field such
  as `clientSecret` is rejected as an unknown field.
- `scopes` lists what to ask for. Ask for the read scopes of the operations you expose and nothing
  more. Without it the authorization server decides.
- `audience` is sent as the `audience` parameter. Auth0 needs it; most others do not.

If the API's OpenAPI document declares an OAuth 2.0 `clientCredentials` flow, `init` writes this
section as a comment, with `tokenUrl` and the scopes of the selected operations filled in. Check
`tokenUrl` before you remove the comment marks: it comes from the document, and it is where the
client secret is sent.

### 2. Pass both variables from your client

As for any credential, through the client's `env`; see
[Add an API key or token](add-credentials.md#2-pass-the-variable-from-your-client).
`instant-mcp install <client> --config instant-mcp.yaml` writes an entry with both variables, empty
for you to fill in, or filled in with `--copy-env`.

### 3. Check that a token is given

`validate` confirms that both variables are set. With `--check-credentials` it also asks the token
endpoint for a token, as the first tool call would, and throws the token away:

```sh
EXAMPLE_CLIENT_ID=... EXAMPLE_CLIENT_SECRET=... \
  npx instant-mcp validate --config instant-mcp.yaml --check-credentials
```

```text
Credentials: the token endpoint https://auth.example.com/oauth/token gave an access token
```

This is the only network request `validate` makes. The API itself is not called.

## What the server does

- **First use.** No token is asked for at startup. The first tool call asks for one, and sends it
  as `Authorization: Bearer <token>`.
- **One token, kept in memory.** The token is used for every call and every caller until shortly
  before it expires: 60 seconds before, or a tenth of its lifetime if that is less. It is never
  written to disk, so a restart asks again. If the answer has no `expires_in`, the token is used
  for one minute.
- **One request at a time.** Calls that need a token while one is being asked for wait for the
  same answer.
- **A `401` from the API.** The token is dropped and one new token is asked for. A read is then
  sent once more with it. A write is never sent twice: the agent gets the `401`, and the next call
  has the new token. A call whose `401` arrives after the token was replaced asks for no token: a
  read is sent once more with the token that is held.
- **Not more than one token request every five seconds because of failures.** An API that answers
  `401` to every token, or a token endpoint that refuses the client, does not cause a token
  request on every tool call.
- **The token request.** `POST` to `tokenUrl` with `grant_type=client_credentials`, the scopes and
  the audience in the form body, and the client id and secret in an HTTP Basic `Authorization`
  header (`client_secret_basic`, which every authorization server must support). A redirect is not
  followed, so the secret goes to `tokenUrl` and nowhere else. A provider that wants a token signed
  with your private key in place of the secret gets it with `jwt`: see
  [Call an API that wants a token signed with a private key](sign-in-with-a-private-key.md#okta-a-service-app).

## What is refused

- **A `tokenUrl` on plain `http`**, unless `http.allowPrivateNetwork: true`. The configuration does
  not load.
- **A `tokenUrl` on a private, loopback or link-local address**, unless
  `http.allowPrivateNetwork: true`. This is the rule for the API itself, checked on the address
  that is connected to. The tool call answers
  `Error (credential-unavailable): the upstream credential could not be obtained: the token endpoint's address is private, loopback, link-local, or reserved; set http.allowPrivateNetwork to allow it`,
  and nothing is sent.
- **A token that had expired when its answer arrived**, because the token endpoint took longer to
  answer than the token lives.
- **An answer that is not a bearer access token**: not JSON, no `access_token`, a `token_type`
  other than `Bearer`, or a token with characters that cannot go in a header.

When no token can be obtained, the tool call is an error with a fixed message and the API is not
called. The message gives the token endpoint's status code, its error code when that is one of RFC 6749
(such as `invalid_client`), and nothing else it said.

## Check it worked

Run a read by hand as described in
[Check a configuration](check-a-configuration.md#3-run-a-tool-call-by-hand). A result that starts
with `HTTP 200` means the API accepted the token.

Neither the client secret nor the access token is in a log line or a tool result. If the API
repeats the token in a response, the result shows `[REDACTED]` in its place.

## Limits

- One credential per deployment: every caller uses the same token. For each person's own access see
  [Let each person call the API as themselves](call-the-api-as-each-person.md).
- A client secret is sent with HTTP Basic only. A token endpoint that takes the secret only in the
  form body, and mutual TLS, are not supported.
- `instant-mcp env`, `serve --api` and a server configured from environment variables alone cannot
  state a token endpoint. Use a configuration file.

## Related

- [Add an API key or token](add-credentials.md): for an API that gives you a long-lived secret
- [Call an API that wants a token signed with a private key](sign-in-with-a-private-key.md)
- [Call the API as one account that signs in](sign-in-as-one-account.md)
- [Call an API that you sign in to with a password](sign-in-with-a-login-call.md): for an API with
  a login call of its own
- [`credentials` fields](../configuration.md#fields)
- [Use an API on your own network](private-network.md)
- [Fix common errors](fix-common-errors.md#other-codes)
