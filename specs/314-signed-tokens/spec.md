# Feature Specification: Sign in with a signed token

**Feature Branch**: `fv/314-work` (issue AIProductLabs/instant-mcp#314)

**Created**: 2026-12-29

**Status**: Accepted on 2026-12-29 (pull request #355) with the recommendations as they were. Built in the
steps of [plan.md](plan.md). Not yet run with a real account: see T017 in [tasks.md](tasks.md).

**Input**: "Client credentials with a secret are supported. Some APIs want a token signed with a private key
instead: Google service accounts and Salesforce's server-to-server flow are examples. Others accept a signed
token directly as the bearer token."

Earlier work this builds on: [041-oauth-client-credentials](../041-oauth-client-credentials/spec.md) (the token
request, its cache and its limits) and [049-os-keychain](../049-os-keychain/spec.md).

## Words used here

- **The key**: a private key the operator has. The API or its authorization server has the public half.
- **A signed token** (JWT): a short statement, its claims, signed with the key.
- **An assertion**: a signed token that is exchanged for an access token.

## Summary

The key signs a token in three ways of signing in. One block, `jwt`, describes the signed token in all three.

| Way | `credentials.type` | Where the signed token goes | For example |
| --- | --- | --- | --- |
| Sent directly | `signed-jwt`, new | The API, as the bearer token | App Store Connect, Snowflake, GitHub Apps for the calls about the app |
| JWT bearer grant (RFC 7523, 2.1) | `oauth2-jwt-bearer`, new | `tokenUrl`, for an access token | Google service accounts, Salesforce |
| `private_key_jwt` (RFC 7523, 2.2) | `oauth2-client-credentials`, with `jwt` in place of `clientSecretEnv` | `tokenUrl`, for an access token | Okta, Microsoft Entra |

```yaml
# Google: a service account
credentials:
  type: oauth2-jwt-bearer
  tokenUrl: https://oauth2.googleapis.com/token
  jwt:
    key:
      file: /run/secrets/google.json
    issuer: reports@my-project.iam.gserviceaccount.com
    audience: https://oauth2.googleapis.com/token
    claims:
      scope: https://www.googleapis.com/auth/drive.readonly
```

```yaml
# Okta: client credentials without a client secret
credentials:
  type: oauth2-client-credentials
  tokenUrl: https://example.okta.com/oauth2/v1/token
  clientIdEnv: OKTA_CLIENT_ID
  scopes: [okta.users.read]
  jwt:
    key:
      env: OKTA_PRIVATE_KEY
      id: my-key-1
    audience: https://example.okta.com/oauth2/v1/token
```

```yaml
# App Store Connect: the signed token is the bearer token
credentials:
  type: signed-jwt
  jwt:
    key:
      file: ./AuthKey_ABC123.p8
      id: ABC123
    issuer: 57246542-96fe-1a63-e053-0824d011072a
    audience: appstoreconnect-v1
```

## The key

`jwt.key` names one place, and holds no key itself.

| Field | What it is |
| --- | --- |
| `file` | The path of a file, relative to the configuration file |
| `env` | The name of an environment variable |
| `keychain` | The name of a keychain entry, `<service>/<account>` |
| `id` | Optional. The `kid` in the token's header, which says which public key to check with |
| `algorithm` | Optional. See below |
| `certificateSha256` | Optional. The certificate's SHA-256 thumbprint, sent as `x5t#S256`. Microsoft Entra asks for it. It is not a secret. |

### What it may look like

- **PEM**: `PRIVATE KEY` (PKCS#8), `RSA PRIVATE KEY` (PKCS#1) and `EC PRIVATE KEY` (SEC1). In a variable, line
  breaks written as the two characters `\n` are read as line breaks: many hosts store them so.
- **A JWK**: one private key as JSON. Its `kid` is used when `id` is not given.
- **Google's key file**: a JSON object with `private_key`. That member and `private_key_id`, for the `kid`, are read.
  **Nothing else in it is used**, above all not `token_uri`: where a signed token goes is in the configuration only.
- **One line of base64**: the PKCS#8 key without the PEM lines, which is what a keychain entry can hold.

**Refused**, each with its own message: a public key or a certificate alone, a key with a passphrase, a JWK set, a
JWK of type `oct`, a text that is no key, an RSA key under 2048 bits, a curve other than P-256, P-384, P-521 and
Ed25519, and a file that is over 64 KiB or not a regular file.

### In the keychain

A keychain entry is at most 2048 characters on one line, so no PEM fits as it is. As one line of base64 an RSA key of
2048 bits (about 1,624 characters) and every elliptic-curve key fit. RSA keys of 3072 bits and more do not.

`instant-mcp secret set <name> --key <file>` checks the key, turns it into that line and stores it. For a key that is
too long it says so, and names `file`.

### A file that others can read

`validate` warns, with the code `key-file-exposed`, and `serve` prints the same on stderr, when users outside the
file's owner and group can read or write it, or its group can write it. **It is a warning and the server
starts**, unlike with the store's file. Docker and Kubernetes mount a secret readable by everyone unless told otherwise,
and there it is the only user's. The group may read it, because that is how Kubernetes gives a mounted secret to a
container that does not run as root.

- **A symbolic link is followed**, and the file it leads to is checked: Kubernetes mounts secrets as links.
- **On Windows it is not checked**, and the documentation says so. There are no such permission bits.

### When it is read

At startup, so that a wrong key stops the server and not the first call; and again each time a token is signed. A
key that was replaced on disk is used from the next token on. If it cannot be read then, the call fails with the
reason, and the next call reads it again.

## The algorithm

| Key | Used when `algorithm` is not given | Also accepted |
| --- | --- | --- |
| RSA | `RS256` | `RS384`, `RS512`, `PS256`, `PS384`, `PS512` |
| P-256 | `ES256` | |
| P-384 | `ES384` | |
| P-521 | `ES512` | |
| Ed25519 | `EdDSA` | |

- **`none` and the shared-secret algorithms (`HS256`, `HS384`, `HS512`) are not in the list**, so the configuration
  does not load with them. The message says that a private key is needed.
- An algorithm that does not fit the key is refused at startup.
- An `alg` in a JWK must be the one that is used. It never chooses another.

## The claims

| Field | Claim | |
| --- | --- | --- |
| `issuer` | `iss` | Text |
| `subject` | `sub` | Text |
| `audience` | `aud` | Text. See below. |
| `claims` | Any other | Up to 32: a text, a number, `true` or `false`, or a list of texts. `iss`, `sub`, `aud`, `iat`, `nbf`, `exp` and `jti` are refused here. |
| `lifetimeSeconds` | `exp` | 120 to 3600. Default 300. |
| `type` | None: `typ` in the header | Default `JWT`. See below. |

- **The claims are not secret.** They are in the file, and are not redacted. No argument of a tool call changes them.
- **`claims.scope` and `scopes` are not the same.** `scopes`, with the two token-endpoint types, is a parameter of
  the token request. Google wants the scopes in the token instead. The guide shows which provider wants which.
- **With `oauth2-client-credentials`, `issuer` and `subject` are refused**: both are the client id, from `clientIdEnv`.
- **With `oauth2-jwt-bearer`, `issuer` is required.** RFC 7523 requires `sub` too, and Google leaves it out, so
  it is optional, and nothing is sent in its place.
- **With `signed-jwt`, `issuer` or `subject` is required.** App Store Connect's individual keys have only `sub`.
  `audience` is optional: GitHub's documentation lists none.

### Audience

**`audience` is required for both assertions, and is never guessed.** Providers differ, and the standard has changed:

- RFC 7523 (2015) allowed the token endpoint's address. **RFC 10070 (November 2026) forbids it for `private_key_jwt`**:
  the audience must be the authorization server's issuer identifier. For the grant, both are allowed.
- Microsoft Entra's documentation still names the token endpoint.

A default would be wrong for one of them, and the provider's answer to a wrong audience seldom says so. The message
for a missing `audience` names the two usual values.

`typ` is `JWT`. RFC 10070 recommends `client-authentication+jwt` for `private_key_jwt`, and tells servers not to refuse
a token without it. `jwt.type` sets another value.

### Time

- **`iat` is set 30 seconds back**, so that a clock a little ahead of the provider's does not make a token that is not
  valid yet. `exp` is `iat` plus `lifetimeSeconds`, so a limit on either the length or the end of the life holds.
- **300 seconds** is under every limit that was read: 10 minutes at GitHub, 20 at App Store Connect, an hour at
  Google, Okta and Snowflake.
- **An assertion also has `nbf`, equal to `iat`, and a random `jti`.** A token sent directly has neither:
  it is used more than once, and a server may refuse a `jti` it has seen.

## Sending it

### An assertion

- **A new one for each token request.** Some servers accept each only once.
- **It goes in the body of a `POST` to `tokenUrl`**, as `assertion` with the grant type
  `urn:ietf:params:oauth:grant-type:jwt-bearer`, or as `client_assertion` with its `client_assertion_type` and
  `client_id`. There is no `Authorization` header and no client secret.
- **Everything else is as in #41**: the address rule, `https`, no redirect, the time and size limits, one request at a
  time, renewal before expiry, one new token after a `401`, a write never sent twice, and five seconds between
  requests after a failure. It is the same code.
- An access token whose lifetime the answer does not state is used for a minute, as in #41.
- **Other fields of the answer are not used**, such as Salesforce's `instance_url`. The API's address is `api.baseUrl`.

### A token sent directly

- **`Authorization: Bearer <token>`, to the API's configured address and nowhere else.** The executor already refuses a
  redirect that leaves it.
- **It is signed on the first call and used again** until a tenth of its life is left, but at most a minute before
  it expires.
- **After a `401` a new one is signed**, unless the refused one is under five seconds old, and a read is sent once more.
  A write is not.

## What is never shown

- **The key, in any of its forms, the assertion, the signed token and the access token** are in no log line, tool
  result, error or command output, and are not written to disk.
- **Every message about a key is fixed text** with the name of the file, variable or entry. The errors of the
  parsers are not passed on: two of them quote a part of what they were given (see [plan.md](plan.md), P4).
- **All of them are redacted** from results and log lines, in case an API repeats one: the key as it was read, its
  one-line form, the private members of a JWK, the assertion of a running request, and the tokens.

## When it does not work

| What | What is said |
| --- | --- |
| The key is missing, unreadable, or refused | Startup stops. During a call: `the upstream credential is not available (<place> <reason>)`. For a file the place is `the file named by credentials.jwt.key.file`, since an agent need not see the path; at startup the path is named. |
| The token endpoint refuses | As today the status, and **the error code when it is one of RFC 6749's six**: `the token endpoint answered 400 (invalid_grant)` |
| `invalid_grant` or `invalid_client`, with a signed token | Also: `check the audience, the issuer, the key and this machine's clock` |

The code is picked from a fixed list, so nothing the endpoint wrote is passed on. Today only the status is shown,
and it does not tell a wrong scope from a wrong key. The change holds for client credentials with a secret too.

## The commands

| Command | What it does |
| --- | --- |
| `validate` | Reads and checks the key, and prints its type, the algorithm and the public key's SHA-256 fingerprint. The fingerprint is not secret; Snowflake wants it in `iss`. No network. |
| `validate --check-credentials` | Asks for a token, as in #41. With `signed-jwt` there is nobody to ask: it signs one, and says that it was not sent. |
| `install`, `connect` | Handle the variables as those of the other types. For `file` they carry nothing; the path stays in the configuration. |
| `secret set --key` | See "In the keychain" |

Not possible, and refused with the reason: `instant-mcp env`, `serve --api`, a server configured from the environment
alone, and a list of credentials that are sent together. That is as for client credentials today. The library and the
Lambda function work; there the key is best in a variable.

## User Scenarios & Testing *(mandatory)*

All of it runs offline. `oidc-provider`, already a dependency, is the independent server for `private_key_jwt`. A local
endpoint that checks with `jose` is the one for the grant and for direct tokens.

### User Story 1 - A key in place of a secret (Priority: P1)

1. **Given** `oauth2-client-credentials` with `jwt`, **When** a tool is called, **Then** the server accepts the
   assertion and the API gets the access token.
2. **Given** two token requests, **Then** their assertions have different `jti`, and a server that accepts each once
   accepts both.
3. **Given** `clientSecretEnv` and `jwt`, or neither, **Then** the configuration does not load.
4. **Given** an existing configuration with `clientSecretEnv`, **Then** its token request is byte for byte as before.

### User Story 2 - The JWT bearer grant (Priority: P1)

1. **Given** `oauth2-jwt-bearer`, **When** several tools are called at once, **Then** one assertion is sent and every
   call succeeds.
2. **Given** a wrong key, a wrong audience, or an assertion that had expired when it arrived, **Then** the call fails
   with the endpoint's status and code, and the API receives nothing.
3. **Given** Google's key file, **Then** its key and key id are used, and its `token_uri` is not, also when the two
   differ.

### User Story 3 - A signed token sent directly (Priority: P1)

1. **Given** `signed-jwt`, **When** a tool is called twice, **Then** the API receives the same token, with the
   configured claims, and accepts it.
2. **Given** a token close to its end, **Then** the next call signs a new one.
3. **Given** a `401`, **Then** a read is sent once more with a new token, and a write is not.
4. **Given** a redirect to another origin, **Then** it is refused, and the token does not go there.

### User Story 4 - Only a private key, and only its algorithms (Priority: P1)

1. **Given** `algorithm: none` or `HS256`, **Then** the configuration does not load.
2. **Given** a shared secret, a public key, an `oct` JWK, a key with a passphrase or an RSA key of 1024 bits, **Then**
   startup stops with a message for that case.
3. **Given** an algorithm that does not fit the key, **Then** startup stops.

### User Story 5 - Nothing leaks (Priority: P1)

1. **Given** each kind of key that cannot be read, with a marker in it, **Then** no part of the marker is in the output,
   with `--json` and without.
2. **Given** an API and a token endpoint that repeat what they received, **Then** no assertion, token or key is in
   the result or the log line.
3. **Given** a key file that everyone can read, **Then** `validate` and `serve` warn, and the server starts. **Given**
   mode `0600` or `0440`, **Then** they do not. The same through a symbolic link.

### User Story 6 - A key that is replaced (Priority: P2)

1. **Given** a running server and a new key in the file, **When** the next token is needed, **Then** it is signed with
   the new key, without a restart.
2. **Given** a file that is gone at that moment, **Then** the call says so, and a later call succeeds once it is back.

## Requirements *(mandatory)*

- **FR-001**: `credentials.type` MUST accept `signed-jwt` and `oauth2-jwt-bearer`, and `oauth2-client-credentials` MUST
  accept `jwt` in place of `clientSecretEnv`. Existing configurations MUST NOT change in meaning.
- **FR-002**: The key MUST come from exactly one of `file`, `env` and `keychain`. A key in the configuration MUST be
  an error that does not repeat it.
- **FR-003**: Only the algorithms in "The algorithm" MUST be accepted, and only with a key they fit.
- **FR-004**: An assertion MUST be sent to `tokenUrl` only, and a token sent directly to the configured API only.
  Neither MUST follow a redirect elsewhere.
- **FR-005**: No address MUST be taken from a key file.
- **FR-006**: Each token request MUST carry a new assertion with its own `jti`.
- **FR-007**: `audience` MUST be required for an assertion, and MUST NOT have a default.
- **FR-008**: No key, assertion or token MUST appear in output, results, logs or errors, in whole or in part, and
  none MUST be written to disk, except by `secret set --key` to the keychain.
- **FR-009**: A key file that other users can read MUST be reported by `validate` and `serve`.
- **FR-010**: Startup MUST fail when the key cannot be used. A key that is replaced while the server runs MUST be used
  without a restart.
- **FR-011**: Of a token endpoint's error, only the status and a code from RFC 6749's list MUST be passed on.
- **FR-012**: The token request, cache and renewal of #41 MUST be used by both assertion ways. There MUST NOT be a
  second one.
- **FR-013**: A tool argument MUST NOT change a claim, the header or the lifetime.

## Decisions for the reviewer

Each has a recommendation, which the text above follows.

1. **Two new types, and `jwt` in the existing one**, for one block that is the same in all three. The other candidate
   was one type with a `use` field, which would have needed most of client credentials a second time.
2. **`audience` has no default**, because of RFC 10070 and the providers that do not follow it yet.
3. **`typ` stays `JWT`** and can be changed. RFC 10070's value is the other choice; Entra's documentation asks for `JWT`.
4. **A key file that everyone can read is a warning, not an error**, and one that its group can read is neither.
5. **Google's key file is read as it is**, for two members. Without it, the person extracts the key by hand, which
   makes one more copy of it.
6. **A key with a passphrase is refused.** The passphrase would be a second secret, kept beside the first.
7. **The endpoint's error code is shown**, from a fixed list, for client credentials with a secret too. This changes
   FR-007 of #41.
8. **`secret set --key`** makes the keychain usable for a key. Without it, only the documentation could say how.

## Out of scope

- **A client that also authenticates itself with the JWT bearer grant**: a secret, or a second signed token. None of the
  providers that were read asks for it.
- **`private_key_jwt` for the sign-ins of people**: `credentials.provider` (#316) and `server.auth.provider` (#136).
- **GitHub App installation tokens**: the signed token is exchanged through a call of GitHub's own API, not OAuth. That
  is closer to #315.
- **Keys that cannot be exported**: a cloud key service, an HSM, a smart card.
- Encrypted tokens (JWE), DPoP, and signed requests (#276).
- Client certificates (mutual TLS): #277.
