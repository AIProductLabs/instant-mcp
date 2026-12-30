// XSD's simple types (specs/271-soap-wsdl, "Limits on a value"): what a value
// is in JSON, the limits it has, which of them a JSON Schema keyword can
// carry, and the check of the others. A number held as text is compared by
// its digits, never as a floating-point number, so nothing is rounded.
import { quote } from "../openapi/sanitize.js";
import type { XmlNode } from "./tree.js";

export interface Facets {
  readonly length?: number;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly totalDigits?: number;
  readonly fractionDigits?: number;
  readonly minInclusive?: string;
  readonly maxInclusive?: string;
  readonly minExclusive?: string;
  readonly maxExclusive?: string;
}

const COUNTS = [
  "length",
  "minLength",
  "maxLength",
  "totalDigits",
  "fractionDigits",
] as const;
const BOUNDS = [
  "minInclusive",
  "maxInclusive",
  "minExclusive",
  "maxExclusive",
] as const;

/** What the text of a value is, which decides how it is offered and checked. */
type Family =
  | "text"
  | "boolean"
  /** A whole number of at most 32 bits: a JSON integer. */
  | "integer"
  /** `float` and `double`: a JSON number. */
  | "float"
  /** A number of any size, held as text. */
  | "digits"
  | "base64"
  | "hex"
  /** Dates, times and durations, held as text. */
  | "time";

export interface SimpleType {
  readonly kind: "simple";
  /** Its place in the snapshot; -1 for a type of XSD itself. */
  readonly order: number;
  /** Absent for a type written in place. */
  readonly name?: string;
  readonly doc?: string;
  /** The built-in type it is made from. For a list, of its items. */
  readonly builtin: string;
  readonly family: Family;
  readonly collapse: boolean;
  /** A tab or a line break is read as a space. For `refresh`. */
  readonly replace?: true;
  /** Set for a list: the type of its items. The facets are then the list's. */
  readonly item?: SimpleType;
  readonly facets: Facets;
  /**
   * The patterns of each step, as XSD writes them. A value matches one of
   * each step. Never checked.
   */
  readonly patterns: readonly (readonly string[])[];
  /** The allowed values, as XSD writes them. */
  readonly values?: readonly string[];
}

interface Builtin {
  readonly family: Family;
  readonly collapse?: false;
  readonly replace?: true;
  readonly facets?: Facets;
}

const range = (min: string | undefined, max: string | undefined): Facets => ({
  fractionDigits: 0,
  ...(min !== undefined && { minInclusive: min }),
  ...(max !== undefined && { maxInclusive: max }),
});
const text: Builtin = { family: "text" };
const time: Builtin = { family: "time" };

const BUILTINS: Readonly<Record<string, Builtin>> = {
  string: { family: "text", collapse: false },
  normalizedString: { family: "text", collapse: false, replace: true },
  // Any text is a value of it.
  anySimpleType: { family: "text", collapse: false },
  token: text,
  language: text,
  Name: text,
  NCName: text,
  NMTOKEN: text,
  ID: text,
  IDREF: text,
  ENTITY: text,
  anyURI: text,
  boolean: { family: "boolean" },
  float: { family: "float" },
  double: { family: "float" },
  int: { family: "integer", facets: range("-2147483648", "2147483647") },
  short: { family: "integer", facets: range("-32768", "32767") },
  byte: { family: "integer", facets: range("-128", "127") },
  unsignedInt: { family: "integer", facets: range("0", "4294967295") },
  unsignedShort: { family: "integer", facets: range("0", "65535") },
  unsignedByte: { family: "integer", facets: range("0", "255") },
  decimal: { family: "digits" },
  integer: { family: "digits", facets: range(undefined, undefined) },
  long: {
    family: "digits",
    facets: range("-9223372036854775808", "9223372036854775807"),
  },
  unsignedLong: {
    family: "digits",
    facets: range("0", "18446744073709551615"),
  },
  nonNegativeInteger: { family: "digits", facets: range("0", undefined) },
  positiveInteger: { family: "digits", facets: range("1", undefined) },
  nonPositiveInteger: { family: "digits", facets: range(undefined, "0") },
  negativeInteger: { family: "digits", facets: range(undefined, "-1") },
  base64Binary: { family: "base64" },
  hexBinary: { family: "hex" },
  dateTime: time,
  date: time,
  time,
  duration: time,
  gYear: time,
  gYearMonth: time,
  gMonth: time,
  gMonthDay: time,
  gDay: time,
};

