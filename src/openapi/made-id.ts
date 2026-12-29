import { createHash } from "node:crypto";
import type { HttpMethod } from "./types.js";

/**
 * Longest made id. It is the limit of `tools.names: strict`, so a made id is
 * a tool name every client accepts, unchanged.
 */
export const MAX_MADE_ID_LENGTH = 64;
const HASH_LENGTH = 10;
/** Never in the plain form, so a plain id and a hashed one cannot be equal. */
const HASH_SEPARATOR = "___";

/** `/pets`, `/pets/{id}`, `/a-b`: what the plain form can write without loss. */
const PLAIN_PATH = /^(?:\/(?:[a-z0-9-]+|\{[a-z0-9-]+\}))+$/;
/** Every method OpenAPI names. One with a `_` could be read as a path. */
const PLAIN_METHOD = /^[a-z0-9-]+$/;

/**
 * The id of an operation whose description gives no `operationId`, from its
 * method and path alone: neither the order of the document nor its other
 * operations can change it.
 *
 * - A path of lower-case letters, digits and hyphens is written out: each
 *   segment after a `_`, a `{variable}` after two. `GET /pets/{id}` is
 *   `get_pets__id`. No segment has a `_`, so two paths cannot give one id.
 * - Any other path, and one that would be too long, loses something when it
 *   is written out. Its id ends in `___` and a hash of the method and path.
 *
 * Changing this rule renames the tools of configurations that use it.
 */
export function madeOperationId(
  method: HttpMethod,
  pathTemplate: string,
): string {
  const verb = method.toLowerCase();
  if (PLAIN_METHOD.test(verb) && PLAIN_PATH.test(pathTemplate)) {
    const plain =
      verb +
      pathTemplate
        .replaceAll("/", "_")
        .replaceAll("{", "_")
        .replaceAll("}", "");
    if (plain.length <= MAX_MADE_ID_LENGTH) return plain;
  }
  const hash = createHash("sha256")
    .update(`${method} ${pathTemplate}`)
    .digest("hex")
    .slice(0, HASH_LENGTH);
  const readable = `${verb}_${pathTemplate}`
    .replace(/[^A-Za-z0-9-]+/g, "_")
    .slice(0, MAX_MADE_ID_LENGTH - HASH_SEPARATOR.length - HASH_LENGTH)
    .replace(/_+$/, "");
  return `${readable}${HASH_SEPARATOR}${hash}`;
}
