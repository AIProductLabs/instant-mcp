# Implementation Plan: Usage report

**Branch**: `fv/54-work` | **Date**: 2026-12-08 | **Spec**: [spec.md](spec.md)

## Summary

`src/stats/` reads log lines and counts them against a list of operation ids: `parseLogLine`
turns one line into the few fields the report uses, `UsageCollector` tallies them and builds the
report with its suggestions, and `render.ts` prints it as text or JSON. `src/cli/stats.ts` is the
command: it loads the configuration file, feeds the log files to the collector line by line, and
prints. `src/cli/log-file.ts` holds `RotatingLogFile`; the logger `serve` already uses writes the
serialized line to stderr and to that file. No dependency is added.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Supported. The report helps an operator shrink an allowlist. It writes no configuration, and the names of tools that were asked for are listed, not proposed for addition. |
| II. Fixed, validated upstream destinations | Not affected. `stats` makes no request. |
| III. Secrets out of config, logs, output | Compliant. The file gets the line stderr gets, built after redaction; no field is added. The file is created with mode 0600. Error messages about the file give a reason by error code, never content. |
| IV. Small internal interfaces | Compliant. The collector takes operation ids and lines; it knows nothing of files or the configuration schema. The file sink is one class behind the existing `ExecutionLogger`. |
| V. Portable core | Compliant. Node.js built-ins only. The runtime and the transports are unchanged. |
| VI. Safety boundaries are tested | Compliant. Tests cover the file being identical to stderr, rotation, hostile names in a log, the bounds on names, and that `stats` opens no connection. |

No deviations.

## Design decisions

- **`stats` reads the configuration file only**, not the OpenAPI document. The allowlist is the
  keys of `operations`; that is what "per allowlisted operation" means and it is all the report
  needs. Loading the document would make the command fail on a machine that has the log and the
  configuration but not the document, and would need the credential's variable. A write listed
  without `allowWrite` is not exposed and so shows as unused, which is the right advice.
- **The log format is unchanged.** The issue says the log contains what it contains today.
  A line has no time, so the report covers whole files; the guide says how to get a period.
- **Where the JSON starts.** Claude Desktop and others put a time and a name before each line of a
  server's stderr. The parser looks for `{"event":"tool-call"` anywhere in the line, so the
  client's own log file can be given to `--log`.
- **Error kinds.** `http-error` by outcome; `invalid-arguments` and `timeout` by `errorCode`;
  everything else is "other", with the codes listed under the table and in the JSON.
- **Median response size is `responseBytes`**, what the API sent. The suggestion to shape a
  response uses what the agent was given (`returnedBytes` when a `response` section applied), so
  an operation that is already shaped small earns no suggestion. The threshold is 8 KiB, about
  2,000 tokens.
- **No suggestion from a log without a call.** Every operation is "unused" in an empty log;
  advising to remove them all would be wrong.
- **Matching is exact; printing is sanitized.** An operationId of the log is compared with the
  configuration's as it was logged, up to the 512 characters the OpenAPI loader accepts. Making it
  printable first would cut an id longer than 120 characters, or one with two spaces in a row, and
  report its calls under another name while the real operation showed as unused. The same holds
  for `errorCode`. Sanitizing happens where a name from the log is printed.
- **Medians in bounded memory.** Keeping every duration and size makes memory grow with the log.
  Each median keeps its first 4096 values and is exact; past that the values are counted in
  buckets whose width grows with the value (under 1,900 buckets for any whole number), and the
  median is within 1%. A report that says "about 13 KB" does not need more. Operations that are
  not in the configuration get counts only, since a log can name a thousand of them.
- **Bounds on a log.** A log may come from another machine and its names from an agent. Names are
  passed through the sanitizer used for API descriptions where they are printed, lines over 16 KiB are skipped (and
  dropped while reading, so a file with no line end does not fill memory), and each list keeps at
  most 1000 distinct names, counting calls to further ones together.
- **The file gets tool-call lines only.** The issue asks for "the same JSON lines". Start lines
  and warnings stay on stderr, so the file is JSON Lines and nothing else.
- **Synchronous appends.** One `appendFileSync` of a few hundred bytes per tool call, next to an
  HTTP request to the upstream. In return a logged call is in the file when the process is killed,
  lines never interleave, and there is no queue to flush at shutdown.
- **Rotation keeps one file.** `<path>.1` is replaced at each rotation, so disk use is bounded at
  about twice the limit with nothing to configure. The size is read from the file at every write,
  not counted in memory, so several servers started from one client entry can share a file.
  They rotate one at a time: the server that rotates holds `<path>.lock` and reads the size again
  under it, so a server that saw a full file just before another rotated it does not move the new
  file over the full one. A server that finds the lock held does not wait; it appends, and the
  file may pass the limit by those lines. A lock older than 30 seconds was left by a killed
  process and is taken over.
- **A line longer than the limit** is written to a file of its own rather than dropped.
- **The file is opened just before the server starts**, after the configuration loaded and the
  options were checked, so `--print-config` and a failed start create nothing.
- **Options, not configuration.** The issue names `--log-file` on `serve`. Where a log goes is a
  fact about one machine, like `--port`, and `install` writes an entry whose arguments the
  operator can extend.

## Not done here

- **An environment variable for the log file.** A host that takes variables keeps stderr itself.
- **`install --log-file`**, to write the option into a client's entry. The guide shows the entry.
- **A time on each log line**, and so a report by period. It would change the log format.
- **Reading `<path>.1` without being told.** `--log` names each file.
