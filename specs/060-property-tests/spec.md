# Feature Specification: Property and fuzz tests for the loader, the request builder and the address guard

**Feature Branch**: `fv/60-work` (issue AIProductLabs/instant-mcp#60)

**Created**: 2026-12-08

**Status**: Implemented.

**Input**: "Two parts of Instant MCP take input an attacker can influence and enforce the safety
rules the project is built on. Both are covered by example-based tests. Example tests check the
cases someone thought of; these properties must hold for every input."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - No tool argument moves a request (Priority: P1)

An agent chooses the arguments of a tool call. Whatever it sends, the request goes to the
configured origin and base path, with the path segments the API description gave the operation.

**Independent Test**: `test/property/request.property.test.ts`.

**Acceptance Scenarios**:

1. **Given** any operation the loader accepts and any arguments that pass validation, **When**
   the request is built, **Then** it is refused as an invalid argument, or its URL has the
   configured scheme, host and port, a path under the base path with as many segments as the
   template, no user info and no fragment.
2. **Given** a path value that holds `/`, `\` or `..`, as written or percent-encoded any number
   of times, **When** the request is built, **Then** it is refused.
3. **Given** a header argument with a line break or another control character, **When** the
   request is built, **Then** it is refused.
4. **Given** a configured credential, **When** any call is executed, **Then** the credential is
   in its header and in no URL and no other header.

### User Story 2 - No API description breaks the loader (Priority: P1)

A description is written by a third party. For any document, loading ends in bounded time and
size with a description whose text is sanitized, or with a reported error.

**Independent Test**: `test/property/loader.property.test.ts`.

**Acceptance Scenarios**:

1. **Given** any generated document, any real document with a subtree or bytes changed, or any
   bytes at all, **When** it is loaded, **Then** the result is an `ApiDescription` or an
   `OpenApiLoadError`, within 5 seconds, and no other error is thrown.
2. **Given** a description that loaded, **Then** every operationId, parameter name, property
   name, summary, description, tag, warning and tool description satisfies the sanitizer's
   rules, and no emitted schema is larger than `maxSchemaNodes` or, in total,
   `maxTotalSchemaNodes`.
3. **Given** a document nested to any depth, or with a chain or ring of references of any
   length, **When** it is loaded, **Then** loading ends, and nothing circular or deeper than the
   limit is emitted.
4. **Given** keys named `__proto__`, `constructor` and the like, or a key written twice,
   **When** the document is loaded, **Then** they are read as ordinary names and
   `Object.prototype` is unchanged.

### User Story 3 - No spelling of a private address gets through (Priority: P1)

**Independent Test**: `test/property/address.property.test.ts`.

**Acceptance Scenarios**:

1. **Given** an address in a private, loopback, link-local, metadata or reserved range,
   **When** it is written as IPv4, as IPv4-mapped, IPv4-translated, NAT64, 6to4 or
   IPv4-compatible IPv6 in any spelling, or as a decimal, octal, hexadecimal or short form,
   **Then** it is refused.
2. **Given** a public IPv4 address, **Then** it is allowed, so the guard is not passing the
   properties by refusing everything.

### User Story 4 - A failure can be repeated (Priority: P1)

A contributor whose pull request fails a property sees the failing input and the command that
generates it again, on any machine.

**Independent Test**: break a rule (for example remove the `..` check in `checkPathPiece`);
`npm run test:property` fails and prints `Reproduce with: PROPERTY_SEED=... PROPERTY_RUNS=...
npm run test:property`, and that command fails with the same counterexample.

## Requirements *(mandatory)*

- **FR-001**: The properties MUST be checked with a property-testing library added as a
  development dependency. No runtime dependency is added.
- **FR-002**: CI MUST run a bounded number of cases of each property from a fixed seed, in under
  a minute for all of them.
- **FR-003**: A failing property MUST print the counterexample, the seed, and the command that
  repeats the run.
- **FR-004**: A scheduled workflow MUST run more cases with a seed that differs between runs,
  and print the seed.
- **FR-005**: The oracles (the sanitizer's rules, the refused address ranges) MUST be written
  out in the tests, not imported from the code they check.
- **FR-006**: A property MUST NOT pass by never reaching the code: the tests that generate
  documents or operations assert that a share of them loaded or were built.
- **FR-007**: Every failure a property finds MUST be fixed and kept as a fixed example
  (`test/property/regressions.test.ts`).

## Out of scope

Coverage-guided fuzzing of the process (a separate harness and a corpus to keep), fuzzing the
HTTP transport and the configuration loader (the configuration is written by the operator),
and measuring heap use (the size of what the loader emits is checked instead).
