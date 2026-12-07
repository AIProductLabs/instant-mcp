// What `init` reads from an OpenAPI document besides its operations: where
// the API is served and which credential it asks for. The document is
// untrusted; everything returned here is validated or reduced to one line.
import { isCredentialHeaderName } from "../config/index.js";
import {
  derefObject,
  isObject,
  resolvePathItem,
  UnsupportedConstructError,
  type Json,
} from "../openapi/refs.js";
import { sanitizeLine } from "../openapi/sanitize.js";

/**
 * A base URL as `api.baseUrl` accepts it (http or https, no credentials,
 * query, fragment, or template variable), without a trailing slash.
 * Undefined for anything else, including a relative URL.
 */
export function normalizeBaseUrl(value: string): string | undefined {
  if (/[?#{}\s]/.test(value)) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  if (url.username !== "" || url.password !== "") return undefined;
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/** The document's first absolute `servers` entry, normalized. */
export function firstAbsoluteServer(document: Json): string | undefined {
  const servers = isObject(document) ? document["servers"] : undefined;
  if (!Array.isArray(servers)) return undefined;
  for (const server of servers) {
    const url = isObject(server) ? server["url"] : undefined;
    if (typeof url !== "string") continue;
    const normalized = normalizeBaseUrl(url);
    if (normalized !== undefined) return normalized;
  }
  return undefined;
}

/** A `credentials` section the configuration schema accepts, minus `env`. */
export type CredentialProposal =
  | { readonly type: "bearer" }
  | { readonly type: "header"; readonly header: string };

export interface SecurityScheme {
  /** The scheme's name in `components.securitySchemes`, as one line. */
  readonly name: string;
  /** What kind of scheme it is, for messages. */
  readonly kind: string;
  /** Present when instant-mcp can send this credential. */
  readonly proposal?: CredentialProposal;
}

const MAX_SCHEMES = 32;

/**
 * The document's security schemes, those named by the top-level `security`
 * requirement first. A scheme that only asks for a User-Agent header is left
 * out: instant-mcp always sends its own.
 */
export function readSecuritySchemes(document: Json): SecurityScheme[] {
  if (!isObject(document)) return [];
  const components = document["components"];
  const declared = isObject(components)
    ? components["securitySchemes"]
    : undefined;
  if (!isObject(declared)) return [];

  const order: string[] = [];
  const security = document["security"];
  if (Array.isArray(security)) {
    for (const requirement of security) {
      if (isObject(requirement)) order.push(...Object.keys(requirement));
    }
  }
  order.push(...Object.keys(declared));

  const schemes: SecurityScheme[] = [];
  const seen = new Set<string>();
  for (const key of order) {
    if (seen.has(key) || !Object.hasOwn(declared, key)) continue;
    seen.add(key);
    if (schemes.length >= MAX_SCHEMES) break;
    const scheme = describeScheme(key, deref(document, declared[key]));
    if (scheme !== undefined) schemes.push(scheme);
  }
  return schemes;
}

/**
 * The object a Reference Object points to, as the normalizer resolves one.
 * A reference that cannot be followed is returned as it is, which nothing
 * here reads as a scheme.
 */
function deref(document: Json, value: Json | undefined): Json | undefined {
  if (value === undefined) return undefined;
  try {
    return derefObject(document, value);
  } catch (error) {
    if (!(error instanceof UnsupportedConstructError)) throw error;
    return value;
  }
}

/** True for a scheme instant-mcp satisfies by itself: a User-Agent header. */
function needsNoCredential(raw: Json | undefined): boolean {
  return (
    isObject(raw) &&
    raw["type"] === "apiKey" &&
    raw["in"] === "header" &&
    typeof raw["name"] === "string" &&
    raw["name"].toLowerCase() === "user-agent"
  );
}

/**
 * True when the document says one of the operations cannot be called without
 * a credential. A `security` list holds alternatives, so one that is empty,
 * or names only a User-Agent scheme, means a call needs none. An operation's
 * own `security` replaces the document's.
 */
export function requiresCredential(
  document: Json,
  operations: readonly {
    readonly method: string;
    readonly pathTemplate: string;
  }[],
): boolean {
  if (!isObject(document)) return false;
  const components = document["components"];
  const declared = isObject(components)
    ? components["securitySchemes"]
    : undefined;
  const required = (security: Json | undefined): boolean => {
    if (!Array.isArray(security) || security.length === 0) return false;
    return !security.some(
      (alternative) =>
        isObject(alternative) &&
        Object.keys(alternative).every(
          (name) =>
            isObject(declared) &&
            Object.hasOwn(declared, name) &&
            needsNoCredential(deref(document, declared[name])),
        ),
    );
  };
  const paths = document["paths"];
  return operations.some((op) => {
    // A Path Item may be a reference; resolve it as the normalizer does, so
    // the operation read here is the one that was normalized.
    let item: Json | undefined;
    if (isObject(paths) && Object.hasOwn(paths, op.pathTemplate)) {
      const raw = paths[op.pathTemplate];
      try {
        if (raw !== undefined) item = resolvePathItem(document, raw).pathItem;
      } catch (error) {
        if (!(error instanceof UnsupportedConstructError)) throw error;
      }
    }
    const method = op.method.toLowerCase();
    const operation =
      isObject(item) && Object.hasOwn(item, method) ? item[method] : undefined;
    const own = isObject(operation) ? operation["security"] : undefined;
    return required(own !== undefined ? own : document["security"]);
  });
}

function describeScheme(
  key: string,
  raw: Json | undefined,
): SecurityScheme | undefined {
  const name = sanitizeLine(key, 80) ?? "(unnamed)";
  if (!isObject(raw)) return { name, kind: "unreadable" };
  const type = raw["type"];
  if (type === "http") {
    const scheme =
      typeof raw["scheme"] === "string" ? raw["scheme"].toLowerCase() : "";
    if (scheme === "bearer")
      return { name, kind: "HTTP bearer token", proposal: { type: "bearer" } };
    return {
      name,
      kind: scheme === "basic" ? "HTTP basic" : "HTTP authentication",
    };
  }
  if (type === "apiKey") {
    const header = raw["name"];
    if (raw["in"] !== "header" || typeof header !== "string")
      return { name, kind: "API key outside a header" };
    if (needsNoCredential(raw)) return undefined;
    if (!isCredentialHeaderName(header))
      return { name, kind: "API key in a header that cannot be set" };
    return {
      name,
      kind: `API key in the ${header} header`,
      proposal: { type: "header", header },
    };
  }
  if (type === "oauth2" || type === "openIdConnect") {
    // The access token is sent as a bearer token; getting one is up to the
    // operator.
    return {
      name,
      kind: type === "oauth2" ? "OAuth 2.0" : "OpenID Connect",
      proposal: { type: "bearer" },
    };
  }
  return { name, kind: "unsupported" };
}
