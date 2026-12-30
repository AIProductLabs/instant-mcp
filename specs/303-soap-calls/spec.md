# Feature Specification: SOAP, calls

**Feature Branch**: `fv/303-work` (issue AIProductLabs/instant-mcp#303)

**Created**: 2026-12-29

**Status**: Built.

**Input**: The second of the three steps in [271-soap-wsdl](../271-soap-wsdl/spec.md), after
[302-soap-snapshot](../302-soap-snapshot/spec.md): the envelope for SOAP 1.1 and 1.2, answers as JSON,
faults, and the HTTP credential types that exist.

The design is that of 271, "The call" and "The answer", and this document does not repeat it. It says what
this step decides where the design was open.

## What this step decides

### The request

- **Every namespace is a prefix on the body's element** (`n1`, `n2`), and no default namespace is declared. A
  name without a prefix is then always a name without a namespace.
- **No `Accept` header.** 271 names none, and the version of the envelope says what is expected.
- **What the input schema says only in words is checked by the writer**: one branch of a choice, fields that
  come together, and the limits `limitProblem` checks. The message names the place, as `/address/0/street`.
- **An empty list is not a value given**, so it chooses no branch of a choice.
- **An empty text is refused where the element has a default.** XSD reads an empty element as its default, so
  the service would get another value than the agent gave, in silence.
- A backslash in the action is escaped for SOAP 1.2, where the action is a quoted parameter.
- **Only an operation read from a snapshot can be called.** What its request is made of is kept beside the
  operation and not in it, since it is not part of the library's interface.

### The answer

- **Which elements repeat is read from more than the input offers**, since a service can send what an agent
  cannot: groups that repeat, types with mixed content, types made from the one the WSDL names, and the
  members of a substitution group. Of `any` nothing is known.
- **The answer's element is known by its local name.** Another namespace is accepted, since prefixes are
  dropped anyway. Another name is `invalid-response`: nothing would say what in it is a list.
- **An operation without an answer** gives the fixed line for any success, also for an envelope with an empty
  body.
- **A fault is looked for in every answer that is not cut**, before the status is looked at. The reason of a
  SOAP 1.2 fault is the English one, or the first.
- **For a write, `invalid-response` and `response-too-large` say too that it may have taken effect.** 271 asks
  for this only for a fault; an agent told of an error could otherwise send it again.
- **Secrets are redacted after the answer is read**, not before. A username such as `soap` would otherwise
  break the envelope. They are also looked for as XML writes them, since a value can hold XML as its text.

### Elsewhere

- `serve` accepts `api.soap`. `serve --manage` refuses it, with the code `soap-upstream-not-managed`. The code
  `soap-calls-not-supported` is gone.
- `validate` warns of a `select` or `omit` path that cannot match, as for the other kinds.
- `stats` counts `soap-fault` as `errors.soapFault`, in a column shown when there is one.

## Not in this step

- WS-Security username tokens: the third step of 271.
- `refresh` compares a repeated group by its first five names, as before (#302). A change deeper inside one is
  not reported as a change of the answer.

## User Scenarios & Testing *(mandatory)*

User stories 1 (scenarios 3 and 4), 2 and 3 (scenarios 1 and 4) of 271, in `test/soap-calls.test.ts`:

1. **Given** any arguments the input schema accepts, **Then** the operation, the address and the elements of
   the envelope are those of harmless ones, and the envelope is valid (a property test).
2. **Given** a call for each construct that decides how something is written, **Then** libxml2 accepts the body
   against the fixtures' own schemas.
3. **Given** a fault with status 200, 202, 400 or 500, in either version, **Then** it is an error.
4. **Given** an element named `Fault` in another namespace, **Then** it is a success.
5. **Given** one item or two, **Then** the result has a list in both.

## Requirements

FR-001, FR-005 to FR-011 and FR-013 of [271-soap-wsdl](../271-soap-wsdl/spec.md#requirements-mandatory), for
calls.
