// Which response headers `response.headers` may list
// (specs/306-response-headers).
import { isCredentialName } from "../postman/secrets.js";

/** What {@link isCredentialName} does not know: names only an answer has. */
const ANSWER_CREDENTIALS =
  /(?:cookie2?|authorization|authenticate|authenticationinfo|(?:session|csrf|xsrf|id|user|subject|vault)token|session(?:id|key)?|password|secret)$/;

/**
 * Why a header of this name is never given to the agent, or undefined when it
 * may be listed. A name that ends in `token` is not refused for that alone:
 * many APIs call the mark of the next page one.
 */
export function unlistedHeaderProblem(name: string): string | undefined {
  const plain = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (plain === "contenttype") return "is always returned, so it is not listed";
  return isCredentialName(name) || ANSWER_CREDENTIALS.test(plain)
    ? "must not be a header that carries a credential or a cookie"
    : undefined;
}
