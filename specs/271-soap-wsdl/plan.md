# Implementation Plan: SOAP services from a WSDL

**Branch**: `fv/271-work` | **Date**: 2026-12-28 | **Spec**: [spec.md](spec.md)

## Summary

Issue #271 asks for a specification and a decision, and no runtime code. Nothing in `src/` changes with
it.

**Recommendation: build a kind `soap` in two issues**, the WSDL and its snapshot, then calls. Username
tokens follow. The rest waits for a named service.

## What was tried

A throwaway prototype, run on 2026-12-28: a reader of WSDL and XSD, a converter to JSON Schema and a
writer of envelopes. The pull request's first commit adds it under `specs/271-soap-wsdl/prototype/` and
the next removes it, so it can be read there and is not merged.

### Ten public WSDLs

| Service | Files | Size | Operations | Usable | Largest input schema |
| --- | --- | --- | --- | --- | --- |
| Calculator (dneonline.com) | 1 | 8 KB | 4 | 4 | under 1 KB |
| CountryInfo (oorsprong.org) | 1 | 37 KB | 21 | 21 | under 1 KB |
| VIES, EU VAT numbers | 1 | 12 KB | 2 | 2 | under 1 KB |
| PayPal | 4 | 759 KB | 57 | 57 | 19 KB |
| Bing Ads, campaigns | 8 | 1.2 MB | 195 | 195 | 9 KB |
| NetSuite 2023.1 | 47 | 2.7 MB | 42 | 23 | 8 KB |
| Workday, human resources v43 | 1 | 3.7 MB | 291 | 291 | 68 KB |
| eBay Trading | 1 | 3.9 MB | 73 | 73 | 78 KB |
| ONVIF, device management | 11 | 712 KB | not counted | | No `service` element |
| US weather service, NDFD | 1 | 29 KB | 12 | 0 | rpc/encoded |

"Usable" means that an input schema could be made, possibly without optional parts. Schema sizes are
before descriptions. Services with a SOAP 1.1 and a 1.2 port are counted once.

| # | Question | What happened |
| --- | --- | --- |
| P1 | How much of document/literal does the subset cover? | 666 of 685 operations. The other 19 are NetSuite's, and all need an abstract type. |
| P2 | What is left out? | `any` in every operation of eBay and PayPal and in one of Workday's. It was always optional. |
| P3 | Are the envelopes valid? | 5,335 random ones, with text such as `</x><b>1</b>`, were checked against the services' own schemas by libxml2. It accepted 5,314. The other 21 hold `A-1` for VIES' pattern `[A-Z]\-[1-9][0-9]?`, which it does fit. |
| P4 | Do services accept them? | Yes: the calculator and CountryInfo, with SOAP 1.1 and 1.2. |
| P5 | Is a list of one a list? | Yes, with #291's reader and a rule made from the schema. CountryInfo gave Iceland's one language and the Netherlands' two both as arrays. |
| P6 | Does the rule hold for derived types? | In four large services, one name was a list in one derived type and single in another in two cases, both in NetSuite. |
| P7 | What status does a fault have? | 500 from the calculator, **200 from VIES**. An unknown operation gave an HTML page with 500 from CountryInfo. |
| P8 | What does a mistake by hand do? | With no namespace on the fields: 200 and a wrong result. With a wrong `SOAPAction`: a fault. Two fields in the wrong order were accepted by this service. |
| P9 | Is a WSDL stable between downloads? | Three were downloaded twice in a row and had the same bytes. |
| P10 | Would abstract types fit? | Not as they are. NetSuite's `Record` has 194 concrete types, 944 KB of schema. The operator would have to choose. |

### Findings that changed the design

- **A fault is found in the body, never by the status** (P7).
- **A refused import is a gap, not a failure.** The W3C's schema for XML signatures has a `DOCTYPE`.
- **The address needs its own key.** `api.baseUrl` drops the final `/` of PayPal's address.
- **`xs:list` of an enumeration, and `decimal` with no fraction digits**, were wrong in the first
  run of P3 and were found by the check against the schemas. That check belongs in the tests.
- **Limits are common on numbers held as text.** Workday's schema has 126 lower bounds and 190 limits on
  digits, all on `decimal`. ONVIF limits the bytes of `hexBinary`, and Bing Ads the range of a duration.
- **Names clash in real files.** One PayPal type names an element twice, and ONVIF and NetSuite have 4 and 3
  type names that occur in two namespaces. No clash of an attribute and no body element that is not an
  object was found, so the rules for those are not backed by a service.
- **The choice of sign-in reaches fewer services than expected.** Four of the five large ones have a
  header of their own.

### Not verified

- No service with a sign-in was called. For the five large services only the files were read.
- No internal enterprise service was tried. The ten are public and may be tidier or larger than those.
- WS-Security, `xsi:nil`, the snapshot, imports from another origin and the configuration were not
  prototyped. Neither were strings for `long` and `decimal`, nor the checks of their limits: the prototype
  used numbers.
- For P3, `any` was removed from eBay's schemas, because libxml2 refuses them as ambiguous. The writer
  never sends it.
- No schema tried restricts a complex type or has a nillable element with a required attribute, so those
  rules come from the XSD specification alone.
- Memory was not measured. Reading eBay's 3.9 MB took 1.6 seconds with the download, once, on one
  machine.
- Whether an agent uses these tools well was not tested.

## Design decisions

**The snapshot holds the files, not a model of them.** The model is made at load. A fix in the reader
then needs no new download, and what the operator approved is what the service published.

**One small model between XSD and its three uses**: the input schema, the writer and the list rule. Order,
namespaces, occurrence and limits are read from it, so the three cannot disagree. A limit that JSON
Schema cannot check stays in the model, and the executor checks it.