/** The built-in lists, and the type of their items. */
const BUILTIN_LISTS: Readonly<Record<string, string>> = {
  NMTOKENS: "NMTOKEN",
  IDREFS: "IDREF",
  ENTITIES: "ENTITY",
};

const made = new Map<string, SimpleType>();

/**
 * A type of XSD itself, the same object every time; undefined for one with
 * no form in the input.
 */
export function builtinType(name: string): SimpleType | undefined {
  const known = made.get(name);
  if (known !== undefined) return known;
  const type = makeBuiltin(name);
  if (type !== undefined) made.set(name, type);
  return type;
}

function makeBuiltin(name: string): SimpleType | undefined {
  if (Object.hasOwn(BUILTIN_LISTS, name)) {
    const item = builtinType(BUILTIN_LISTS[name] ?? "");
    return item === undefined
      ? undefined
      : { ...listOf(item, -1), facets: { minLength: 1 } };
  }
  const found = Object.hasOwn(BUILTINS, name) ? BUILTINS[name] : undefined;
  return found === undefined
    ? undefined
    : {
        kind: "simple",
        order: -1,
        builtin: name,
        family: found.family,
        collapse: found.collapse ?? true,
        ...(found.replace !== undefined && { replace: found.replace }),
        facets: found.facets ?? {},
        patterns: [],
      };
}

export function listOf(item: SimpleType, order: number): SimpleType {
  return {
    kind: "simple",
    order,
    builtin: item.builtin,
    family: "text",
    collapse: true,
    item,
    facets: {},
    patterns: [],
  };
}

const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const FLOAT = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

/** A JSON number, or undefined for one too large to be any: `1e400`. */
function finite(written: string): number | undefined {
  const number = Number(written);
  return Number.isFinite(number) ? number : undefined;
}

/**
 * Whether a limit is beyond every JSON number, on the side that leaves none.
 * On the other side it limits nothing, which is right for a `double`; an
 * `int` has no such limit.
 */
function excludesAll(
  name: string,
  bound: string,
  family: "integer" | "float",
): boolean {
  if (!bound.endsWith("INF") && finite(bound) !== undefined) return false;
  return (
    family === "integer" || name.startsWith("min") !== bound.startsWith("-")
  );
}

/** Whether an `xs:float` is within its limits, both in single precision. */
function isWithin(facets: Facets, written: string): boolean {
  const single = (text: string) =>
    Math.fround(Number(text.replace("INF", "Infinity")));
  const value = single(written);
  const { minInclusive, maxInclusive, minExclusive, maxExclusive } = facets;
  return (
    (minInclusive === undefined || value >= single(minInclusive)) &&
    (maxInclusive === undefined || value <= single(maxInclusive)) &&
    (minExclusive === undefined || value > single(minExclusive)) &&
    (maxExclusive === undefined || value < single(maxExclusive))
  );
}

/**
 * The limits of a type and of one made from it. A limit that is wider than
 * the one before does not count: the schema that states it is invalid, and
 * the service holds a value against both. Limits of dates have no full order,
 * so of those the last one counts.
 */
export function narrowed({ facets, family }: SimpleType, own: Facets): Facets {
  const both: Record<string, string | number> = { ...facets, ...own };
  for (const name of COUNTS) {
    const [before, now] = [facets[name], own[name]];
    if (before !== undefined && now !== undefined && name !== "length")
      both[name] = (name === "minLength" ? Math.max : Math.min)(before, now);
  }
  for (const name of BOUNDS) {
    const [before, now] = [facets[name], own[name]];
    if (before === undefined || now === undefined) continue;
    const order = compareBounds(family, now, before);
    if (name.startsWith("min") ? order < 0 : order > 0) both[name] = before;
  }
  return both;
}

