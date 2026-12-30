# Implementation Plan: SOAP, the kind, the WSDL and its snapshot

**Spec**: [spec.md](spec.md)

## Layout

```text
src/openapi/types.ts     OperationKind gains soap; SoapOperation, SoapInputSchema, isSoapOperation
src/catalog/index.ts     SoapCatalogTool
src/config/              api.soap and what is refused beside it; setSoapSha256
src/fetch/download.ts    allowedOrigins: a redirect to another origin is refused
src/soap/
  tree.ts                XML as a tree of qualified names; no DOCTYPE, bounded depth
  files.ts               which files a file names, and the address of each
  collect.ts             read them, by download or from a folder
  snapshot.ts            the snapshot, written and read
  simple.ts              XSD's simple types: the JSON value, keywords, the words, the check
  schemas.ts             the schemas as types; what has no safe form is a refused part
  input-schema.ts        what can be used; the input schema; the shape that refresh compares
  wsdl.ts                the port and its operations
  source.ts              SoapSource: the pinned snapshot as a description
  diff.ts                what refresh says
src/init/render-soap.ts  the configuration init --wsdl writes
src/cli/soap.ts          init --wsdl, operations --wsdl, refresh for api.soap
src/lib/description.ts   loadSoapOperations
```

A type is made once, when something first refers to it. Whether it can be used is worked out for all types
together, from none upwards until nothing changes, because types can hold one another.

## Checked against real services

On 2026-12-28, with this build. Nothing was called. `init`,
`validate` and `refresh` were run for CountryInfo only; the others were read with `operations --wsdl`.

| Service | Files read | Operations | Usable | As 271 found |
| --- | --- | --- | --- | --- |
| CountryInfo | 1 | 21 | 21 | Yes |
| Calculator | 1 | 4 | 4 | Yes |
| NumberConversion | 1 | 2 | 2 | Not in 271 |
| VIES, EU VAT numbers | 1 | 2 | 2 | Yes. Its `http` address redirects to `https`, another origin, so it needs `--import-origin`. |
| Bing Ads, campaigns | 8 | 195 | 195 | Yes |
| NetSuite 2023.2 | 47 | 42 | 23 | Yes, for 2023.1. The other 19 need an abstract type. |
| eBay Trading | 1 | 73 | 73 | Yes |
| ONVIF, device management | 3 | 103 | 101 | Not counted there. The other 2 need a file from an origin that was not allowed in this run. |

## Constitution Check

| Principle | Result |
| --- | --- |
| I. Explicit, allowlisted exposure | **Holds.** Only listed operations are tools, and each is a write until its entry says otherwise. |
| II. Fixed, validated upstream destinations | **Holds.** `api.soap.url` is the only address. Files come only from allowed origins, under the existing address checks. |
| III. Secrets | **Holds.** No credential is sent to read a WSDL. |
| IV. Small internal interfaces | **Holds.** One more source behind the interface the other kinds use. |
| V. Portable core | **Holds.** No new dependency. The parser is loaded only when needed. |
| VI. Safety boundaries are tested | **Holds** for what is built, the allowed and the refused path of each. |
