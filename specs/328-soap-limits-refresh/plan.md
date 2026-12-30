# Implementation Plan: SOAP, rare limits and what `refresh` compares

**Spec**: [spec.md](spec.md)

```text
src/soap/simple.ts         the forms, the narrower limit, single precision, INF in a list
src/soap/input-schema.ts   Shapes: equal types, patterns, whiteSpace; fields that come together
src/soap/wsdl.ts           headers with their namespaces, a hash of the policies
src/soap/diff.ts           headers, address, policies, new substitutes
src/cli/soap.ts            what refresh prints, and its JSON
```

`refresh --json` gets new fields and loses none. The hashes are made anew from both snapshots at each run and
saved nowhere, so another way to make them changes no file.

## Constitution Check

| Principle | Result |
| --- | --- |
| I. Explicit, allowlisted exposure | **Holds.** Nothing new is offered. |
| II. Fixed, validated upstream destinations | **Holds.** The WSDL's address is shown and never used. |
| III. Secrets | **Holds.** None is read. A message names a type's form, not the value. |
| IV. Small internal interfaces | **Holds.** No new one. |
| V. Portable core | **Holds.** No new dependency. |
| VI. Safety boundaries are tested | **Holds.** Accepted and refused values, and the bounds on comparing. |