/** Below zero when `a` is the lower limit; 0 also when that is not known. */
function compareBounds(family: Family, a: string, b: string): number {
  if (family === "float") {
    const [x, y] = [a, b].map((v) => Number(v.replace("INF", "Infinity")));
    return x === undefined || y === undefined || x === y ? 0 : x < y ? -1 : 1;
  }
  const [x, y] = [digitsOf(a), digitsOf(b)];
  return x === undefined || y === undefined ? 0 : compareDigits(x, y);
}

/**
 * Whether a value is one of XSD that JSON has no number for: `INF`, `NaN`, or
 * a list with one of them.
 */
function isBeyondJson(type: SimpleType, written: string): boolean {
  return (
    (type.item ?? type).family === "float" &&
    collapsed(written)
      .split(" ")
      .every((v) => FLOAT.test(v) || /^(?:-?INF|NaN)$/.test(v)) &&
    jsonValue(type, written) === undefined
  );
}

/** A type with the limits a restriction states, or why it is refused. */
export function restrict(
  base: SimpleType,
  facets: readonly XmlNode[],
  own: Pick<SimpleType, "order" | "name" | "doc">,
): SimpleType | { readonly refused: string } {
  const next: Record<string, string | number> = {};
  const values: string[] = [];
  const patterns: string[] = [];
  let { collapse, replace } = base;
  for (const node of facets) {
    const value = node.attributes.get("value") ?? "";
    const name = node.local;
    if (name === "enumeration") values.push(value);
    else if (name === "pattern") patterns.push(value);
    else if (name === "whiteSpace") {
      collapse ||= value === "collapse";
      if (value === "replace") replace = true;
    } else if ((COUNTS as readonly string[]).includes(name)) {
      if (!/^\s*\+?\d{1,15}\s*$/.test(value))
        return { refused: `an xs:${name} that is not a number` };
      next[name] = Number(value);
      if (
        name === "length" &&
        (base.facets.length ?? next[name]) !== next[name]
      )
        return { refused: "an xs:length other than that of its base" };
    } else if ((BOUNDS as readonly string[]).includes(name)) {
      const bound = value.trim();
      const { family } = base;
      if (
        (family === "digits" || family === "integer") && !NUMBER.test(bound)
          ? true
          : family === "float" && !FLOAT.test(bound) && !/^-?INF$/.test(bound)
      )
        return { refused: `an xs:${name} that is not a number` };
      if (
        (family === "integer" || family === "float") &&
        excludesAll(name, bound, family)
      )
        return {
          refused: `an xs:${name} beyond every number that can be given`,
        };
      next[name] = bound;
    } else return { refused: `xs:${name}, which is not supported` };
  }
  const type: SimpleType = {
    kind: "simple",
    builtin: base.builtin,
    family: base.family,
    ...(base.item !== undefined && { item: base.item }),
    order: own.order,
    ...(own.name !== undefined && { name: own.name }),
    ...(own.doc !== undefined && { doc: own.doc }),
    collapse,
    ...(replace !== undefined && !collapse && { replace }),
    facets: narrowed(base, next),
    patterns:
      patterns.length === 0 ? base.patterns : [...base.patterns, patterns],
    ...(values.length > 0
      ? { values }
      : base.values !== undefined && { values: base.values }),
  };
  const cannot = values.filter((v) => jsonValue(type, v) === undefined);
  if (
    cannot.some((value) => !isBeyondJson(type, value)) ||
    (cannot.length > 0 && cannot.length === values.length)
  )
    return { refused: "an xs:enumeration with a value that cannot be given" };
  if (type.builtin !== "float" || type.item !== undefined || !type.values)
    return type;
  const within = type.values.filter((value) => isWithin(type.facets, value));
  return within.every((value) => jsonValue(type, value) === undefined)
    ? { refused: "an xs:enumeration with no value within its limits" }
    : { ...type, values: within };
}

const collapsed = (value: string) =>
  value.replace(/[ \t\r\n]+/g, " ").replace(/^ | $/g, "");

