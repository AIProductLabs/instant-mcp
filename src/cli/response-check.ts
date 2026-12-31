import type { RuntimeConfig } from "../config/index.js";
import {
  isGraphqlOperation,
  isHttpOperation,
  isMcpOperation,
  isSoapOperation,
  matchResponsePath,
  type ApiDescription,
  type Operation,
  type SoapOperation,
} from "../openapi/index.js";
import type { Json } from "../openapi/refs.js";
import { quote } from "../openapi/sanitize.js";
import { parsePath, type PathStep } from "../response/index.js";

/**
 * One warning for each `select`, `omit`, `wait.state` or `continuesIn` path that cannot match the
 * successful JSON response the description documents for its operation. An
 * operation with `xmlToJson` or `stream` gives none: its paths are those of
 * the XML, or of the list of items. An
 * operation whose response is not described, or not described far enough to
 * tell, gives no warning. For an operation of the `mcp` kind the description
 * of a result is the output schema of the pinned definition, when it has
 * one: it describes the structured content, which is what is shaped. For
 * an operation of the `graphql` kind it is what the operation selects, the
 * keys of its `data`, which is what is shaped. For one of the `soap` kind
 * `soapPaths` reads the schemas of the WSDL; without it there is no warning.
 */
export function responsePathWarnings(
  config: RuntimeConfig,
  description: ApiDescription<Operation>,
  soapPaths?: (operation: SoapOperation, steps: readonly PathStep[]) => boolean,
): string[] {
  const byId = new Map(
    description.operations.map((op) => [op.operationId, op]),
  );
  const warnings: string[] = [];
  for (const [id, policy] of config.operations) {
    const operation = byId.get(id);
    const documented =
      operation === undefined
        ? undefined
        : isHttpOperation(operation)
          ? operation.documentedResponse
          : isMcpOperation(operation) &&
              typeof operation.outputSchema === "object"
            ? {
                document: operation.outputSchema as Json,
                schemas: [operation.outputSchema as Json],
              }
            : // A GraphQL operation's paths start inside `data`.
              isGraphqlOperation(operation) &&
                typeof operation.dataSchema === "object"
              ? {
                  document: operation.dataSchema as Json,
                  schemas: [operation.dataSchema as Json],
                }
              : undefined;
    const where =
      operation?.kind === "mcp"
        ? "the output schema the MCP server gives for this tool"
        : operation?.kind === "graphql"
          ? "the data this GraphQL operation selects"
          : operation?.kind === "soap"
            ? "the answer the WSDL describes for this operation"
            : "the response the OpenAPI document describes for this operation";
    const isMiss =
      operation !== undefined && isSoapOperation(operation)
        ? soapPaths &&
          ((steps: readonly PathStep[]) => !soapPaths(operation, steps))
        : documented &&
          ((steps: readonly PathStep[]) =>
            matchResponsePath(documented, steps) === "miss");
    if (isMiss === undefined) continue;
    // The paths are those of the converted XML, which starts at the root
    // element. What the description says of the JSON is not that.
    if (policy.response?.xmlToJson === true) continue;
    const state = policy.wait?.state;
    const field = state === undefined ? undefined : parsePath(state);
    if (state !== undefined && field?.ok === true && isMiss(field.steps))
      warnings.push(
        `operations.${operationKey(id)}.wait.state: path ${quote(state)} matches nothing in ${where}; check its spelling`,
      );
    const next = policy.continuesIn;
    for (const [at, from] of [
      ...[...(next?.arguments ?? [])].map(
        ([name, one]) => [`arguments.${operationKey(name)}`, one] as const,
      ),
      ["address", next?.address] as const,
    ]) {
      const read = from?.json === undefined ? undefined : parsePath(from.json);
      if (read?.ok === true && isMiss(read.steps))
        warnings.push(
          `operations.${operationKey(id)}.continuesIn.${at}.json: path ${quote(from?.json)} matches nothing in ${where}; check its spelling`,
        );
    }
    if (policy.response === undefined) continue;
    // Nor of a stream: its paths are those of the list of items.
    if (policy.response.stream !== undefined) continue;
    for (const list of ["select", "omit"] as const) {
      (policy.response[list] ?? []).forEach((path, index) => {
        const parsed = parsePath(path);
        if (!parsed.ok) return;
        if (!isMiss(parsed.steps)) return;
        warnings.push(
          `operations.${operationKey(id)}.response.${list}[${index}]: path ${quote(path)} matches nothing in ${where}; check its spelling`,
        );
      });
    }
  }
  return warnings;
}

/**
 * What `validate` says of calls described by hand: a tool without a
 * description, and response paths nothing can be compared with.
 */
export function describedCallWarnings(
  config: RuntimeConfig,
): { readonly code: string; readonly message: string }[] {
  return [...config.operations].flatMap(([id, policy]) => {
    const { request, response, description } = policy;
    if (request === undefined) return [];
    const at = `operations.${operationKey(id)}`;
    return [
      ...(description === undefined
        ? [
            {
              code: "operation-not-described",
              message: `${at} has no description, so the agent is told only "${request.method} ${request.path}"; say what the call does and when to use it`,
            },
          ]
        : []),
      ...(response?.select !== undefined || response?.omit !== undefined
        ? [
            {
              code: "response-path-unchecked",
              message: `${at}.response: the paths cannot be checked, because nothing describes the response of a call described by hand; call the tool once and look at what it returns`,
            },
          ]
        : []),
    ];
  });
}

function operationKey(id: string): string {
  return /^[A-Za-z_$][\w$]*$/.test(id) ? id : `[${JSON.stringify(id)}]`;
}
