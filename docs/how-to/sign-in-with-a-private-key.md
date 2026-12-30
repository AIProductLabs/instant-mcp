# Call an API that wants a token signed with a private key

> **Preview.** No provider has accepted a token from this yet. It is tested against local servers,
> and Google and App Store Connect were called with a made-up account, which both refused.
> [What has been run](#what-has-been-run) has the details.

**Goal:** have Instant MCP sign in with a private key: a Google service account, an Okta service app,
an App Store Connect API key, and others that work the same way.

You keep the private key, the provider has the public half, and Instant MCP signs a short-lived token
(a JWT) with your key. The key itself is never sent.

## Which type

| The provider's documentation says | `credentials.type` | Example |
| --- | --- | --- |
| Send the signed token to the API as the bearer token | `signed-jwt` | [App Store Connect](#app-store-connect) |
| Exchange it for an access token, with the grant type `urn:ietf:params:oauth:grant-type:jwt-bearer` | `oauth2-jwt-bearer` | [Google](#google-a-service-account) |
| Client credentials with `private_key_jwt`, or with a `client_assertion` | `oauth2-client-credentials` with `jwt` | [Okta](#okta-a-service-app) |

If the provider gives you a client secret and not a key, see
[Call an API that issues short-lived tokens](use-oauth-client-credentials.md).

## Before you start

- **Give the key only what the tools need.** Every caller of the server acts as the account the key
  belongs to. Make an account or a key for this server alone, with the narrowest role and the read
  scopes of the operations you list.
- **Protect the file.** `chmod 600 key.pem`, and keep it out of the repository. `validate` and `serve`
  warn when other users can read it. On Windows this is not checked.
- **Or store it in the keychain**, for a server on your own machine: see
  [Keep the key in the keychain](#keep-the-key-in-the-keychain).

## Google: a service account

A service account sees only what it was given: share the calendar or the folder with the account's
email address, as you would with a person. Google advises against service account keys where something
safer fits, and an organization can forbid them. For your own data,
[sign in as yourself](sign-in-as-one-account.md#worked-example-google) instead.

1. In the Google Cloud console, open **Service accounts**, choose **Create service account**, and give
   it no project role unless the API needs one. Enable the API in the same project.
2. Open the account, then **Keys** → **Add key** → **Create new key** → **JSON**. The file can be
   downloaded only once.
3. Write the configuration as in [Use a Google API](use-a-google-api.md), with this section:

```yaml
credentials:
  type: oauth2-jwt-bearer
  tokenUrl: https://oauth2.googleapis.com/token
  jwt:
    key:
      file: ./google-key.json
    issuer: reader@example-project.iam.gserviceaccount.com # client_email in the key file
    audience: https://oauth2.googleapis.com/token
    claims:
      scope: https://www.googleapis.com/auth/calendar.readonly
```

- **Scopes go in `jwt.claims.scope`**, separated by spaces, and not in `scopes`.
- **The key file is used as it is**, but only its key and key id are read. No address in it is used.
- **To act as a person of your Google Workspace** (domain-wide delegation), add
  `subject: person@example.com`. An administrator has to allow the account's client id and the scopes
  first. The account can then act as anyone in the domain, within those scopes: avoid it if you can.

## Okta: a service app

1. In the Admin Console, create an app integration of type **API Services**.
2. On its **General** tab, under **Client Credentials**, choose **Edit**, then **Public key / Private
   key** as the client authentication. Add a key: Okta can generate one, and shows the private half
   only once, as a JWK or a PEM. Save it as `okta-key.json` or `okta-key.pem`.
3. On **Okta API Scopes**, grant only the read scopes you need, and assign the app an admin role that is
   as narrow as possible. If the app requires DPoP (proof of possession), turn that off: Instant MCP
   does not support it.

```yaml
credentials:
  type: oauth2-client-credentials
  tokenUrl: https://example.okta.com/oauth2/v1/token
  clientIdEnv: OKTA_CLIENT_ID
  scopes: [okta.users.read]
  jwt: # in place of clientSecretEnv
    key:
      file: ./okta-key.pem
      id: my-key-1 # the key's id (kid) in Okta; a JWK that has a kid needs no id here
    audience: https://example.okta.com/oauth2/v1/token
```

- **Scopes go in `scopes`** here, and not in the signed token.
- **`issuer` and `subject` are not written**: both are the client id.

Microsoft Entra works the same way with a certificate. It also wants the certificate's thumbprint, as
`jwt.key.certificateSha256`.

## App Store Connect

1. In App Store Connect, open **Users and Access** → **Integrations** → **App Store Connect API**, and
   generate a team key with the narrowest role that works. A team key reaches every app of the team.
   The private key can be downloaded only once.
2. Note the key id, and the issuer id shown on the same page.
3. Download [Apple's OpenAPI description](https://developer.apple.com/sample-code/app-store-connect/app-store-connect-openapi-specification.zip),
   unpack it, and create the configuration. The file is larger than the default limit:

```sh
npx instant-mcp init ./openapi.oas.json --max-document-bytes 10485760 --operations apps_getCollection
```

4. Add the credential to `instant-mcp.yaml`, in place of the commented one:

```yaml
credentials:
  type: signed-jwt
  jwt:
    key:
      file: ./AuthKey_ABC1234567.p8
      id: ABC1234567
    issuer: 57246542-96fe-1a63-e053-0824d011072a
    audience: appstoreconnect-v1
```

- **An individual key** has no issuer id: write `subject: user` in place of `issuer`.
- **`lifetimeSeconds` is 300 by default.** Apple refuses most tokens that live longer than 20 minutes.

## Another provider

Take each of these from its documentation:

| Field | Look for |
| --- | --- |
| `jwt.audience` | `aud`: the token endpoint's address, the authorization server's issuer, or a fixed text |
| `jwt.issuer`, `jwt.subject` | `iss` and `sub` |
| `jwt.key.id` | `kid`: which of your keys it is |
| `jwt.key.algorithm` | `alg`, when it is not `RS256` for an RSA key |
| `scopes` or `jwt.claims.scope` | Whether the scopes are a parameter of the token request or a claim |
| `jwt.lifetimeSeconds` | The longest life of `exp` |

Every field is in the [configuration reference](../configuration.md#a-signed-token).

## Keep the key in the keychain

On your own machine the operating system's keychain can hold the key in place of a file:

```sh
npx instant-mcp secret set instant-mcp/app-store --key ./AuthKey_ABC1234567.p8
```

```text
Stored instant-mcp/app-store in the macOS Keychain: P-256, public key SHA256:+XyQAFsJetZQXBADiEgvUj4qJZActShNHBT2YQnS+RI=
To sign with it, name it in the configuration in place of file:

  jwt:
    key:
      keychain: instant-mcp/app-store

./AuthKey_ABC1234567.p8 was not changed and still holds the key.
```

- **The entry holds the key alone.** Keep `id` in the configuration. For a Google key file or a JWK the
  command prints the `id` to write, and the `algorithm` when it is not the usual one.
- **RSA keys of 3072 bits and more do not fit** in a keychain entry. The command says so and stores
  nothing. Keep such a key in its file.
- **Check that the entry works before you delete the file.** Most providers do not give you the key a
  second time.

## Check it worked

```sh
npx instant-mcp validate --config instant-mcp.yaml --check-credentials
```

It prints which key is used, without the key:

```text
Signing key: P-256, signs with ES256, public key SHA256:+XyQAFsJetZQXBADiEgvUj4qJZActShNHBT2YQnS+RI=
```

- **For Google and Okta** it also asks for an access token, and exits 1 when none is given.
- **For `signed-jwt`** there is nobody to ask. Whether the API accepts the token shows when a tool is
  called: [run a read by hand](check-a-configuration.md#3-run-a-tool-call-by-hand).

## When it is refused

`the token endpoint answered 400 (invalid_grant); check the audience, the issuer, the key and this
machine's clock` comes from Google for an account that does not exist, a key that was deleted, and a
clock that is wrong. Check in this order:

1. `audience`, character for character.
2. `issuer`, or the client id in the variable.
3. The key: compare the fingerprint `validate` prints with the public key the provider has, and `id`
   with the provider's key id.
4. The scopes. `invalid_scope` or `unauthorized_client` means one was not granted, or is in the wrong
   place.
5. The machine's clock.

An API that refuses a `signed-jwt` token answers `401` to the tool call. More messages are in
[Fix common errors](fix-common-errors.md).

## Replace the key

Add the new public key at the provider first. Then replace the file, or run `secret set --key` again: the
next token is signed with the new key, without a restart. If the new key has another id, change `id`
too, which needs a restart. Then remove the old key at the provider.

## What has been run

| What | With | When | Result |
| --- | --- | --- | --- |
| `validate --check-credentials` with a new key and a made-up service account | `oauth2.googleapis.com` | 2026-12-30 | Google answered `400 invalid_grant` |
| `apps_getCollection` with a new key and a made-up key id and issuer | `api.appstoreconnect.apple.com`, with Apple's description 4.6.1 | 2026-12-30 | Apple answered `401 NOT_AUTHORIZED` |
| `private_key_jwt` | `oidc-provider`, on this machine | With every change | Accepted; a wrong key, a wrong audience and an expired token are refused |

Not run yet: anything with a real account, and Okta at all. The steps in the three consoles are from
the providers' documentation, read on 2026-12-30. If you run one, the date, the provider and what
happened are worth an issue or a pull request against this page.

## Related

- [A signed token](../configuration.md#a-signed-token) and
  [A signed token for an access token](../configuration.md#a-signed-token-for-an-access-token)
- [Call an API that issues short-lived tokens](use-oauth-client-credentials.md)
- [Keep an API token in the keychain](keep-a-token-in-the-keychain.md)
