// The SOAP headers a service has of its own (specs/305-soap-headers): which
// elements the configuration fills, found in the schemas of the WSDL when the
// snapshot is loaded, and the header blocks of one request. Names and
// namespaces come from the snapshot, and values from the configuration and
// the credentials. Nothing here is given an argument of a call.
import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import type { SentSoapHeaders } from "../config/index.js";
import { ArgumentError } from "../executor/argument-error.js";
import { setOwn } from "../executor/own.js";
import { quote } from "../openapi/sanitize.js";
import { UNKNOWN_VALUE, writeBody } from "./envelope.js";
import { Usability } from "./input-schema.js";
import type { ElementPart, Particle, TypeModel } from "./schemas.js";
import {
  jsonValue,
  limitProblem,
  simpleSchema,
  type SimpleType,
} from "./simple.js";
import type { SoapHeader } from "./wsdl.js";

/** Most names one message lists. */
const MAX_NAMED = 10;

/** A header that cannot be written. The message never has a secret in it. */
export class SoapHeaderError extends Error {
  override readonly name = "SoapHeaderError";
}

export interface WrittenHeader {
  readonly xml: string;
  /** The secret values as they were written, which can differ from the credential's. */
  readonly secrets: readonly string[];
}

/** One header of an operation, ready to be written for each request. */
export interface HeaderBlock {
  /**
   * `secrets`: the value of each `soap-header` credential, by its path.
   * Throws {@link SoapHeaderError}.
   */
  write(secrets: Readonly<Record<string, string>>): WrittenHeader;
}

/** The name of the header a path starts with. */
const headerOf = (path: string): string => path.split("/", 1)[0] ?? "";

/** Whether the configuration sends a header a binding asks for. */
export function isSent(
  sent: SentSoapHeaders,
  { name, security }: Pick<SoapHeader, "name" | "security">,
): boolean {
  if (security) return sent.usernameToken;
  return [...Object.keys(sent.fixed), ...sent.secret].some(
    (path) => headerOf(path) === name,
  );
}

/** The place of a value, as the writer of a body finds its fields. */
interface Place {
  readonly path: string;
  readonly steps: readonly { readonly field: string; readonly list: boolean }[];
  readonly type: SimpleType;
  /** The one value the WSDL allows. */
  readonly only?: string;
}

const some = (names: readonly string[]) =>
  names.slice(0, MAX_NAMED).map(quote).join(", ") +
  (names.length > MAX_NAMED ? ` and ${names.length - MAX_NAMED} more` : "");

/**
 * The elements of a particle, each with the group around it that cannot be
 * given, if there is one. The input of an operation leaves such a group out;
 * the writer of a body would write it without the part that has no form.
 */
function placesIn(
  part: Particle | undefined,
  usability: Usability,
  blocked?: Particle,
): { part: ElementPart; blocked: Particle | undefined }[] {
  if (part === undefined || part.kind === "refused") return [];
  if (part.kind === "element") return [{ part, blocked }];
  const around = blocked ?? (usability.fits(part) ? undefined : part);
  return part.items.flatMap((item) => placesIn(item, usability, around));
}

/** What can be named inside a type. */
function insideOf(type: TypeModel, usability: Usability): string[] {
  if (type.kind !== "complex") return [];
  return [
    ...placesIn(type.content, usability).flatMap(({ part, blocked }) =>
      part.field !== undefined && blocked === undefined ? [part.field] : [],
    ),
    ...(type.text !== undefined ? ["value"] : []),
    ...type.attributes.flatMap((a) =>
      a.field !== undefined && a.refused === undefined ? [a.field] : [],
    ),
  ];
}

