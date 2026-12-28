import type { ToolCatalog } from "../catalog/index.js";
import {
  credentialParameter,
  QUERY_CREDENTIAL_RISK,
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
  const parameter = credentialParameter(config.credentials);
  return parameter === undefined
    ? undefined
    : `the key is in the URL of every request, as the query parameter ${parameter}: ${QUERY_CREDENTIAL_RISK}. If the API accepts it in a header, use credentials.type: header or bearer`;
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
  if (config.api.mcp !== undefined || config.api.graphql !== undefined)
    return [];
  const { credentials } = config;
  const sent = new Set(
    Object.keys(config.api.headers ?? {}).map((name) => name.toLowerCase()),
  );
  // A key in the query is in no header.
  if (credentials !== undefined && credentials.type !== QUERY_CREDENTIALS)
    sent.add(
      credentials.type === "header"
        ? credentials.header.toLowerCase()
        : "authorization",
    );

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
            `add ${plain.join(", ")} under api.headers if the value is not a secret (a secret goes in credentials, which sends one)`,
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
