// Authorization policy boundary (see docs/architecture.md, "Provider
// boundaries" -> "Authorization policy"). Runtime policy is authoritative:
// the catalog uses it to decide which tools exist, and the invocation path
// must check it again before every upstream call. Tool annotations are only
// hints and are never consulted here.
import type { OperationPolicy } from "../config/index.js";
import type { NormalizedOperation } from "../openapi/index.js";
import { quote } from "../openapi/sanitize.js";

/** The facts about an operation that policy decisions depend on. */
export type PolicySubject = Pick<
  NormalizedOperation,
  "operationId" | "isWrite"
>;

export type PolicyDenialReason = "not-allowlisted" | "write-not-allowed";

export type PolicyDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: PolicyDenialReason };

/** Small internal boundary: decides whether an operation may be exposed and invoked. */
export interface PolicyProvider {
  evaluate(operation: PolicySubject): PolicyDecision;
}

/** Raised when an invocation is refused by policy. The message names the operation and rule only. */
export class PolicyDeniedError extends Error {
  override readonly name = "PolicyDeniedError";
  constructor(
    readonly operationId: string,
    readonly reason: PolicyDenialReason,
  ) {
    super(
      reason === "not-allowlisted"
        ? `operation ${quote(operationId)} is not allowed by configuration`
        : `operation ${quote(operationId)} is a write and allowWrite is not enabled for it`,
    );
  }
}

const ALLOWED: PolicyDecision = Object.freeze({ allowed: true });

/**
 * Default policy: the configured per-operation allowlist. Operations not in
 * the allowlist are denied; write operations are denied unless their entry
 * sets `allowWrite: true`.
 */
export class AllowlistPolicyProvider implements PolicyProvider {
  readonly #operations: ReadonlyMap<string, OperationPolicy>;

  constructor(operations: ReadonlyMap<string, OperationPolicy>) {
    // Copy so later mutation of the caller's map cannot widen policy.
    this.#operations = new Map(operations);
  }

  evaluate(operation: PolicySubject): PolicyDecision {
    const entry = this.#operations.get(operation.operationId);
    if (entry === undefined)
      return { allowed: false, reason: "not-allowlisted" };
    // Anything other than an explicit `true` keeps writes off.
    if (operation.isWrite !== false && entry.allowWrite !== true)
      return { allowed: false, reason: "write-not-allowed" };
    return ALLOWED;
  }
}

/** Invocation-time check: throws `PolicyDeniedError` unless policy allows the operation. */
export function authorizeInvocation(
  policy: PolicyProvider,
  operation: PolicySubject,
): void {
  const decision = policy.evaluate(operation);
  if (!decision.allowed)
    throw new PolicyDeniedError(operation.operationId, decision.reason);
}
