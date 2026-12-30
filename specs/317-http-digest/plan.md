# Implementation Plan: Sign in with HTTP Digest

**Spec**: [spec.md](spec.md)

## Design

- **Configuration** (`src/config/schema.ts`, `src/config/loader.ts`): the section and its rules. The
  username's three places are checked by the code `basic` uses.
- **The two values** (`src/executor/username-password.ts`): taken out of `pair-credentials.ts`, which
  now uses it too.
- **The text** (`src/executor/digest.ts`): reading `WWW-Authenticate`, choosing a challenge, and the
  header that answers it. It makes no request.
- **The handshake** (`src/executor/digest-credentials.ts`): the provider gives a credential with a
  `challenge` in place of headers, because what is sent depends on the request. `sendWith`
  (`src/executor/credential.ts`) sends through it, in the two places that send for an API, GraphQL
  and SOAP: `exchange.ts` and `src/graphql/fetch.ts`. Redirects, limits and the retry after a `401`
  stay in the exchange.

## Constitution check

- **II**: every request of a handshake goes to the address of the call.
- **III**: the password is in no request, message or log. The hash is redacted, because passwords can
  be tried against it.
- **VI**: accepted and refused paths have tests.
- **Operational constraints**: a write's body is never repeated. The request before it has none.

No deviation.

## Decisions

- **A write does not use a nonce again.** It costs one request, and an old nonce then never refuses a
  write that would have to be sent a second time.
- **The first request has the call's own method**, as curl's has. A `GET` in its place could be
  answered by another rule of the server.
- **Any `401` to a used nonce is answered once**, because not every server says `stale`.
