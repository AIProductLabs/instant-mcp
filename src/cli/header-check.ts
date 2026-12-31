import type { ToolCatalog } from "../catalog/index.js";
import {
  AWS_CREDENTIALS,
  credentialEntries,
  credentialParameters,
  credentialTargets,
  LOGIN_CREDENTIALS,
  QUERY_CREDENTIAL_RISK,
  COOKIE_CREDENTIALS,
  QUERY_CREDENTIALS,
  type RuntimeConfig,
} from "../config/index.js";
import {
  isHttpOperation,
  type Operation,
  type SecurityAlternative,
} from "../openapi/index.js";
import { quote } from "../openapi/sanitize.js";

const MAX_NAMED_OPERATIONS = 5;

/** What to say of a credential that is sent in the URL. */
export function credentialInUrlWarning(
  config: RuntimeConfig,
): string | undefined {
  // A signature is never in the URL: its names there are only kept free.
  if (config.credentials?.type === AWS_CREDENTIALS) return undefined;
  const names = credentialParameters(config.credentials);
  if (names.length === 0) return undefined;
  const one = names.length === 1;
  return `the key${one ? " is" : "s are"} in the URL of every request, as the query parameter${one ? "" : "s"} ${names.join(" and ")}: ${QUERY_CREDENTIAL_RISK}. If the API accepts ${one ? "it" : "them"} in a header, use credentials.type: header or bearer`;
}

/**
 * One warning for each set of headers that exposed operations need together
 * and the configuration does not send in full. Only an operation that needs
 * more than one header counts: a missing or different single credential is
 * something else, and the API's own answer says it.
 */
export function missingHeaderWarnings(
  config: RuntimeConfig,
  catalog: ToolCatalog<Operation>,
): string[] {
  if (
    config.api.mcp !== undefined ||
    config.api.graphql !== undefined ||
    config.api.soap !== undefined
  )
    return [];
  const sent = new Set(
    Object.keys(config.api.headers ?? {}).map((name) => name.toLowerCase()),
  );
  // A key in the query, or in a cookie, is in none of the headers named here.
  for (const { ref } of credentialEntries(config.credentials))
    if (
      ref.type !== QUERY_CREDENTIALS &&
      ref.type !== COOKIE_CREDENTIALS &&
      ref.type !== LOGIN_CREDENTIALS &&
      ref.type !== "header"
    )
      sent.add("authorization");
  for (const { to } of credentialTargets(config.credentials)) {
    if (to.type === "header") sent.add(to.header.toLowerCase());
    if (to.type === "bearer") sent.add("authorization");
  }

  const groups = new Map<
    string,
    { needed: readonly string[]; missing: readonly string[]; ids: string[] }
  >();
  for (const { operation } of catalog.tools) {
    if (!isHttpOperation(operation)) continue;
    const found = closest(operation.documentedSecurity ?? [], sent);
    if (found === undefined) continue;
    const key = JSON.stringify([found.needed, found.missing]);
    const group = groups.get(key);
    if (group === undefined)
      groups.set(key, { ...found, ids: [operation.operationId] });
    else group.ids.push(operation.operationId);
  }

  return [...groups.values()].map(({ needed, missing, ids }) => {
    const named = ids.slice(0, MAX_NAMED_OPERATIONS).map((id) => quote(id));
    const more = ids.length - named.length;
    const one = ids.length === 1;
    const plain = missing.filter((n) => n.toLowerCase() !== "authorization");
    const advice = [
      ...(plain.length > 0
        ? [
            `add ${plain.join(", ")} under api.headers if the value is not a secret (a secret goes in credentials, which can be a list)`,
          ]
        : []),
      ...(plain.length < missing.length
        ? ["Authorization is sent by a credentials section"]
        : []),
    ];
    return (
      `operation${one ? "" : "s"} ${named.join(", ")}${more > 0 ? ` and ${more} more` : ""} ` +
      `need${one ? "s" : ""} the headers ${needed.join(" and ")} together, as the OpenAPI document describes ${one ? "it" : "them"}, ` +
      `and the configuration does not send ${missing.join(" or ")}: ${advice.join("; ")}`
    );
  });
}

/**
 * The alternative the configuration comes closest to, when it needs several
 * headers and one is not sent. Undefined when an alternative is met, and when
 * one that needs a single header is closer.
 */
function closest(
  alternatives: readonly SecurityAlternative[],
  sent: ReadonlySet<string>,
): { needed: readonly string[]; missing: readonly string[] } | undefined {
  let best:
    | { needed: readonly string[]; missing: readonly string[]; gap: number }
    | undefined;
  for (const { headers, other } of alternatives) {
    const missing = headers.filter((name) => !sent.has(name.toLowerCase()));
    const gap = missing.length + (other ? 1 : 0);
    if (gap === 0) return undefined;
    if (
      best === undefined ||
      gap < best.gap ||
      (gap === best.gap && headers.length > best.needed.length)
    )
      best = { needed: headers, missing, gap };
  }
  return best !== undefined && best.needed.length > 1 && best.missing.length > 0
    ? best
    : undefined;
}
