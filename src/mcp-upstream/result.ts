// The result of a tool of an MCP server, as the text a client is given
// (specs/137-mcp-upstream, "What is proxied" -> "Results", and "Existing
// features" -> response shaping). Text only: an image, audio, a link and an
// embedded resource are each replaced by a line that says what was left out.
import type { OperationResult } from "../executor/result.js";
import { sanitizeLine } from "../openapi/sanitize.js";
import { shapingNote, type ResponseShaper } from "../response/index.js";
import type { UpstreamContentBlock, UpstreamToolResult } from "./types.js";

export interface RenderedToolResult {
  readonly result: OperationResult;
  /** Size of the result's text as the MCP server gave it, in UTF-8 bytes. */
  readonly responseBytes: number;
  /** Size of the text in `result`, when a `response` section applied to it. */
  readonly returnedBytes?: number;
}

const encoder = new TextEncoder();
const bytesOf = (text: string) => encoder.encode(text).byteLength;

/** The size of what a base64 string holds. */
function base64Bytes(value: unknown): number {
  return typeof value === "string" ? Buffer.byteLength(value, "base64") : 0;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The line that stands for a block that is not text. */
function omitted(block: UpstreamContentBlock): string {
  const type = sanitizeLine(block["mimeType"], 100);
  const of = type === undefined ? "" : `, ${type}`;
  switch (block.type) {
    case "image":
    case "audio":
      return `(${block.type} of ${base64Bytes(block["data"])} bytes omitted${of})`;
    case "resource_link":
      // Its address is for the client to open, and resources are not proxied.
      return "(resource link omitted)";
    case "resource": {
      const resource = isObject(block["resource"]) ? block["resource"] : {};
      const size =
        typeof resource["text"] === "string"
          ? bytesOf(resource["text"])
          : base64Bytes(resource["blob"]);
      return `(embedded resource of ${size} bytes omitted)`;
    }
    default:
      return "(content of an unknown kind omitted)";
  }
}

const isText = (
  block: UpstreamContentBlock,
): block is UpstreamContentBlock & { readonly text: string } =>
  block.type === "text" && typeof block["text"] === "string";

function parses(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** The first `maxBytes` of `text`, not ending inside a character. */
function cut(text: string, maxBytes: number): string | undefined {
  const bytes = encoder.encode(text);
  if (bytes.byteLength <= maxBytes) return undefined;
  let end = maxBytes;
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return new TextDecoder().decode(bytes.subarray(0, end));
}

/**
 * Map the result of `tools/call` to a neutral result.
 *
 * - Text blocks are passed on, in order, one to a line.
 * - With `structuredContent` and no text block, its JSON is the text.
 * - Every other block is one line that says what was left out.
 * - A result with `isError` is not `ok`, and its text is kept.
 * - The text is cut at `maxResponseBytes`, with the note of an API response.
 *
 * `shaper` is the operation's response shaping, if it has any. It applies
 * to a result that is not an error and is JSON: the `structuredContent`
 * when there is one, otherwise a result that is one text block that parses
 * as JSON. The shaped JSON is then the text. Any other result is left as it
 * is.
 *
 * The client has redacted the credential and the session id from the
 * result. `result.redact` is applied to the text again, because JSON that
 * is written back can spell a secret in a way it was not spelled before.
 */
export function renderToolResult(
  result: UpstreamToolResult,
  maxResponseBytes: number,
  shaper?: ResponseShaper,
): RenderedToolResult {
  const redact = result.redact ?? ((text: string) => text);
  const texts = result.content.filter(isText);
  const others = result.content.filter((block) => !isText(block)).map(omitted);
  const structured =
    result.structuredContent === undefined
      ? undefined
      : JSON.stringify(result.structuredContent);

  let body: string;
  if (texts.length > 0)
    body = result.content
      .map((block) => (isText(block) ? block.text : omitted(block)))
      .join("\n");
  else if (structured !== undefined) body = [structured, ...others].join("\n");
  else if (others.length > 0) body = others.join("\n");
  else body = "(empty result)";
  let responseBytes = bytesOf(body);

  let note: string | undefined;
  let returnedBytes: number | undefined;
  if (!result.isError && shaper !== undefined) {
    const only = result.content.length === 1 ? texts[0]?.text : undefined;
    const json =
      structured ?? (only !== undefined && parses(only) ? only : undefined);
    if (json !== undefined) {
      const shaped = shaper.shape(redact(json), redact);
      responseBytes = bytesOf(json);
      returnedBytes = shaped.bytes;
      note = shapingNote(shaped, responseBytes, shaper.maxBytes);
      body = [shaped.text, ...(structured === undefined ? [] : others)].join(
        "\n",
      );
    }
  }

  body = redact(body);
  const shortened = cut(body, maxResponseBytes);
  if (shortened !== undefined)
    body = `${shortened}\n\n[response truncated: only the first ${maxResponseBytes} bytes are shown]`;
  if (note !== undefined) body += `\n\n${note}`;
  return {
    result: {
      ok: !result.isError,
      body,
      truncated: shortened !== undefined,
    },
    responseBytes,
    ...(returnedBytes !== undefined && { returnedBytes }),
  };
}
