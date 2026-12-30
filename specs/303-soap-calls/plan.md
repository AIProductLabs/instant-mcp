# Implementation Plan: SOAP, calls

**Spec**: [spec.md](spec.md)

## Layout

```text
src/soap/envelope.ts       the envelope, from the schemas and the arguments
src/soap/answer.ts         the envelope that came back: the result, or the fault
src/soap/answer-shape.ts   what an answer can hold: which elements repeat, which paths can match
src/soap/executor.ts       SoapExecutor: arguments, the POST, the table of answers
src/soap/schemas.ts        what a refused part or type holds, and what is made from a type
src/soap/source.ts         the messages of an operation, kept beside it
src/executor/exchange.ts   postRedirect, shared with GraphQL
src/xml/read.ts            the value of an element, shared with response.xmlToJson
src/runtime/runtime.ts     the executor of the soap kind, loaded with api.soap
src/cli/                   serve accepts it, --manage refuses it; response paths
src/stats/                 soapFault, its column
```

`src/xml/read.ts` did not get the namespaces and the starting point that 271 planned. `answer.ts` has a parser
of its own, and both make values with the same function: `response.xmlToJson` accepts prefixes that are not
declared, and an envelope must not have one.

A group can use another many times, so the elements of a type are never counted out one by one: each group is
walked at most twice, the second time as one that repeats.

**A development dependency**: `xmllint-wasm`, libxml2 as WebAssembly, with no dependency of its own. It checks
the envelopes in the tests, so that the schemas are read by something other than the code under test. It is
not in the package.

## Runs by hand

On 2026-12-29, with this build, through `serve` over stdio.

| Service | What happened |
| --- | --- |
| CountryInfo, SOAP 1.1 and 1.2 | Four operations gave the same results in both. Iceland's one language and the Netherlands' two are both lists. `</x><b>1</b>` as a country code was read as text: "Country not found in the database". |
| Calculator, SOAP 1.1 | 19 and 23 gave 42. A division by zero gave a fault with status 500. |
| VIES | An invalid number gave a fault with status 200, reported as `soap-fault`. |

No service with a credential was called.

## Constitution Check

| Principle | Result |
| --- | --- |
| I. Explicit, allowlisted exposure | **Holds.** Policy runs before the executor, unchanged. |
| II. Fixed, validated upstream destinations | **Holds, tested.** `api.soap.url` is the only address; a redirect stays on its origin. Every name in an envelope is the snapshot's. |
| III. Secrets | **Holds, tested.** Redacted in results, faults and errors, also as XML writes them. The log has no argument and no text of a fault. |
| IV. Small internal interfaces | **Holds.** One more executor behind the interface the other kinds use. |
| V. Portable core | **Holds.** No new runtime dependency. The code and the parser are loaded only with `api.soap`. |
| VI. Safety boundaries are tested | **Holds.** Allowed and refused cases for arguments, structure, redirects, the 401 rule, faults, `DOCTYPE`, depth and size. |
