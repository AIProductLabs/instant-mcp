# Each test, seen to fail without its defense

Spec 136, "Testing": the change that implements a defense records that its test was seen to fail
with the defense taken out. This change implements D-20 and FR-010 of spec 136, and the
credential provider's part of D-18; the server's parts are #185's. Run on 2026-12-10 by removing
each line below and running `npx vitest run test/auth-server`.

In `src/auth-server/upstream.ts`:

| Taken out | Defense | Tests that then failed (among others) |
| --- | --- | --- |
| The comparison of the callback's `state` with the one sent | D-20, D-08 | "refuses a callback whose state is not the one sent, before anything is requested" |
| The comparison of `iss`, and requiring it when the provider says it sends one | D-20 | "compares iss when the provider sends one, and requires it when the provider says it sends one" |
| The PKCE verifier in the token request | D-20 | Every sign-in: the test provider refuses a code without the verifier of its challenge. With another verifier: "sends the PKCE verifier, so a code is no use with another verifier" |
| `issuer` in the ID token check | D-20 | "refuses an ID token of another issuer" |
| `audience` in the ID token check | D-20 | "refuses an ID token for another client" |
| The `azp` check | D-20 | "refuses an ID token for several clients that names another as the one it was issued to"; "... that names none"; "... that names another client as the one it was issued to" |
| The comparison of the nonce | D-20 | "refuses an ID token with another sign-in's nonce"; "refuses an ID token without a nonce" |
| The comparison of the discovery document's `issuer` | D-20, principle II | "refuses a discovery document that names another issuer, or lacks an endpoint" |
| `https` required of an endpoint | Principle II | "refuses an endpoint on plain http unless the operator allowed it" |
| The pattern an error code must match | FR-007 | "passes on an error by its code, and never its description or an odd code" |
| An `error` member read whatever the status | "an error reported with HTTP 200" | "reports an error the token endpoint states with HTTP 200"; "deletes the person's tokens and ends their sign-ins (GitHub's bad_refresh_token, sent with HTTP 200)" |

One line has no test that fails without it: the list of algorithms an ID token may use. With it
removed, an unsigned token and a token signed with an unpublished key are still refused, by
`jose` and by the key set, which holds only the provider's asymmetric keys. The list stays as a
second layer, as in `oauth` mode.

In `src/auth-server/credential.ts`:

| Taken out | Defense | Tests that then failed (among others) |
| --- | --- | --- |
| The comparison of the refused credential with the stored one (`invalidate`) | FR-010: no renewal of a token that was renewed already | "renews nothing when the refused token was renewed already"; "renews a token that states no expiry, once for the calls refused together" |
| The renewal that is running, shared by the calls that arrive | FR-010: one renewal at a time | "runs one renewal for one person, whatever arrives meanwhile (FR-010)" |
| Renewal at `renewAt` (renewal at expiry in its place) | A write does not meet an expired token | "replaces a token a minute before it expires, and stores what the provider gave"; "replaces a short-lived token a tenth of its life before it expires" |
| An expired token not sent | The same | "stores a token that had expired when it arrived, and does not send it" |
| Ending the grant when the refresh token is refused | Scenario 3 of spec 136 | "deletes the person's tokens and ends their sign-ins", both forms |
| Only the two error codes end a grant | A wrong client secret signs nobody out | "deletes nothing for an error that is not about the person"; "gives no credential once the token has expired and the provider answers with an error, and keeps the person's tokens" |
| Revocation of the new tokens of a removed person | D-18: "discards the new tokens, revoking them" | "stores nothing for a person removed meanwhile, and revokes what it was given (D-18)" |
| The return on "superseded" (so that the new tokens are revoked) | A new sign-in is not ended by an old renewal | "sends the tokens of a new sign-in that was stored meanwhile, and does not replace them" |
| The five seconds between two renewals that failed | A failing provider is not asked once per call | "sends the token in hand until it expires when the provider cannot be asked, and asks no more than every few seconds"; "answers false when the renewal fails, and asks no more than every few seconds" |
| No renewal of a token obtained moments ago | An API that refuses every token causes no renewal per call | "does not renew a token obtained moments ago: an API that refuses it refuses every token" |

In `src/auth-server/store.ts`:

| Taken out | Defense | Tests that then failed |
| --- | --- | --- |
| The comparison of kept and refused tokens (`endGrant`) | A person who signed in again keeps the tokens of that sign-in | "leaves the tokens and sign-ins of a person who signed in again meanwhile"; "leaves the tokens of a person who signed in again while it was on its way" |

That a renewal does not write back a removed person is `renewGrant`'s comparison, recorded in
[the checklist of 183](../183-per-person-store/checklist.md); the test here that runs it through
the provider is "stores nothing for a person removed meanwhile, and revokes what it was given
(D-18)".
