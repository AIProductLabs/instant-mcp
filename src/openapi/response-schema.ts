// What an API description says a successful JSON response looks like, and
// whether a response path (`operations.<id>.response.select`) can match it.
// Nothing here is inlined or bounded by the schema budget: a path is checked
// by walking the document one step at a time, so a recursive response schema
// is as good as any other.
import type { PathStep } from "../response/path.js";
import {
  derefObject,
  isObject,
  resolvePointer,
  type Json,
  type JsonObject,
} from "./refs.js";

/** The schemas of an operation's successful JSON responses, not yet resolved. */
export interface DocumentedResponse {
  /** The whole document, to resolve `$ref` against. */
  readonly document: Json;
  /** One schema per JSON media type of each 2xx response. */
  readonly schemas: readonly Json[];
}

/** `application/json`, AWS's two names for it and every `+json` type, as the executor treats them. */
export const JSON_RESPONSE_TYPE =
  /^application\/(json|x-amz-json-1\.[01]|[^;\s]*\+json)\s*(;|$)/i;

// A media type range a JSON response falls under: any type, or any
// application type.
const JSON_RESPONSE_RANGE = /^(\*|application)\/\*\s*(;|$)/i;

/**
 * Stands for a successful JSON response the description does not describe.
 * It keeps the path check from concluding `miss` from the other responses.
 */
const UNDESCRIBED: Json = true;

const SUCCESS_STATUS = /^2(\d\d|XX)$/i;

/**
 * Collect the schemas of the 2xx JSON responses of one operation. This only
 * feeds a warning, so it never fails. A response that may carry JSON and
 * whose schema is missing or cannot be read is kept as {@link UNDESCRIBED},
 * not left out: what the description does not say must not count as "the
 * path is not there". A response with no body, or with no JSON media type,
 * is left out.
 */
export function documentedResponse(
  document: Json,
  operation: JsonObject,
  swagger2: boolean,
): DocumentedResponse | undefined {
  const responses = operation["responses"];
  if (!isObject(responses)) return undefined;
  const schemas: Json[] = [];
  for (const [status, raw] of Object.entries(responses)) {
    if (!SUCCESS_STATUS.test(status)) continue;
    let response: Json;
    try {
      response = derefObject(document, raw);
    } catch {
      schemas.push(UNDESCRIBED);
      continue;
    }
    if (!isObject(response)) {
      schemas.push(UNDESCRIBED);
      continue;
    }
    if (swagger2) {
      // Swagger 2.0 gives one schema per response, whatever `produces` says.
      // A response without one has no body.
      if (response["schema"] !== undefined) schemas.push(response["schema"]);
      continue;
    }
    const content = response["content"];
    // Without `content` the response has no body.
    if (content === undefined) continue;
    if (!isObject(content)) {
      schemas.push(UNDESCRIBED);
      continue;
    }
    for (const [type, media] of Object.entries(content)) {
      if (!JSON_RESPONSE_TYPE.test(type) && !JSON_RESPONSE_RANGE.test(type))
        continue;
      let resolved: Json;
      try {
        resolved = derefObject(document, media);
      } catch {
        schemas.push(UNDESCRIBED);
        continue;
      }
      schemas.push(
        isObject(resolved) && resolved["schema"] !== undefined
          ? resolved["schema"]
          : UNDESCRIBED,
      );
    }
  }
  return schemas.length === 0 ? undefined : { document, schemas };
}

/**
 * - `match`: the description documents something at the path.
 * - `miss`: the description documents the response and has nothing there.
 * - `unknown`: the description does not say enough to tell.
 */
export type PathMatch = "match" | "miss" | "unknown";

/** Schemas visited per path before giving up with `unknown`. */
const MAX_WORK = 5_000;

class GaveUp extends Error {}

/**
 * Whether `steps` can match a response the description documents. Only
 * `miss` is worth a warning: it means every documented successful JSON
 * response is described and none has the path.
 */
export function matchResponsePath(
  response: DocumentedResponse,
  steps: readonly PathStep[],
): PathMatch {
  const budget = { left: MAX_WORK };
  let unknown = false;
  for (const schema of response.schemas) {
    let result: PathMatch;
    try {
      result = walk(response.document, [schema], steps, 0, budget);
    } catch (error) {
      if (!(error instanceof GaveUp)) throw error;
      result = "unknown";
    }
    if (result === "match") return "match";
    if (result === "unknown") unknown = true;
  }
  return unknown ? "unknown" : "miss";
}

