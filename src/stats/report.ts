import { MAX_OPERATION_ID_LENGTH } from "../openapi/normalize.js";
import { sanitizeLine } from "../openapi/sanitize.js";
import { RunningMedian } from "./median.js";

/**
 * A log is untrusted input: it may come from another machine, and the names
 * in it were chosen by an agent. Everything read from it is bounded here.
 */
export const MAX_LOG_LINE_LENGTH = 16 * 1024;
/** Distinct names kept per list; calls to further names are only counted. */
export const MAX_DISTINCT_NAMES = 1000;
const MAX_NAME_LENGTH = 120;
const MAX_ERROR_CODES = 20;
const MAX_ERROR_CODE_LENGTH = 40;

/** A response the agent is given at this size or above earns a suggestion. */
export const LARGE_RESPONSE_BYTES = 8 * 1024;
/** Names shown in one suggestion or list before "and N more". */
const MAX_LISTED = 20;

const LINE_START = '{"event":"tool-call"';
const OUTCOMES = [
  "ok",
  "http-error",
  "tool-error",
  "rejected",
  "failed",
] as const;
type Outcome = (typeof OUTCOMES)[number];

/**
 * The fields of one `tool-call` log line the report reads.
 *
 * `operationId` and `errorCode` are the text of the log, unchanged, because
 * they are compared: an operationId with the configuration's, an errorCode
 * with the codes the server writes. Changing them first would make a call
 * miss its operation. They are bounded in length here and made printable
 * with {@link printable} where they are shown. `tool` is only ever shown, so
 * it is made printable here.
 */
export interface ToolCallRecord {
  readonly operationId?: string;
  readonly tool?: string;
  readonly outcome: Outcome;
  readonly errorCode?: string;
  readonly durationMs?: number;
  readonly responseBytes?: number;
  readonly returnedBytes?: number;
}

/** A name from a log, as it may be printed: one line, no control characters. */
export function printable(value: string): string {
  return sanitizeLine(value, MAX_NAME_LENGTH) ?? "(unprintable name)";
}

/** A string of the log that is compared, kept as it is when short enough. */
function exact(value: unknown, maxLength: number): string | undefined {
  return typeof value === "string" && value !== "" && value.length <= maxLength
    ? value
    : undefined;
}

