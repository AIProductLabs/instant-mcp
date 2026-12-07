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

interface SchemeEntry {
  /** The scheme's key in `components.securitySchemes`, as `security` names it. */
  readonly key: string;
  readonly scheme: SecurityScheme;
}

function declaredSchemes(document: Json): Json | undefined {
  if (!isObject(document)) return undefined;
  const components = document["components"];
  return isObject(components) ? components["securitySchemes"] : undefined;
}

function schemeEntries(document: Json): SchemeEntry[] {
  const declared = declaredSchemes(document);
  if (!isObject(document) || !isObject(declared)) return [];

  const order: string[] = [];
  const security = document["security"];
  if (Array.isArray(security)) {
    for (const requirement of security) {
      if (isObject(requirement)) order.push(...Object.keys(requirement));
    }
  }
  order.push(...Object.keys(declared));

  const entries: SchemeEntry[] = [];
  const seen = new Set<string>();
  for (const key of order) {
    if (seen.has(key) || !Object.hasOwn(declared, key)) continue;
    seen.add(key);
    if (entries.length >= MAX_SCHEMES) break;
    const scheme = describeScheme(key, deref(document, declared[key]));
    if (scheme !== undefined) entries.push({ key, scheme });
  }
  return entries;
}

/**
 * The document's security schemes, those named by the top-level `security`
 * requirement first. A scheme that only asks for a User-Agent header is left
 * out: instant-mcp always sends its own.
 */
export function readSecuritySchemes(document: Json): SecurityScheme[] {
  return schemeEntries(document).map((entry) => entry.scheme);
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

/** An operation, as far as its security is concerned. */
export interface SecuredOperation {
  readonly operationId?: string;
  readonly method: string;
  readonly pathTemplate: string;
}

/**
 * The `security` that applies to an operation: its own when it has one,
 * otherwise the document's. A Path Item may be a reference; it is resolved
 * as the normalizer does, so the operation read here is the one that was
 * normalized.
 */
function effectiveSecurity(
  document: Json,
  op: SecuredOperation,
): Json | undefined {
  if (!isObject(document)) return undefined;
  const paths = document["paths"];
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
  return own !== undefined ? own : document["security"];
}

/**
 * The alternatives of a `security` list, each as the scheme keys it needs
 * besides the ones instant-mcp satisfies by itself. Undefined when a call
 * needs no credential: the list is absent or empty, or one alternative is
 * empty or names only a User-Agent scheme.
 */
function credentialAlternatives(
  document: Json,
  security: Json | undefined,
): string[][] | undefined {
  if (!Array.isArray(security) || security.length === 0) return undefined;
  const declared = declaredSchemes(document);
  const alternatives: string[][] = [];
  for (const alternative of security) {
    // Not a requirement object: it cannot be met, so it frees nothing.
    if (!isObject(alternative)) continue;
    const needed = Object.keys(alternative).filter(
      (name) =>
        !(
          isObject(declared) &&
          Object.hasOwn(declared, name) &&
          needsNoCredential(deref(document, declared[name]))
        ),
    );
    if (needed.length === 0) return undefined;
    alternatives.push(needed);
  }
  return alternatives;
}

/**
 * True when the document says one of the operations cannot be called without
 * a credential. A `security` list holds alternatives, so one that is empty,
 * or names only a User-Agent scheme, means a call needs none. An operation's
 * own `security` replaces the document's.
 */
export function requiresCredential(
  document: Json,
  operations: readonly SecuredOperation[],
): boolean {
  return operations.some(
    (op) =>
      credentialAlternatives(document, effectiveSecurity(document, op)) !==
      undefined,
  );
}

/** Two proposals with the same key are the same credential on the wire. */
function proposalKey(proposal: CredentialProposal): string {
  return proposal.type === "bearer"
    ? "bearer"
    : `header:${proposal.header.toLowerCase()}`;
}

export type SchemeChoice =
  | {
      readonly ok: true;
      /** Every scheme of the document, for messages. */
      readonly schemes: readonly SecurityScheme[];
      /** The scheme to send the one credential with, when one can be sent. */
      readonly scheme?: SecurityScheme;
      /** True when one of the operations cannot be called without it. */
      readonly required: boolean;
    }
  | { readonly ok: false; readonly message: string };

/**
 * Which scheme the one credential of a configuration is sent with, decided
 * by the security that applies to the given operations and not by the
 * order the document declares its schemes in. An operation that requires a
 * credential must have an alternative the chosen scheme meets alone. When
 * the operations need credentials that one scheme cannot meet, there is no
 * choice to make and the reason is returned. With nothing required, the
 * first scheme instant-mcp can send is offered.
 */
export function chooseCredentialScheme(
  document: Json,
  operations: readonly SecuredOperation[],
): SchemeChoice {
  const entries = schemeEntries(document);
  const schemes = entries.map((entry) => entry.scheme);
  const usable = new Map<string, CredentialProposal>();
  for (const { key, scheme } of entries) {
    if (scheme.proposal !== undefined) usable.set(key, scheme.proposal);
  }

  // For each operation that requires a credential, the credentials that
  // meet one of its alternatives alone.
  const needs: { op: SecuredOperation; keys: Set<string> }[] = [];
  for (const op of operations) {
    const alternatives = credentialAlternatives(
      document,
      effectiveSecurity(document, op),
    );
    if (alternatives === undefined) continue;
    const keys = new Set<string>();
    for (const alternative of alternatives) {
      const wanted = new Set(
        alternative.map((name) => {
          const proposal = usable.get(name);
          return proposal === undefined ? undefined : proposalKey(proposal);
        }),
      );
      const [only] = wanted;
      if (wanted.size === 1 && only !== undefined) keys.add(only);
    }
    // An operation no credential instant-mcp sends can satisfy does not
    // decide the choice; its calls are refused upstream.
    if (keys.size > 0) needs.push({ op, keys });
  }

  const common = needs.reduce<Set<string> | undefined>(
    (acc, need) =>
      acc === undefined
        ? new Set(need.keys)
        : new Set([...acc].filter((key) => need.keys.has(key))),
    undefined,
  );
  if (common !== undefined && common.size === 0) {
    const describe = (key: string) =>
      key === "bearer" ? "a bearer token" : `the ${key.slice(7)} header`;
    const shown = needs
      .slice(0, 4)
      .map(
        ({ op, keys }) =>
          `${sanitizeLine(op.operationId ?? `${op.method} ${op.pathTemplate}`, 80) ?? "(unnamed)"} needs ${[...keys].map(describe).join(" or ")}`,
      );
    return {
      ok: false,
      message:
        `the selected operations need different credentials, and one configuration sends one: ${shown.join("; ")}` +
        (needs.length > shown.length
          ? `; and ${needs.length - shown.length} more`
          : "") +
        ". Select operations that share a credential with --operations or --tag",
    };
  }
  const chosen = entries.find(
    ({ scheme }) =>
      scheme.proposal !== undefined &&
      (common === undefined || common.has(proposalKey(scheme.proposal))),
  );
  return {
    ok: true,
    schemes,
    ...(chosen !== undefined && { scheme: chosen.scheme }),
    required: needs.length > 0,
  };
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
