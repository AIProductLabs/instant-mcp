# Implementation Plan: OpenAPI 3.2 descriptions

**Spec**: [spec.md](spec.md)

Read from the published specification, `versions/3.2.0.md` in OAI/OpenAPI-Specification, on 2026-12-29.

## Decisions

- **`QUERY` is a read.** The specification defines it as the method of the IETF draft on a safe method with a
  body. It is as safe by its definition as `GET`.
- **`access: read` is checked by the catalog, not the configuration loader.** Whether an operation comes from
  `additionalOperations` is known only once the description is read. For any other method it is still an
  error, since a read may be sent again after a 401. `access: write` is still refused by the loader.
- **Methods in upper case only.** Node.js writes every method in upper case, so `copy` would be sent as
  `COPY`, which is another method.
- **A whole query is an exploded `form` object.** The request builder already sends the keys of such an
  object as names of their own and refuses the credential's. The parameter is marked, since its name is
  never sent. A space is `%20`, which a reader of forms takes like `+`.
- **With a credential in the query, the check of a whole query is loosened.** The agent does not give that key,
  so the description's schema cannot be applied as it is. Only the rules that stay safe without the key are
  kept: a call the API would accept is never refused here, and the API checks the rest.
- **`$self` is only compared.** The address is resolved as text. No file is read and nothing is requested.
- **Sequences are not modelled.** A body such as `application/jsonl` is one text, as in 3.1. The warning says
  that its items are not described or checked.

## Constitution check

- **II**: descriptions stay untrusted: methods are restricted to a token, and references to the document.
- **VI**: allowed and refused paths have tests.

No deviation.
