# Each test, seen to fail without its defense

Spec 136, "Testing": the change that implements a defense records that its test was seen to fail
with the defense taken out. Run on 2026-12-10: each row below was applied to the source alone,
`npx vitest run test/auth-server/defenses.test.ts -t "<defense>"` was run and seen to fail in the
test named, and the source was restored. With nothing taken out, all tests pass.

The tests are in `test/auth-server/defenses.test.ts`, one `describe` per defense. They run the
server on the real HTTP transport and the real encrypted store, with the offline provider of #184,
a scripted browser that keeps cookies as a browser does, and a scripted client.

| Defense | Taken out | Test that then failed |
| --- | --- | --- |
| D-01 | `server.ts`: a form that does not say Allow is treated as one that does | "answers an authorization request with the consent page, and sends nobody to the provider until the form is approved" |
| D-02 | `provider.ts`: the check "asked at every sign-in" also passes for a client this server has issued a code to before | "shows the page again to a browser that has just approved the same client, and does not take one request's approval for another" |
| D-03 | `consent.ts`: `escapeHtml` returns its input | "shows a name that is markup as text" (and the test of what the page shows) |
| D-04 | `server.ts`: the consent cookie is not compared | "refuses a form without this browser's cookie" |
| D-04 | `server.ts`: the form's token is not compared | "refuses a form without the page's token, and a form posted a second time" |
| D-04 | `server.ts`: the consent record is read and not taken | the same test, at the second post |
| D-05 | `consent.ts`: no `frame-ancestors`; separately, no `X-Frame-Options` | "sends frame-ancestors and X-Frame-Options with every page" |
| D-06 | `provider.ts`: the resume cookie keeps the library's path | "sets only __Host- cookies with Path=/, Secure, HttpOnly, SameSite=Lax and at most ten minutes, holding a random value" |
| D-06 | `server.ts`: no `HttpOnly` on our cookies; separately, `provider.ts`: `SameSite=None` on the library's | the same test |
| D-07, D-11 | `provider.ts`: every redirect URI is taken as the client's (the library's comparison replaced) | "answers a redirect URI that is not the client's with an error page, and redirects nowhere"; "does not compare the port of a loopback redirect URI, and compares everything else of it" |
| D-07 | `provider.ts`: `allowOmittingSingleRegisteredRedirectUri: true` | "answers a redirect URI that is not the client's with an error page, and redirects nowhere" |
| D-08 | `server.ts`: the state cookie is not compared at the callback | "is made only for an approved form, and is tied to the browser that approved" |
| D-08 | `server.ts`: the state's record is read and not taken | the same, and "refuses a callback without a state, with one nobody made, and a second callback with the same state" |
| D-08 | `server.ts` and `provider.ts`: the state's record and the authorization request live a hundred times as long | "lasts ten minutes" |
| D-09, D-16 | `resource.ts`: a token that fails verification is admitted | "does not accept the provider's token at /mcp, and gives the client a token of its own"; "refuses a request without a token, with a value of the sign-in that is not an access token, and with a token it did not sign" |
| D-16 | `resource.ts`: no expiry (an unbounded clock tolerance) | the same D-16 test, at the expired token |
| D-10 | `provider.ts`: `pkce.required` false | "refuses an authorization request without an S256 challenge" |
| D-10 | `adapter.ts`: a second use of a code is not refused, and the value a sign-in starts with is read and not taken; `store.ts`: the presented refresh token is not compared | "gives tokens to one of two requests that redeem a code at the same moment" |
| D-12 | `clients.ts`: `client_id` is not compared with the address | "refuses a document that names another client, is not JSON, lacks a field, or is too large" |
| D-12 | `clients.ts`: `metadataDocumentHosts` is not read | "asks only hosts the configuration lists, when it lists any" |
| D-12 | `clients.ts`: the download allows private addresses | "does not connect to a private or loopback address for a document" |
| D-13 | `provider.ts`: `rotateRefreshToken: false` | "gives a new refresh token at every refresh, and ends the sign-in when a spent one comes back", and both tests across a restart |
| D-13 | `adapter.ts`: a spent token is not reported as used; `store.ts`: a spent token presented again does not end the sign-in | the same three tests |
| D-14 | `provider.ts`: any `resource` is accepted | "refuses another resource, and names this server in every access token" |
| D-15 | `provider.ts`: `iss` removed from the redirect | "sends iss with a code and with an error, and says so in the metadata" |
| D-17 | `server.ts`: `allow` is not checked | "gives no code to a person the configuration does not admit, and keeps nothing about them"; "requires every form of allow that is configured" |
| D-18 | `resource.ts`: a token is accepted without its sign-in being found | "refuses the access token and the refresh token of a person a command removed while the server ran" |
| D-20 | `server.ts`: the callback's `iss` is not passed to the check of #184 | "refuses an answer that names another issuer, and an ID token with another nonce" |

Added after the review of PR #200, run against the source before and after its fix:

| Fix | What it keeps working | Tests that failed before it |
| --- | --- | --- |
| The consent form is answered with a page that sends the browser on, not with a redirect | A browser holds every redirect after a form's submission to the page's `form-action 'self'`; the provider and the client are other origins | "answers the consent form with a page that sends the browser on, never with a redirect", and every test that signs in: the scripted browser now refuses a redirect in answer to a posted form (`test/helpers/sign-in.ts`) |

What this table does not show, said plainly:

- **Three defenses hold in more than one place**, and their tests fail only when every place is
  taken out. A code redeemed twice at the same moment (D-10) is stopped by the adapter, by the
  value a sign-in starts with being taken once, and by the store's comparison in one transaction
  (#183). A replayed refresh token (D-13) is stopped by the adapter and by the store. The state's
  lifetime (D-08) is the record's and the authorization request's. The rows above name every place
  that was taken out together.
- **Three comparisons are the library's**, and were taken out by replacing what the library does,
  not by removing a line of ours: the exact redirect URI (D-07, D-11), `iss` in the response
  (D-15), and the PKCE verifier at the token endpoint (D-10), which was not taken out at all. Its
  test ("refuses a code without its verifier, for another client, and a second time") asserts the
  refusal and passes; it was not seen to fail.
- **D-19** (a record decrypts only under its own id and key) is the store's. Its tests, and the
  record of their failing, are in [specs/183-per-person-store](../183-per-person-store/checklist.md).
  The test added here ("accepts no token and starts no server on a store opened with another key")
  goes through the server and was not run against a store with the encryption taken out.
- **D-20** beyond the row above (PKCE towards the provider, the nonce, the ID token's checks) is
  the upstream client's: [specs/184-upstream-client](../184-upstream-client/checklist.md).
- **D-18 across processes and D-13 across a restart** are also in `test/cli-sign-in.test.ts`,
  through `instant-mcp serve` with the `auth` commands as separate processes of the built CLI.
  Those tests were not run with a defense taken out; the rows above cover the same code.
- **No real browser.** That a browser follows the page that answers the consent form, and applies
  `form-action` as the scripted one does, is not seen in one. D-06 is asserted on the headers the server sends and by a scripted browser
  that refuses a `__Host-` cookie without `Secure`, with a `Domain`, or with another path. Real
  browsers are #186.
