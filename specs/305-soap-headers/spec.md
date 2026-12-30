# Feature Specification: SOAP headers of a service's own

**Feature Branch**: `fv/305-work` (issue AIProductLabs/instant-mcp#305)

**Created**: 2026-12-30

**Status**: Built.

**Input**: What [271-soap-wsdl](../271-soap-wsdl/spec.md), "Sign-in", left for later: the SOAP headers a
WSDL declares, each with a fixed value or a value from a credential. eBay, PayPal, NetSuite and Bing Ads
sign in with one.

## What this decides

```yaml
api:
  soap:
    # url, wsdl, sha256
    headers:
      CustomerId: "1234567"
      RequesterCredentials/Credentials/Subject: shop@example.com
credentials:
  - type: soap-header
    element: DeveloperToken
    env: ADS_DEVELOPER_TOKEN
  - type: soap-header
    element: RequesterCredentials/Credentials/Password
    env: SHOP_PASSWORD
```

- **A path names the value.** It starts with the header's element and goes on with the elements in it,
  divided by `/`: PayPal's password is two levels down. Names are the fields an input schema would have, so
  an attribute or the text beside attributes (`value`) is named the same way. No prefix and no namespace: both
  come from the snapshot.
- **Fixed values are in `api.soap.headers`, secrets in `credentials`**, as `api.headers` and `header` are for
  an API. So the environment, the keychain, a list of several (#275) and redaction work as they do. Both can fill
  parts of one header.
- **Only headers the WSDL declares**, and only with the operations whose binding asks for them. A header that no
  listed operation asks for stops startup, and the message names those they do ask for: a typing mistake would
  otherwise show only as a refused sign-in.
- **What can be known at startup is checked then**: that the path names one value, that a fixed value is of its
  type, and that nothing the header requires is missing. A secret is held against its type at each call, since it
  is read then; the message names the path and never the value.
- **An element that may repeat is written once.** One that must be there more than once cannot be sent, and a
  path to it, or through it, stops startup. So does a path into an optional group that also requires a part with
  no safe form, such as `xs:any`: the input of an operation leaves such a group out.
- **Text is sent as given**, and a number or `true` in the form the type has (`"0042"` for an `xs:int` is `42`).
- **No `mustUnderstand`.** The WSDL does not say it, and a service that needs its header reads it anyway.
- **`Security` of WS-Security is not one of these**: `wss-username` writes it. Fixed headers may stand beside it.
- **Plain `http`** follows `api.soap.url`: only with `http.allowPrivateNetwork`, as for a bearer token.
- **In a list** beside `bearer`, `header` and other `soap-header` credentials, by the rules of #275.
- **`validate` and `refresh`** name only the headers that are not sent. `refresh` compares what the sent ones hold,
  and says that an operation cannot be used when the new WSDL would stop startup because of them.
- **`init` does not propose them.** A WSDL declares every header it knows and not which a caller needs.

## Not covered

- **A token that is renewed, in a SOAP header.** Bing Ads takes an OAuth access token in
  `AuthenticationToken`. A `soap-header` credential is a value that something else keeps fresh; the
  OAuth types send theirs in `Authorization`.
- **A signature for each call**, as NetSuite's `tokenPassport` has: #276.
- Headers the WSDL does not declare, and the headers of an answer, which are dropped as before.

## User Scenarios & Testing *(mandatory)*

In `test/soap-headers.test.ts`, against a local service that reads the envelope with a parser of its own:

1. **Given** a fixed header, a header with a secret, or both, also in one header, **Then** the service gets
   them, in their namespace and in the schema's order.
2. **Given** an operation whose binding asks for none, **Then** none is sent with it.
3. **Given** any argument, **Then** the headers are what the configuration says, and no tool shows them.
4. **Given** a service that repeats a secret, **Then** it is redacted from the answer, the fault, the error page
   and the log, in the forms XML writes.
5. **Given** a value that cannot be sent, **Then** nothing is sent, and the message does not quote it.
6. **Given** a path that names nothing, no single value, or a header with a part missing, **Then** startup stops
   and says which.

## Requirements

- **FR-001**: Header values MUST come from the configuration and the credential provider only. No argument may
  reach them, and no tool definition may name them.
- **FR-002**: Names and namespaces MUST come from the pinned snapshot.
- **FR-003**: Secret values and their XML-escaped forms MUST be redacted from results, logs and errors.
- **FR-004**: A header MUST be sent only with an operation whose binding asks for it.

## Checked at a real service

On 2026-12-30, with the public WSDL of Bing Ads Campaign Management v13 and no account:

- `init --wsdl` read it: 195 operations, none unusable. `validate` with `CustomerId` and `CustomerAccountId`
  fixed and `DeveloperToken` and `AuthenticationToken` as secrets warned only of the three headers left out.
  `CustomerID`, misspelled, stopped it.
- The envelope, caught by a local listener, had the four elements in the service's namespace.
- `GetCampaignsByAccountId` with placeholder tokens gave a fault, `InvalidCredentials` (105). **It gave the same
  fault without the headers**, and with ids that are not numbers. So the service took the envelope, and it is not
  shown that it read the headers. That needs an account.
