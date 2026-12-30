// The WS-Security username token of a request (specs/304-soap-username-token):
// OASIS Web Services Security UsernameToken Profile 1.0, with the password as
// text or as a digest. It is written for one request and never kept.
import { createHash, randomBytes } from "node:crypto";
import type { UsernameToken } from "../executor/types.js";
import { escapeXml } from "../executor/xml.js";

const OASIS = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss";
export const WSSE_NS = `${OASIS}-wssecurity-secext-1.0.xsd`;
const WSU_NS = `${OASIS}-wssecurity-utility-1.0.xsd`;
const PROFILE = `${OASIS}-username-token-profile-1.0`;
const BASE64 = `${OASIS}-soap-message-security-1.0#Base64Binary`;

const NONCE_BYTES = 16;

/** `Base64(SHA-1(nonce + created + password))`, over the nonce's own bytes. */
export function passwordDigest(
  nonce: Uint8Array,
  created: string,
  password: string,
): string {
  // The profile names SHA-1, and a service accepts no other.
  return createHash("sha1")
    .update(nonce)
    .update(created, "utf8")
    .update(password, "utf8")
    .digest("base64");
}

export interface WrittenToken {
  /** The header block. Its `soap` prefix is the envelope's. */
  readonly header: string;
  /** What is made here and must not be shown, besides the credential. */
  readonly secrets: readonly string[];
}

/** The header block with the token, with a nonce and a time of its own. */
export function writeUsernameToken({
  username,
  password,
  passwordType,
}: UsernameToken): WrittenToken {
  const secrets: string[] = [];
  let proof: string;
  if (passwordType === "text") {
    proof = `<wsse:Password Type="${PROFILE}#PasswordText">${escapeXml(password)}</wsse:Password>`;
  } else {
    const nonce = randomBytes(NONCE_BYTES);
    const created = new Date().toISOString();
    const digest = passwordDigest(nonce, created, password);
    secrets.push(digest);
    proof =
      `<wsse:Password Type="${PROFILE}#PasswordDigest">${digest}</wsse:Password>` +
      `<wsse:Nonce EncodingType="${BASE64}">${nonce.toString("base64")}</wsse:Nonce>` +
      `<wsu:Created xmlns:wsu="${WSU_NS}">${created}</wsu:Created>`;
  }
  return {
    header: `<wsse:Security xmlns:wsse="${WSSE_NS}" soap:mustUnderstand="1"><wsse:UsernameToken><wsse:Username>${escapeXml(username)}</wsse:Username>${proof}</wsse:UsernameToken></wsse:Security>`,
    secrets,
  };
}
