# Feature Specification: Describe an HTTP call in the configuration

**Feature Branch**: `fv/289-work` (issue AIProductLabs/instant-mcp#289)

**Created**: 2026-12-28

**Status**: Implemented

**Input**: "Some APIs publish no description. A person should be able to write the few calls they need
in the configuration, with JSON or form bodies."

The design is [269-describe-by-hand](../269-describe-by-hand/spec.md), which this implements without
XML. This document records what that one left open.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Three calls to an internal service (Priority: P1)

An operator exposes the calls they need from one file.

**Independent Test**: `npx vitest run test/described.test.ts`.

**Acceptance Scenarios**:

1. **Given** the example of the design, **Then** there are two tools, and `format=json` is in the
   request and not in the tool.
2. **Given** `addNote` without `allowWrite`, **Then** it is not a tool.
3. **Given** a path value `../admin` or `%2e%2e%2fadmin`, **Then** nothing is sent.
4. **Given** the text `","source":"x`, **Then** `source` is still `agent`.
5. **Given** two entries with `POST /rpc` and different fixed bodies, **Then** both are tools.

### User Story 2 - A mistake is explained (Priority: P1)

Startup fails and names the place, for every rule below. The same test file has one case for each.

### User Story 3 - Nothing changes for existing configurations (Priority: P1)

The tests that existed pass, with one message changed: `access` beside `api.openapi` now names
`request` too.

## Requirements *(mandatory)*

- **FR-001**: `operations.<id>.request` takes `method`, `path`, `query`, `headers`, `body` (`json` or
  `form`) and `inputs`. Requirements FR-001 to FR-007 and FR-010 of the design hold.
- **FR-002**: Fixed values in `query`, `headers` and `form` are text. A number is refused with a message
  that asks for quotes, because YAML would turn `1.10` into `1.1`. `json` takes any JSON value; a number
  that would not be sent as written is refused.
- **FR-003**: Schemas and patterns are compiled at load. A limit that does not fit the input's type, an
  `enum` value the type does not accept, and a `$ref` are refused.
- **FR-004**: An object given for a query parameter MUST NOT set another parameter of the call through
  its keys. The call is refused before anything is sent.
- **FR-005**: An object, a null or an empty list for a form field is refused, at load where the type says
  so and otherwise at the call.
- **FR-006**: A header of the entry wins over the one in `api.headers`. When it is an optional input that
  was left out, the one in `api.headers` is sent.
- **FR-007**: A body is at most 32 levels deep and has at most 10,000 values.
- **FR-008**: `validate` warns about an entry without a `description` (`operation-not-described`) and
  about `response` paths it cannot check (`response-path-unchecked`).
- **FR-009**: `refresh`, `env` and `serve --manage` refuse such a configuration and say why. `fetch`
  takes a URL and no configuration, so it has nothing to refuse.
- **FR-010**: No error repeats a value of the configuration.

## Differences from the design

- **The arguments are flat**, as they are for every API tool today: `number` and `body`, not
  `path.number`. The design shows them in groups, which no tool has.
- **`{ "a": null }` alone** in a body is refused, because it is what YAML makes of an unquoted `{a}`.

## Run by hand

On 2026-12-28, the configuration of the
[guide](../../docs/how-to/describe-an-api-by-hand.md) was served over stdio and called against
httpbin.org, which needs no account and answers with what it received.

| Call | Arguments | Received by the API |
| --- | --- | --- |
| `findItem` | `id: "a b&c"`, `fields: [name, size]` | `GET /anything/items/a%20b%26c?fields=name&fields=size&format=json`, `X-Client-Version: 2` |
| `addNote` | `id: "7"`, `text: '","source":"x'` | `{"note":{"text":"\",\"source\":\"x"},"source":"agent"}` |
| `sendForm` | `text: "a&action=x"`, `tags: [one, two]` | `action=note.add`, `text=a&action=x`, `tag=one`, `tag=two` |
| `findItem` | `id: "../admin"` | Nothing: `invalid-arguments` |

Not run: an API with a credential, and an MCP client in front.

## Out of scope

- XML bodies and XML answers, multipart bodies, and mixing with `api.openapi`.
