# Implementation Plan: SOAP headers of a service's own

**Spec**: [spec.md](spec.md)

## Layout

```text
src/config/schema.ts        api.soap.headers; credentials.type: soap-header; sentSoapHeaders
src/config/loader.ts        only with api.soap; not one element from both places
src/executor/               AppliedCredential.soapHeaders, given by path; redacted as sent
src/soap/headers.ts         finds the paths in the schemas, checks them, and writes the blocks
src/soap/source.ts          plans the headers of the listed operations when the snapshot is loaded
src/soap/executor.ts        puts the blocks in the envelope of each request
src/soap/wsdl.ts, diff.ts   the element of each header; which of the new ones are not sent
```

A header block is written by the writer of the body: the paths are made into the object an agent would have
given, so order, namespaces, fixed parts, choices and escaping have one implementation. To find at startup what
a header lacks, it is written once with a mark in place of each secret.

No new dependency.

## Constitution Check

| Principle | Result |
| --- | --- |
| I. Explicit, allowlisted exposure | **Holds.** The headers are in no tool, and the operator names each. |
| II. Fixed, validated upstream destinations | **Holds.** Unchanged. |
| III. Secrets | **Holds, tested.** Read at each call through the provider; redacted as spec.md says. |
| IV. Small internal interfaces | **Holds.** One optional field of what a provider gives. |
| V. Portable core | **Holds.** Loaded only with `api.soap`. |
| VI. Safety boundaries are tested | **Holds.** Accepted and refused. |
