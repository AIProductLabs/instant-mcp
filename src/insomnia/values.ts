// Every value an Insomnia export holds, in the form in which the converter's
// search for secrets (src/postman/secrets.ts) takes them. Environments,
// cookies, saved examples, certificates and requests that are not imported
// are in the file too, and a name or a description can quote any of them.

import { isObject, type Json, type JsonObject } from "../openapi/refs.js";
import { isCredentialName } from "../postman/secrets.js";
import { plain, templateArguments } from "./template.js";

/** Members of `authentication` that say how to sign in, not with what. */
const AUTH_SETTINGS: ReadonlySet<string> = new Set([
  "addTo",
  "algorithm",
  "audience",
  "disabled",
  "grantType",
  "pkceMethod",
  "prefix",
  "realm",
  "region",
  "resource",
  "responseType",
  "scope",
  "service",
  "signatureMethod",
  "tokenPrefix",
  "type",
  "version",
]);

/** Members that are an address: `accessTokenUrl`, `redirectUrl`, `callback`. */
const AUTH_URL = /(?:url|callback)$/i;

/** True for an `authentication` that signs in: not `{}`, and not switched off. */
export function signsIn(authentication: Json | undefined): boolean {
  if (!isObject(authentication) || authentication["disabled"] === true)
    return false;
  const { type } = authentication;
  return typeof type === "string"
    ? type !== "none"
    : Object.keys(authentication).length > 0;
}

/** An `authentication` as the attributes of a Postman `auth` block. */
function authValues(authentication: JsonObject): JsonObject {
  const values: JsonObject[] = [];
  for (const [member, written] of Object.entries(authentication)) {
    if (typeof written !== "string" && typeof written !== "number") continue;
    const value = String(written);
    // For an API key, `key` is the name of the header; for Hawk it is the key.
    if (member === "key" && authentication["type"] === "apikey") continue;
    // The member says whether it is a setting. A key may look like a URL, and
    // a setting that is one can hold a login or a token.
    if (AUTH_SETTINGS.has(member) || AUTH_URL.test(member))
      values.push({ key: "accessTokenUrl", value: plain(value) });
    else
      values.push({
        key: member === "username" ? "username" : "value",
        value: plain(value),
      });
  }
  return { auth: { type: "insomnia", insomnia: values } };
}

/** How the values below a node are taken. */
type Taken = "named" | "all" | "secret";

/** Walks the whole file without recursing, whatever its depth. */
export function savedValues(source: Json): JsonObject[] {
  const found: JsonObject[] = [];
  const pending: { name: string; node: Json; taken: Taken }[] = [
    { name: "", node: source, taken: "named" },
  ];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { name, node, taken } = next;
    if (Array.isArray(node)) {
      for (const child of node) pending.push({ name, node: child, taken });
      continue;
    }
    if (!isObject(node)) {
      if (typeof node !== "string" && typeof node !== "number") continue;
      const value = plain(String(node));
      if (typeof node === "string") {
        for (const argument of templateArguments(node))
          found.push({ key: "", value: argument });
        if (name === "url") found.push({ url: value });
        // The body of a request, of a message or of a saved response.
        if (name === "text" || name === "body") found.push({ raw: value });
      }
      const secret =
        taken === "secret" || /^passphrase$/i.test(name)
          ? { type: "secret" }
          : {};
      if (taken !== "named" || "type" in secret || isCredentialName(name))
        found.push({ key: name, value, ...secret });
      continue;
    }
    // A header, a parameter, a cookie, a variable.
    const called = [node["name"], node["key"]].find(
      (it) => typeof it === "string" && it !== "",
    ) as string | undefined;
    const { value } = node;
    if (typeof value === "string" || typeof value === "number") {
      const written = plain(String(value));
      const secret = name === "cookies" || node["type"] === "secret";
      found.push(
        {
          key: called ?? "",
          value: written,
          ...(secret && { type: "secret" }),
        },
        // Without a name it is a message, which may be JSON.
        ...(called === undefined ? [{ raw: written }] : []),
      );
    }
    const confidential = node["confidentialKeys"];
    for (const [member, child] of Object.entries(node)) {
      if (member === "authentication" && isObject(child))
        found.push(authValues(child));
      const isData =
        isObject(child) && (member === "data" || member === "environment");
      if (isData && taken === "named")
        for (const [variable, content] of Object.entries(child))
          pending.push({
            name: variable,
            node: content,
            taken:
              Array.isArray(confidential) && confidential.includes(variable)
                ? "secret"
                : "all",
          });
      else pending.push({ name: member, node: child, taken });
    }
  }
  return found;
}
