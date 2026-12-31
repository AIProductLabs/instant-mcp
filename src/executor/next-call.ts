// The call after a start (specs/313-finish-later): `continuesIn` says which
// operation tells how the work stands, and where its arguments are in the
// start's answer. This reads them and writes the note that names the call.
// It makes no request. An address in an answer is compared, never fetched.
import type { ArgumentBinding, HttpCatalogTool } from "../catalog/index.js";
import type { AddressSource, ContinuesInSettings } from "../config/index.js";
import { addressParameters, matchPath } from "../openapi/address.js";
import type { NormalizedOperation } from "../openapi/index.js";
import { quote } from "../openapi/sanitize.js";
import { isRawJson } from "../response/index.js";
import type { ArgumentValidator, ToolArguments } from "./arguments.js";
import { emptyRecord, setOwn } from "./own.js";
import {
  ArgumentError,
  basePathOf,
  buildRequest,
  OriginPinError,
} from "./request.js";
import { readState } from "./wait.js";

/** Longest text of an answer that is put in the note, in characters. */
export const MAX_NEXT_VALUE_LENGTH = 200;

/** Longest address that is looked at, in characters. */
const MAX_ADDRESS_LENGTH = 4096;

/** What the note after one start is made from. */
export interface NextCall {
  readonly rule: ContinuesInSettings;
  readonly start: HttpCatalogTool;
  /** The tool of the status operation. */
  readonly next: HttpCatalogTool;
  /** The tool that runs `next`, when it is not one of its own. */
  readonly through?: string;
  /** How long one call of `next` waits for the end, when it does. */
  readonly waitsSeconds?: number;
}

/** What the start gave. */
export interface StartAnswer {
  /** The parsed answer, its long numbers kept as text. */
  readonly json: unknown;
  /** Lower-case names. */
  readonly headers: Readonly<Record<string, string>>;
  /** Where the answer came from: a relative address starts here. */
  readonly url: URL;
  /** The arguments of the start, grouped by where they go. */
  readonly given: ToolArguments;
  /** Replaces the secrets of the call in a text. */
  readonly redact: (text: string) => string;
}

/** Added to the error of a start that got no answer in time. */
export function startedNote({ start }: NextCall): string {
  return `The work may have started all the same: do not call ${start.name} again just to find out`;
}

// Characters that do not show, or that end a line: controls, formats, half
// surrogate pairs, unassigned and private ones, U+2028 and U+2029, and what a
// renderer ignores. U+FFFD stands for bytes that were not text.
const HIDDEN = /[\p{C}\p{Zl}\p{Zp}\p{DI}\uFFFD]/u;

/** A value to put in the note, or why there is none. */
type Read =
  | { readonly value: string | number }
  | { readonly problem: "missing" | "inexact" | "unusable" };

const MISSING: Read = { problem: "missing" };
const UNUSABLE: Read = { problem: "unusable" };

const PROBLEMS = {
  missing: "was not found in the answer",
  inexact:
    "is a number that cannot be repeated here exactly, so take it from the answer",
  unusable: "has a value in the answer that cannot be used",
} as const;

