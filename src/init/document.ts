// What `init` reads from an OpenAPI document besides its operations: where
// the API is served and which credential it asks for. The document is
// untrusted; everything returned here is validated or reduced to one line.
import {
  isCredentialHeaderName,
  isCredentialCookieName,
  isCredentialParameterName,
  isScopeName,
  MAX_CREDENTIAL_SCOPES,
  MAX_CREDENTIALS,
  samePlace,
  tokenUrlProblem,
} from "../config/index.js";
import {
  derefObject,
  isObject,
  resolvePathItem,
  UnsupportedConstructError,
  type Json,
} from "../openapi/refs.js";
import { operationAt } from "../openapi/normalize.js";
import { sanitizeLine } from "../openapi/sanitize.js";
import { requirementEntries } from "../openapi/security.js";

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
  | { readonly type: "header"; readonly header: string }
  | { readonly type: "basic" }
  | { readonly type: "query"; readonly parameter: string }
  | { readonly type: "cookie"; readonly cookie: string };

export interface SecurityScheme {
  /** The scheme's name in `components.securitySchemes`, as one line. */
  readonly name: string;
  /** What kind of scheme it is, for messages. */
  readonly kind: string;
  /** Present when instant-mcp can send this credential. */
  readonly proposal?: CredentialProposal;
  /**
   * Present for an OAuth 2.0 scheme with a client credentials flow whose
   * token endpoint is an https URL: instant-mcp can obtain the token itself.
   */
  readonly clientCredentials?: { readonly tokenUrl: string };
  /**
   * Present for an OAuth 2.0 scheme with an authorization code flow whose
   * endpoints are https URLs: a person can sign in with `auth login`.
   */
  readonly authorizationCode?: AuthorizationCodeFlow;
}

/** Where a person signs in, and where the code is exchanged. */
export interface AuthorizationCodeFlow {
  readonly authorizationUrl: string;
  readonly tokenUrl: string;
}

/** What `credentials` of type `oauth2-refresh-token` takes from a document. */
export interface AuthorizationCodeProposal extends AuthorizationCodeFlow {
  /** The scopes the selected operations ask for with this scheme. */
  readonly scopes: readonly string[];
}