function size(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

/**
 * Reads one line of a server log. Returns undefined for anything that is not
 * a `tool-call` line: start lines, warnings, and lines from other programs.
 * A client that keeps server logs may put a time or a name before the line,
 * so the JSON is looked for anywhere in it.
 */
export function parseLogLine(line: string): ToolCallRecord | undefined {
  if (line.length > MAX_LOG_LINE_LENGTH) return undefined;
  const start = line.indexOf(LINE_START);
  if (start === -1) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(line.slice(start));
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    return undefined;
  const get = (key: string): unknown =>
    Object.hasOwn(parsed, key)
      ? (parsed as Record<string, unknown>)[key]
      : undefined;
  const outcome = get("outcome");
  if (!OUTCOMES.includes(outcome as Outcome)) return undefined;
  const operationId = exact(get("operationId"), MAX_OPERATION_ID_LENGTH);
  const tool = sanitizeLine(get("tool"), MAX_NAME_LENGTH);
  if (operationId === undefined && tool === undefined) return undefined;
  const errorCode = exact(get("errorCode"), MAX_ERROR_CODE_LENGTH);
  const durationMs = size(get("durationMs"));
  const responseBytes = size(get("responseBytes"));
  const returnedBytes = size(get("returnedBytes"));
  return {
    ...(operationId !== undefined && { operationId }),
    ...(operationId === undefined && tool !== undefined && { tool }),
    outcome: outcome as Outcome,
    ...(errorCode !== undefined && { errorCode }),
    ...(durationMs !== undefined && { durationMs }),
    ...(responseBytes !== undefined && { responseBytes }),
    ...(returnedBytes !== undefined && { returnedBytes }),
  };
}

/** What the log says about one operation. */
export interface OperationUsage {
  readonly operationId: string;
  readonly calls: number;
  readonly ok: number;
  readonly errors: {
    /** The API answered with a status other than 2xx. */
    readonly httpError: number;
    /** A tool of an MCP server ran and reported a failure. */
    readonly toolError: number;
    /** A GraphQL endpoint answered with `errors` (`graphql-error`). */
    readonly graphqlError: number;
    /** A SOAP service answered with a fault (`soap-fault`). */
    readonly soapFault: number;
    readonly invalidArguments: number;
    readonly timeout: number;
    /** Refused by `http.maxCallsPerMinute`. */
    readonly callLimit: number;
    /** Every other `rejected` or `failed` call. */
    readonly other: number;
  };
  /** Calls by `errorCode`, for the codes the log has. */
  readonly errorCodes: Readonly<Record<string, number>>;
  /**
   * The medians are exact up to 4096 calls and within 1% past that. They are
   * absent for an operation that is not in the configuration.
   */
  readonly medianDurationMs?: number;
  /** Median size of the response the API sent. */
  readonly medianResponseBytes?: number;
  /** Median size of what the agent was given: after a `response` section. */
  readonly medianReturnedBytes?: number;
}

export interface NameCount {
  readonly name: string;
  readonly calls: number;
}

export interface SearchToolUsage {
  readonly tool: string;
  readonly calls: number;
  readonly invalidArguments: number;
}

export interface UsageReport {
  readonly log: {
    readonly lines: number;
    readonly toolCalls: number;
  };
  /** Allowlisted operations with at least one call, most called first. */
  readonly operations: readonly OperationUsage[];
  /** Allowlisted operations with no call, in the configuration's order. */
  readonly unused: readonly string[];
  /** Names that were asked for and are not tools of the server. */
  readonly notExposed: readonly NameCount[];
  /** Calls to further such names, beyond {@link MAX_DISTINCT_NAMES}. */
  readonly notExposedOverflow: number;
  /** Operations the log has and the configuration does not. */
  readonly notInConfiguration: readonly OperationUsage[];
  readonly notInConfigurationOverflow: number;
  /** In search mode: the searches and descriptions, which run no operation. */
  readonly searchTools: readonly SearchToolUsage[];
  /** Advice only. Nothing in the configuration is changed. */
  readonly suggestions: readonly string[];
}

/** What the report needs to know about one allowlisted operation. */
export interface ReportedOperation {
  readonly operationId: string;
  /** The operation has a `response` section. */
  readonly shaped: boolean;
}

interface Tally {
  calls: number;
  ok: number;
  httpError: number;
  toolError: number;
  graphqlError: number;
  soapFault: number;
  invalidArguments: number;
  timeout: number;
  callLimit: number;
  other: number;
  readonly errorCodes: Map<string, number>;
  /** Absent for an operation that is not allowlisted: only its calls count. */
  readonly medians?: {
    readonly duration: RunningMedian;
    readonly response: RunningMedian;
    readonly returned: RunningMedian;
  };
}

function emptyTally(medians: boolean): Tally {
  return {
    calls: 0,
    ok: 0,
    httpError: 0,
    toolError: 0,
    graphqlError: 0,
    soapFault: 0,
    invalidArguments: 0,
    timeout: 0,
    callLimit: 0,
    other: 0,
    errorCodes: new Map(),
    ...(medians && {
      medians: {
        duration: new RunningMedian(),
        response: new RunningMedian(),
        returned: new RunningMedian(),
      },
    }),
  };
}

function usage(operationId: string, tally: Tally): OperationUsage {
  const medianDurationMs = tally.medians?.duration.median();
  const medianResponseBytes = tally.medians?.response.median();
  const medianReturnedBytes = tally.medians?.returned.median();
  // Two codes that print alike are counted together.
  const shownCodes = new Map<string, number>();
  for (const [code, calls] of tally.errorCodes) {
    const shown = printable(code);
    shownCodes.set(shown, (shownCodes.get(shown) ?? 0) + calls);
  }
  return {
    operationId,
    calls: tally.calls,
    ok: tally.ok,
    errors: {
      httpError: tally.httpError,
      toolError: tally.toolError,
      graphqlError: tally.graphqlError,
      soapFault: tally.soapFault,
      invalidArguments: tally.invalidArguments,
      timeout: tally.timeout,
      callLimit: tally.callLimit,
      other: tally.other,
    },
    errorCodes: Object.fromEntries(shownCodes),
    ...(medianDurationMs !== undefined && { medianDurationMs }),
    ...(medianResponseBytes !== undefined && { medianResponseBytes }),
    ...(medianReturnedBytes !== undefined && { medianReturnedBytes }),
  };
}

function byCalls<T extends { readonly calls: number }>(
  key: (item: T) => string,
): (a: T, b: T) => number {
  return (a, b) => b.calls - a.calls || (key(a) < key(b) ? -1 : 1);
}

/** `a, b, c and 4 more`. */
export function listed(names: readonly string[]): string {
  const shown = names.slice(0, MAX_LISTED).join(", ");
  return names.length > MAX_LISTED
    ? `${shown} and ${names.length - MAX_LISTED} more`
    : shown;
}

export function formatBytes(bytes: number): string {
  return bytes < 1024 ? `${bytes} bytes` : `${(bytes / 1024).toFixed(1)} KB`;
}

/**
 * Counts the calls in a server's log against a configuration's allowlist.
 * Feed it every line with {@link UsageCollector.add}, then take the
 * {@link UsageCollector.report}. It reads names, outcomes, durations and
 * sizes, and nothing else of a line.
 */
export class UsageCollector {
  readonly #operations: readonly ReportedOperation[];
  /** In search mode, the three tools' names; otherwise empty. */
  readonly #searchTools: readonly string[];
  readonly #allowlisted = new Map<string, Tally>();
  readonly #others = new Map<string, Tally>();
  readonly #notExposed = new Map<string, number>();
  readonly #search = new Map<string, { calls: number; invalid: number }>();
  #othersOverflow = 0;
  #notExposedOverflow = 0;
  #lines = 0;
  #toolCalls = 0;

  constructor(
    operations: readonly ReportedOperation[],
    searchTools: readonly string[] = [],
  ) {
    this.#operations = operations;
    this.#searchTools = searchTools;
    for (const { operationId } of operations)
      this.#allowlisted.set(operationId, emptyTally(true));
  }

  add(line: string): void {
    this.#lines += 1;
    const record = parseLogLine(line);
    if (record === undefined) return;
    this.#toolCalls += 1;
    const { operationId, tool } = record;
    if (operationId !== undefined) {
      let tally = this.#allowlisted.get(operationId);
      if (tally === undefined) {
        tally = this.#others.get(operationId);
        if (tally === undefined) {
          if (this.#others.size >= MAX_DISTINCT_NAMES) {
            this.#othersOverflow += 1;
            return;
          }
          // No medians: a log can name 1000 such operations.
          tally = emptyTally(false);
          this.#others.set(operationId, tally);
        }
      }
      count(tally, record);
      return;
    }
    if (tool === undefined) return;
    if (
      record.errorCode !== "unknown-tool" &&
      this.#searchTools.includes(tool)
    ) {
      const entry = this.#search.get(tool) ?? { calls: 0, invalid: 0 };
      entry.calls += 1;
      if (record.outcome !== "ok") entry.invalid += 1;
      this.#search.set(tool, entry);
      return;
    }
    const seen = this.#notExposed.get(tool);
    if (seen === undefined && this.#notExposed.size >= MAX_DISTINCT_NAMES) {
      this.#notExposedOverflow += 1;
      return;
    }
    this.#notExposed.set(tool, (seen ?? 0) + 1);
  }

  report(): UsageReport {
    const all = [...this.#allowlisted].map(([id, tally]) => usage(id, tally));
    const operations = all
      .filter((op) => op.calls > 0)
      .sort(byCalls((op) => op.operationId));
    const unused = all
      .filter((op) => op.calls === 0)
      .map((op) => op.operationId);
    const report = {
      log: { lines: this.#lines, toolCalls: this.#toolCalls },
      operations,
      unused,
      notExposed: [...this.#notExposed]
        .map(([name, calls]) => ({ name, calls }))
        .sort(byCalls((item) => item.name)),
      notExposedOverflow: this.#notExposedOverflow,
      notInConfiguration: [...this.#others]
        .map(([id, tally]) => usage(printable(id), tally))
        .sort(byCalls((op) => op.operationId)),
      notInConfigurationOverflow: this.#othersOverflow,
      searchTools: this.#searchTools.flatMap((tool) => {
        const entry = this.#search.get(tool);
        return entry === undefined
          ? []
          : [{ tool, calls: entry.calls, invalidArguments: entry.invalid }];
      }),
    };
    return { ...report, suggestions: this.#suggestions(operations, unused) };
  }

  #suggestions(
    operations: readonly OperationUsage[],
    unused: readonly string[],
  ): string[] {
    // A log without a call says nothing about what the agent needs.
    if (this.#toolCalls === 0) return [];
    const suggestions: string[] = [];
    if (unused.length > 0)
      suggestions.push(
        `${unused.length} operation(s) were never called: ${listed(unused)}. ` +
          "If the agent does not need them, removing them from operations makes the tool list smaller.",
      );
    const shaped = new Set(
      this.#operations.filter((op) => op.shaped).map((op) => op.operationId),
    );
    for (const op of operations) {
      // A call the limit refused says nothing about the operation.
      if (op.ok === 0 && op.errors.callLimit < op.calls)
        suggestions.push(
          `Every call to ${op.operationId} ended in an error (${op.calls} call(s)). ` +
            "Check its arguments and the API, or remove it if the agent cannot use it.",
        );
      const given = op.medianReturnedBytes ?? op.medianResponseBytes;
      if (given !== undefined && given >= LARGE_RESPONSE_BYTES)
        suggestions.push(
          shaped.has(op.operationId)
            ? `${op.operationId} still gives the agent about ${formatBytes(given)} per call (median) after its response section. Fewer select paths, or maxBytes, would make it smaller.`
            : `${op.operationId} gives the agent about ${formatBytes(given)} per call (median). A response section can keep only the fields the agent needs: see docs/how-to/shape-a-response.md.`,
        );
    }
    return suggestions;
  }
}

function count(tally: Tally, record: ToolCallRecord): void {
  tally.calls += 1;
  const { outcome, errorCode } = record;
  if (outcome === "ok") tally.ok += 1;
  else if (outcome === "http-error") tally.httpError += 1;
  else if (outcome === "tool-error") tally.toolError += 1;
  else if (errorCode === "graphql-error") tally.graphqlError += 1;
  else if (errorCode === "soap-fault") tally.soapFault += 1;
  else if (errorCode === "invalid-arguments") tally.invalidArguments += 1;
  else if (errorCode === "timeout") tally.timeout += 1;
  else if (errorCode === "call-limit") tally.callLimit += 1;
  else tally.other += 1;
  if (
    errorCode !== undefined &&
    (tally.errorCodes.has(errorCode) || tally.errorCodes.size < MAX_ERROR_CODES)
  )
    tally.errorCodes.set(errorCode, (tally.errorCodes.get(errorCode) ?? 0) + 1);
  const { medians } = tally;
  if (medians === undefined) return;
  if (record.durationMs !== undefined) medians.duration.add(record.durationMs);
  if (record.responseBytes !== undefined) {
    medians.response.add(record.responseBytes);
    medians.returned.add(record.returnedBytes ?? record.responseBytes);
  }
}
