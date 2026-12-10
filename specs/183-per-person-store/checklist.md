# Each test, seen to fail without its defense

Spec 136, "Testing": the change that implements a defense records that its test was seen to fail
with the defense taken out. This change implements the parts of D-13, D-18 and D-19 that are in
the store; the server's parts are #185's. Run on 2026-12-10 by removing each line below and
running `npx vitest run test/store/shared.test.ts test/auth-server test/auth-cli.test.ts`.

| Taken out | Defense | Tests that then failed (among others) |
| --- | --- | --- |
| The counter comparison before a read (`get`) | D-18, FR-009 of spec 136 | "answers from the file once another writer has changed it"; "is seen by a running server at its next read (D-18)"; "has the person refused at their next request (D-18)" |
| Reading the file under the lock, before a change | "The server never puts back what a command removed" | "does not put back what another writer removed"; "is not undone by a renewal that was in flight"; "starts from what another writer left, under the lock" |
| Raising the counter with a write | D-18 | "raises the change counter with every write, and with none that changes nothing"; "answers from the file once another writer has changed it" |
| The lock around a shared change | D-13 (one of two requests), FR-009 | "loses no change when several processes make them at once"; "lets one of two requests with the same token through" |
| Recognizing a spent refresh token | D-13 | "ends when a spent token is used again after a restart", both orders; "lets one of two requests with the same token through" |
| The comparison of kept and renewed tokens (`renewGrant`) | "A renewal in flight does not bring them back" (D-18) | "leaves no record when a renewal was held open across it"; "is not undone by a renewal that was in flight" |
| The person's tokens required for a sign-in to be answered for | D-18 | "ends when its person's tokens are gone, and when it is ended" |
| The keyed hash of the subject as owner | D-19, User Story 6 of spec 136 | "leave no token, subject, claim or key in the file"; "do not decrypt under another person's id, or once changed (D-19)" |
| The comparison of the subject inside a value | D-19 | "is refused, for a person and for a sign-in" |
| Reading the file under the lock whatever the counter says (the counter alone trusted) | "The server never puts back what a command removed", when a writer stopped half way (review of PR #194) | "does not have a removal undone by the next write, whatever the counter says" |
| The comparison of what was written (nonce, value, last-used time) in place of the object, when a read writes its last-used time | Spec 135, "Old records go away": a record in use is not deleted as unused (review of PR #194) | "writes the last-used time of a record that is read, so that it is not deleted as unused" |
