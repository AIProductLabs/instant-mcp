# Implementation Plan: Search-and-call mode for large APIs

**Branch**: `fv/53-work` | **Date**: 2026-12-07 | **Spec**: [spec.md](spec.md)

## Summary

The tool catalog is unchanged: one entry per allowlisted operation that policy allows. A new step
after it, `exposeTools` in `src/search/`, decides how the entries are presented. In direct mode
every entry is a listed tool. In search mode the read entries are reached through three fixed tools
and the rest stay listed. `Runtime.callTool` dispatches the three tools; `call_operation` resolves
an entry and then continues on the existing path (policy check, argument mapping, executor). No
dependency is added.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Compliant. The three tools choose among catalog entries only, and policy is asked again on every search, description and call. Writes stay per-tool and still need `allowWrite`. Tool annotations are not used to decide anything. |
| II. Fixed, validated upstream destinations | Compliant. `call_operation` takes an operation id and that operation's arguments; the request is built by the same executor. No argument names a destination. |
| III. Secrets out of config, logs, output | Compliant. The search tools log their own name and outcome, never the query or arguments. Results are redacted by the transport as before, and so is the `operation` argument of `describe_operation` and `call_operation`, which an unknown id would otherwise carry into the log. An operation's own arguments are passed on as sent. |
| IV. Small internal interfaces | Compliant. One module with one function (`exposeTools`) between the catalog and the runtime; a working default (direct mode) with no configuration. |
| V. Portable core | Compliant. The same over stdio and HTTP; the search is in-process. |
| VI. Safety boundaries are tested | Compliant. `test/search-mode.test.ts` covers the allowed and the rejected path for the allowlist, writes, direct tools and policy changes. |

No deviations.

## Design decisions

- **Presentation is a step after the catalog, not a second catalog.** Everything that validates an
  operation (missing ids, name clashes, argument binding, policy) stays where it is and runs in
  both modes. Search mode cannot widen exposure because it has no other source of operations.
- **An operation's id is its tool name.** It is already unique, already valid in every client, and
  it is the name the operation has in direct mode, so switching modes renames nothing.
- **Which operations stay tools: writes, and `tools.direct`.** "Write" is the method (anything but
  GET, HEAD, OPTIONS), the same test policy uses. A read with a stray `allowWrite: true` goes
  through `call_operation`; it needs no approval a read does not need. Because no write can go
  through `call_operation`, the tool is annotated read-only.
- **The three partitions do not overlap.** An operation is reachable either by its own name or
  through `call_operation`, never both. A direct tool named to `describe_operation` or
  `call_operation` gets an `invalid-arguments` result that says to call the tool; anything else
  unknown throws `UnknownToolError`, which the transport turns into the unknown-tool protocol error.
  A non-allowlisted operation and a nonexistent one are therefore indistinguishable.
- **`tools.direct` is checked against `operations` in the loader**, not in the schema: JSON Schema
  cannot state it, like the other cross-field rules `validate` owns. In direct mode the list has no
  effect and is accepted, so an operator can switch modes by changing one word.
- **Reserved names.** In search mode an allowlisted operation whose tool name is one of the three
  is a `CatalogError`. In direct mode it is fine, and `validate` then reports search mode as
  unavailable instead of a size.
- **Search.** Words are runs of letters and digits, lower-cased, with camelCase split. A query word
  matches a field word exactly (1), as a prefix either way (0.6, so `issues` finds `issue`), or as
  a substring (0.3), for words of three characters or more. Fields weigh: name 8, summary 4, tags 4,
  path 3, description 1. Order: more query words matched, then score, then id. A query equal to an
  id puts that operation first. Common words (`the`, `of`, `for`) are dropped unless the query has
  nothing else. The description is searched, at a low weight, beyond the four fields the issue
  names: the NWS description writes no summaries, and without it "active alerts for a state" did
  not rank `alerts_active_area` first. For the same reason a result's `summary` falls back to the
  start of the description.
- **Results are compact JSON text.** `search_operations` returns at most `limit` (default 10, at
  most 50) and `total`. `describe_operation` returns the catalog tool's description and input
  schema, so the agent sees exactly what the direct tool would have shown.
- **`validate`.** The table lists what `tools/list` returns, so the size columns stay the bytes
  `serve` sends. A section lists the operations behind `call_operation`. The summary ends with the
  size of the list in each mode, computed by building the other mode's presentation from the same
  catalog. `init` prints the same block, as it prints the same summary. When the list is over the
  limit in direct mode and search mode would be smaller, a second line on stderr says so; the first
  line's wording is unchanged.
- **The cost of the three tools is about 500 tokens**, so for a few small operations search mode is
  the larger list. The documentation says so, and the figures show it.

## Not done here

- **`serve --api` and configuration from the environment** use direct mode. Both are capped by
  `--max-operations`, and neither has a way to name `tools.direct`. `env` refuses a file with
  `tools.mode: search` instead of dropping the setting.
- **`init` does not choose the mode.** It prints the sizes of both; choosing search mode for a
  large selection would change which configurations `init` writes.
- **Checking the clients by hand.** `docs/clients.md` records what each client's documentation says
  about deferring tool definitions, dated, and says it was not verified with Instant MCP.

## Verified

- Every read operation of `examples/nws/openapi.json` (69): direct mode 70592 bytes, about 17677
  tokens; search mode 1993 bytes, about 499 tokens. With `direct: [point]`, 4 tools and 68
  operations behind `call_operation`.
- Over stdio with the built CLI and the SDK client: `search_operations` for "active alerts for a
  state" returned `alerts_active_area` first; `call_operation` with `{"area": "KS"}` returned
  `HTTP 200` from api.weather.gov, logged as `operationId: alerts_active_area`.
- The outputs in the documentation were produced by this build.
