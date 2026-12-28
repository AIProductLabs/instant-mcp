# Implementation Plan: XML request bodies

**Spec**: [spec.md](spec.md)

## Design

- **Configuration** (`src/config/schema.ts`): `body.xml`, beside `json` and `form`.
- **Reading** (`src/described/xml.ts`): checks the template and makes it a tree of `XmlElement`. Names,
  prefixes and namespaces are checked here, once.
- **Writing** (`src/executor/xml.ts`): writes the tree with the arguments of a call. One function escapes,
  and it is the only way a value reaches the text. SOAP (#271) can use the same writer.
- **Characters** (`src/openapi/xml-text.ts`): what XML 1.0 can carry, for both.
- **Dependencies**: none at run time. The tests read the bodies back with `saxes`, a development
  dependency, so that the writer is not checked by code of its own.
- **Library**: `DescribedCall.body` has one more member, with `format: "xml"` and `root`.

## Constitution check

- **I, II**: unchanged. The body does not decide where a request goes, or whether it is a write.
- **III**: no message repeats a value of the configuration.
- **VI**: every refusal has a test, and a property test reads back the body for any argument.

No deviation.
