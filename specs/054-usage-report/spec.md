# Feature Specification: Usage report: which exposed tools are actually used

**Feature Branch**: `fv/54-work` (issue AIProductLabs/instant-mcp#54)

**Created**: 2026-12-08

**Status**: Implemented. What was left out is listed under "Not done here" in [plan.md](plan.md).

**Input**: "An allowlist is chosen once and tends to stay. Operators have no easy way to see that
half the exposed tools were never called, or that one always fails. The per-call log already has
the facts; nothing summarizes them."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - The operator sees what the agent used (Priority: P1)

An operator runs `instant-mcp stats --config <file> --log <file>` on the log of a session. For
each allowlisted operation the report gives the calls, the errors by kind, the median duration and
the median response size. Operations with no call are listed as unused. Names the agent called
that are not tools of the server are listed with their counts.

**Independent Test**: a session through `serve` against a local API, then `stats` on its log.

**Acceptance Scenarios**:

1. **Given** a log with three calls to `listPets` (two answered, one with bad arguments), one call
   to `showPetById` answered 404, and three calls to names that are not tools, **Then** the report
   has those counts per operation, lists the third allowlisted operation as unused, and lists the
   two names with 2 and 1 calls.
2. **Given** a log and a configuration copied from another machine, without the OpenAPI document
   and without the credential's variable, **Then** the report is printed and no connection is
   opened.

### User Story 2 - The log is in a file the operator chose (Priority: P1)

`serve --log-file <path>` appends the JSON line of each tool call to a file as well as to stderr,
because most MCP clients keep a server's stderr somewhere awkward or not at all. The file is
rotated by size.

**Acceptance Scenarios**:

1. **Given** `--log-file`, **Then** the file's content is the tool-call lines of stderr, byte for
   byte, and nothing else.
2. **Given** `--log-max-bytes 1024` and more than 1024 bytes of lines, **Then** neither the file
   nor `<path>.1` is larger than 1024 bytes, and no line is cut.
3. **Given** a file that cannot be created, **Then** the server does not start.

### User Story 3 - The report advises and changes nothing (Priority: P1)

The report ends with suggestions: remove operations that were never called, shape a large
response, look at an operation whose calls all fail. The configuration is not written.

## Requirements *(mandatory)*

- **FR-001**: `stats` MUST report, per operation in `operations`: calls, successful calls, errors
  as HTTP error, invalid arguments, timeout and other, the median `durationMs`, and the median
  `responseBytes`.
- **FR-002**: `stats` MUST list allowlisted operations with no call as unused, and the names of
  rejected calls to tools that are not exposed, with their counts.
- **FR-003**: `stats` MUST list operations the log has and the configuration does not, apart from
  the allowlisted ones, and in search mode MUST count `search_operations` and
  `describe_operation` apart from operations.
- **FR-004**: `stats` MUST read only the configuration file and the log files. It MUST NOT load
  the OpenAPI document, require the credential's variable, or make a network request.
- **FR-005**: `stats` MUST NOT write the configuration. Suggestions MUST be worded as advice, and
  nothing is added to or removed from the allowlist.
- **FR-006**: The log is untrusted input. `stats` MUST skip lines that are not tool-call lines,
  MUST print names from the log without control or direction-changing characters and at a bounded
  length, and MUST bound the memory a log can take per distinct name.
- **FR-006a**: An operation of the log MUST be matched to the allowlist by its operationId as
  logged, whatever its length up to the loader's limit and whatever characters it has. The memory
  `stats` uses MUST NOT grow with the number of calls in the log.
- **FR-007**: `stats` MUST accept several `--log` files and a log with other lines in it,
  including a prefix before the JSON on a line.
- **FR-008**: `serve --log-file <path>` MUST write each tool-call line to the file exactly as it
  writes it to stderr, after redaction, and MUST keep writing it to stderr.
- **FR-009**: The log file MUST be rotated when a line would take it past `--log-max-bytes`
  (default 10 MiB): the file is moved to `<path>.1`, replacing the previous one. A line MUST NOT
  be split between files.
- **FR-010**: A log file that cannot be created MUST stop startup. A write that fails later MUST
  NOT stop the server or a tool call; it is reported once on stderr.
- **FR-011**: The log file MUST be created readable and writable by its owner only, and the
  documentation MUST say that paths in the log can contain identifiers.
- **FR-012**: No usage data MUST leave the machine, and the log MUST carry no field it does not
  carry today.

## Out of scope

Sending telemetry anywhere, changing the tool list based on usage, and dashboards or metrics
endpoints.