/** Find what a path names. Throws {@link SoapHeaderError}. */
function locate(root: ElementPart, path: string, usability: Usability): Place {
  const [, ...names] = path.split("/");
  const steps: { field: string; list: boolean }[] = [];
  let part = root;
  let type = part.type();
  const usable = () => {
    if (!usability.usable(type))
      throw new SoapHeaderError(
        `${quote(path)} cannot be sent: ${usability.why(type)}`,
      );
  };
  const found = (of: SimpleType, only: string | undefined): Place => ({
    path,
    steps,
    type: of,
    ...(only !== undefined && { only }),
  });
  usable();
  for (const [index, name] of names.entries()) {
    const last = index === names.length - 1;
    if (type.kind === "complex") {
      const inner = placesIn(type.content, usability).find(
        (p) => p.part.field === name && p.part.max > 0,
      );
      if (inner !== undefined) {
        if (inner.blocked !== undefined)
          throw new SoapHeaderError(
            `${quote(path)} cannot be sent: ${quote(name)} comes only with a part that cannot be given: ${usability.whyNot(inner.blocked)}`,
          );
        part = inner.part;
        type = part.type();
        usable();
        // The writer of a body leaves this to the input schema.
        if (part.min > 1)
          throw new SoapHeaderError(
            `${quote(path)} cannot be sent: the WSDL requires ${quote(name)} at least ${part.min} times, and a header has it once`,
          );
        steps.push({ field: name, list: part.max > 1 });
        continue;
      }
      if (last && type.text !== undefined && name === "value") {
        steps.push({ field: name, list: false });
        return found(type.text, part.fixed);
      }
      const attribute = type.attributes.find(
        (a) => a.field === name && a.refused === undefined,
      );
      if (last && attribute?.type !== undefined) {
        steps.push({ field: name, list: false });
        return found(attribute.type, attribute.fixed);
      }
    }
    const inside = insideOf(type, usability);
    throw new SoapHeaderError(
      `${quote(path)}: ${quote(part.name)} has no ${quote(name)} that can be given${inside.length === 0 ? "" : `; it has ${some(inside)}`}`,
    );
  }
  if (type.kind === "simple") {
    // The writer takes the text of a root element as `value`.
    if (names.length === 0) steps.push({ field: "value", list: false });
    return found(type, part.fixed);
  }
  const inside = insideOf(type, usability);
  throw new SoapHeaderError(
    `${quote(path)} is not one value${inside.length === 0 ? "" : `; add a part of it to the path, one of ${some(inside)}`}`,
  );
}

const ajv = new Ajv2020({
  strict: false,
  validateFormats: false,
  addUsedSchema: false,
  logger: false,
});
const validators = new WeakMap<SimpleType, ValidateFunction>();

/** A text as a value of a type; undefined when it is not one. */
function typed(type: SimpleType, text: string): unknown {
  const value = jsonValue(type, text);
  if (value === undefined || limitProblem(type, value) !== undefined)
    return undefined;
  let validate = validators.get(type);
  if (validate === undefined) {
    validate = ajv.compile(simpleSchema(type));
    validators.set(type, validate);
  }
  return validate(value) ? value : undefined;
}

type Fields = Record<string, unknown>;

/** Put a value in its place. A part that may repeat is written once. */
function put(fields: Fields, { steps }: Place, value: unknown): void {
  let at = fields;
  for (const [index, { field, list }] of steps.entries()) {
    if (index === steps.length - 1) {
      setOwn(at, field, list ? [value] : value);
      return;
    }
    const known = Object.hasOwn(at, field) ? at[field] : undefined;
    let next = (Array.isArray(known) ? known[0] : known) as Fields | undefined;
    if (next === undefined) {
      next = {};
      setOwn<unknown>(at, field, list ? [next] : next);
    }
    at = next;
  }
}

function blockOf(
  root: ElementPart,
  fixed: readonly (readonly [Place, unknown])[],
  secret: readonly Place[],
): HeaderBlock {
  const write = (values: readonly (readonly [Place, unknown])[]) => {
    const fields: Fields = {};
    for (const [place, value] of values) put(fields, place, value);
    return writeBody(root, fields);
  };
  // What the header must have besides is known now, and not at the first call.
  try {
    write([...fixed, ...secret.map((p) => [p, UNKNOWN_VALUE] as const)]);
  } catch (error) {
    if (!(error instanceof ArgumentError)) throw error;
    throw new SoapHeaderError(
      `the SOAP header ${quote(root.name)} cannot be written: ${error.message.replace(/^arguments /, "it ")}`,
    );
  }
  return {
    write(secrets) {
      const values = secret.map((place) => {
        const text = Object.hasOwn(secrets, place.path)
          ? secrets[place.path]
          : undefined;
        if (text === undefined)
          throw new SoapHeaderError(
            `there is no value for the SOAP header ${quote(place.path)}`,
          );
        const value = typed(place.type, text);
        if (value === undefined)
          throw new SoapHeaderError(
            `the value for the SOAP header ${quote(place.path)} is not one its type in the WSDL allows`,
          );
        return [place, value] as const;
      });
      let xml: string;
      try {
        xml = write([...fixed, ...values]);
      } catch (error) {
        if (!(error instanceof ArgumentError)) throw error;
        // Its own message could quote the value.
        throw new SoapHeaderError(
          `the SOAP header ${quote(root.name)} cannot be written with the values given`,
        );
      }
      return {
        xml,
        secrets: values.map(([, value]) =>
          Array.isArray(value) ? value.join(" ") : String(value),
        ),
      };
    },
  };
}

