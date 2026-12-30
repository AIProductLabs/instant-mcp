// What `refresh` says when a WSDL changed (specs/271-soap-wsdl, "The other
// files"): for each listed operation, what the change does to it. Meaning is
// compared, not text. Changes of other operations are counted.
import { requiredPaths } from "./input-schema.js";
import type { UsableSoapOperation, WsdlService } from "./wsdl.js";

/** What changed for one listed operation. Only an affected one is reported. */
export interface SoapOperationChange {
  readonly operationId: string;
  /** False when the operation is gone or cannot be used any more. */
  readonly usable: boolean;
  /**
   * Whether it could be used before; absent when that is not known. When it
   * could not, all of it is new and counts as changed.
   */
  readonly wasUsable?: boolean;
  /** Why it cannot be used. */
  readonly problem?: string;
  /** Fields that must be given now and did not have to be. */
  readonly newRequired: readonly string[];
  readonly inputChanged: boolean;
  readonly answerChanged: boolean;
  readonly actionChanged: boolean;
}

export interface SoapChanges {
  readonly operations: readonly SoapOperationChange[];
  /** Operations that are not listed. */
  readonly other: {
    readonly added: number;
    readonly removed: number;
    readonly changed: number;
  };
}

const differs = (a: UsableSoapOperation, b: UsableSoapOperation) => ({
  inputChanged:
    a.inputShape !== b.inputShape ||
    a.element.namespace !== b.element.namespace ||
    a.element.name !== b.element.name,
  answerChanged: a.answerShape !== b.answerShape,
  actionChanged: a.action !== b.action,
});

/**
 * Compare a service with what it was. `before` is absent when the local
 * snapshot cannot be read: then only whether each operation can be used is
 * known.
 */
export function compareServices(
  before: WsdlService | undefined,
  now: WsdlService,
  listed: ReadonlySet<string>,
): SoapChanges {
  const old = new Map(before?.operations.map((op) => [op.name, op]));
  const next = new Map(now.operations.map((op) => [op.name, op]));
  const rules = new Map(now.unusable.map((op) => [op.name, op.rule]));
  const operations: SoapOperationChange[] = [];
  for (const name of [...listed].sort()) {
    const is = next.get(name);
    const was = old.get(name);
    const wasUsable =
      before === undefined ? {} : { wasUsable: was !== undefined };
    if (is === undefined) {
      operations.push({
        operationId: name,
        usable: false,
        ...wasUsable,
        problem: rules.get(name) ?? "it is gone from the WSDL",
        newRequired: [],
        inputChanged: false,
        answerChanged: false,
        actionChanged: false,
      });
      continue;
    }
    if (before === undefined) continue;
    if (was === undefined) {
      operations.push({
        operationId: name,
        usable: true,
        ...wasUsable,
        newRequired: [...requiredPaths(is.inputSchema)],
        inputChanged: true,
        answerChanged: true,
        actionChanged: true,
      });
      continue;
    }
    const change = differs(was, is);
    if (!Object.values(change).includes(true)) continue;
    const required = requiredPaths(was.inputSchema);
    operations.push({
      operationId: name,
      usable: true,
      ...wasUsable,
      newRequired: [...requiredPaths(is.inputSchema)].filter(
        (path) => !required.has(path),
      ),
      ...change,
    });
  }
  const names = (service: WsdlService | undefined) =>
    new Set(
      [...(service?.operations ?? []), ...(service?.unusable ?? [])]
        .map(({ name }) => name)
        .filter((name) => !listed.has(name)),
    );
  const [had, has] = [names(before), names(now)];
  return {
    operations,
    other: {
      added: [...has].filter((name) => !had.has(name)).length,
      removed: [...had].filter((name) => !has.has(name)).length,
      changed: [...has].filter((name) => {
        const [a, b] = [old.get(name), next.get(name)];
        return (
          had.has(name) &&
          (a === undefined || b === undefined
            ? a !== b
            : Object.values(differs(a, b)).includes(true))
        );
      }).length,
    },
  };
}