/** The path of an address as written, without its query and fragment. */
function writtenPath(address: string): string {
  return address.split(/[?#]/, 1)[0] ?? "";
}

/** Whether a URL parser, or a server, could walk up in the path. */
function hasDotSegment(path: string): boolean {
  return path
    .replace(/%2e/gi, ".")
    .split("/")
    .some((segment) => segment === "." || segment === "..");
}

function argumentOf(
  bindings: readonly ArgumentBinding[],
  given: ToolArguments,
  argument: string,
): unknown {
  const binding = bindings.find((b) => b.argument === argument);
  if (binding === undefined) return undefined;
  if (binding.in === "body") return given.body;
  const group = given[binding.in];
  return group !== undefined && Object.hasOwn(group, binding.name)
    ? group[binding.name]
    : undefined;
}

/** Reads the next call out of the answers of one start. */
export class NextCallReader {
  /** Whether a value is read from the body, which must be parsed then. */
  readonly readsJson: boolean;
  /** For each argument of the next call: an operation with that one alone. */
  readonly #alone: ReadonlyMap<string, NormalizedOperation>;

  constructor(
    private readonly call: NextCall,
    private readonly base: URL,
    private readonly validator: ArgumentValidator,
  ) {
    const { rule, next } = call;
    this.readsJson = [...rule.arguments.values(), rule.address].some(
      (from) => from?.json !== undefined,
    );
    this.#alone = new Map(
      next.bindings.map((binding) => {
        // A call described by hand has a fixed query and body of its own.
        const rest = { ...next.operation };
        delete rest.described;
        delete rest.requestBody;
        const { requestBody } = next.operation;
        const alone: NormalizedOperation =
          binding.in === "body"
            ? {
                ...rest,
                pathTemplate: "/",
                parameters: [],
                ...(requestBody !== undefined && { requestBody }),
              }
            : {
                ...rest,
                pathTemplate:
                  binding.in === "path" ? `/{${binding.name}}` : "/",
                parameters: next.operation.parameters.filter(
                  (p) => p.in === binding.in && p.name === binding.name,
                ),
              };
        return [binding.argument, alone] as const;
      }),
    );
  }

  /** The note after the answer of a start, redacted. */
  note(answer: StartAnswer): string {
    const { start, next, through, waitsSeconds } = this.call;
    const values = emptyRecord<string | number>();
    const problems: string[] = [];
    for (const [argument, read] of this.#read(answer)) {
      const checked =
        "problem" in read ? read : this.#check(argument, read.value, answer);
      if ("problem" in checked)
        problems.push(`${quote(argument)} ${PROBLEMS[checked.problem]}`);
      else setOwn(values, argument, checked.value);
    }
    const again = `The work may go on after this answer. Do not call ${start.name} again for it`;
    if (problems.length > 0)
      return answer.redact(
        `[${again}, also not to find out how it stands. The next call is ${next.name}${through === undefined ? "" : `, through ${through}`}, but its argument ${problems.join("; ")}.]`,
      );
    const args = JSON.stringify(
      through === undefined
        ? values
        : { operation: next.name, arguments: values },
    );
    return answer.redact(
      `[${again}. Call ${through ?? next.name} with ${args}: it ${
        waitsSeconds === undefined
          ? "says how the work stands"
          : `waits up to ${waitsSeconds} second${waitsSeconds === 1 ? "" : "s"} for the end`
      }.]`,
    );
  }

  /** Each argument of the next call, with what the answer has for it. */
  #read(answer: StartAnswer): Map<string, Read> {
    const { rule, start, next } = this.call;
    const required = new Set(next.inputSchema.required);
    const out = new Map<string, Read>();
    for (const [argument, from] of rule.arguments) {
      if (from.argument === undefined) {
        out.set(argument, this.#place(from, answer));
        continue;
      }
      const value = argumentOf(start.bindings, answer.given, from.argument);
      // Not given to the start, so not to the next call either.
      if (value === undefined && !required.has(argument)) continue;
      out.set(argument, plain(value));
    }
    if (rule.address === undefined) return out;
    const read = this.#place(rule.address, answer);
    const found =
      "value" in read && typeof read.value === "string"
        ? this.#address(read.value, answer.url)
        : undefined;
    for (const { argument } of next.bindings) {
      if (out.has(argument)) continue;
      const value = found?.get(argument);
      if (value !== undefined) out.set(argument, value);
      else if (required.has(argument)) out.set(argument, MISSING);
    }
    return out;
  }

  /** What a field or a header of the answer holds. */
  #place(from: AddressSource, answer: StartAnswer): Read {
    if (from.header !== undefined) {
      const name = from.header.toLowerCase();
      return Object.hasOwn(answer.headers, name)
        ? plain(answer.headers[name])
        : MISSING;
    }
    const field = readState(answer.json, from.json ?? "");
    return field.found ? plain(field.value) : MISSING;
  }

  /**
   * The arguments in an address of the status operation, or undefined when it
   * is not one: of another origin, with user info, with a dot segment or a
   * backslash, or of another path.
   */
  #address(text: string, from: URL): Map<string, Read> | undefined {
    const { operation, bindings } = this.call.next;
    if (
      text.length > MAX_ADDRESS_LENGTH ||
      HIDDEN.test(text) ||
      /[\s\\]/.test(text) ||
      hasDotSegment(writtenPath(text)) ||
      !URL.canParse(text, from.href)
    )
      return undefined;
    const url = new URL(text, from.href);
    const basePath = basePathOf(this.base);
    if (
      url.origin !== this.base.origin ||
      url.username !== "" ||
      url.password !== "" ||
      !url.pathname.startsWith(`${basePath}/`)
    )
      return undefined;
    const path = matchPath(
      operation.pathTemplate,
      url.pathname.slice(basePath.length),
    );
    if (path === undefined) return undefined;
    const out = new Map<string, Read>();
    for (const parameter of addressParameters(operation)) {
      const argument = bindings.find(
        (b) =>
          b.in !== "body" && b.in === parameter.in && b.name === parameter.name,
      )?.argument;
      if (argument === undefined) continue;
      if (parameter.in === "query") {
        const values = url.searchParams.getAll(parameter.name);
        const [value] = values;
        if (value !== undefined)
          out.set(argument, values.length === 1 ? { value } : UNUSABLE);
        continue;
      }
      try {
        const value = path.get(parameter.name);
        if (value !== undefined)
          out.set(argument, { value: decodeURIComponent(value) });
      } catch {
        out.set(argument, UNUSABLE);
      }
    }
    return out;
  }

  /**
   * The value as the note has it, when a call with it would be sent. A number
   * for an argument that is a text, and the other way round, is converted:
   * a header and an address have texts only.
   */
  #check(argument: string, value: string | number, answer: StartAnswer): Read {
    if (
      typeof value === "string" &&
      (value.length > MAX_NEXT_VALUE_LENGTH || HIDDEN.test(value))
    )
      return UNUSABLE;
    // A call with a part of it replaced would not work.
    if (answer.redact(String(value)) !== String(value)) return UNUSABLE;
    if (this.#fits(argument, value)) return { value };
    if (typeof value === "number")
      return this.#fits(argument, String(value))
        ? { value: String(value) }
        : UNUSABLE;
    const number = Number(value);
    if (value === "" || String(number) !== value || !Number.isFinite(number))
      return /^-?\d{16,}$/.test(value) && this.#fits(argument, number)
        ? { problem: "inexact" }
        : UNUSABLE;
    if (!this.#fits(argument, number)) return UNUSABLE;
    return isExact(number) ? { value: number } : { problem: "inexact" };
  }

  /** Whether the server would take the value for the argument, and send it. */
  #fits(argument: string, value: string | number): boolean {
    const operation = this.#alone.get(argument);
    const binding = this.call.next.bindings.find(
      (b) => b.argument === argument,
    );
    if (operation === undefined || binding === undefined) return false;
    const args: Record<string, unknown> = {};
    if (binding.in === "body") args["body"] = value;
    else {
      const group = emptyRecord<unknown>();
      setOwn(group, binding.name, value);
      args[binding.in] = group;
    }
    const checked = this.validator.check(operation, args);
    if (!checked.ok) return false;
    try {
      buildRequest(this.base.href, operation, checked.args);
      return true;
    } catch (error) {
      if (error instanceof ArgumentError || error instanceof OriginPinError)
        return false;
      throw error;
    }
  }
}

/** Whether a reader of JSON gets the number that is written. */
function isExact(value: number): boolean {
  return !Number.isInteger(value) || Number.isSafeInteger(value);
}

/** A value of the answer, or of the start's arguments: a text or a number. */
function plain(value: unknown): Read {
  if (value === undefined || value === null) return MISSING;
  if (isRawJson(value)) return { problem: "inexact" };
  if (typeof value === "string") return { value };
  if (typeof value === "number")
    return isExact(value) ? { value } : { problem: "inexact" };
  return UNUSABLE;
}
