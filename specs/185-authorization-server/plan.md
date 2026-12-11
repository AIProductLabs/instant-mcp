# Implementation Plan: The built-in authorization server

**Spec**: [spec.md](spec.md). **Issue**: AIProductLabs/instant-mcp#185.

## Summary

`oidc-provider` 9.16.1 speaks the client-facing protocol. Around it, in `src/auth-server`: the
consent page and its form, the callback from the API's provider, who is admitted, the storage the
library is given, and the check of an access token at `/mcp`. `instant-mcp serve` starts it on the
store it opened and gives the runtime the `person` credential of #184.

## What changes

| File | Change |
| --- | --- |
| `package.json` | `oidc-provider` at exactly 9.16.1 |
| `src/auth-server/server.ts` | `AuthorizationServer`: the routes, the consent form, the callback |
| `src/auth-server/provider.ts` | The library's configuration, and the only place that loads it |
| `src/auth-server/adapter.ts` | What the library stores with: pending values in bounded memory, refresh tokens and grants in the store |
| `src/auth-server/resource.ts` | `PersonTokenAuth`: the `InboundAuthenticator` of the mode |
| `src/auth-server/clients.ts` | Metadata documents: the download and what a document may say |
| `src/auth-server/consent.ts` | The pages and their headers |
| `src/auth-server/allow.ts` | Who is admitted |
| `src/auth-server/store.ts` | A sign-in found by its id; a refresh token's state; the keys read without a lock |
| `src/auth-server/oidc-provider.d.ts` | Types for the part of the library used: it ships none |
| `src/transport/http.ts` | `routes`: paths answered by something else, after the Host check |
| `src/transport/inbound.ts` | The refusal for the library's handlers says where the mode is served |
| `src/lib/runtime.ts` | A slot for the person credential, filled by `serve` |
| `src/cli/run.ts`, `src/cli/store.ts` | `serve` starts the server; the store is opened shared in the mode |

## Design decisions

- **The library is behind one file and one dynamic import.** `provider.ts` is the only file that
  names it in a way that survives compilation. A test reads the sources and asserts it.
- **Our own records are not the library's.** The consent record (cookie, form token, client,
  redirect URI) and the state's record (the interaction, the client, the PKCE verifier, the nonce)
  are two small maps here. Each is taken out by the first request that names it, valid or not.
- **Two cookies of ours, three of the library's** (interaction, resume, session), all with one
  set of attributes. The consent
  cookie is set with the page and cleared by the form. The state cookie is set by the approved
  form and cleared by the callback, and its value is the state: the callback compares the query,
  the record and the cookie.
- **The sign-in's record starts at the callback**, with a value nobody holds in place of a refresh
  token. The client's first refresh token replaces it when the code is redeemed. A code that is
  never redeemed leaves a record that ends with the code's and an access token's lifetime.
- **`/mcp` reads the store at every request**: the published keys, then the sign-in the token
  names. That is what makes `auth remove` and `auth rotate-key` take effect at the next request
  (D-18), at the cost of two reads of a file the store caches by its change counter.
- **`routes` on the transport, not a second listener.** The authorization server must be on the
  origin of `publicUrl`. The transport checks Host for those paths as for `/mcp`; it does not
  check Origin there, because a browser sends `Origin: null` with the form of a page that sends
  no referrer, and the form is held by its token and cookie.
- **The consent form is answered with a page, never with a redirect.** A browser applies the
  `form-action` of the page a form was on to every redirect that follows its submission, and the
  consent page allows this server only. The provider, and the client the person ends at, are on
  other origins, so a redirect would stop there (found in the review of PR #200). The answer to
  Allow and to Deny is a page without script that asks to be refreshed to the next address, with
  a link beside it: a navigation of its own, which the form's rule does not reach. The policy of
  the consent page stays as spec 136 has it. The state's cookie is set with that page, still only
  for an approved form (D-01, D-08).
- **Errors that must not redirect are pages in fixed words** with the error's code. Nothing a
  request carried is repeated.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Compliant. Signing in grants no operation. |
| II. Fixed, validated upstream destinations | Compliant. The one destination a request chooses is a client's metadata document: https, public addresses only, no redirect, 5 KB, five seconds, optionally listed hosts (D-12). |
| III. Secrets out of config, logs, output | Compliant. Pages and operator lines are fixed text plus a subject or an error code. The client secret is redacted from the tool log from the start. |
| IV. Small internal interfaces | Compliant. One new option on the HTTP transport (`routes`); one more `InboundAuthenticator`. No public extension point. |
| V. Portable core | The deviation spec 136 states: the mode keeps state and runs as one instance. The core is untouched. |

## Checks

`npm run typecheck`, `npm run lint`, `npm run test:coverage` (the floors for `src/auth-server/**`
hold). Each defense's test seen to fail without it: [checklist.md](checklist.md).
