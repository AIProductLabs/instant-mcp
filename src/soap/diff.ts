// What `refresh` says when a WSDL changed (specs/271-soap-wsdl, "The other
// files"): for each listed operation, what the change does to it. Meaning is
// compared, not text. Changes of other operations are counted.
import { NO_SOAP_HEADERS, type SentSoapHeaders } from "../config/index.js";
import { quote } from "../openapi/sanitize.js";
import { HeaderPlanner, isSent } from "./headers.js";
import { requiredPaths, Shapes } from "./input-schema.js";
import { elementsOf, type Particle, type TypeModel } from "./schemas.js";
import { keyOf } from "./tree.js";
import { WSSE_NS } from "./username-token.js";
import type { UsableSoapOperation, WsdlService } from "./wsdl.js";

const SECURITY = keyOf({ ns: WSSE_NS, local: "Security" });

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
  /** Whether the binding asks for other headers. */
  readonly headersChanged: boolean;
  /** Headers it asks for now and did not before, and that are not sent. */
  readonly newHeaders: readonly string[];
}

/** What a part of the WSDL was, and what it is now. */
export interface SoapChange<T> {
  readonly old: T;
  readonly new: T;
}

export interface SoapChanges {
  readonly operations: readonly SoapOperationChange[];
  /** Operations that are not listed. */
  readonly other: {
    readonly added: number;
    readonly removed: number;
    readonly changed: number;
  };
  /** The address in the WSDL, which calls do not go to; null when not changed. */
  readonly address: SoapChange<string | null> | null;
  /**
   * What the policies ask for that is not supported; null when no policy
   * changed. The two are equal when what changed is something else in them.
   */
  readonly policies: SoapChange<readonly string[]> | null;
  /**
   * Types and elements that may stand in place of one a listed operation
   * offers, and could not before. They are never offered.
   */
  readonly newSubstitutes: readonly {
    readonly operationId: string;
    readonly names: readonly string[];
  }[];
}

/** The headers of one reading of a service that the configuration sends. */
class SentHeaders {
  readonly #sent: SentSoapHeaders;
  readonly #shapes = new Map<string, string>();
  readonly #faults = new Map<string, readonly string[]>();

  constructor(sent: SentSoapHeaders) {
    this.#sent = sent;
  }

