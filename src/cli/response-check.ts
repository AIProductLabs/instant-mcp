import type { RuntimeConfig } from "../config/index.js";
import {
  matchResponsePath,
  type ApiDescription,
  type Operation,
} from "../openapi/index.js";
import { quote } from "../openapi/sanitize.js";
import { parsePath } from "../response/index.js";

/**
 * One warning for each `select` or `omit` path that cannot match the
 * successful JSON response the description documents for its operation. An
 * operation whose response is not described, or not described far enough to
 * tell, gives no warning; so does an operation of the `mcp` kind, for which
 * no description documents a response.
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
      operation === undefined || operation.kind === "mcp"
        ? undefined
        : operation.documentedResponse;
    if (policy.response === undefined || documented === undefined) continue;
    for (const list of ["select", "omit"] as const) {
      (policy.response[list] ?? []).forEach((path, index) => {
        const parsed = parsePath(path);
        if (!parsed.ok) return;
        if (matchResponsePath(documented, parsed.steps) !== "miss") return;
        warnings.push(
          `operations.${operationKey(id)}.response.${list}[${index}]: path ${quote(path)} matches nothing in the response the OpenAPI document describes for this operation; check its spelling`,
        );
      });
    }
  }
  return warnings;
}

function operationKey(id: string): string {
  return /^[A-Za-z_$][\w$]*$/.test(id) ? id : `[${JSON.stringify(id)}]`;
}
