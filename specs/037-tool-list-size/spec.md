# Feature Specification: `validate` reports the context cost of the tool list

**Feature Branch**: `fv/52-work` (issue AIProductLabs/instant-mcp#52)

**Created**: 2026-12-06

**Status**: Implemented, except the parts of the issue listed under "Not done here" in
[plan.md](plan.md).

**Input**: "The point of the allowlist is to give an agent only what it needs. Nothing shows an
operator what a given allowlist costs: twenty operations with large schemas can take more of the
agent's context than sixty small ones. Showing the number makes the trade-off visible when choosing
operations."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - The operator sees what each tool costs (Priority: P1)

An operator runs `validate`. Next to each tool is the size of what an MCP client receives for it,
in bytes and as an approximate token count, and below the list is the total.

**Independent Test**: `npx instant-mcp validate --config examples/nws/instant-mcp.yaml`.

**Acceptance Scenarios**:

1. **Given** the NWS example, **When** `validate` runs, **Then** each tool's byte figure equals the
   byte length of that tool's entry in the `tools/list` result `serve` sends, and the total is their
   sum.
2. **Given** any configuration, **Then** the lines of the output other than the tool rows, the
   `Tools (n):` heading, and the new total row are what they were.

### User Story 2 - A large tool list is pointed out (Priority: P1)

The estimate for the whole list is above a limit. `validate` prints a warning that names the three
largest tools and says to trim the allowlist. The exit status stays 0. `--max-tool-tokens` sets the
limit.

**Independent Test**: `validate --max-tool-tokens 500` on the NWS example.

### User Story 3 - A script reads the figures (Priority: P2)

`validate --json` prints the summary, with the per-tool and total figures and whether the limit is
exceeded, as one JSON object on stdout.

### User Story 4 - `init` shows the same figures (Priority: P2)

The summary `init` prints after writing a configuration has the same columns, and a note in the
same words when the selection is above the default limit.

## Requirements *(mandatory)*

- **FR-001**: A tool's size MUST be the UTF-8 byte length of its `tools/list` entry, serialized by
  the same function and in the same way as `serve` sends it.
- **FR-002**: The token figure MUST be an estimate from a fixed ratio (4 bytes per token, rounded
  up per tool), labeled "approx.". No tokenizer dependency and no network call. The documentation
  MUST state the method.
- **FR-003**: The totals MUST be the sums of the columns.
- **FR-004**: Above the limit (`--max-tool-tokens`, default 10000), `validate` MUST print a warning
  on stderr naming at most the three largest tools, largest first, and MUST still exit 0.
- **FR-005**: `--json` MUST print one JSON object on stdout with the content of the text summary and
  the figures. Errors and warnings stay on stderr; on an invalid configuration stdout is empty.
- **FR-006**: `--json` and `--max-tool-tokens` MUST be rejected on the other commands.
- **FR-007**: The figures and the warning MUST contain no configuration value other than what the
  summary already prints (tool names, methods, paths).

## Out of scope

Shrinking schemas automatically, and measuring response sizes.
