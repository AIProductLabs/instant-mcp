# Feature Specification: Send form bodies, and JSON bodies with a +json media type

**Feature Branch**: `fv/267-work` (issue AIProductLabs/instant-mcp#267)

**Created**: 2026-12-27

**Status**: Implemented.

**Input**: "A request body is sent only as `application/json`. An operation that requires another
type is skipped, and an optional body is left out."

Earlier work: [004-openapi-source](../004-openapi-source/spec.md),
[006-api-executor](../006-api-executor/spec.md), [047-swagger-2](../047-swagger-2/spec.md).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Call an operation that takes a form (Priority: P1)

**Independent Test**: `npx vitest run test/request-bodies.test.ts test/property/form.property.test.ts`.

**Acceptance Scenarios**:

1. **Given** an OpenAPI 3.0, 3.1 or Swagger 2.0 operation with a URL-encoded body, **Then** its
   fields are the tool's `body` argument, and a call sends each as its `encoding` says.
2. **Given** an optional field with a nested value and no defined encoding, **Then** the tool is
   offered without the field, and a warning names it. **Given** a required one, **Then** the
   operation is skipped with a warning that names it.
3. **Given** any value, **Then** the encoded body decodes to exactly the fields that were given, or
   the call is refused and nothing is sent.

### User Story 2 - Call an operation that takes a +json type (Priority: P1)

**Acceptance Scenarios**:

1. **Given** a body of `application/merge-patch+json`, **Then** the JSON is sent with that type.
2. **Given** a body offered in several types, **Then** JSON is used first, then `+json`, then a form.

## Requirements *(mandatory)*

- **FR-001**: A form MUST be read from OpenAPI 3 `requestBody` and from Swagger 2.0 `in: formData`
  parameters. A file and a multipart form MUST NOT be sent.
- **FR-002**: The styles `form` and `deepObject` MUST be supported, with `explode`. In Swagger 2.0,
  `collectionFormat` `csv` and `multi`.
- **FR-003**: What the description does not define MUST NOT be guessed.
- **FR-004**: Names and values MUST be percent-encoded by one function. A value MUST NOT add or
  replace another field.
- **FR-005**: Arguments MUST be validated before they are encoded. Allowlist, write and size rules
  are unchanged.
- **FR-006**: A media type taken from the description MUST be a concrete type in visible ASCII.

## Decisions

- **An object with no `style` or `explode` has no defined form.** OpenAPI 3.0.3 reads it as
  `form` exploded, later versions as JSON text. A list is the repeated name in all of them.
- **`deepObject` without `explode` is accepted**, since there is one way to write it.
  `explode: false`, a list, and an object inside the object are undefined in the specification and
  are not sent. Stripe's `expand` lists are so left out.
- **A field is left out whole.** An object with one optional nested member is not offered without
  that member: the agent could not tell that a part is missing.
- **Of `anyOf` and `oneOf`, and of a list of types, the alternatives that can be written stay**,
  with a warning when another is removed. Null is removed without one.
- **A requirement inside `anyOf` or `oneOf` is that alternative's own.** An alternative of the body
  that requires a field that cannot be sent is removed; the operation is skipped only when none is
  left.
- **Only declared fields are sent**, also when the schema allows others: an undeclared field has no
  encoding.
- **Null, an empty list and an empty object are refused**, not dropped: a form cannot carry them,
  and the agent would believe they were sent.
- **A comma in a comma-joined value is refused**: after decoding, the server would read two values.
- **An object's keys** may not be empty, hold a bracket, or be the name of another
  field, also one that is not offered.
- **An `encoding` with only a `contentType`** other than `text/plain` is not supported.
- **Swagger 2.0 `formData` with no `consumes`** and no required file is URL-encoded. When
  `consumes` names other types only, it is not sent.
- **An optional form that declares it has no fields** (Stripe has one on each read) gives no
  warning: nothing is lost.

## Run against a real API

2026-12-27, a build of this branch over stdio against Swagger's public sandbox,
`https://petstore.swagger.io/v2`, with its published Swagger 2.0 description:

| Call | Result |
| --- | --- |
| `addPet` with a JSON body, name `before`, status `available` | 200 |
| `updatePetWithForm` with `name` = `a&status=sold + 100% é` and `status` = `pending` | 200 |
| `getPetById` | name `a&status=sold + 100% é`, status `pending`: two fields, both exact |
| `updatePetWithForm` with an undeclared field `admin` | refused, nothing sent |
| `deletePet` | 200 |

Stripe's published description was loaded, not called: 575 operations, 216 of them with a form.
