// Which request headers an API description's `security` asks for. Nothing is
// sent because of it: `validate` compares it with what the configuration
// sends. `init` proposes a credential from the same part of the document,
// with rules of its own (src/init/document.ts).
import {
  decodePointer,
  derefObject,
  isObject,
  isOpenApi32,
  localRef,
  type Json,
  type JsonObject,
} from "./refs.js";
import { quote } from "./sanitize.js";
import type { LoadWarning } from "./types.js";

/** One entry of a `security` list: everything in it applies together. */
export interface SecurityAlternative {
  /** Header names, none twice. `Authorization` for a token or HTTP authentication. */
  readonly headers: readonly string[];
  /** True when it also needs something that is not a header, or cannot be read. */
  readonly other: boolean;
}

// A description with more is not a description a person wrote; it gives no
// warning rather than a partial one.
const MAX_ENTRIES = 32;
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/;

/**
 * The schemes a requirement names, by their key in
 * `components.securitySchemes`. OpenAPI 3.2 also names one by its address,
 * `#/components/securitySchemes/<key>`; a key that reads the same comes first.
 * Any other name is kept as it is, which no scheme has.
 */
export function requirementEntries(
  root: Json,
  requirement: JsonObject,
): [string, Json][] {
  const entries = Object.entries(requirement);
  if (!isOpenApi32(root)) return entries;
  const components = root["components"];
  const declared = isObject(components)
    ? components["securitySchemes"]
    : undefined;
  if (!isObject(declared)) return entries;
  return entries.map(([name, value]) => {
    if (Object.hasOwn(declared, name)) return [name, value];
    const [at, list, key, ...rest] = pointerOf(localRef(root, name));
    return at === "components" &&
      list === "securitySchemes" &&
      key !== undefined &&
      rest.length === 0 &&
      Object.hasOwn(declared, key)
      ? [key, value]
      : [name, value];
  });
}

function pointerOf(ref: string): string[] {
  try {
    return decodePointer(ref);
  } catch {
    return [];
  }
}

/**
 * What OpenAPI 3.2 says of the document's security schemes and nothing here
 * acts on, each named once.
 */
export function securityWarnings(root: Json): LoadWarning[] {
  if (!isOpenApi32(root)) return [];
  const components = root["components"];
  const declared = isObject(components)
    ? components["securitySchemes"]
    : undefined;
  if (!isObject(declared)) return [];
  return Object.entries(declared)
    .slice(0, MAX_ENTRIES)
    .flatMap(([name, raw]) => {
      let scheme: Json;
      try {
        scheme = derefObject(root, raw);
      } catch {
        return [];
      }
      if (!isObject(scheme)) return [];
      const flows = scheme["flows"];
      return [
        ...(scheme["deprecated"] === true
          ? ["it is deprecated: ask the API's provider what replaces it"]
          : []),
        ...(scheme["oauth2MetadataUrl"] !== undefined
          ? ['"oauth2MetadataUrl" is not read']
          : []),
        ...(isObject(flows) && flows["deviceAuthorization"] !== undefined
          ? [
              'the flow "deviceAuthorization" is not supported: obtain the token yourself',
            ]
          : []),
      ].map((what) => ({
        code: "unsupported-construct" as const,
        message: `security scheme ${quote(name)}: ${what}`,
      }));
    });
}

/**
 * The alternatives that apply to an operation: its own `security` when it
 * has one, otherwise the document's. Undefined when a call needs nothing the
 * operator has to configure: there is no list, or one alternative is empty
 * or asks only for a User-Agent, which is always sent. This only feeds a
 * warning, so it never fails.
 */
export function documentedSecurity(
  root: Json,
  operation: JsonObject,
  swagger2: boolean,
): readonly SecurityAlternative[] | undefined {
  if (!isObject(root)) return undefined;
  const security = operation["security"] ?? root["security"];
  if (!Array.isArray(security) || security.length > MAX_ENTRIES)
    return undefined;
  const components = root["components"];
  const declared = swagger2
    ? root["securityDefinitions"]
    : isObject(components)
      ? components["securitySchemes"]
      : undefined;

  const alternatives: SecurityAlternative[] = [];
  for (const requirement of security) {
    // Not a requirement: it cannot be met, so it frees nothing.
    if (!isObject(requirement)) continue;
    const names = requirementEntries(root, requirement).map(([name]) => name);
    if (names.length > MAX_ENTRIES) return undefined;
    const headers = new Map<string, string>();
    let other = false;
    for (const name of names) {
      const header = headerOf(
        root,
        isObject(declared) && Object.hasOwn(declared, name)
          ? declared[name]
          : undefined,
      );
      if (header === undefined) other = true;
      else if (header.toLowerCase() !== "user-agent")
        headers.set(header.toLowerCase(), header);
    }
    if (headers.size === 0 && !other) return undefined;
    alternatives.push({ headers: [...headers.values()], other });
  }
  return alternatives.length === 0 ? undefined : alternatives;
}

/** The header a scheme is sent in, or undefined when it is not sent in one. */
function headerOf(root: Json, raw: Json | undefined): string | undefined {
  if (raw === undefined) return undefined;
  let scheme: Json;
  try {
    scheme = derefObject(root, raw);
  } catch {
    return undefined;
  }
  if (!isObject(scheme)) return undefined;
  switch (scheme["type"]) {
    case "http":
    case "basic": // Swagger 2.0
    case "oauth2":
    case "openIdConnect":
      return "Authorization";
    case "apiKey": {
      const name = scheme["name"];
      return scheme["in"] === "header" &&
        typeof name === "string" &&
        HEADER_NAME.test(name)
        ? name
        : undefined;
    }
    default:
      return undefined;
  }
}
