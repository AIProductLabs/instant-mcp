# Call the API as one account that signs in

> **Not yet run against a real provider.** The whole sign-in is tested against an offline provider
> (in `npm test`). The Google steps below follow Google's documentation as read on 2026-12-29.

**Goal:** you sign in to the API once, in your browser, and Instant MCP keeps that sign-in and
renews its short-lived access tokens, also after a restart.

This is for an API with an OAuth sign-in page and no long-lived token to copy. For an API whose own
login call takes a username and a password, see
[Call an API that you sign in to with a password](sign-in-with-a-login-call.md).

## When to choose which

| Who uses the server | The API should see | Choose |
| --- | --- | --- |
| One person, on their own machine | That person | **This page** |
| A team or a program | One service account, and the API has the client credentials grant | [`oauth2-client-credentials`](use-oauth-client-credentials.md) |
| A team or a program | One service account that can only be reached by signing in | **This page**, signed in as that service account |
| Several people | Each person as themselves | [Per-person sign-in](call-the-api-as-each-person.md) |

**Never sign in with a personal account on a server that others use.** They would all read, and
where a write is allowed change, what that person can. The API's audit log would name that person
for it. With `server.transport: http`, `validate` and `serve` warn that every caller acts as the one
account.

## Steps

### 1. Register a client at the provider

In the provider's developer settings, create an OAuth client. Choose the kind for a desktop or
native app where there is a choice, and give it this redirect address:

```text
http://127.0.0.1/oauth/callback
```

The sign-in ends at that address on your own computer, with a port that is free at that moment.
Some providers compare the port too, or accept only `localhost`. For those register a fixed
address, such as `http://localhost:8765/callback`, and set the same text as `redirectUri` in the
next step.

Note the client id, and the client secret if the provider gave one.

### 2. Write the configuration

```yaml
credentials:
  type: oauth2-refresh-token
  provider:
    name: Example # what messages call it
    authorizationEndpoint: https://auth.example.com/oauth/authorize
    tokenEndpoint: https://auth.example.com/oauth/token
    revocationEndpoint: https://auth.example.com/oauth/revoke # optional, for auth logout
    clientId: my-client-id
    clientSecretEnv: EXAMPLE_CLIENT_SECRET # leave out for a client without a secret
    scopes: [read:items, offline_access]
    # redirectUri: http://localhost:8765/callback # when the provider needs a fixed address
store:
  path: ./instant-mcp.store
  keyEnv: INSTANT_MCP_STORE_KEY
```

- **The addresses** are in the provider's documentation. For an OpenID provider, give `issuer` in
  place of the endpoints: they are then read from its discovery document.
- **`scopes`**: ask for the read scopes of the operations you expose and nothing more. Many
  providers give a refresh token only when asked, often with the scope `offline_access`.
- **`store`** is an encrypted file. Many providers replace the refresh token each time it is used,
  so the new one has to be kept. See [Keep secrets between restarts](keep-secrets-between-restarts.md).

If the API's OpenAPI document declares an OAuth 2.0 `authorizationCode` flow, `init` writes this
section as a comment, with the two addresses and the scopes of the selected operations filled in.
Check the addresses before you remove the comment marks: they come from the document.

