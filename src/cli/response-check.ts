import type { RuntimeConfig } from "../config/index.js";
import {
  isGraphqlOperation,
  isHttpOperation,
  isMcpOperation,
  matchResponsePath,
  type ApiDescription,
  type Operation,
} from "../openapi/index.js";
import type { Json } from "../openapi/refs.js";
import { quote } from "../openapi/sanitize.js";
import { parsePath } from "../response/index.js";

/**
 * One warning for each `select` or `omit` path that cannot match the
 * successful JSON response the description documents for its operation. An
 * operation whose response is not described, or not described far enough to
 * tell, gives no warning. For an operation of the `mcp` kind the description
 * of a result is the output schema of the pinned definition, when it has
 * one: it describes the structured content, which is what is shaped. For
 * an operation of the `graphql` kind it is what the operation selects, the
 * keys of its `data`, which is what is shaped.
 */
export function responsePathWarnings(
  config: RuntimeConfig,
  description: ApiDescription<Operation>,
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
          : "the response the OpenAPI document describes for this operation";
    if (policy.response === undefined || documented === undefined) continue;
    for (const list of ["select", "omit"] as const) {
      (policy.response[list] ?? []).forEach((path, index) => {
        const parsed = parsePath(path);
        if (!parsed.ok) return;
        if (matchResponsePath(documented, parsed.steps) !== "miss") return;
        warnings.push(
          `operations.${operationKey(id)}.response.${list}[${index}]: path ${quote(path)} matches nothing in ${where}; check its spelling`,
        );
      });
    }
  }
  return warnings;
}

function operationKey(id: string): string {
  return /^[A-Za-z_$][\w$]*$/.test(id) ? id : `[${JSON.stringify(id)}]`;
}