/** A value XSD writes as text, as the agent gives it; undefined when it is not one. */
export function jsonValue(type: SimpleType, written: string): unknown {
  const value = type.collapse ? collapsed(written) : written;
  const { item } = type;
  if (item !== undefined) {
    const items =
      value === "" ? [] : value.split(" ").map((v) => jsonValue(item, v));
    return items.includes(undefined) ? undefined : items;
  }
  switch (type.family) {
    case "boolean":
      return value === "true" || value === "1"
        ? true
        : value === "false" || value === "0"
          ? false
          : undefined;
    case "integer":
      return /^[+-]?\d+$/.test(value) ? finite(value) : undefined;
    case "float":
      return FLOAT.test(value) ? finite(value) : undefined;
    case "digits":
      return NUMBER.test(value) ? value : undefined;
    default:
      return value;
  }
}

/** The keywords of a type: only those that mean what the XSD limit means. */
export function simpleSchema(type: SimpleType): Record<string, unknown> {
  const { facets, item, family } = type;
  const values =
    type.values === undefined
      ? undefined
      : [
          ...new Map(
            type.values.flatMap((written) => {
              // `INF` in a list of values is one that cannot be given.
              const value = jsonValue(type, written);
              return value === undefined
                ? []
                : [[JSON.stringify(value), value] as const];
            }),
          ).values(),
        ];
  const lengths = (min: string, max: string) => {
    const least = facets.length ?? facets.minLength;
    const most = facets.length ?? facets.maxLength;
    return {
      ...(least !== undefined && least > 0 && { [min]: least }),
      ...(most !== undefined && { [max]: most }),
    };
  };
  const allowed = values === undefined ? {} : { enum: values };
  if (item !== undefined)
    return {
      type: "array",
      items: simpleSchema(item),
      ...lengths("minItems", "maxItems"),
      ...allowed,
    };
  if (family === "integer" || family === "float") {
    // The values of an `xs:float` were held against its limits as the service
    // does it. As JSON numbers, which are more precise, they could be outside.
    const settled = type.builtin === "float" && values !== undefined;
    const bound = (name: (typeof BOUNDS)[number], keyword: string) => {
      const value = settled ? undefined : facets[name];
      const number = value === undefined ? NaN : Number(value);
      return Number.isFinite(number) ? { [keyword]: number } : {};
    };
    return {
      type: family === "integer" ? "integer" : "number",
      ...bound("minInclusive", "minimum"),
      ...bound("maxInclusive", "maximum"),
      ...bound("minExclusive", "exclusiveMinimum"),
      ...bound("maxExclusive", "exclusiveMaximum"),
      ...allowed,
    };
  }
  if (family === "boolean") return { type: "boolean", ...allowed };
  return {
    type: "string",
    ...(family === "text" && lengths("minLength", "maxLength")),
    ...allowed,
  };
}

const FORMS: Readonly<Record<string, string>> = {
  dateTime: "A date and time, such as 2026-12-28T09:30:00Z.",
  date: "A date, such as 2026-12-28.",
  time: "A time, such as 09:30:00.",
  duration: "A duration, such as P1DT2H.",
  gYear: "A year, such as 2026.",
  gYearMonth: "A year and month, such as 2026-12.",
  gMonth: "A month, such as --12.",
  gMonthDay: "A month and day, such as --12-28.",
  gDay: "A day of the month, such as ---28.",
  base64Binary: "Bytes, as Base64.",
  hexBinary: "Bytes, as hexadecimal digits.",
};

// The characters of a name (XML 1.0, 2.3), without the colon.
const NAME_START =
  "A-Z_a-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF" +
  "\\u200C\\u200D\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF" +
  "\\uFDF0-\\uFFFD\\u{10000}-\\u{EFFFF}";
const NAME_CHAR = `${NAME_START}\\-.0-9\\u00B7\\u0300-\\u036F\\u203F\\u2040`;
const named = (form: string) => new RegExp(form, "u");
const NCNAME = {
  form: named(`^[${NAME_START}][${NAME_CHAR}]*$`),
  text: "A name: a letter or _ first, then also digits, . and -, with no space or colon.",
};

/** The types of XSD that are text of one form, and what the agent is told. */
const NAMES: Readonly<
  Record<string, { readonly form: RegExp; readonly text: string }>
