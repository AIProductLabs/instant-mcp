# Implementation Plan: SOAP, WS-Security username tokens

**Spec**: [spec.md](spec.md)

## Layout

```text
src/config/schema.ts               credentials.type: wss-username, and what its values may be
src/config/loader.ts               only with api.soap; text only with https
src/executor/pair-credentials.ts   the provider of a username and a password, for basic and this
src/executor/types.ts              AppliedCredential.usernameToken
src/executor/exchange.ts           a body that is made for each request, from the credential
src/soap/username-token.ts         the header block, the nonce, the time and the digest
src/soap/envelope.ts               an envelope with a header
src/soap/executor.ts               puts them together; the digest joins what is redacted
src/soap/wsdl.ts, source.ts        the Security header a binding asks for
```

The provider gives the username and the password, and not the finished header: it is asked once for each
attempt, and one attempt can send several requests, each with a nonce of its own.

`pair-credentials.ts` was `basic-credentials.ts`. Reading the two values, telling a replaced pair from the
refused one, and what is secret are the same for both types.

No new dependency: the digest and the nonce are from `node:crypto`.

## Constitution Check

| Principle | Result |
| --- | --- |
| I. Explicit, allowlisted exposure | **Holds.** Unchanged. |
| II. Fixed, validated upstream destinations | **Holds.** Unchanged; a redirect stays on the origin, so also on `https`. |
| III. Secrets | **Holds, tested.** Read at each call through the provider. Redacted as spec.md says. |
| IV. Small internal interfaces | **Holds.** One optional field of what a provider gives. |
| V. Portable core | **Holds.** Loaded only with `api.soap`. |
| VI. Safety boundaries are tested | **Holds.** Accepted and refused, for both forms. |

## Not run

No real service with a username token was called: one needs an account. The two forms were run only against
the tests' local service.
