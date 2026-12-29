// A body that is one text or one file, such as `text/csv` or `image/*`
// (specs/308-single-body). It has no fields: the agent gives the content
// itself, as text or base64, and it is sent as it is. The input is untrusted
// and already inlined (see inlineSchema).
import { alternatives, ANNOTATIONS, conjuncts, contentSchema } from "./part.js";
import { isObject } from "./refs.js";
import type { JsonSchema } from "./types.js";

/** One media type of the body, and what the description says of its content. */
export interface RawMedia {
  readonly type: string;
  readonly schema: JsonSchema;
}

export interface RawBody {
  /** The schema of the argument: the content and how it is written. */
  readonly schema: JsonSchema;
  /** The media types and ranges that can be sent; never empty. */
  readonly contentTypes: readonly string[];
  /** What was left out, each a sentence. */
  readonly notes: readonly string[];
}

/**
 * Base64 on the wire, by the description. The bytes would be something else.
 * One alternative that says so is enough: which of them applies to what the
 * agent gives is not known.
 */
function isEncoded(schema: JsonSchema): boolean {
  return conjuncts(schema).some(
    (part) =>
      Object.hasOwn(part, "contentEncoding") ||
      part["format"] === "byte" ||
      part["format"] === "base64" ||
      alternatives(part).some(isEncoded) ||
      [part["then"], part["else"]].some(
        (branch) => isObject(branch) && isEncoded(branch),
      ),
  );
}

/** True when the schema says more than that the body is text or a file. */
function hasRules(schema: JsonSchema): boolean {
  return conjuncts(schema).some((part) =>
    Object.entries(part).some(
      ([key, value]) =>
        !ANNOTATIONS.has(key) &&
        key !== "allOf" &&
        key !== "format" &&
        !(key === "type" && value === "string"),
    ),
  );
}

/** The body, or why none of its media types can be sent. */
export function rawBody(
  media: readonly RawMedia[],
): RawBody | { readonly reason: string } {
  const encoded = media.filter(({ schema }) => isEncoded(schema));
  const kept = media.filter((item) => !encoded.includes(item));
  const [first] = kept;
  const reason = `the description says that the body is sent as encoded text (contentEncoding, or format byte or base64), which is not supported`;
  if (first === undefined) return { reason };
  const contentTypes = kept.map(({ type }) => type);
  const source = Object.assign(
    {},
    ...conjuncts(first.schema).reverse(),
  ) as Readonly<Record<string, unknown>>;
  return {
    schema: contentSchema(source, contentTypes, "body"),
    contentTypes,
    notes: [
      ...(encoded.length > 0
        ? [`a media type of the body was left out: ${reason}`]
        : []),
      ...(kept.some(({ schema }) => hasRules(schema))
        ? [
            "the body is sent as the agent writes it, and what its schema says of the content is not checked before the call",
          ]
        : []),
    ],
  };
}
