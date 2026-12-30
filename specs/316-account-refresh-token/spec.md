# Feature Specification: Use one account's OAuth refresh token

**Feature Branch**: `fv/316-s1` (issue AIProductLabs/instant-mcp#316)

**Created**: 2026-12-29

**Status**: Proposed. This document and [plan.md](plan.md) are the first of five pull requests for #316.
Building starts after they are accepted. No runtime code changes with them.

**Input**: "Many APIs give access only through a person's OAuth sign-in. Per-person sign-in (#136) covers a
shared server. A person who runs the server for one account has no simple way: a pasted access token stops
working when it expires."

Earlier work this builds on: [184-upstream-client](../184-upstream-client/spec.md) (the OAuth client and the
renewal), [135-encrypted-store](../135-encrypted-store/spec.md),
[183-per-person-store](../183-per-person-store/spec.md) (a store that several processes write) and
[041-oauth-client-credentials](../041-oauth-client-credentials/spec.md).

## Words used here

- **The account**: the one account at the API that every call acts as.
- **A sign-in**: what the store keeps for the account: the refresh token, the access token and their times.
- **The given token**: a refresh token the operator puts in an environment variable.
- **To replace** (rotate): a provider answers a renewal with a new refresh token, and the old one ends.

## Summary

A new credential type, `oauth2-refresh-token`. It keeps one sign-in in the encrypted store, renews the access
token before it expires, and keeps a replaced refresh token before anything else is done with the answer.

The first refresh token comes in one of two ways, and the configuration says which:

| Way | For | Configuration |
| --- | --- | --- |
| `instant-mcp auth login` | A server on a person's own machine | No `refreshTokenEnv`. The provider's sign-in page opens in the browser. |
| Given by the operator | A container or a host, or a provider that accepts no loopback address | `refreshTokenEnv` names the variable |

```yaml
version: 1
store:
  path: ./instant-mcp-store.db
  keyEnv: INSTANT_MCP_STORE_KEY
credentials:
  type: oauth2-refresh-token
  provider:
    name: Example
    authorizationEndpoint: https://auth.example.com/authorize # for auth login
    tokenEndpoint: https://auth.example.com/token
    revocationEndpoint: https://auth.example.com/revoke # optional
    clientId: 3f1c…
    clientSecretEnv: EXAMPLE_CLIENT_SECRET # left out for a client that has no secret
    clientAuthentication: body # or basic
    scopes: [read:items]
  # refreshTokenEnv: EXAMPLE_REFRESH_TOKEN
```

`provider` has the fields of `server.auth.provider`, with the same names and rules, so `issuer` works in place
of the endpoints. Four things differ:

- **`clientSecretEnv` may be left out.** Programs on a person's machine are often registered without a secret.
- **`authorizationEndpoint` may be left out** with `refreshTokenEnv`: nobody signs in.
- **`identity` is optional.** With it, the account's stable id is kept and shown, so that a sign-in with the
  wrong account is noticed.
- **`clientAuthentication` is new.** Today the secret goes in the body unless a discovery document says
  otherwise. X asks a client with a secret for HTTP Basic, and has its endpoints written out. The
  field is added to `server.auth.provider` too, with today's behavior as the default.

Another optional field is `redirectUri`, for `auth login`; see below.

## When to choose which

This table goes into the guide.

| Who uses the server | The API should see | Choose |
| --- | --- | --- |
| One person, on their own machine | That person | **This** |
| A team or a program | One service account, and the API has the client credentials grant | `oauth2-client-credentials` |
| A team or a program | One service account that can only be reached by signing in | **This**, signed in as that service account |
| Several people | Each person as themselves | Per-person sign-in (`server.auth.type: upstream`) |

**Never sign in with a personal account on a server that others use.** They would all read, and where a write is
allowed change, what that person can. The API's audit log would name that person for it.

## What the store keeps

Records of the server itself, encrypted like the others. The **sign-in** (kind `auth.account`):

| Kept | Why |
| --- | --- |
| Refresh token, access token, when obtained, when it expires, scopes | As for a person in #183. With the access token there, a restart asks for nothing. |
| The token endpoint or issuer, and the client id | **The refresh token is sent only to the provider and client it came from.** After either is changed in the configuration, the sign-in is not used. |
| A SHA-256 digest of the given token it started from | To tell a new given token from the old one |
| An id made when a person signs in, and kept over renewals | To tell a new sign-in from one that was only renewed |
| The account's id, with `identity` | To show it |
| When the person signed in, or the given token was first used | To show it. A renewal does not change it. |

And the **ended marks** (kind `auth.account-ended`), a record each: for each given token that the provider refused or that
`auth logout` ended, its digest, which of the two it was, and when. A mark holds no token. It stays beside a sign-in
that comes later, so a token that ended stays ended when the variable is set back to it. There is no limit
on their number and none makes room for another: each comes from one token that an operator gave.

- **`store` is required**, for both ways. Without it, a replaced refresh token would be lost at the next restart,
  and nothing would say so until then.
- **One store for one configuration.** Two configurations on one store would take the sign-in from each other.
- **A copy of a sign-in is not a second sign-in.** Two deployments that start from one refresh token, or from a
  copied store, end each other's at a provider that replaces tokens. Each needs its own sign-in.
- **A sign-in unused for `store.deleteUnusedAfterDays` (90 by default) is deleted**, like every record. Nothing
  is renewed without a tool call.
- **Only a person deletes an ended mark.** Otherwise a given token would come back to life. Marks are not deleted for
  being unused, nor when the provider or client in the configuration changes: a mark names the ones it is for, and
  counts again when they are set back. The one exception is a refusal that newer tokens prove wrong (see "What an
  answer does to the store").
  `instant-mcp store delete --owner ""` removes them, and is how to start again with the same given token.

### Which token is used

The first row that fits decides.

| In the store | `refreshTokenEnv` | What happens |
| --- | --- | --- |
| Records of another provider or client | Either | As if there were nothing |
| An ended mark for this given token | Set | No request. The call says that a new token is needed. |
| A given token that a later sign-in took the place of (see below), and a sign-in | Set | The stored one is used |
| A sign-in that started from this given token | Set | **The stored one is used.** It is newer. |
| Any other sign-in, or none | Set | The operator gave a new token. It is used. What comes back replaces a sign-in that is there. |
| A sign-in | Not named | The stored one is used |
| No sign-in | Not named | The call says to run `instant-mcp auth login` |

`auth login` is refused while `refreshTokenEnv` is named, so there is never a question of which one counts.
A server that was started before the variable was taken out of the configuration still has it. So a mark is also left
for a given token when a new sign-in replaces the one that started from it, and when its renewal finds a sign-in that
was stored since. With such a mark the stored sign-in is used, and the given token is not sent.

## Renewal

The rules of #184 hold without change: a minute before expiry, or a tenth of the token's life if that is less;
once after a `401`; a read sent again and a write never; at most one attempt in five seconds after a failure.
Two rules are new. The prototype showed that the sign-in is lost without them.

### One renewal at a time, across processes

Per-person sign-in tells the operator to run one server on a store. That does not work here: Claude Desktop and
Claude Code each start their own copy of a stdio server, with one configuration and one store.

- **The store is opened shared**, so a second server starts.
- **A renewal first takes a lease**: a record in the store that says a renewal is running, and since when. It is
  removed by the change that stores the answer, or when the renewal fails. It does not expire by itself, because a
  lease that is left over means something: its process died, or holds tokens it could not write.
- **A process that finds a lease waits**, within the call's own time limit, and reads the store again. It uses the
  tokens the other one stored.
- **After taking the lease the store is read again.** If the refresh token there is no longer the one that was to
  be sent, nothing is sent. Nor is a given token when a person signed in since the renewal was asked for: that
  sign-in is used, and the given token gets a mark (see "Which token is used"). A sign-in that another process only
  renewed meanwhile still gives way to a new given token.
- **A lease older than 30 seconds may be taken over.** Reading a discovery document and the token request are each
  given up after 10, so no request is still running. The process that takes over writes its own lease, **waits five
  seconds, and reads the store again** before it sends anything. Its own write has shown that the store can be
  written, so a process that holds newer tokens writes them in that time (see below), and they are used. When that wait is cut short,
  the lease stays, so the next process waits as well.

### The new refresh token is kept first

1. The lease is written **before** the request. A store that cannot be written stops the renewal while the old
   refresh token still works.
2. The answer is stored in one change, which also ends the lease. **Only then is the new access token used.**
3. **If that write fails, the tokens stay in memory** and are used, and the lease stays. **The process tries the write
   again every second**, whether or not it is called, and once more when it stops. A warning on stderr says that
   ending the server now would lose the sign-in. It holds no token.
4. **Whether an answer is still wanted is decided when it is written**, by the table below, also for a late write.
5. **A command that renews or signs in has no later call.** `validate --check-credentials` tries the write until it
   succeeds or 30 seconds have passed, and then fails and says that the sign-in is lost. `auth login` writes to the
   store before it opens the browser, and does the same after it.

What cannot be closed: a process that is killed or suspended while it holds tokens it could not write, or an answer
that is lost, after the provider replaced the token. The old one is then sent once more. Some
providers accept that for a short time. Another refuses it, and the account signs in again.

### What an answer does to the store

A renewal remembers what it sent and which sign-in the store had when it began, if any. The answer is applied in one
change, which compares that with what the store has now. Another process, a command or a person may have changed it
since. The first row that fits decides.

| The store has now | New tokens arrived | The provider says the grant ended |
| --- | --- | --- |
| Another sign-in than when the renewal began: a new one, or one that another process renewed | Dropped, and **not revoked** | Nothing changes. The call uses that sign-in. |
| A mark that `auth logout` left since | Dropped, and revoked | Nothing changes |
| A mark left since because the provider refused the very token that was sent | Stored, and that mark is removed | Nothing changes |
| The same sign-in, and its token was sent | Stored in its place | The sign-in is deleted. An ended mark is left for the given token it started from, if any. |
| The same sign-in, or none as before, and a given token was sent | Stored, replacing what is there | An ended mark is left for the given token. **A sign-in that is there stays.** |
| No sign-in any more, for another reason (`auth logout` without a given token, `store delete`) | Dropped, and revoked | Nothing changes |

- **Tokens are revoked only when no sign-in is meant to be left.** Where another sign-in took their place they are only
  dropped: at some providers revoking one token ends every token of the account and client, the new sign-in's too.
  Per-person sign-in does the same (#184). "Revoked" needs a `revocationEndpoint`.
- **A mark that cannot be written is not forgotten.** After a refusal the process keeps it in memory, does not send that
  token, and tries the write again as for tokens. `auth logout` writes its mark first, and when it cannot, changes
  nothing and fails.
- **A given token can be refused before anything from it was stored.** It gets its mark all the same.
- **A new given token that is refused does not cost the old sign-in.** With the variable set back, the old one is used.
- **`auth logout` turns every mark of a refusal into its own.** Otherwise a process that still holds newer tokens of a
  refused sign-in would store them after the logout, by the third row.
- **A mark left by a refusal also has the digest of the token that was refused**, which the third row compares.
  Without a given token such a mark is left too, for that row only.

### Access that was withdrawn

- **Only `invalid_grant`, and GitHub's `bad_refresh_token`, say that a grant ended.** The table above says what follows.
- **Any other failure ends nothing**: a wrong client secret, a provider that is down, a timeout.
- **The tool call says what to do.** `not-obtained` is too little here, since a person can repair it. A new
  reason gives fixed text: `there is no sign-in at Example, or it has ended. Run "instant-mcp auth login" for this
  configuration`, or `the sign-in at Example has ended. Put a new refresh token in the environment variable
  EXAMPLE_REFRESH_TOKEN and restart the server`.
- **The server keeps running**, and starts without a sign-in too, with a warning. An MCP client shows a server
  that stops as broken, with no reason. A running server sees a new sign-in at the next call.

## The commands

They join `auth list`, `remove` and `rotate-key`, which stay for per-person sign-in. Each says so when it is run
on the other kind of configuration.

| Command | What it does |
| --- | --- |
| `auth login --config <file>` | Opens the sign-in page, waits, and stores the sign-in. Replaces one that is there. |
| `auth login --no-browser` | Prints the address, and accepts the address the browser ended at, pasted into the terminal |
| `auth status` | Whether there is a sign-in, since when, for which account and scopes, and when the access token expires. No network, no token shown. |
| `auth logout` | Revokes the refresh token when there is a `revocationEndpoint`, deletes the sign-in either way, and leaves an ended mark for the given token. Says which happened. |

### `auth login`

- **The code flow of #184**, unchanged: `state`, PKCE with `S256`, `iss` checked when the provider sends it, and
  the code exchanged by this process.
- **It listens on loopback only.** By default the address is `http://127.0.0.1:<free port>/oauth/callback`.
  `redirectUri` sets another for a provider that compares it exactly or wants `localhost`: `http`, a
  loopback host, and a port.
- **What the listener answers**: a `GET` of that one path with that `Host`. A request with a wrong `state` is refused and
  **the wait goes on**, so another page in the browser cannot end the sign-in. It stops after one good answer, or
  after five minutes. The page it shows is fixed text.
- **The browser is started with the address as one argument, without a shell.** When that fails the address is
  printed.
- **A pasted address** goes through the same checks. It is for a machine reached over SSH, and for a container.
- **`client_secret`, the code and the tokens are never printed.** The address holds none of them.
- **An answer without a refresh token is an error**, and nothing is stored. The message names the usual reasons: a
  missing scope such as `offline_access`, or Google's `access_type: offline`.
- **The old sign-in is not revoked** when a new one replaces it. At some providers that would end the new one too. So neither are tokens that a server had not written yet.

### `auth logout`

- **It holds with `refreshTokenEnv` too.** The variable still has a token, which can be valid when there is no
  revocation endpoint, the revocation failed, or the provider does not replace tokens. The ended mark has that token's
  digest, so no server on the store uses it again, also after a restart.
- **It reads the variable to do so.** When `refreshTokenEnv` is named, the variable is not set where the command
  runs, and the stored sign-in did not start from a given token, the command changes nothing and asks for it.
- **With nothing stored it does the same** for the given token: revoke, and mark.
- **It says what is left to do**: remove the variable, and, when nothing was revoked, end the access at the provider.
  Another store does not know of the mark.

Not in the first version: a provider that demands `https` for the redirect (Slack), and the device flow. For both,
`refreshTokenEnv` works.

## A server that others use

**Every caller acts as the account.** It is the operator's choice, so it is not refused, and it is said in each
of these places:

- **`validate`**, when `server.transport` is `http`: a warning with the code `shared-account`, in `--json` too:
  `every caller acts as the one account that signed in at Example. For each person's own access use
  server.auth.type: upstream`. When writes are allowed it says how many.
- **`serve --transport http`**, on stderr, also when the transport came from the command line.
- **The guide and `docs/configuration.md`**, beside the first example.

Who may call the server stays a matter of `server.auth`. The caller's own token is never sent to the API.

## `validate --check-credentials`

It renews once, through the same code and lease as a call, and **stores the result**. Dropping it, as is done for
client credentials, would end the sign-in at a provider that replaces tokens. `validate` without the flag makes
no request; a missing sign-in is a warning there, because a configuration is also validated in CI.

## Where it does not work

Each is refused at startup, with the reason: `serve --manage`, `serve --api`, a server configured from the
environment alone, `instant-mcp env`, the library and the Lambda function. None of them has a store to write to.

## User Scenarios & Testing *(mandatory)*

All of it runs offline, against `test/helpers/upstream-provider.ts` of #184.

### User Story 1 - It keeps working after the token expires (Priority: P1)

1. **Given** a sign-in, **When** the access token is about to expire, **Then** a call renews it first and succeeds.
2. **Given** a provider that replaces refresh tokens, **When** two renewals follow each other, **Then** the second
   sends the token the first returned.
3. **Given** a provider that does not, **Then** the one refresh token stays in use.
4. **Given** a restart, **Then** the stored tokens are used, no request is made while the access token is valid, and
   a given token that was replaced is not sent.
5. **Given** two processes on one store and a token about to expire, **When** both are called at once, **Then** the
   provider receives one refresh request and both calls succeed.
6. **Given** a store that cannot be written after the provider replaced the token, **Then** the call succeeds, a
   warning is printed, and the new token is stored once writing works.
7. **Given** a store that cannot be written before a renewal, **Then** no refresh request is sent.
8. **Given** two processes, and a store that cannot be written after the first one's renewal, **When** writing works
   again after the lease is 30 seconds old, only the second process is called, and the provider refuses replaced
   tokens, **Then** the second uses the tokens of the first, the provider receives no second refresh request, and the
   sign-in is kept.
9. **Given** the same and a first process that was killed, **Then** the second takes the lease over and renews.
10. **Given** tokens waiting to be written, **When** `auth logout` runs, **Then** they are dropped and revoked.
11. **Given** the same, **When** `auth login` stores a new sign-in instead, **Then** they are dropped, the provider
    receives no revocation, and the new sign-in works. The same when `auth logout` ran before `auth login`.
12. **Given** a renewal whose answer is still on its way, **Then** 10 and 11 hold for it as well.

### User Story 2 - A person signs in from their own machine (Priority: P1)

1. **Given** no sign-in, **When** `auth login` runs and the person approves, **Then** the next call of a server that
   is already running succeeds.
2. **Given** a request to the listener with a wrong `state`, host, path or method, **Then** it is refused and the
   sign-in can still be completed.
3. **Given** a provider that returns no refresh token, **Then** nothing is stored and the message says why.
4. **Given** a client without a secret, **Then** the sign-in and the renewal work with PKCE alone.
5. **Given** `--no-browser` and the pasted address, **Then** the sign-in is completed.

### User Story 3 - Access was withdrawn (Priority: P1)

1. **Given** a provider that answers `invalid_grant`, **Then** the tokens are deleted and the call says how to
   sign in again.
2. **Given** a restart after that with the same given token, **Then** it is not sent.
3. **Given** a new given token, or a new `auth login`, **Then** calls work again.
4. **Given** `invalid_client`, a 500 or a timeout, **Then** the sign-in is kept.
5. **Given** `refreshTokenEnv` with a token that still works, and no revocation endpoint or one that fails, **When**
   `auth logout` has run, **Then** neither a running server nor a restarted one sends that token, also after
   `store.deleteUnusedAfterDays`.
6. **Given** a different given token after that, **Then** calls work again.
7. **Given** an empty store and a given token that the provider refuses, **Then** it is sent once, and not at the next
   call or after a restart.
8. **Given** a sign-in and a new given token that the provider refuses, **Then** the same holds, and with the variable
   set back the old sign-in is used.
9. **Given** a given token that is refused while another process stores a new sign-in, **Then** the new sign-in is
   kept and used.
10. **Given** a given token that ended and a second one that works, **When** the variable is set back to the first,
    **Then** it is not sent.
11. **Given** a token that `auth logout` ended and more than 100 that ended after it, **When** the variable is set
    back to the first, **Then** it is not sent. The same after `clientId` was changed and set back.

### User Story 4 - Others use the server (Priority: P1)

1. **Given** `server.transport: http`, **Then** `validate` and `serve` say that every caller acts as one account.
2. **Given** two callers with different subjects, **Then** the API receives the same account's token for both.

### User Story 5 - Nothing leaks (Priority: P1)

1. **Given** an API or a provider that echoes them, **Then** no token and no secret is in a result, a log line or
   a command's output.
2. **Given** a changed `tokenEndpoint` or `clientId`, **Then** the stored refresh token is not sent.
3. **Given** a copy of the store without its key, **Then** no token can be read from it.

## Requirements *(mandatory)*

- **FR-001**: `credentials.type` MUST accept `oauth2-refresh-token`. It MUST require `store`. Existing
  configurations MUST NOT change.
- **FR-002**: A stored refresh token MUST be sent only to the provider and for the client it was issued to.
- **FR-003**: At most one renewal MUST run at a time for a sign-in, across every process on the store.
- **FR-004**: A renewal MUST NOT start when the store cannot be written.
- **FR-005**: New tokens MUST be stored before they are used. If storing fails they MUST be kept in memory, with a
  warning, and the write MUST be tried again without waiting for a call. Another process MUST NOT send the replaced
  token before the one that holds newer tokens had time to write them.
- **FR-006**: Only an answer that says the grant ended MUST end a sign-in, and only the sign-in whose token was
  refused. An answer MUST NOT change a sign-in that was stored after its request began.
- **FR-007**: A given token that the provider refused, or that `auth logout` ended, MUST NOT be sent again from that
  store until a person deletes its mark, however much time passes and however many others ended. A different one MUST be used.
- **FR-008**: Every call MUST use the account, whoever the caller is. `validate`, `serve` and the documentation MUST
  say so for a server over HTTP.
- **FR-009**: The listener of `auth login` MUST be on a loopback address, MUST accept one path, and MUST check the
  `state` before anything else in the query.
- **FR-010**: `validate --check-credentials` MUST store what a renewal returns.
- **FR-011**: No token, code or secret MUST appear in output, results or logs.
- **FR-012**: The OAuth client and the renewal of #184 MUST be used by both modes. There MUST NOT be a second one.
- **FR-013**: Requests to the provider MUST follow the address rule of `http.allowPrivateNetwork`, and MUST NOT
  follow a redirect.
- **FR-014**: `install` and `connect` MUST name every variable the configuration reads, the store's key included.
- **FR-015**: Tokens that a newer sign-in replaced MUST NOT be revoked.

## Decisions for the reviewer

Each has a recommendation, which the text above follows.

1. **The name `oauth2-refresh-token`**, beside `oauth2-client-credentials`. `account`, beside `person`, was the
   other candidate.
2. **`store` is always required**, also for a provider that never replaces the token. The operator often does not
   know which kind it is, and finding out costs the sign-in.
3. **Both ways to get the first token**, one per configuration. The given token is built first, since the login
   command stores the same record.
4. **Several servers may share the store**, with a lease. The alternative is one server at a time, which two MCP
   clients on one machine break.
5. **A server over HTTP is warned about, not refused.**
6. **A server starts without a sign-in**, with a warning.
7. **`auth login` accepts a pasted address.** Without it, `--no-browser` needs a forwarded port.
8. **The store's key in the keychain is an issue of its own.** On a desktop the key is an environment variable in the
   client's configuration today, next to where the pasted token was. `store.keyKeychain` would be better.
