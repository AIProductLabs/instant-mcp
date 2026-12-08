import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { JSON_RESPONSE_TYPE } from "../openapi/response-schema.js";
import { sanitizeLine } from "../openapi/sanitize.js";
import { shapingNote, type ResponseShaper } from "../response/index.js";
import type { HttpResponse } from "./types.js";

const TEXT_TYPE =
  /^(text\/[^;]+|application\/(json|[^;]*\+json|xml|[^;]*\+xml|javascript|x-www-form-urlencoded|yaml|x-yaml|problem\+json))\s*(;|$)/i;

export type ExecutorErrorCode =
  | "invalid-arguments"
  | "credential-unavailable"
  | "request-rejected"
  | "redirect-refused"
  | "too-many-redirects"
  | "blocked-destination"
  | "timeout"
  | "network"
  | "cancelled"
  | "invalid-response";

/** A tool error result. `message` must never contain secrets. */
export function errorResult(
  code: ExecutorErrorCode,
  message: string,
): CallToolResult {
  return {
    isError: true,
    content: [{ type: "text", text: `Error (${code}): ${message}` }],
  };
}

export const REDACTED = "[REDACTED]";

/** Replace every occurrence of each non-empty secret in `text`. */
export function redact(text: string, secrets: readonly string[]): string {
  // Longest first, so a secret that contains another is replaced whole.
  const ordered = [...new Set(secrets)]
    .filter((s) => s !== "")
    .sort((a, b) => b.length - a.length);
  let out = text;
  for (const secret of ordered) out = out.split(secret).join(REDACTED);
  return out;
}

/**
 * Each secret as written, plus the forms it takes once it has been encoded:
 * percent-encoded as a URL component (the way a path or query argument is
 * sent upstream) and escaped as a JSON string (the way a quoted value appears
 * in an error message or an echoed JSON body). Literal replacement of the
 * secret alone misses these when it contains characters such as `+`, `=`,
 * `"` or `\`.
 */
export function encodedForms(secrets: readonly string[]): string[] {
  const forms = new Set<string>();
  for (const secret of secrets) {
    if (secret === "") continue;
    const component = encodeURIComponent(secret);
    for (const form of [
      secret,
      component,
      // The request builder also encodes "'"; see `encode` in request.ts.
      component.replaceAll("'", "%27"),
      JSON.stringify(secret).slice(1, -1),
    ])
      forms.add(form);
  }
  return [...forms];
}

/**
 * Redact secrets from a URL path for logging. A path whose percent-decoded
 * form still reveals a secret is replaced whole, so an upstream redirect
 * cannot smuggle the credential into the log by encoding it.
 */
export function redactPath(path: string, secrets: readonly string[]): string {
  const out = redact(path, secrets);
  let decoded: string;
  try {
    decoded = decodeURIComponent(out);
  } catch {
    return out;
  }
  return redact(decoded, secrets) === decoded ? out : REDACTED;
}

export interface RenderedResponse {
  readonly result: CallToolResult;
  /** Size of the body in `result`, when `shaper` applied to it. */
  readonly returnedBytes?: number;
}

/**
 * Map an upstream response to a tool result: status line, content type, and
 * the body as text (binary bodies are summarized, not returned). Non-2xx
 * responses are tool errors. Response headers other than Content-Type are
 * not returned. Every upstream-controlled string (status text, content type,
 * body) has each of `secrets` redacted, so an upstream that echoes the
 * request's credential does not hand it to the agent.
 *
 * `shaper` is the operation's response shaping, if it has any. It applies to
 * a 2xx response with a JSON content type and a body, after the size limit
 * and after redaction; every other response is left as it is.
 */
export function renderResponse(
  response: HttpResponse,
  maxResponseBytes: number,
  secrets: readonly string[] = [],
  shaper?: ResponseShaper,
): RenderedResponse {
  const status = `HTTP ${response.status}${
    response.statusText
      ? ` ${sanitizeLine(response.statusText, 100) ?? ""}`
      : ""
  }`;
  const contentType = sanitizeLine(response.headers["content-type"], 200);
  const lines = [status];
  if (contentType !== undefined) lines.push(`Content-Type: ${contentType}`);

  const ok = response.status >= 200 && response.status < 300;
  let body: string;
  let note: string | undefined;
  let returnedBytes: number | undefined;
  if (response.body.byteLength === 0) {
    body = "(empty body)";
  } else if (contentType === undefined || TEXT_TYPE.test(contentType)) {
    body = new TextDecoder("utf-8", { fatal: false }).decode(response.body);
    if (
      ok &&
      shaper !== undefined &&
      contentType !== undefined &&
      JSON_RESPONSE_TYPE.test(contentType)
    ) {
      // Redacted first, so a secret is gone before the body is rewritten,
      // and again on the rewritten text, before the byte limit and the size
      // are taken: both then describe the body the agent is given.
      const shaped = shaper.shape(redact(body, secrets), (text) =>
        redact(text, secrets),
      );
      body = shaped.text;
      returnedBytes = shaped.bytes;
      note = shapingNote(shaped, response.body.byteLength, shaper.maxBytes);
    }
  } else {
    body = `(binary body of ${response.body.byteLength} bytes omitted)`;
  }
  if (response.truncated) {
    body += `\n\n[response truncated: only the first ${maxResponseBytes} bytes are shown]`;
  }
  if (note !== undefined) body += `\n\n${note}`;
  return {
    result: {
      ...(!ok && { isError: true }),
      content: [
        {
          type: "text",
          text: redact(`${lines.join("\n")}\n\n${body}`, secrets),
        },
      ],
    },
    ...(returnedBytes !== undefined && { returnedBytes }),
  };
}
