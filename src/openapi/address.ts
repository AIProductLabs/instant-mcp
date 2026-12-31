// Which parameters of an operation can be read out of an address of it, such
// as the `Location` of a job (specs/313-finish-later). An address is only
// ever compared here: nothing requests it.
import type { NormalizedOperation, NormalizedParameter } from "./types.js";

/** One segment of a path template: fixed text around at most one variable. */
interface Segment {
  readonly before: string;
  readonly name?: string;
  readonly after: string;
}

/** The texts between the "/" of a template that starts with one. */
function splitPath(template: string): string[] {
  const out: string[] = [];
  // A "/" inside braces is part of a name.
  for (const [token] of template.matchAll(/\{[^{}]*\}|[^{/]+|[{/]/g))
    if (token === "/") out.push("");
    else out.push((out.pop() ?? "") + token);
  return out;
}

/**
 * The segments of a path template, or undefined when one has two variables:
 * where the first ends could then not be told.
 */
function segmentsOf(template: string): Segment[] | undefined {
  const segments: Segment[] = [];
  for (const text of splitPath(template)) {
    const names = [...text.matchAll(/\{([^{}]*)\}/g)];
    const [first] = names;
    if (names.length > 1) return undefined;
    segments.push(
      first === undefined
        ? { before: text, after: "" }
        : {
            before: text.slice(0, first.index),
            name: first[1] ?? "",
            after: text.slice(first.index + first[0].length),
          },
    );
  }
  return segments;
}

/**
 * The parameters a value can be read for: those of the path and the query
 * that are sent as plain text. None when the path cannot be compared.
 */
export function addressParameters(
  operation: NormalizedOperation,
): ReadonlySet<NormalizedParameter> {
  if (segmentsOf(operation.pathTemplate) === undefined) return new Set();
  return new Set(
    operation.parameters.filter(
      (p) =>
        p.content === undefined &&
        p.wholeQuery !== true &&
        ((p.in === "path" && p.style === "simple") ||
          (p.in === "query" && p.style === "form")),
    ),
  );
}

/**
 * The variables of `template` in `path`, still percent-encoded, or undefined
 * when the path is not one the template gives.
 */
export function matchPath(
  template: string,
  path: string,
): ReadonlyMap<string, string> | undefined {
  const segments = segmentsOf(template);
  const parts = path.split("/").slice(1);
  if (
    segments === undefined ||
    !path.startsWith("/") ||
    parts.length !== segments.length
  )
    return undefined;
  const values = new Map<string, string>();
  for (const [i, { before, name, after }] of segments.entries()) {
    const part = parts[i] ?? "";
    if (name === undefined) {
      if (part !== before) return undefined;
      continue;
    }
    if (
      part.length <= before.length + after.length ||
      !part.startsWith(before) ||
      !part.endsWith(after)
    )
      return undefined;
    const value = part.slice(before.length, part.length - after.length);
    if ((values.get(name) ?? value) !== value) return undefined;
    values.set(name, value);
  }
  return values;
}