/** Plans the headers of the listed operations, and collects what is wrong. */
export class HeaderPlanner {
  readonly #sent: SentSoapHeaders;
  /** The paths under each header, the fixed ones first. */
  readonly #paths = new Map<string, string[]>();
  readonly #asked = new Set<string>();
  /** Operations share their headers, and each is planned once. */
  readonly #blocks = new Map<ElementPart, HeaderBlock | undefined>();
  readonly #problems = new Set<string>();

  constructor(sent: SentSoapHeaders) {
    this.#sent = sent;
    for (const path of [...Object.keys(sent.fixed), ...sent.secret]) {
      const name = headerOf(path);
      const paths = this.#paths.get(name);
      if (paths === undefined) this.#paths.set(name, [path]);
      else paths.push(path);
    }
  }

  /** The blocks to send with an operation whose binding asks for `headers`. */
  plan(headers: readonly SoapHeader[]): readonly HeaderBlock[] {
    const roots = new Map<string, ElementPart>();
    for (const header of headers) {
      const { name, security } = header;
      this.#asked.add(name);
      if (!this.#paths.has(name)) continue;
      if (security) {
        this.#problems.add(
          `the SOAP header ${quote(name)} is that of WS-Security; use credentials.type: wss-username`,
        );
        continue;
      }
      const part = header.part();
      if (part.kind === "refused") {
        this.#problems.add(
          `the SOAP header ${quote(name)} cannot be sent: ${part.reason}`,
        );
        continue;
      }
      const other = roots.get(name);
      if (other !== undefined && other !== part) {
        this.#problems.add(
          `an operation asks for two SOAP headers named ${quote(name)}, in different namespaces, so neither can be sent`,
        );
        roots.delete(name);
        break;
      }
      roots.set(name, part);
    }
    return [...roots.values()].flatMap((root) => this.#blockOf(root) ?? []);
  }

  /** What is wrong with the headers that were planned. */
  get faults(): readonly string[] {
    return [...this.#problems];
  }

  /** The configured headers that no planned operation asks for. */
  get unasked(): readonly string[] {
    return [...this.#paths.keys()].filter((n) => !this.#asked.has(n));
  }

  /** What is wrong with the configuration, once every operation is planned. */
  problems(): string[] {
    return [
      ...this.unasked.map(
        (name) =>
          `the SOAP header ${quote(name)} is configured, and no listed operation asks for it${this.#asked.size === 0 ? "" : `; they ask for ${some([...this.#asked])}`}`,
      ),
      ...this.faults,
    ];
  }

  #blockOf(root: ElementPart): HeaderBlock | undefined {
    if (this.#blocks.has(root)) return this.#blocks.get(root);
    let block: HeaderBlock | undefined;
    const usability = new Usability();
    usability.add([root.type()]);
    const fixed: (readonly [Place, unknown])[] = [];
    const secret: Place[] = [];
    let failed = false;
    const attempt = (run: () => void) => {
      try {
        run();
      } catch (error) {
        if (!(error instanceof SoapHeaderError)) throw error;
        this.#problems.add(error.message);
        failed = true;
      }
    };
    for (const path of this.#paths.get(root.name) ?? [])
      attempt(() => {
        const place = locate(root, path, usability);
        const text = Object.hasOwn(this.#sent.fixed, path)
          ? this.#sent.fixed[path]
          : undefined;
        if (place.only !== undefined && place.only !== text)
          throw new SoapHeaderError(
            `${quote(path)} can only be ${quote(place.only)}, which the WSDL fixes`,
          );
        if (text === undefined) {
          secret.push(place);
          return;
        }
        const value = typed(place.type, text);
        if (value === undefined)
          throw new SoapHeaderError(
            `${quote(path)}: its value is not one its type in the WSDL allows`,
          );
        fixed.push([place, value]);
      });
    if (!failed)
      attempt(() => {
        block = blockOf(root, fixed, secret);
      });
    this.#blocks.set(root, block);
    return block;
  }
}
