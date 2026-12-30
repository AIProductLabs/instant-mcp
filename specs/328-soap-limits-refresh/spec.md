# Feature Specification: SOAP, rare limits and what `refresh` compares

**Feature Branch**: `fv/328-work` (issue AIProductLabs/instant-mcp#328)

**Created**: 2026-12-29

**Status**: Built.

**Input**: What was left after [302-soap-snapshot](../302-soap-snapshot/spec.md) and
[303-soap-calls](../303-soap-calls/spec.md): differences between what a schema says and what the agent is
told, and changes that `refresh` missed or reported for nothing.

## Values

- **The form of `NMTOKEN`, `Name`, `NCName`, `ID`, `IDREF`, `ENTITY` and `language`** is checked before a call
  and named in the description. Not beside a list of allowed values, which show it. The characters are those of
  XML 1.0, fifth edition, the widest set.
- **The form of dates, times and durations** is checked, with the days a month has. The year `0000` and
  29 February before the year 1 are accepted, since the versions of XSD disagree. Ranges stay unchecked.
- **A limit wider than that of the base** does not count: the narrower one holds. Another `length` than the
  base's leaves no value, so the type is refused.
- **`xs:float` with limits**: the keywords stay, and a number must also be within the limits after both are
  rounded to single precision.
- **`INF` and `NaN` in a list of allowed values** are left out of it. A list with nothing else is refused, as
  before.

## What `refresh` says

- **Newly required** also names a field that must be given with others of its group. A branch of a choice with
  one field is not such a group.
- **Equal types are one type**, whatever they are called and however many there are, also when they hold one
  another. This is found by telling types apart by what they refer to until nothing changes. It stops after 100
  rounds or 8 MiB; then each type is equal only to itself, so a change can be reported for nothing and none is
  missed.
- **`xs:whiteSpace`** `replace` is told from `preserve`, and **patterns** are compared by step and alternative.
- **Headers** are compared by name and namespace. A change affects the operation.
- **The address and the policies** are of the service, and affect no operation. Policies are compared whole,
  also the text of an assertion, such as an XPath, but without their own names, prefixes and documentation,
  and by where each is attached. Those of an operation count when it is in both WSDLs, so that a new operation
  with the policy of the others is not a change of policy.
- **New types and elements that may stand in place of an offered one** are mentioned, and affect no operation.

## Not done, with the reason

- **Another way to write an allowed number (`5.0` for `5`), and spaces XSD takes out.** The list and the longest
  length are keywords of the input schema, and a client may check them before this server sees the call.
  Accepting more would mean taking them out of the schema, where the agent reads them best. The agent sees a
  form that works.
- **A number just outside the limits of an `xs:float` that rounds to one inside** is refused, for the same
  reason.

## User Scenarios & Testing *(mandatory)*

1. **Given** each form of a name, date, time and duration in a table, **Then** libxml2 agrees with the check.
2. **Given** a field that becomes required in an optional group, **Then** `refresh` names it.
3. **Given** a type replaced by an equal one of another name, **Then** `refresh` reports nothing.
4. **Given** a new header, address or policy, **Then** `refresh` says so.
5. **Given** the WSDLs of CountryInfo, eBay and VIES, **Then** every input schema is what it was.

## Requirements

FR-005 and FR-012 of [271-soap-wsdl](../271-soap-wsdl/spec.md#requirements-mandatory), for the limits above.