/** What `credentials` of type `oauth2-client-credentials` takes from a document. */
export interface ClientCredentialsProposal {
  /** The flow's token endpoint. It is where the client secret would be sent. */
  readonly tokenUrl: string;
  /** The scopes the selected operations ask for with this scheme. */
  readonly scopes: readonly string[];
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
      if (isObject(requirement))
        order.push(
          ...requirementEntries(document, requirement).map(([key]) => key),
        );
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
  const operation = isObject(item) ? operationAt(item, op.method) : undefined;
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
    const names = requirementEntries(document, alternative).map(
      ([name]) => name,
    );
    const needed = names.filter(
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
  switch (proposal.type) {
    case "header":
      return `header:${proposal.header.toLowerCase()}`;
    case "query":
      return `${QUERY_KEY}${proposal.parameter}`;
    case "cookie":
      return `${COOKIE_KEY}${proposal.cookie}`;
    default:
      return proposal.type;
  }
}

const QUERY_KEY = "query:";
const isQueryKey = (key: string) => key.startsWith(QUERY_KEY);
const COOKIE_KEY = "cookie:";
const isCookieKey = (key: string) => key.startsWith(COOKIE_KEY);

/** An operation that asks for several schemes in one request. */
export interface NeededTogether {
  /** The first such operation, for messages. */
  readonly operation: string;
  readonly schemes: readonly SecurityScheme[];
}

/** One whose schemes cannot all be sent. */
export interface UnmetNeed extends NeededTogether {
  /** Those of `schemes` that cannot be sent, or not beside the others. */
  readonly missing: readonly SecurityScheme[];
}

export type SchemeChoice =
  | {
      readonly ok: true;
      /** Every scheme of the document, for messages. */
      readonly schemes: readonly SecurityScheme[];
      /** The scheme to send the one credential with, when one can be sent. */
      readonly scheme?: SecurityScheme;
      /** Present when the chosen scheme has a client credentials flow. */
      readonly clientCredentials?: ClientCredentialsProposal;
      /**
       * Present when the chosen scheme has an authorization code flow and no
       * client credentials flow, which needs nobody to sign in.
       */
      readonly authorizationCode?: AuthorizationCodeProposal;
      /**
       * A scheme that takes a key in the query, when the document declares
       * one and the chosen scheme sends the credential in a header instead.
       */
      readonly insteadOfQuery?: SecurityScheme;
      /**
       * Present when an operation is met only by several schemes in one
       * request, and a list of credentials can send them: two or more, which
       * also meet the operations that need one.
       */
      readonly together?: NeededTogether;
      /** An operation no list of credentials can meet, when there is one. */
      readonly unmet?: UnmetNeed;
      /** True when one of the operations cannot be called without `scheme`. */
      readonly required: boolean;
    }
  | {
      readonly ok: false;
      readonly message: string;
      /**
       * Present when one of the operations needs several schemes in one
       * request anyway, and a list of credentials meets every operation.
       */
      readonly together?: NeededTogether;
    };

/**
 * Which scheme the one credential of a configuration is sent with, decided
 * by the security that applies to the given operations and not by the
 * order the document declares its schemes in. An operation that requires a
 * credential must have an alternative the chosen scheme meets alone. When
 * the operations need credentials that one scheme cannot meet, there is no
 * choice to make and the reason is returned. With nothing required, the
 * first scheme instant-mcp can send is offered. HTTP Basic is chosen only
 * when no other credential will do: it needs two values where a token is one.
 * A key in the query comes last, since it ends up in logs: it is chosen only
 * when nothing that is sent in a header will do for any of the operations.
 * A cookie is chosen after everything else: it is most often the session of
 * a person's browser, which ends, and not a key made for a program.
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
  // `names` are the schemes of those alternatives, by their key in the
  // document: two schemes can put the same thing on the wire and still be
  // different schemes, with different token endpoints and scopes.
  let needs: {
    op: SecuredOperation;
    keys: Set<string>;
    names: Set<string>;
  }[] = [];
  // For a list of credentials: every operation with all its alternatives,
  // whatever is left out below to find the one credential.
  const several: SecuredAlternatives[] = [];
  const single: SecuredAlternatives[] = [];
  for (const op of operations) {
    const alternatives = credentialAlternatives(
      document,
      effectiveSecurity(document, op),
    );
    if (alternatives === undefined) continue;
    const keys = new Set<string>();
    const names = new Set<string>();
    for (const alternative of alternatives) {
      const wanted = new Set(
        alternative.map((name) => {
          const proposal = usable.get(name);
          return proposal === undefined ? undefined : proposalKey(proposal);
        }),
      );
      const [only] = wanted;
      if (wanted.size === 1 && only !== undefined) {
        keys.add(only);
        // Only an alternative that is one scheme names the scheme to use.
        const [name] = alternative;
        if (alternative.length === 1 && name !== undefined) names.add(name);
      }
    }
    // An operation no credential instant-mcp sends can satisfy does not
    // decide the choice; its calls are refused upstream.
    if (keys.size > 0) {
      needs.push({ op, keys, names });
      single.push({ op, alternatives });
    } else several.push({ op, alternatives });
  }

  // An operation that takes only a cookie does not decide for the others, and
  // one that takes its key only in the query does not put the credential of
  // the others in the URL: their own calls are refused upstream.
  for (const isLast of [isCookieKey, isQueryKey]) {
    const rest = needs.flatMap((need) => {
      const keys = new Set([...need.keys].filter((key) => !isLast(key)));
      return keys.size > 0 ? [{ ...need, keys }] : [];
    });
    if (rest.length > 0) needs = rest;
  }

  const shared = () =>
    needs.reduce<Set<string> | undefined>(
      (acc, need) =>
        acc === undefined
          ? new Set(need.keys)
          : new Set([...acc].filter((key) => need.keys.has(key))),
      undefined,
    );
  let common = shared();
  if (common?.size === 0) {
    // Operations that take only HTTP Basic do not stop the others from
    // sharing a token: the token is chosen, and those calls are refused
    // upstream.
    const all = needs;
    needs = needs.filter(({ keys }) => [...keys].some((k) => k !== "basic"));
    common = shared();
    if (common?.size === 0) needs = all;
  }
  const declared = new Map(entries.map(({ key, scheme }) => [key, scheme]));
  if (common !== undefined && common.size === 0) {
    const { together, unmet } = neededTogether(
      several,
      single,
      declared,
      undefined,
    );
    const describe = (key: string) =>
      key === "bearer"
        ? "a bearer token"
        : key === "basic"
          ? "a username and password"
          : isQueryKey(key)
            ? `the ${key.slice(QUERY_KEY.length)} query parameter`
            : isCookieKey(key)
              ? `the ${key.slice(COOKIE_KEY.length)} cookie`
              : `the ${key.slice(7)} header`;
    const shown = needs
      .slice(0, 4)
      .map(
        ({ op, keys }) =>
          `${operationName(op)} needs ${[...keys].map(describe).join(" or ")}`,
      );
    return {
      ok: false,
      message:
        `the selected operations need different credentials, and one configuration sends one: ${shown.join("; ")}` +
        (needs.length > shown.length
          ? `; and ${needs.length - shown.length} more`
          : "") +
        ". Select operations that share a credential with --operations or --tag",
      ...(together !== undefined && unmet === undefined && { together }),
    };
  }
  const matching = entries.filter(
    ({ scheme }) =>
      scheme.proposal !== undefined &&
      (common === undefined || common.has(proposalKey(scheme.proposal))),
  );
  const rank = (type: CredentialProposal["type"] | undefined) =>
    type === "cookie" ? 3 : type === "query" ? 2 : type === "basic" ? 1 : 0;
  const best = Math.min(
    ...matching.map(({ scheme }) => rank(scheme.proposal?.type)),
  );
  const sendable = matching.filter(
    ({ scheme }) => rank(scheme.proposal?.type) === best,
  );
  // The scheme the operations name comes before one that only sends the
  // same thing: a document can declare a scheme no selected operation uses.
  const namedByAll = (key: string) =>
    needs.every((need) => need.names.has(key));
  const namedBySome = (key: string) =>
    needs.some((need) => need.names.has(key));
  const chosen =
    sendable.find(({ key }) => namedByAll(key)) ??
    sendable.find(({ key }) => namedBySome(key)) ??
    sendable[0];
  // A token endpoint is proposed only when it is the endpoint of the scheme
  // every operation that needs a credential names: a token from another
  // scheme's endpoint, or one that serves only some of them, is no use.
  const named =
    chosen !== undefined && namedByAll(chosen.key) ? chosen.scheme : undefined;
  const flow = named?.clientCredentials;
  const signIn = flow === undefined ? named?.authorizationCode : undefined;
  const inQuery = schemes.find((s) => s.proposal?.type === "query");
  return {
    ok: true,
    schemes,
    ...(chosen !== undefined && { scheme: chosen.scheme }),
    ...(chosen !== undefined &&
      chosen.scheme.proposal?.type !== "query" &&
      chosen.scheme.proposal?.type !== "cookie" &&
      inQuery !== undefined && { insteadOfQuery: inQuery }),
    ...(chosen !== undefined &&
      flow !== undefined && {
        clientCredentials: {
          tokenUrl: flow.tokenUrl,
          scopes: requestedScopes(document, operations, chosen.key),
        },
      }),
    ...(chosen !== undefined &&
      signIn !== undefined && {
        authorizationCode: {
          ...signIn,
          scopes: requestedScopes(document, operations, chosen.key),
        },
      }),
    ...neededTogether(several, single, declared, chosen?.scheme),
    required: needs.length > 0,
  };
}

interface SecuredAlternatives {
  readonly op: SecuredOperation;
  /** The scheme keys of each alternative of its `security`. */
  readonly alternatives: readonly (readonly string[])[];
}

