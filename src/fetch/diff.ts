import type { ApiDescription, NormalizedOperation } from "../openapi/index.js";

export interface OperationRef {
  readonly operationId: string;
  readonly method: string;
  readonly pathTemplate: string;
}

export interface OperationChange {
  readonly operationId: string;
  readonly before: OperationRef;
  readonly after: OperationRef;
}

export interface AffectedOperation {
  readonly operationId: string;
  readonly effect: "removed" | "changed";
  /** Set when `effect` is `changed`. */
  readonly change?: OperationChange;
  /**
   * Set when the allowlist names the operation by a made id and the new
   * description gives it an operationId of its own: that operationId.
   */
  readonly newOperationId?: string;
}

export interface DescriptionDiff {
  readonly added: readonly OperationRef[];
  readonly removed: readonly OperationRef[];
  /** Same operationId, different method or path. */
  readonly changed: readonly OperationChange[];
  /** Allowlisted operationIds that were removed or changed. */
  readonly affected: readonly AffectedOperation[];
}

const ref = (op: NormalizedOperation): OperationRef => ({
  operationId: op.operationId,
  method: op.method,
  pathTemplate: op.pathTemplate,
});

const byId = (a: OperationRef, b: OperationRef) =>
  a.operationId < b.operationId ? -1 : a.operationId > b.operationId ? 1 : 0;

/**
 * Compare two descriptions by operationId. Only the things that decide which
 * request an allowlist entry makes are compared: presence, method, and path.
 */
export function diffDescriptions(
  before: ApiDescription,
  after: ApiDescription,
  allowlist: Iterable<string>,
): DescriptionDiff {
  const old = new Map(before.operations.map((op) => [op.operationId, op]));
  const next = new Map(after.operations.map((op) => [op.operationId, op]));

  const added: OperationRef[] = [];
  const removed: OperationRef[] = [];
  const changed: OperationChange[] = [];
  for (const [id, op] of next) {
    const prior = old.get(id);
    if (prior === undefined) added.push(ref(op));
    else if (
      prior.method !== op.method ||
      prior.pathTemplate !== op.pathTemplate
    )
      changed.push({ operationId: id, before: ref(prior), after: ref(op) });
  }
  for (const [id, op] of old) {
    if (!next.has(id)) removed.push(ref(op));
  }
  added.sort(byId);
  removed.sort(byId);
  changed.sort((a, b) => byId(a.before, b.before));

  const removedIds = new Set(removed.map((op) => op.operationId));
  const changedById = new Map(changed.map((c) => [c.operationId, c]));
  const endpoint = (op: NormalizedOperation) =>
    `${op.method} ${op.pathTemplate}`;
  const nextByEndpoint = new Map(
    after.operations.map((op) => [endpoint(op), op]),
  );
  const named = (id: string): Pick<AffectedOperation, "newOperationId"> => {
    const prior = old.get(id);
    if (prior?.madeId !== true) return {};
    const now = nextByEndpoint.get(endpoint(prior));
    return now === undefined ? {} : { newOperationId: now.operationId };
  };
  const affected: AffectedOperation[] = [];
  for (const id of allowlist) {
    const change = changedById.get(id);
    if (removedIds.has(id))
      affected.push({ operationId: id, effect: "removed", ...named(id) });
    else if (change !== undefined)
      affected.push({
        operationId: id,
        effect: "changed",
        change,
        ...named(id),
      });
  }
  return { added, removed, changed, affected };
}
