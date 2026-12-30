# Feature Specification: Sign in through an API's own login call

**Feature Branch**: `fv/315-work` (issue AIProductLabs/instant-mcp#315)

**Created**: 2026-12-30

**Status**: Accepted and built.

**Input**: "Some APIs, often older or self-hosted, have no standard sign-in. A call to `/login` with a username
and password returns a token or a session cookie that every later call must carry."

Earlier work this builds on: [041-oauth-client-credentials](../041-oauth-client-credentials/spec.md) (one request
at a time, renewal, a `401`), [289-describe-http-call](../289-describe-http-call/spec.md) (how a call is written)
and [309-parameter-styles](../309-parameter-styles/spec.md) (a secret in a cookie).

## Words used here

- **The login**: the call that is given the username and password.
- **A token**: any value the login gives that later calls carry, a session cookie too.
- **A refusal**: an answer of the API that says a token is not, or no longer, good.

## Summary

A new type, `login`. It says what to send, where the token is in the answer, and where it goes.

```yaml
# Pi-hole: a token in JSON, sent in a header
credentials:
  type: login
  request:
    path: /api/auth
    body:
      json: { password: "{password}" }
  secrets:
    password: { env: PIHOLE_PASSWORD }
  tokens:
    - from: { json: session.sid }
      to: { header: X-FTL-SID }
  expiresIn: session.validity
  logout: { method: DELETE, path: /api/auth }
```

```yaml
# qBittorrent: a cookie, and a 403 when there is no session
credentials:
  type: login
  request:
    path: /api/v2/auth/login
    body:
      form: { username: admin, password: "{password}" }
  secrets:
    password: { keychain: qbittorrent/admin }
  tokens:
    - from: { cookie: QBT_SID_8080 }
  refusedStatus: [401, 403]
  logout: { method: POST, path: /api/v2/auth/logout }
```

```yaml
# Proxmox VE: two values from one login
credentials:
  type: login
  request:
    path: /api2/json/access/ticket
    body:
      form: { username: "{user}", password: "{password}" }
  secrets:
    user: { env: PVE_USER }
    password: { env: PVE_PASSWORD }
  tokens:
    - from: { json: data.ticket }
      to: { cookie: PVEAuthCookie }
    - from: { json: data.CSRFPreventionToken }
      to: { header: CSRFPreventionToken }
  lifetimeSeconds: 7200
```

**Prefer an API key where the API has one.** Proxmox and Metabase do, and a key needs none of this. The guide says so first.

## The login

`request` is written like the `request` of an [operation described by hand](../289-describe-http-call/spec.md), with
`secrets` where that has `inputs`.

| Field | What it is |
| --- | --- |
| `path` or `url` | One of them. `path` is added to `api.baseUrl`, as an operation's is. `url` is a whole address, for a login on another host. |
| `method` | `POST` (default), `GET` or `PUT` |
| `query`, `headers` | Fixed text. A header may be a secret; the query may not. |
| `body` | `json` or `form` |
| `basic` | `username` and `password`, for a login that takes HTTP Basic, such as vCenter's |

- **`secrets`** has 1 to 8 names, each with `env` or `keychain`. `"{name}"`, in quotes and as the whole value, is where
  one goes, in `headers`, `body` and `basic`. The writer of the body encodes it, so no character in a password
  can add a field.
- **Refused when the configuration is loaded:** a secret in `path`, `url` or `query`, where servers and proxies log it; a
  name in `secrets` that is not used, or used and not there; and a login that uses no secret.
- **A field called `password` with fixed text is refused** too (also `passwd`, `pwd`, `secret`, `token` and `pass`, in any
  case), and the message does not repeat the text.
- **A `url` must be `https`** unless `http.allowPrivateNetwork` is true, has no user info or fragment, and obeys the
  address rule of `tokenUrl` in #41.
- **`api.headers` are sent with the login** when it goes to the origin of `api.baseUrl`, and not otherwise.

## The token

`tokens` has 1 to 4 entries, and **every one must be in the answer**.

| `from` | |
| --- | --- |
| `json: <path>` | A text in a JSON answer. The path syntax of `response.select`, without `[]`. |
| `header: <name>` | A header of the answer |
| `cookie: <name>` | A cookie the answer sets. The last one of that name counts. One that is empty or already expired is not there. |
| `body: true` | The whole answer: plain text, or one JSON text, as vCenter's is |

| `to` | What later calls carry |
| --- | --- |
| Left out | The same cookie for a cookie, `Authorization: Bearer <token>` for the others |
| `header: <name>` | The value as it is. With `scheme`, `<scheme> <value>`: `scheme: Splunk` |
| `cookie: <name>` | A cookie |
| `query: <name>` | A query parameter, with the warning `credential-in-url` that `type: query` has |

- **Names follow the rules of the `header`, `cookie` and `query` types**, and so does what the agent can do with them:
  nothing. Two tokens for the same place are refused.
- **A token goes to `api.baseUrl` only**, also when the login is on another host. Of a cookie, only the name, the value and
  the lifetime are read; its `Domain` and `Path` widen nothing.
- **A token that its place cannot carry** (a line break, or `;` in a cookie), or of over 16 KiB, is not used.
- **All of them are sent with every call.** The value Proxmox wants for writes only is ignored on a read.
- **Nothing else in the answer is used**, and no other cookie is kept: not of the login, nor of later answers.

## When a login is made

- **On the first call that needs one**, not at startup. The token is kept in memory only, and used for every caller.
- **Calls that arrive together cause one login** and wait for it, each within its own time limit.
- **Again shortly before the token's end**, 60 seconds before or a tenth of its life if that is less, as in #41.
- **Again after a refusal**, within the limits below.

### How long a token lives

The first of these that is there:

1. `lifetimeSeconds` in the configuration, 60 to 2,592,000 (30 days).
2. `expiresIn`: the path of a number of seconds in the login's JSON answer.
3. `Max-Age`, or else `Expires`, of a cookie in `tokens`. `Expires` is compared with the answer's own `Date`.
4. None. **The token is used until it is refused.** #41 takes one minute there; a login each minute would fill an API's
   session table and its log.

**It is counted from the login, also where the API counts from the last use.** A session that ends after 30 idle minutes
cannot end sooner than 30 minutes after its login. The price is one more login each half hour of use.

### What a refusal is

`refusedStatus` lists the statuses that mean "not signed in": of `401`, `403`, `419` and `440`, by default `401`.

**`403` is needed and is not the default.** qBittorrent answers `403` when there is no session. Most APIs mean "signed in,
and not allowed", which a new login does not change.

## A refused login is not repeated

A wrong password that is tried again and again locks the account, or bans the address for everybody behind it. **The
five-second pause of #41 does not prevent that**: qBittorrent banned the prototype after 25 seconds, and then refused the
right password too.

| The login's answer | What happens |
| --- | --- |
| `2xx` with every token | The token is used |
| `4xx`, except `408`, `425` and `429`; a redirect; a `2xx` without every token | **Refused. No login is made again until a value in `secrets` changes, or the server restarts.** |
| `408`, `425`, `429` | No login for as long as `Retry-After` says, from 60 seconds to 15 minutes; 60 seconds without it |
| `5xx`, no answer, an unreadable answer | No login for 5 seconds, then 10, 20 and so on, up to 5 minutes |

- **Meanwhile every call fails at once** with the reason, and nothing is sent to the API.
- **A changed keychain entry is noticed** without a restart, within the 30 seconds of its cache. A changed variable of a
  running process cannot be, so the message says to restart.
- **A `2xx` without the token counts as refused** because many APIs answer a wrong password with `200` and an error in the
  body.
- **A `401` that means "too many attempts" counts as refused too.** Metabase answers so, for the right password as well, and
  waits longer after each further attempt.
- **When the login succeeds, and the token it gave is refused before any call was accepted with it, it is not replaced**
  because of a refusal. Many PHP and Java applications set a cookie on a failed login too, so the password may
  be what is wrong. The agent gets the API's answers. A login follows when the token's life ends, a secret changes or the
  server restarts.
- **A refusal causes at most one login a minute.** An API that answers `401` for one operation this account may not
  use would otherwise cause a login for each call of it. Pi-hole has 16 sessions.

## What is repeated after a new login

- **A read, once.** That is the rule there is today.
- **A write, never.** A refusal most often means that nothing was done, but the status alone does not prove it, so it is
  not known. The agent gets the API's answer, and the next call has the new token. To make this rare a token is
  replaced before its end.

## Logout

`logout` is optional: `method` (`POST` by default, `GET`, `PUT` or `DELETE`) and `path`, with fixed `query`, `headers` and
`body`. It carries the tokens as every call does. It has no `url`: a token goes to the API's own origin only.

- **When the server stops**, for at most 5 seconds. A failure is ignored and does not change the exit status. Over stdio
  that is also at a `SIGTERM` or `SIGINT`, which some clients send.
- **When a token was replaced**, for the old one, after `http.timeoutMs`: until then a call that is on its way may
  still carry it. Not if the API gave the same token again, which would end the new session.
- **Without `logout` nothing is sent**, and the session ends when the API ends it. It is worth writing where the API
  limits sessions: a desktop client starts a server each time it opens.
- **A process that is killed logs nothing out**, and neither does the Lambda function, which is not told of its end.

## What is never shown

- **The login and the logout are not tools.** An operation in `operations` with the method and address of either is refused
  when the configuration is loaded: its answer would hand the token to the agent.
- **Nothing of the login's answer is passed on but its status**, not to the agent, the log, `validate` or an error.
- **Redacted from results and log lines:** the values in `secrets`, the username too, and every token: the held one, the one
  before it while a call may still carry it, with its scheme and percent-decoded as for the existing types.
- **Nothing is written to disk.**

## Messages

Fixed text, with names from the configuration and a status.

| What | What is said, after `the upstream credential could not be obtained: ` |
| --- | --- |
| Refused | `the API refused the login (401). It is not tried again, because that can lock the account. Check PIHOLE_PASSWORD and restart the server` |
| `2xx` without a token | `the login answered 200 without session.sid. It is not tried again, ...` |
| A redirect | `the login answered with a redirect, which is not followed. It is not tried again, ...` |
| Wait | `the API accepts no login for now (429). The next one is made in 60 seconds or later` |
| No answer | As for a token endpoint, with `the login` in its place |

## The commands

| Command | What it does |
| --- | --- |
| `validate` | Checks the section and that every secret is there. Warns with `shared-account` over HTTP, as for `oauth2-refresh-token`: every caller acts as this account. No network. |
| `validate --check-credentials` | Logs in once, says whether every token was in the answer, and logs out if `logout` is there, with the status that answered. **It counts as an attempt**, and the documentation says so. |
| `install`, `connect` | Handle the variables of `secrets` as those of the other types |

Not possible, and refused with the reason: `instant-mcp env`, `serve --api`, `serve --manage`, a server configured from the
environment alone, a list of credentials, and `api.mcp`, `api.graphql` and `api.soap`. The library and the Lambda function
work, and each instance logs in for itself. `init` proposes nothing: a description does not say which call is the login.

## User Scenarios & Testing *(mandatory)*

All of it runs offline, against a local API with a login that counts what it receives.

### User Story 1 - A token (Priority: P1)

1. **Given** a login that answers with a token in JSON, **When** a tool is called, **Then** there is one login, and the call
   carries the token in the configured place.
2. **Given** ten calls at once, **Then** there is one login and ten answers.
3. **Given** a token near its end, **When** a write is called, **Then** a login comes first and the write is sent once.
4. **Given** a login with two tokens, **Then** every call carries both, and an answer with one of them is a refused login.

### User Story 2 - A cookie (Priority: P1)

1. **Given** a login that sets two cookies, one with a comma in `Expires`, **Then** only the named one is sent, whole.
2. **Given** `Max-Age`, `Expires` or neither, **Then** a new login comes before that end, or at the first refusal.
3. **Given** ten calls at once, before the first login and after the session ended, **Then** there is one login each time.
4. **Given** a cookie with `Domain` of a wider domain, **Then** it goes to `api.baseUrl` only.

### User Story 3 - A refused login (Priority: P1)

1. **Given** a wrong password, **When** a hundred calls are made, one after another and at once, **Then** the API receives one
   login and no call.
2. **Given** the same with a `200` that has no token, and with a redirect, **Then** the same.
3. **Given** a keychain entry that is corrected, **Then** a later call logs in, without a restart.
4. **Given** a `429` with `Retry-After`, or a `503`, **Then** no login is sent before that time, and one is after it.
5. **Given** a login that sets a cookie for a wrong password, **Then** there is one login, however many calls are refused.

### User Story 4 - A session that ends (Priority: P1)

1. **Given** a refusal, **When** a read is called, **Then** there is a login and the read is sent once more. **Given** a write,
   **Then** it was sent once, and the next call has the new token.
2. **Given** an API that answers `403` and `refusedStatus: [401, 403]`, **Then** the same. **Given** the default, **Then** the
   `403` is the answer and there is no login.
3. **Given** one operation that is always refused beside one that works, **Then** there is at most one login a minute.
4. **Given** `logout`, **Then** it is sent for the replaced token after the time limit of a call, and for the held one when
   the server stops. **Given** a logout that does not answer, **Then** the server stops within 5 seconds of it.

### User Story 5 - Nothing leaks (Priority: P1)

1. **Given** an API that repeats the password, the username and each token in bodies, headers and redirects, and a login
   that quotes the password in its error, **Then** none is in a result, a log line or a command's output.
2. **Given** an operation with the login's method and path, **Then** the configuration does not load.
3. **Given** a password written in the file, or a secret in the query, **Then** the configuration does not load, and the
   message does not have it.
4. **Given** a password `a&admin=1` or `","x":"`, **Then** the login has one field with that text.

## Requirements *(mandatory)*

- **FR-001**: `credentials.type` MUST accept `login`. Existing configurations MUST NOT change in meaning.
- **FR-002**: The values given to the login MUST come from `env` or `keychain`. One in the configuration MUST be an error that
  does not repeat it, as far as the name of its field shows it.
- **FR-003**: The login MUST obey the address rule, the time limit and the size limit of #41, and MUST NOT follow a redirect.
- **FR-004**: A token MUST be sent to the origin of `api.baseUrl` only.
- **FR-005**: At most one login MUST be on its way at a time, and calls that wait MUST share it.
- **FR-006**: A refused login MUST NOT be repeated with the same values while the process runs.
- **FR-007**: Refusals by the API MUST NOT cause more than one login a minute, nor any for a token that was never
  accepted.
- **FR-008**: A write MUST NOT be sent again after a login.
- **FR-009**: The login and logout MUST NOT be tools, and no operation MUST have their method and address.
- **FR-010**: Of the login's answer, only its status MUST appear in output, results, logs or errors.
- **FR-011**: The values in `secrets` and the tokens MUST be redacted, and MUST NOT be written to disk.
- **FR-012**: A tool argument MUST NOT change anything in the login, the logout or a token's place.
- **FR-013**: For the other credential types only a `401` MUST count as a refusal, as today.

## Decisions for the reviewer

Each has a recommendation, which the text above follows.

1. **A refused login stops until a value changes or the server restarts.** The other choice is a long pause, such as 15
   minutes. It heals by itself, and at some APIs it locks the account slowly.
2. **A write is never repeated**, also after a `401`. The other choice is a setting, `repeatWrites: true`, with which the
   operator states that the API checks the session first. It can be added later without breaking anything.
3. **`403` is opted into**, with `refusedStatus`.
4. **Without a stated lifetime a token is used until it is refused**, not for a minute as in #41. The first write after its
   end then fails once.
5. **A token no call was accepted with is not replaced after a refusal.** It protects against a login that sets a cookie on
   failure. The price is a restart, if the API lost the session in that short time.
6. **Up to four tokens.** Proxmox needs two, and Pi-hole does when its session is sent as a cookie. The other choice, one,
   leaves such APIs out.
7. **Logout is sent only when it is configured.**
8. **The login may be on another host**, with `url`. The other choice, `path` only, is smaller, and leaves out an API
   whose accounts are on a host of their own.

## Out of scope

- **Form logins that answer with a redirect**, on success and on failure alike, or that need a hidden value of the page.
- **An API that says "not signed in" with a `200`**, such as Synology's, or with a redirect to a login page. The
  agent gets that answer. `lifetimeSeconds` under the session's own life keeps it rare.
- **A second factor**, a challenge in two steps, and a digest (#317).
- **A login for each person**, and a session kept between restarts.
- **A login beside another credential**, such as an application key. A key that is not secret goes in `api.headers`.
- **Tokens that later answers replace**, a renewal call other than the login, and a lifetime given as a date or in a JWT.
- XML logins, and `api.graphql`, `api.soap` and `api.mcp`.
