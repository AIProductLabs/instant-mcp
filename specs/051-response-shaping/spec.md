# Feature Specification: Response shaping: return only the fields an agent needs

**Feature Branch**: `fv/51-work` (issue AIProductLabs/instant-mcp#51)

**Created**: 2026-12-07

**Status**: Implemented, except the part of the issue listed under "Not done here" in
[plan.md](plan.md).

**Input**: "Filtering which operations an agent sees keeps its tool list small. The results are
often the larger cost. In the NWS example, one forecast call returns about 13 KB of JSON, most of
it geometry and JSON-LD context the agent does not need to answer 'what's the forecast?'. Every
such result is carried in the agent's context for the rest of the session."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - The operator keeps only the fields the agent uses (Priority: P1)

An operator adds `response.select` to an operation, listing paths. A successful JSON result of that
operation contains only those fields. The result ends with a line saying it was shaped, and the
log line of the call has the size before and after.

**Independent Test**: the weather setup with `select` on `gridpoint_forecast`, one call by hand.

**Acceptance Scenarios**:

1. **Given** `select: [properties.periods[].name, properties.periods[].detailedForecast]`, **When**
   the forecast is called, **Then** the result has only those two fields of each period, is a
   fraction of the original size, and the log line has `responseBytes` and `returnedBytes`.
2. **Given** an operation without a `response` section, **Then** its result and its log line are
   byte for byte what they were.

### User Story 2 - The operator drops a few heavy fields (Priority: P1)

`response.omit` lists paths to leave out; everything else is kept. `response.maxBytes` cuts the
result of one operation to a size.

### User Story 3 - The agent still sees real errors (Priority: P1)

A response with a status other than 2xx is returned as the API sent it, whatever the `response`
section says. A response that is not JSON passes through unchanged.

### User Story 4 - A mistake in a path is found before an agent runs (Priority: P2)

A path that is not written correctly stops `serve` and `validate` with an error that names the
operation and the path. A path that is written correctly but that the OpenAPI document's response
schema rules out gives a warning from `validate`.

## Requirements *(mandatory)*

- **FR-001**: `operations.<id>.response` MUST accept `select` (list of paths), `omit` (list of
  paths) and `maxBytes` (positive integer), and no other field.
- **FR-002**: A path MUST be object keys joined by `.`, with `[]` after a key for every element of
  an array, and `[]` first for a response that is an array. `\` escapes `.`, `[`, `]` and `\` in a
  key. No indexes, wildcards, expressions, or code.
- **FR-003**: A malformed path MUST stop startup with a configuration error that names the
  operation and the path. The error MUST NOT repeat the path's text (FR-010).
- **FR-004**: `select` MUST keep what its paths refer to and nothing else; `omit` MUST remove what
  its paths refer to and nothing else; with both, `select` applies first. A path that matches
  nothing MUST NOT be an error at call time.
- **FR-005**: Shaping MUST apply only to a response with a 2xx status and a JSON content type
  (`application/json` or `+json`), after `http.maxResponseBytes` and after credential redaction.
  The shaped text MUST be redacted again.
- **FR-006**: A non-2xx response MUST be returned unshaped. A non-JSON response MUST pass through
  unchanged.
- **FR-007**: A shaped result MUST carry one line saying so, and the per-call log MUST record the
  original size (`responseBytes`) and the returned size (`returnedBytes`).
- **FR-008**: `validate` MUST warn, on stderr and with exit status 0, about a path that cannot
  match the operation's documented successful JSON response. It MUST NOT warn when the description
  does not say enough to tell.
- **FR-009**: An operation without a `response` section MUST behave exactly as before.
- **FR-010**: Configuration errors MUST NOT contain configuration values, as today. Shaping MUST
  NOT lose data it was not asked to remove: numbers are written back as the API wrote them.
- **FR-011**: `env --config` MUST refuse a configuration with a `response` section, since no
  variable can state it.

## Out of scope

Transforming values, renaming fields, joining results of several calls, summarizing with a model,
and pagination helpers.
