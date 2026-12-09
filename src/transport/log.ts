import {
  encodedForms,
  redact,
  redactPath,
  type ExecutionLogEntry,
  type ExecutionLogger,
} from "../executor/index.js";
import { sanitizeLine } from "../openapi/sanitize.js";
import {
  currentRequestId,
  currentRequestToken,
  currentSubject,
} from "./request-context.js";

/** One tool call, as it is handed to whatever writes the log. */
export interface ToolCallLogEntry extends ExecutionLogEntry {
  /** Over HTTP, the id of the request, as in its `x-request-id` header. */
  readonly requestId?: string;
  /** With inbound OAuth, the subject of the caller's token, as one line. */
  readonly subject?: string;
}

/**
 * A logger that hands each entry to `write` once nothing in it can be a
 * secret. Entries never carry secrets or bodies by themselves; each of
 * `secrets` (the inbound tokens, read on every call so that the list can be
 * filled in later) and the request's own access token is replaced should a
 * field ever contain it. Over HTTP the entry also gets the id of the request
 * and, with OAuth, the subject of the caller's token.
 *
 * Fields are redacted before anything serializes the entry, because JSON
 * escaping would hide a token that contains a quote or a backslash; the path
 * is also checked percent-decoded, because arguments are encoded into it.
 */
export function redactingLogger(
  write: (entry: ToolCallLogEntry) => void,
  secrets: readonly string[],
): ExecutionLogger {
  return {
    log(entry: ExecutionLogEntry) {
      const requestId = currentRequestId();
      // The exact subject identifies the caller to the credential provider.
      // Here it is only shown, so it is cleaned and cut like any other
      // text a third party wrote.
      const subject = sanitizeLine(currentSubject(), 200);
      const token = currentRequestToken();
      const all = token === undefined ? secrets : [...secrets, token];
      const forms = encodedForms(all);
      const fields = Object.fromEntries(
        Object.entries(entry).map(([key, value]) => [
          key,
          typeof value !== "string"
            ? value
            : key === "path"
              ? redactPath(redact(value, forms), all)
              : redact(value, forms),
        ]),
      ) as unknown as ExecutionLogEntry;
      write({
        ...fields,
        ...(requestId !== undefined && { requestId }),
        ...(subject !== undefined && { subject }),
      });
    },
  };
}