function operationName(op: SecuredOperation): string {
  return (
    sanitizeLine(op.operationId ?? `${op.method} ${op.pathTemplate}`, 80) ??
    "(unnamed)"
  );
}

/**
 * The schemes of one alternative, each thing on the wire once, and those
 * that a list of credentials cannot send: a kind instant-mcp does not send,
 * HTTP Basic, which is not sent beside another credential, and one that goes
 * where another already does.
 */
function splitAlternative(
  names: readonly string[],
  declared: ReadonlyMap<string, SecurityScheme>,
): { schemes: SecurityScheme[]; missing: SecurityScheme[] } {
  const schemes: SecurityScheme[] = [];
  const missing: SecurityScheme[] = [];
  const sent: CredentialProposal[] = [];
  for (const name of names) {
    const scheme = declared.get(name) ?? {
      name: sanitizeLine(name, 80) ?? "(unnamed)",
      kind: "not declared",
    };
    const { proposal } = scheme;
    if (
      proposal !== undefined &&
      sent.some((other) => proposalKey(other) === proposalKey(proposal))
    )
      continue;
    schemes.push(scheme);
    if (proposal === undefined || !fits(proposal, sent)) missing.push(scheme);
    else sent.push(proposal);
  }
  // Basic can be sent when nothing else of the alternative can.
  const basic = missing.find((s) => s.proposal?.type === "basic");
  return {
    schemes,
    missing:
      sent.length === 0 && basic !== undefined
        ? missing.filter((s) => s !== basic)
        : missing,
  };
}