All fields are in the [configuration reference](../configuration.md#one-accounts-refresh-token).

### 3. Make the store's key

```sh
npx instant-mcp store key
```

Keep the key where you keep passwords. Set it, and the client secret if there is one, in the shell
for the next step:

```sh
export INSTANT_MCP_STORE_KEY=... EXAMPLE_CLIENT_SECRET=...
```

Without the key the stored sign-in cannot be read, and you sign in again.

### 4. Sign in

```sh
npx instant-mcp auth login --config instant-mcp.yaml
```

Your browser opens the provider's page. Sign in **as the account that every call should act as**,
and approve. The command then says where the sign-in is kept.

If the browser is on another computer, for example because you are connected over SSH, add
`--no-browser`. Open the address it prints. The browser ends at a page that does not load: copy
that page's address, paste it into the terminal and press Enter.

### 5. Add the server to your client

```sh
npx instant-mcp install <client> --config instant-mcp.yaml
```

The entry names every variable the server reads: the store's key, and the client secret if there is
one. Fill in their values, or add `--copy-env` to copy them from your shell. The client's file is
plain text, so protect it as you would a password.

Several clients on one computer can use the same configuration and store: one of the servers renews
the token and the others use the result.

## Check it worked

```sh
npx instant-mcp auth status --config instant-mcp.yaml
```

It prints since when you are signed in, the scopes, and when the access token expires. It asks
nothing of the provider. To see that a renewal works, run
`npx instant-mcp validate --config instant-mcp.yaml --check-credentials`: it renews once and keeps
the result.

Then [run a read by hand](check-a-configuration.md#3-run-a-tool-call-by-hand). A result that starts
with `HTTP 200` means the API accepted the token.

## End the sign-in

```sh
npx instant-mcp auth logout --config instant-mcp.yaml
```

It deletes the sign-in here, and revokes it at the provider when `revocationEndpoint` is set. It
says whether that was done. If not, end the access in your account settings at the provider.

To change to another account, run `auth login` again. A running server uses the new sign-in from
its next call.

## When you already have a refresh token

Name the variable that holds it, and nobody signs in here:

```yaml
credentials:
  type: oauth2-refresh-token
  provider:
    name: Example
    tokenEndpoint: https://auth.example.com/oauth/token
    clientId: my-client-id
  refreshTokenEnv: EXAMPLE_REFRESH_TOKEN
```

- **Give one refresh token to one store only.** Where the provider replaces the token at each use,
  the second place would send one that was already used, and many providers then end the access of
  both.
- The variable is read until the token was used once. After that the store has the current one. A
  different value in the variable replaces it.
- `auth logout` needs the variable set, so that it can end that token too.

Use this also for a provider that accepts only an `https` redirect address, which `auth login`
cannot receive.

## Worked example: Google

For your own calendar, on your own machine. Follow [Use a Google API](use-a-google-api.md) for the
API and its operations, and then:

1. In the Google Cloud console, open Google Auth Platform → Clients and create a client of type
   **Desktop app**. Note its id and secret.
2. Use this section:

   ```yaml
   credentials:
     type: oauth2-refresh-token
     provider:
       name: Google
       issuer: https://accounts.google.com
       revocationEndpoint: https://oauth2.googleapis.com/revoke
       clientId: 1234567890-example.apps.googleusercontent.com
       clientSecretEnv: GOOGLE_CLIENT_SECRET
       scopes:
         - openid
         - https://www.googleapis.com/auth/calendar.readonly
       authorizationParams:
         access_type: offline
         prompt: consent
       identity: # optional: shows which account signed in
         idToken: true
         subject: sub
   store:
     path: ./instant-mcp.store
     keyEnv: INSTANT_MCP_STORE_KEY
   ```

3. Go on with [step 3](#3-make-the-stores-key).

**While your app's publishing status is "Testing"**, Google ends the refresh token after seven
days, and you sign in again. It also ends one that was not used for six months, and, for Gmail
scopes, when you change your password.

## When it stops working

| What you see | What to do |
| --- | --- |
| `there is no sign-in at Example, or it has ended` | Run `auth login`. The provider ended the access, or nobody signed in with this store. |
| `gave no refresh token, so nothing was stored` | Add the scope or parameter the provider wants for one; see [step 2](#2-write-the-configuration). |
| The provider shows an error about the redirect address | Register the address from [step 1](#1-register-a-client-at-the-provider), or a fixed one with `redirectUri`. |
| `nobody signed in within five minutes` | Run it again. If the browser is on another computer, use `--no-browser`. |

[Fix common errors](fix-common-errors.md) has the other messages.

## Limits

- Every caller of the server acts as the one account.
- All servers on one store run on one computer: the store is a local file.
- `serve --manage`, `serve --api`, a server configured from environment variables alone,
  `instant-mcp env`, the library and AWS Lambda refuse this type.
- The store's key is an environment variable. It cannot be in the operating system's keychain yet.

## Related

- [Call an API that issues short-lived tokens](use-oauth-client-credentials.md): a client id and
  secret alone, and nobody signs in
- [Let each person call the API as themselves](call-the-api-as-each-person.md)
- [Keep secrets between restarts](keep-secrets-between-restarts.md)