  /** What the headers of an operation are: their names, and what those sent hold. */
  shapeOf({ headers, headerNames }: UsableSoapOperation): string {
    const key = headerNames.join("\n");
    let shape = this.#shapes.get(key);
    if (shape === undefined) {
      // That of WS-Security is written without the schemas.
      const parts = headers
        .filter((header) => !header.security && isSent(this.#sent, header))
        .map((header) => header.part());
      const shapes = new Shapes(
        parts.flatMap((part) => (part.kind === "refused" ? [] : [part])),
      );
      shape = [
        key,
        ...parts
          .map((part) =>
            part.kind === "refused"
              ? `${part.name} ${part.reason}`
              : `${keyOf({ ns: part.ns, local: part.name })} ${shapes.of(part) ?? "too many parts"}`,
          )
          .sort(),
      ].join("\n");
      this.#shapes.set(key, shape);
    }
    return shape;
  }

  /** Why the configured headers cannot be sent with an operation. */
  faultsOf({ headers, headerNames }: UsableSoapOperation): readonly string[] {
    const key = headerNames.join("\n");
    let faults = this.#faults.get(key);
    if (faults === undefined) {
      const planner = new HeaderPlanner(this.#sent);
      planner.plan(headers);
      faults = planner.faults;
      this.#faults.set(key, faults);
    }
    return faults;
  }
}

const differs = (
  a: UsableSoapOperation,
  b: UsableSoapOperation,
  before: SentHeaders,
  now: SentHeaders,
) => ({
  inputChanged:
    a.inputShape !== b.inputShape ||
    a.element.namespace !== b.element.namespace ||
    a.element.name !== b.element.name,
  answerChanged: a.answerShape !== b.answerShape,
  actionChanged: a.action !== b.action,
  headersChanged: before.shapeOf(a) !== now.shapeOf(b),
});

/**
 * What may stand in place of the types and elements an operation offers, as
 * `Dog in place of Pet`. Only those the input is said to offer as themselves
 * are looked at.
 */
function substitutesOf({
  messages,
  notes,
}: UsableSoapOperation): ReadonlySet<string> {
  const names = new Set<string>();
  const offered = new Set(notes.asThemselves);
  const collect = <T>(
    of: string,
    first: readonly T[],
    next: (item: T) => readonly T[],
    nameOf: (item: T) => string | undefined,
  ) => {
    const seen = new Set(first);
    for (const item of seen) {
      const name = nameOf(item);
      if (name !== undefined) names.add(`${name} in place of ${of}`);
      for (const other of next(item)) seen.add(other);
    }
  };
  const types = new Set<TypeModel>();
  const visit = (part: Particle) => {
    if (part.kind !== "element") return;
    types.add(part.type());
    if (part.head && offered.has(part.name))
      collect<Particle>(
        part.name,
        part.instead?.() ?? [],
        (p) => (p.kind === "group" ? [] : (p.instead?.() ?? [])),
        (p) => (p.kind === "element" ? p.name : undefined),
      );
  };
  visit(messages.request);
  for (const type of types) {
    if (type.kind !== "complex") continue;
    if (type.derived && type.name !== undefined && offered.has(type.name))
      collect<TypeModel>(
        type.name,
        type.derivations(),
        (t) => (t.kind === "simple" ? [] : (t.derivations?.() ?? [])),
        (t) => (t.kind === "complex" && !t.abstract ? t.name : undefined),
      );
    elementsOf(type.content).forEach(visit);
  }
  return names;
}

/**
 * Whether a policy says something else or is attached elsewhere. Of the
 * operations only those in both count, unless one asks for something new.
 */
function policiesDiffer(before: WsdlService, now: WsdlService): boolean {
  const [a, b] = [before.policyShape, now.policyShape];
  const names = ({ operations, unusable }: WsdlService) =>
    [...operations, ...unusable].map(({ name }) => name);
  const had = new Set(names(before));
  return (
    a.service !== b.service ||
    before.policies.join() !== now.policies.join() ||
    names(now).some(
      (name) =>
        had.has(name) && a.operations.get(name) !== b.operations.get(name),
    )
  );
}

/**
 * The headers of an operation that another reading of it does not ask for,
 * without those that are sent.
 */
const headersBeside = (
  is: UsableSoapOperation,
  was: UsableSoapOperation | undefined,
  sent: SentSoapHeaders,
): string[] => {
  const had = new Set(was?.headerNames);
  return is.headerNames
    .filter((key) => !had.has(key))
    .map((key) => ({
      name: key.replace(/^.*\}/s, ""),
      security: key === SECURITY,
    }))
    .filter((header) => !isSent(sent, header))
    .map(({ name }) => name);
};

/**
 * Compare a service with what it was. `before` is absent when the local
 * snapshot cannot be read: then only whether each operation can be used is
 * known. `sent`: the headers the configuration sends.
 */
export function compareServices(
  before: WsdlService | undefined,
  now: WsdlService,
  listed: ReadonlySet<string>,
  sent: SentSoapHeaders = NO_SOAP_HEADERS,
): SoapChanges {
  const old = new Map(before?.operations.map((op) => [op.name, op]));
  const next = new Map(now.operations.map((op) => [op.name, op]));
  const rules = new Map(now.unusable.map((op) => [op.name, op.rule]));
  const [hadSent, hasSent] = [new SentHeaders(sent), new SentHeaders(sent)];
  // A configured header that no listed operation asks for stops startup too.
  const planner = new HeaderPlanner(sent);
  for (const name of listed) planner.plan(next.get(name)?.headers ?? []);
  const { unasked } = planner;
  const operations: SoapOperationChange[] = [];
  const newSubstitutes: { operationId: string; names: string[] }[] = [];
  for (const name of [...listed].sort()) {
    const is = next.get(name);
    const was = old.get(name);
    const wasUsable =
      before === undefined
        ? {}
        : {
            wasUsable: was !== undefined && hadSent.faultsOf(was).length === 0,
          };
    const lost = unasked.filter(
      (header) =>
        before === undefined || was?.headers.some((h) => h.name === header),
    );
    const problem =
      is === undefined
        ? (rules.get(name) ?? "it is gone from the WSDL")
        : [
            ...hasSent.faultsOf(is),
            ...lost.map(
              (header) =>
                `the SOAP header ${quote(header)} is configured, and no listed operation asks for it`,
            ),
          ].join("; ");
    if (is === undefined || problem !== "") {
      operations.push({
        operationId: name,
        usable: false,
        ...wasUsable,
        problem,
        newRequired: [],
        inputChanged: false,
        answerChanged: false,
        actionChanged: false,
        headersChanged: false,
        newHeaders: [],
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
        headersChanged: true,
        newHeaders: headersBeside(is, undefined, sent),
      });
      continue;
    }
    const had = substitutesOf(was);
    const names = [...substitutesOf(is)].filter((n) => !had.has(n)).sort();
    if (names.length > 0) newSubstitutes.push({ operationId: name, names });
    const change = differs(was, is, hadSent, hasSent);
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
      newHeaders: headersBeside(is, was, sent),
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
            : Object.values(differs(a, b, hadSent, hasSent)).includes(true))
        );
      }).length,
    },
    address:
      before === undefined || before.address === now.address
        ? null
        : { old: before.address ?? null, new: now.address ?? null },
    policies:
      before === undefined || !policiesDiffer(before, now)
        ? null
        : { old: before.policies, new: now.policies },
    newSubstitutes,
  };
}