interface Flattened {
  /** Object schemas that all apply (`allOf` and `$ref` are expanded). */
  readonly members: JsonObject[];
  /** `anyOf` and `oneOf` lists still to choose from. */
  readonly choices: Json[][];
  /** A schema of `false`: nothing is valid. */
  impossible: boolean;
}

/** Expand `$ref` and `allOf` in `schemas`, which all apply at once. */
function flatten(
  document: Json,
  schemas: readonly Json[],
  into: Flattened,
  budget: { left: number },
  refs: ReadonlySet<string> = new Set(),
): void {
  for (const schema of schemas) {
    if (--budget.left < 0) throw new GaveUp();
    if (schema === false) {
      into.impossible = true;
      continue;
    }
    if (!isObject(schema)) continue;
    const ref = schema["$ref"];
    if (typeof ref === "string") {
      // A reference cycle adds nothing new; an unresolved one says nothing.
      if (refs.has(ref)) continue;
      let target: Json;
      try {
        target = resolvePointer(document, ref);
      } catch {
        throw new GaveUp();
      }
      flatten(document, [target], into, budget, new Set([...refs, ref]));
    }
    into.members.push(schema);
    if (Array.isArray(schema["allOf"]))
      flatten(document, schema["allOf"], into, budget, refs);
    for (const keyword of ["anyOf", "oneOf"]) {
      const list = schema[keyword];
      if (Array.isArray(list) && list.length > 0) into.choices.push(list);
    }
  }
}

function typeExcludes(schema: JsonObject, type: string): boolean {
  const declared = schema["type"];
  if (typeof declared === "string") return declared !== type;
  if (Array.isArray(declared)) return !declared.includes(type);
  return false;
}

function walk(
  document: Json,
  schemas: readonly Json[],
  steps: readonly PathStep[],
  index: number,
  budget: { left: number },
): PathMatch {
  const flat: Flattened = { members: [], choices: [], impossible: false };
  flatten(document, schemas, flat, budget);
  return choose(document, flat, steps, index, budget);
}

/** Try every option of the first `anyOf`/`oneOf`; any option may be the one. */
function choose(
  document: Json,
  flat: Flattened,
  steps: readonly PathStep[],
  index: number,
  budget: { left: number },
): PathMatch {
  const [first, ...rest] = flat.choices;
  if (first === undefined) return step(document, flat, steps, index, budget);
  let unknown = false;
  for (const option of first) {
    const next: Flattened = {
      members: [...flat.members],
      choices: [...rest],
      impossible: flat.impossible,
    };
    flatten(document, [option], next, budget);
    const result = choose(document, next, steps, index, budget);
    if (result === "match") return "match";
    if (result === "unknown") unknown = true;
  }
  return unknown ? "unknown" : "miss";
}

function step(
  document: Json,
  flat: Flattened,
  steps: readonly PathStep[],
  index: number,
  budget: { left: number },
): PathMatch {
  if (flat.impossible) return "miss";
  const current = steps[index];
  if (current === undefined) return "match";
  const { members } = flat;

  if (current.kind === "elements") {
    if (members.some((m) => typeExcludes(m, "array"))) return "miss";
    const items = members
      .map((m) => m["items"])
      .filter((item): item is Json => isObject(item) || item === false);
    // Without `items` (or with tuple forms) the elements are not described.
    if (items.length === 0) return "unknown";
    return walk(document, items, steps, index + 1, budget);
  }

  if (members.some((m) => typeExcludes(m, "object"))) return "miss";
  const named: Json[] = [];
  const additional: Json[] = [];
  let documented = false;
  let open = false;
  for (const member of members) {
    const properties = member["properties"];
    if (isObject(properties)) {
      documented = true;
      if (Object.hasOwn(properties, current.key))
        named.push(properties[current.key] as Json);
    }
    const extra = member["additionalProperties"];
    if (isObject(extra)) additional.push(extra);
    else if (extra === true) open = true;
    if (isObject(member["patternProperties"])) open = true;
  }
  if (named.length > 0) return walk(document, named, steps, index + 1, budget);
  if (additional.length > 0)
    return walk(document, additional, steps, index + 1, budget);
  return documented && !open ? "miss" : "unknown";
}