/** Whether a list that has `sent` can also have `proposal`. */
function fits(
  proposal: CredentialProposal,
  sent: readonly CredentialProposal[],
): boolean {
  return (
    proposal.type !== "basic" &&
    sent.every((other) => other.type !== "basic" && !samePlace(other, proposal))
  );
}

/** The schemes of a list of credentials, by what they put on the wire. */
type SchemeList = ReadonlyMap<string, SecurityScheme>;

/** `list` with `schemes` too, or undefined when one does not fit. */
function extended(
  list: SchemeList,
  schemes: readonly SecurityScheme[],
): SchemeList | undefined {
  const added = new Map(list);
  for (const scheme of schemes) {
    const { proposal } = scheme;
    if (proposal === undefined) return undefined;
    const key = proposalKey(proposal);
    if (added.has(key)) continue;
    const sent = [...added.values()].flatMap((s) => s.proposal ?? []);
    if (!fits(proposal, sent) || added.size >= MAX_CREDENTIALS)
      return undefined;
    added.set(key, scheme);
  }
  return added;
}

/** What meets one operation: any one of these, each sent in full. */
type Options = readonly (readonly SecurityScheme[])[];

function has(list: SchemeList, schemes: readonly SecurityScheme[]): boolean {
  return schemes.every(
    (s) => s.proposal !== undefined && list.has(proposalKey(s.proposal)),
  );
}

/**
 * The options that fit beside `list`, as the lists they give: without a
 * cookie first, then without a key in the URL, then with the fewest secrets
 * to ask for.
 */
function nextLists(list: SchemeList, options: Options): SchemeList[] {
  const count = (
    schemes: readonly SecurityScheme[],
    type: CredentialProposal["type"],
  ) => schemes.filter((s) => s.proposal?.type === type).length;
  return options
    .flatMap((schemes) => {
      const next = extended(list, schemes);
      return next === undefined
        ? []
        : [
            {
              next,
              cookies: count(schemes, "cookie"),
              urls: count(schemes, "query"),
            },
          ];
    })
    .sort(
      (a, b) =>
        a.cookies - b.cookies || a.urls - b.urls || a.next.size - b.next.size,
    )
    .map(({ next }) => next);
}

// The description is untrusted, and the alternatives of its operations
// multiply. A real one is settled in a few steps.
const MAX_LIST_STEPS = 2000;

/**
 * A list that meets every operation, or undefined when there is none (or no
 * steps are left to find it). An option that leaves a later operation
 * without one is taken back, so the order of a document's alternatives does
 * not decide whether a list is found.
 */