**The writer shares the escaping of `src/executor/xml.ts`, not its template.** The template is fixed at
load. This writer walks the schema and the arguments together.

**The reader of #291 gets two additions**: the namespaces it needs to find the envelope, `Fault` and
`nil`, and a place to start from. Its rule for lists is already a function of the path.

## What changes in the code

| Place | Change | Issue |
| --- | --- | --- |
| `src/config`, `schema/` | `api.soap`, its pin, `access` on its operations | 1 |
| `src/soap` (new) | Imports, the snapshot, WSDL, the XSD model, the input schema, the comparison for `refresh` | 1 |
| `src/openapi/types.ts`, `src/catalog` | `SoapOperation` and its tool | 1 |
| `src/fetch` | The set of files, with allowed origins | 1 |
| `src/cli`, `src/init` | `init --wsdl`, `operations --wsdl`, `validate`, `refresh`; refusals elsewhere | 1 |
| `src/soap/executor.ts` | The call, faults and the answer | 2 |
| `src/xml/read.ts` | Namespaces and a starting point | 2 |
| `src/runtime`, `src/search`, `src/stats`, `src/lib` | The kind | 1, 2 |
| `src/executor/credential.ts`, `src/soap` | The username token | 3 |
| `vitest.config.ts` | `src/soap` joins the safety-critical coverage floors | 1 |

## Fixtures and the runs by hand

**Fixtures**, written for the tests and small, since the terms of the public files were not checked:

- A WSDL with a SOAP 1.1 and a 1.2 port, two imported schemas and one included, and an import cycle.
- One schema for each row of "From XSD to the tool's input", and one for each refusal.
- A restriction of a complex type that drops an optional element, narrows a list, and keeps, changes and
  prohibits an attribute.
- Each row of "Limits on a value", with a value on both sides of the limit: `-1` for a `decimal` from 0, a
  `long` above 2^53 next to its bound, and a `base64Binary` whose bytes fit and whose characters do not.
- A nillable element with no attribute, with a required one, and with a required `fixed` one, in the input
  and in the answer.
- Body elements, asked and answered, that are a plain value, a `list`, nillable, empty and recursive.
- Names: an attribute beside an element of that name, beside the text, and beside an element that has
  the name with `_attribute`; one local name from two namespaces, for elements, attributes and types.
- `fixed` on a required element, an optional one, a repeated one, an optional attribute, and on both branches of a
  required `choice`: each branch can be sent, and neither or both is refused.
- An rpc/encoded service, a WSDL 2.0 file, a file without a `service`, and overloaded names.
- Imports from another origin, from a private address, with a redirect, with a `DOCTYPE`, and over
  each limit.
- Answers: one item and two, `nil`, a fault with 200 and with 500 in both versions, an element named `Fault`
  in another namespace, an HTML page, an empty 202, and an answer over the limit.
- A property test: for any argument the schema accepts, the envelope read back has the same shape and
  the same values.

**The public service for the run by hand is CountryInfo**
(`http://webservices.oorsprong.org/websamples.countryinfo/CountryInfoService.wso?WSDL`). It needs no
account, has both SOAP versions, only reads, and `FullCountryInfo` has a list with one or more
entries. **VIES** is the second, for a fault with status 200. Its terms allow checks for the user's own
use and forbid extracting data, so only an invalid number is sent.

CountryInfo answers over `http` only: its `https` address reset the connection on 2026-12-28. The run
therefore needs `--allow-private-network`, the existing option that also accepts `http` for a download.

## Constitution Check

Checked against version 1.1.0.

| Principle | Result |
| --- | --- |
| I. Explicit, allowlisted exposure | **Holds.** Only listed operations are tools. Each is a write until the operator says otherwise. |
| II. Fixed, validated upstream destinations | **Holds.** One address from the configuration. Imports only from allowed origins, under the existing address checks. |
| III. Secrets | **Holds.** The username token is made by the executor from the credential provider. Redaction covers the escaped forms. |
| IV. Small internal interfaces | **Holds.** One more source and one more executor behind the interfaces `graphql` uses. |
| V. Portable core on the official SDK | **Holds.** No new dependency: #291 added the parser. |
| VI. Safety boundaries are tested | **Planned** in the fixtures above, the allowed and the refused path of each. |
| Operational constraints | `api.soap` is additive inside version 1 of the schema. |

No amendment is needed.

## Follow-up issues

To be opened when the decision is recorded in #271. Each is one pull request with its own spec
directory.

1. **SOAP: the kind, the WSDL and its snapshot.** `api.soap`, imports, the input schema, `init`,
   `operations`, `refresh` and `validate`. No calls.
2. **SOAP: calls.** The envelope in both versions, faults, answers as JSON, HTTP sign-in, the guide and
   the runs by hand. Blocked by 1.
3. **WS-Security username tokens**, as text and as a digest. Blocked by 2.

Only when someone names a service:

4. **Derived types**, where the operator chooses which ones a tool offers. For NetSuite's `add` and
   `search`.
5. **SOAP headers**, with fixed values and with secrets. Together with #275 for more than one secret.

## Risks

- **XSD grows.** The answer to a construct that is not in the table is a clear refusal, and a hand-written call.
- **Tools too large to be useful.** 21 operations of eBay and Workday have an input schema over 20 KB.
  Search mode helps; choosing fields is not proposed.
- **The parser is old.** The last release of `saxes` is from November 2021. #291 took that decision. Here
  it also reads the description, always from a pinned snapshot at `serve`.
- **An operator writes `access: read` on something that changes data.** The WSDL cannot contradict it. The
  guide says to read the service's documentation first.