> = {
  NMTOKEN: {
    form: named(`^[:${NAME_CHAR}]+$`),
    text: "A word of letters, digits, . - _ and :, with no space.",
  },
  Name: {
    form: named(`^[:${NAME_START}][:${NAME_CHAR}]*$`),
    text: "A name: a letter, _ or : first, then also digits, . and -, with no space.",
  },
  NCName: NCNAME,
  ID: NCNAME,
  IDREF: NCNAME,
  ENTITY: NCNAME,
  language: {
    form: /^[a-zA-Z]{1,8}(?:-[a-zA-Z0-9]{1,8})*$/,
    text: "A language code, such as en or en-US.",
  },
};

const YEAR = "(?<year>-?(?:[1-9]\\d{3,}|0\\d{3}))";
const MONTH = "(?<month>0[1-9]|1[0-2])";
const DAY = "(?<day>0[1-9]|[12]\\d|3[01])";
const CLOCK =
  "(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?|24:00:00(?:\\.0+)?)";
const dated = (form: string) =>
  new RegExp(`^${form}(?:Z|[+-](?:(?:0\\d|1[0-3]):[0-5]\\d|14:00))?$`);

const TIMES: Readonly<Record<string, RegExp>> = {
  dateTime: dated(`${YEAR}-${MONTH}-${DAY}T${CLOCK}`),
  date: dated(`${YEAR}-${MONTH}-${DAY}`),
  time: dated(CLOCK),
  gYear: dated(YEAR),
  gYearMonth: dated(`${YEAR}-${MONTH}`),
  gMonth: dated(`--${MONTH}`),
  gMonthDay: dated(`--${MONTH}-${DAY}`),
  gDay: dated(`---${DAY}`),
  duration:
    /^-?P(?=[\dT])(?:\d+Y)?(?:\d+M)?(?:\d+D)?(?:T(?=[\d.])(?:\d+H)?(?:\d+M)?(?:(?:\d+(?:\.\d*)?|\.\d+)S)?)?$/,
};

/**
 * Whether a text is a date, a time or a duration as XSD writes it, on a day
 * its month has. The versions of XSD do not agree on the years before 1, so
 * there every February may have 29 days.
 */
function isTime(builtin: string, written: string): boolean {
  const found = TIMES[builtin]?.exec(written);
  if (found == null) return false;
  const { year, month, day } = found.groups ?? {};
  if (month === undefined || day === undefined) return true;
  // The last digits decide, and a year can have any number of them.
  const last = Number(year?.slice(-4) ?? 0);
  const isLeap =
    year === undefined ||
    year.startsWith("-") ||
    (last % 4 === 0 && (last % 100 !== 0 || last % 400 === 0));
  const days =
    month === "02" ? (isLeap ? 29 : 28) : /0[469]|11/.test(month) ? 30 : 31;
  return Number(day) <= days;
}

/** Why a text does not have the form of its type. Listed values have it. */
function formProblem(type: SimpleType, value: unknown): string | undefined {
  const { builtin, family, values } = type;
  if (typeof value !== "string" || values !== undefined) return undefined;
  const written = collapsed(value);
  if (family === "time")
    return isTime(builtin, written)
      ? undefined
      : `is not in the form of its type. ${FORMS[builtin] ?? ""}`.trimEnd();
  const name = Object.hasOwn(NAMES, builtin) ? NAMES[builtin] : undefined;
  return name === undefined || name.form.test(written)
    ? undefined
    : `is not in the form of its type. ${name.text}`;
}

/** The least length of a value; 0 for none. */
const leastLength = ({ length, minLength }: Facets) => length ?? minLength ?? 0;

/**
 * Whether a text can be long enough for its keyword and too short for XSD,
 * which takes spaces out before it counts.
 */
const spacesCount = ({ item, family, collapse, facets }: SimpleType) =>
  item === undefined &&
  family === "text" &&
  collapse &&
  leastLength(facets) > 0;

/**
 * What the keywords of {@link simpleSchema} do not say of a type, for the
 * description: also a limit that is checked before the call, so that the
 * agent knows it.
 */