function listForAll(
  operations: readonly Options[],
  steps: { left: number },
): SchemeList | undefined {
  const search = (list: SchemeList, from: number): SchemeList | undefined => {
    let index = from;
    let options = operations[index];
    while (options?.some((schemes) => has(list, schemes)))
      options = operations[++index];
    if (options === undefined) return list;
    // Each step adds to the list, so its size limits the depth.
    for (const next of nextLists(list, options)) {
      if (steps.left <= 0) return undefined;
      steps.left--;
      const found = search(next, index + 1);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  return search(new Map(), 0);
}

/**
 * What the operations need that no single scheme meets. `several` are the
 * operations that one scheme does not meet, `single` the others, and
 * `chosen` the one scheme that would be sent without a list. A list sends all
 * it has with every request, so the operations need not agree: it has what
 * each of them asks for, once.
 */
function neededTogether(
  several: readonly SecuredAlternatives[],
  single: readonly SecuredAlternatives[],
  declared: ReadonlyMap<string, SecurityScheme>,
  chosen: SecurityScheme | undefined,
): { together?: NeededTogether; unmet?: UnmetNeed } {
  if (several.length === 0) return {};
  const split = ({ alternatives }: SecuredAlternatives) =>
    alternatives.map((names) => splitAlternative(names, declared));
  /** The alternatives a list can send, of one scheme or of more. */
  const sendable = (found: ReturnType<typeof split>): Options =>
    found
      .filter(
        ({ schemes, missing }) =>
          missing.length === 0 &&
          schemes.every((s) => s.proposal?.type !== "basic"),
      )
      .map(({ schemes }) => schemes);

  const asked = several.flatMap((one) => {
    const found = split(one);
    // One scheme that cannot be sent is not this function's concern, nor are
    // several of which none can.
    const [best] = found
      .filter(
        (a) => a.schemes.length > 1 && a.missing.length < a.schemes.length,
      )
      .sort((a, b) => a.missing.length - b.missing.length);
    if (best === undefined) return [];
    return [{ name: operationName(one.op), best, options: sendable(found) }];
  });

  // An operation that takes only HTTP Basic cannot be met by a list. It
  // does not stop the others when they share something else.
  const others = single
    .map((one) => sendable(split(one)))
    .filter(
      (options) =>
        options.length > 0 ||
        chosen === undefined ||
        chosen.proposal?.type === "basic",
    );

  const steps = { left: MAX_LIST_STEPS };
  const wanted = asked.flatMap(({ options }) =>
    options.length > 0 ? [options] : [],
  );
  let list =
    wanted.length === 0 ? undefined : listForAll([...wanted, ...others], steps);
  if (list === undefined && listForAll(others, steps) !== undefined) {
    // Not all can be met: the operations one scheme meets come first, and
    // each of the rest that can be met with them and those before it.
    const kept: Options[] = [];
    for (const options of wanted) {
      const found = listForAll([...kept, options, ...others], steps);
      if (found === undefined) continue;
      kept.push(options);
      list = found;
    }
  }

  const isMet = ({ options }: (typeof asked)[number]) =>
    list !== undefined && options.some((schemes) => has(list, schemes));
  const met = asked.find(isMet);
  const left = asked.find((one) => !isMet(one));
  return {
    ...(met !== undefined &&
      list !== undefined && {
        together: { operation: met.name, schemes: [...list.values()] },
      }),
    ...(left !== undefined && {
      unmet: {
        operation: left.name,
        schemes: left.best.schemes,
        // Each could be sent, but not beside what the others need.
        missing:
          left.best.missing.length > 0 ? left.best.missing : left.best.schemes,
      },
    }),
  };
}

/**
 * The scopes the operations' security asks for with one scheme, in the
 * order they are met. Not every scope the flow declares: a token for read
 * operations should not carry the scopes of the writes.
 */
function requestedScopes(
  document: Json,
  operations: readonly SecuredOperation[],
  key: string,
): string[] {
  const scopes = new Set<string>();
  for (const op of operations) {
    const security = effectiveSecurity(document, op);
    if (!Array.isArray(security)) continue;
    for (const alternative of security) {
      if (!isObject(alternative)) continue;
      const named = requirementEntries(document, alternative).find(
        ([name]) => name === key,
      )?.[1];
      if (!Array.isArray(named)) continue;
      for (const scope of named) {
        if (
          typeof scope === "string" &&
          isScopeName(scope) &&
          scopes.size < MAX_CREDENTIAL_SCOPES
        )
          scopes.add(scope);
      }
    }
  }
  return [...scopes];
}

function oauthFlow(raw: Json, name: string): Json | undefined {
  const flows = isObject(raw) ? raw["flows"] : undefined;
  return isObject(flows) ? flows[name] : undefined;
}

/** An address of an OAuth 2.0 flow, when a configuration would take it. */
function flowUrl(flow: Json | undefined, field: string): string | undefined {
  const url = isObject(flow) ? flow[field] : undefined;
  if (
    typeof url !== "string" ||
    url.length > 2048 ||
    /[\s\\]/.test(url) ||
    tokenUrlProblem(url) !== undefined ||
    new URL(url).protocol !== "https:"
  )
    return undefined;
  return url;
}

/** An OAuth 2.0 scheme's authorization code flow, when a sign-in can use it. */
function authorizationCodeFlow(raw: Json): AuthorizationCodeFlow | undefined {
  const flow = oauthFlow(raw, "authorizationCode");
  const authorizationUrl = flowUrl(flow, "authorizationUrl");
  const tokenUrl = flowUrl(flow, "tokenUrl");
  if (authorizationUrl === undefined || tokenUrl === undefined)
    return undefined;
  // A renewal goes to the token endpoint. One address for both is what
  // OAuth 2.0 has, and the only kind a configuration can state.
  const refreshUrl = isObject(flow) ? flow["refreshUrl"] : undefined;
  if (refreshUrl !== undefined && refreshUrl !== "" && refreshUrl !== tokenUrl)
    return undefined;
  return { authorizationUrl, tokenUrl };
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
    if (scheme === "basic")
      return { name, kind: "HTTP basic", proposal: { type: "basic" } };
    return {
      name,
      kind: scheme === "digest" ? "HTTP Digest" : "HTTP authentication",
    };
  }
  if (type === "apiKey") {
    const header = raw["name"];
    // How AWS's own descriptions and API Gateway's exports declare it: an
    // Authorization header, with this beside it.
    const signed = raw["x-amazon-apigateway-authtype"];
    if (typeof signed === "string" && signed.toLowerCase() === "awssigv4")
      return {
        name,
        kind: "AWS Signature Version 4, credentials.type: aws-sigv4",
      };
    if (raw["in"] === "query" && typeof header === "string")
      return isCredentialParameterName(header)
        ? {
            name,
            kind: `API key in the ${header} query parameter`,
            proposal: { type: "query", parameter: header },
          }
        : { name, kind: "API key in a query parameter that cannot be set" };
    if (raw["in"] === "cookie" && typeof header === "string")
      return isCredentialCookieName(header)
        ? {
            name,
            kind: `API key in the ${header} cookie`,
            proposal: { type: "cookie", cookie: header },
          }
        : { name, kind: "API key in a cookie that cannot be set" };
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
    // The access token is sent as a bearer token. With a client credentials
    // flow instant-mcp can get it, and with an authorization code flow a
    // person can sign in; otherwise getting one is up to the operator.
    const oauth2 = type === "oauth2";
    const tokenUrl = oauth2
      ? flowUrl(oauthFlow(raw, "clientCredentials"), "tokenUrl")
      : undefined;
    const signIn = oauth2 ? authorizationCodeFlow(raw) : undefined;
    return {
      name,
      kind: type === "oauth2" ? "OAuth 2.0" : "OpenID Connect",
      proposal: { type: "bearer" },
      ...(tokenUrl !== undefined && { clientCredentials: { tokenUrl } }),
      ...(signIn !== undefined && { authorizationCode: signIn }),
    };
  }
  return { name, kind: "unsupported" };
}