export function limitText(type: SimpleType): string[] {
  const { facets, item, family, builtin } = type;
  const lines: string[] = [];
  if (item !== undefined)
    lines.push(...limitText(item).map((l) => `Each: ${l}`));
  else if (family === "digits")
    lines.push(
      facets.fractionDigits === 0
        ? "A whole number, written as text."
        : "A decimal number, written as text.",
    );
  else {
    const form = Object.hasOwn(FORMS, builtin) ? FORMS[builtin] : undefined;
    if (form !== undefined) lines.push(form);
    // Values that are listed show their form themselves.
    if (type.values === undefined && Object.hasOwn(NAMES, builtin))
      lines.push(NAMES[builtin]?.text ?? "");
  }
  if (item === undefined && (family === "digits" || family === "time")) {
    const unchecked = family === "time" ? " (not checked before the call)" : "";
    const said: readonly [(typeof BOUNDS)[number], string][] = [
      ["minInclusive", "At least"],
      ["maxInclusive", "At most"],
      ["minExclusive", "More than"],
      ["maxExclusive", "Less than"],
    ];
    for (const [name, words] of said)
      if (facets[name] !== undefined)
        lines.push(`${words} ${facets[name]}${unchecked}.`);
  }
  if (item === undefined && (family === "base64" || family === "hex")) {
    if (facets.length !== undefined) lines.push(`${facets.length} bytes.`);
    if (facets.minLength !== undefined)
      lines.push(`At least ${facets.minLength} bytes.`);
    if (facets.maxLength !== undefined)
      lines.push(`At most ${facets.maxLength} bytes.`);
  }
  if (spacesCount(type))
    lines.push(
      "Spaces at the ends, and all but one between words, do not count for the length.",
    );
  if (item === undefined && facets.totalDigits !== undefined)
    lines.push(
      `At most ${facets.totalDigits} digits${
        family === "digits" && facets.fractionDigits !== 0
          ? ", with the zeros right after the decimal point"
          : ""
      }.`,
    );
  if (item === undefined && (facets.fractionDigits ?? 0) > 0)
    lines.push(
      `At most ${facets.fractionDigits} digits after the decimal point.`,
    );
  if (family === "float" && item === undefined)
    lines.push("INF and NaN cannot be given.");
  for (const pattern of type.patterns)
    lines.push(
      `Must match the XSD pattern ${pattern.join(" or ")} (not checked before the call).`,
    );
  return lines;
}

interface Digits {
  readonly negative: boolean;
  readonly whole: string;
  readonly fraction: string;
}

/** The digits of a number, without the zeros that say nothing. */
function digitsOf(text: string): Digits | undefined {
  if (!NUMBER.test(text)) return undefined;
  const [whole = "", fraction = ""] = text.replace(/^[+-]/, "").split(".");
  const digits = {
    whole: whole.replace(/^0+/, ""),
    fraction: fraction.replace(/0+$/, ""),
  };
  return {
    ...digits,
    negative:
      text.startsWith("-") && (digits.whole !== "" || digits.fraction !== ""),
  };
}

/** Below zero when `a` is less than `b`. */
function compareDigits(a: Digits, b: Digits): number {
  if (a.negative !== b.negative) return a.negative ? -1 : 1;
  const size =
    a.whole.length - b.whole.length ||
    (a.whole < b.whole ? -1 : a.whole > b.whole ? 1 : 0) ||
    // Without the zeros at their end, fractions compare as text does.
    (a.fraction < b.fraction ? -1 : a.fraction > b.fraction ? 1 : 0);
  return a.negative ? -size : size;
}

function digitProblem(
  facets: Facets,
  value: string,
  /** `1.0` is not a way to write an `xs:integer`; it is one of an `xs:decimal`. */
  noPoint = false,
): string | undefined {
  const digits = digitsOf(value);
  if (digits === undefined) return `is not a number: ${quote(value)}`;
  const { fractionDigits, totalDigits } = facets;
  if (
    fractionDigits === 0 &&
    (digits.fraction !== "" || (noPoint && value.includes(".")))
  )
    return "must be a whole number";
  if (fractionDigits !== undefined && digits.fraction.length > fractionDigits)
    return `has more than ${fractionDigits} digits after the decimal point`;
  // XSD's own rule is i / 10^n with |i| < 10^totalDigits and n <= totalDigits:
  // the zeros of 0.00123 count, and it has five digits.
  if (
    totalDigits !== undefined &&
    digits.whole.length + digits.fraction.length > totalDigits
  )
    return `has more than ${totalDigits} digits`;
  const against = (
    bound: string | undefined,
    wrong: (c: number) => boolean,
  ) => {
    const other = bound === undefined ? undefined : digitsOf(bound);
    return other !== undefined && wrong(compareDigits(digits, other));
  };
  if (against(facets.minInclusive, (c) => c < 0))
    return `must be at least ${facets.minInclusive}`;
  if (against(facets.maxInclusive, (c) => c > 0))
    return `must be at most ${facets.maxInclusive}`;
  if (against(facets.minExclusive, (c) => c <= 0))
    return `must be more than ${facets.minExclusive}`;
  if (against(facets.maxExclusive, (c) => c >= 0))
    return `must be less than ${facets.maxExclusive}`;
  return undefined;
}

function byteProblem(type: SimpleType, value: string): string | undefined {
  const { facets, family } = type;
  let bytes: number;
  if (family === "hex") {
    const written = collapsed(value);
    if (!/^(?:[0-9a-fA-F]{2})*$/.test(written))
      return "must be pairs of hexadecimal digits, with no space in it";
    bytes = written.length / 2;
  } else {
    const written = value.replace(/[ \t\r\n]/g, "");
    // The bits that a last character has too many are zero.
    if (
      written.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]*(?:[AEIMQUYcgkosw048]=|[AQgw]==)?$/.test(written)
    )
      return "must be Base64";
    bytes = (written.length / 4) * 3 - (/=*$/.exec(written)?.[0].length ?? 0);
  }
  if (facets.length !== undefined && bytes !== facets.length)
    return `must be ${facets.length} bytes and is ${bytes}`;
  if (facets.minLength !== undefined && bytes < facets.minLength)
    return `must be at least ${facets.minLength} bytes and is ${bytes}`;
  if (facets.maxLength !== undefined && bytes > facets.maxLength)
    return `must be at most ${facets.maxLength} bytes and is ${bytes}`;
  return undefined;
}

/**
 * Why a value that fits {@link simpleSchema} breaks a limit no keyword can
 * carry: a range or a number of digits on a number held as text, a length in
 * bytes or without the spaces XSD takes out, and an item of a list that would
 * be none or several. Also the form of a name, a date, a time or a duration,
 * and the range of an `xs:float` in single precision. Undefined when it does
 * not. Patterns and ranges of dates are the service's to check.
 */
export function limitProblem(
  type: SimpleType,
  value: unknown,
): string | undefined {
  const { item, family, facets, builtin } = type;
  if (item !== undefined) {
    // Spaces divide the items of a list, so none has any, whatever its type.
    const inList = { ...item, collapse: true };
    for (const member of Array.isArray(value) ? value : []) {
      if (
        typeof member === "string" &&
        !/^[^ \t\r\n]+$/.test(collapsed(member))
      )
        return "has an item that is empty or has a space in it";
      const problem = limitProblem(inList, member);
      if (problem !== undefined) return problem;
    }
    return undefined;
  }
  const form = formProblem(type, value);
  if (form !== undefined) return form;
  if (builtin === "float" && typeof value === "number")
    return isWithin(facets, String(value))
      ? undefined
      : "is outside the limits of its type, in the single precision of xs:float";
  if (spacesCount(type) && typeof value === "string") {
    const least = leastLength(facets);
    return Array.from(collapsed(value)).length < least
      ? `must have at least ${least} characters, without the spaces at its ends and repeated ones`
      : undefined;
  }
  if (family === "digits")
    return typeof value === "string"
      ? digitProblem(facets, collapsed(value), builtin !== "decimal")
      : "must be a number written as text";
  if (family === "integer" && facets.totalDigits !== undefined)
    return digitProblem({ totalDigits: facets.totalDigits }, String(value));
  if (family === "base64" || family === "hex")
    return typeof value === "string"
      ? byteProblem(type, value)
      : "must be bytes written as text";
  return undefined;
}
