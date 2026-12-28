// Throwaway: shows that a call written in the configuration can go through
// the OpenAPI normalizer, and that values are placed as data. Not merged.
import { normalizeOpenApiDocument } from "../../../src/openapi/normalize.js";
import type { NormalizedOperation } from "../../../src/openapi/types.js";

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export interface Input {
  type?: string;
  optional?: boolean;
  [k: string]: unknown;
}
export interface Request {
  method: string;
  path: string;
  query?: Record<string, Json>;
  headers?: Record<string, string>;
  body?: { json?: Json; form?: Record<string, Json>; xml?: Json };
  inputs?: Record<string, Input>;
}
const REF = /^\{([A-Za-z_][A-Za-z0-9_-]*)\}$/;
const LOOSE = /\{[A-Za-z_][A-Za-z0-9_-]*\}/;
export const ref = (v: unknown): string | undefined =>
  typeof v === "string" ? REF.exec(v)?.[1] : undefined;

function refs(v: Json, out: string[]): string[] {
  const name = ref(v);
  if (name !== undefined) out.push(name);
  else if (typeof v === "string") {
    if (LOOSE.test(v.replaceAll(/\{\{.*?\}\}/g, "")))
      throw new Error(`"${v}": an input must be the whole value`);
  } else if (Array.isArray(v)) v.forEach((x) => refs(x, out));
  else if (v !== null && typeof v === "object")
    Object.values(v).forEach((x) => refs(x, out));
  return out;
}

const GONE = Symbol("gone");
const literal = (s: string) => s.replace(/^\{(\{.*\})\}$/, "$1");
/** The template with each reference replaced by its value, as a value. */
export function fill(t: Json, args: Record<string, Json>): Json | typeof GONE {
  const name = ref(t);
  if (name !== undefined)
    return Object.hasOwn(args, name) ? (args[name] as Json) : GONE;
  if (typeof t === "string") return literal(t);
  if (Array.isArray(t))
    return t.map((x) => fill(x, args)).filter((x) => x !== GONE) as Json[];
  if (t !== null && typeof t === "object") {
    const out = {};
    for (const [k, v] of Object.entries(t)) {
      const x = fill(v, args);
      if (x !== GONE)
        Object.defineProperty(out, k, {
          value: x,
          enumerable: true,
          writable: true,
          configurable: true,
        });
    }
    return out;
  }
  return t;
}

export interface Described {
  operation: NormalizedOperation;
  template?: Json;
  fixedQuery: [string, string][];
  openapi: unknown;
}
export function describe(id: string, r: Request): Described {
  const inputs = r.inputs ?? {};
  const used = new Map<string, string>();
  const use = (name: string, where: string) => {
    if (!Object.hasOwn(inputs, name))
      throw new Error(`input "${name}" is not declared`);
    if (used.has(name)) throw new Error(`input "${name}" is used twice`);
    used.set(name, where);
    const { optional, ...schema } = inputs[name] as Input;
    return { required: optional !== true, schema };
  };
  const parameters: unknown[] = [];
  for (const m of r.path.matchAll(/\{([^{}]*)\}/g))
    parameters.push({ name: m[1], in: "path", ...use(m[1] as string, "path") });
  const fixedQuery: [string, string][] = [];
  for (const [wire, v] of Object.entries(r.query ?? {})) {
    const name = ref(v);
    if (name === undefined) fixedQuery.push([wire, String(v)]);
    else parameters.push({ name: wire, in: "query", ...use(name, "query") });
  }
  const template = r.body?.json ?? r.body?.form ?? r.body?.xml;
  let requestBody: unknown;
  if (template !== undefined) {
    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    for (const name of refs(template, [])) {
      const u = use(name, "body");
      properties[name] = u.schema;
      if (u.required) required.push(name);
    }
    requestBody = {
      required: required.length > 0,
      content: {
        "application/json": {
          schema: {
            type: "object",
            properties,
            required,
            additionalProperties: false,
          },
        },
      },
    };
  }
  for (const name of Object.keys(inputs))
    if (!used.has(name)) throw new Error(`input "${name}" is not used`);
  const openapi = {
    openapi: "3.1.0",
    info: { title: "described", version: "1" },
    paths: {
      [r.path]: {
        [r.method.toLowerCase()]: {
          operationId: id,
          parameters,
          ...(requestBody !== undefined && { requestBody }),
        },
      },
    },
  };
  const d = normalizeOpenApiDocument(openapi as never);
  const operation = d.operations[0];
  if (operation === undefined)
    throw new Error(d.warnings.map((w) => w.message).join("; "));
  return {
    operation,
    ...(template !== undefined && { template }),
    fixedQuery,
    openapi,
  };
}

// ---- XML ----
// eslint-disable-next-line no-control-regex
const NOT_XML =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|\p{Surrogate}/u;
export function esc(s: string): string {
  if (NOT_XML.test(s)) throw new Error("a character XML cannot carry");
  return s.replace(/[&<>"'\t\n\r]/g, (c) => `&#${c.charCodeAt(0)};`);
}
const scalar = (v: Json): string => {
  if (v === null || typeof v === "object") throw new Error("nested value");
  return esc(String(v));
};
/** `args` stay values until here: names come from the template only. */
export function xml(t: Json, args: Record<string, Json>): string {
  const element = (name: string, node: Json): string => {
    const input = ref(node);
    if (input !== undefined) {
      if (!Object.hasOwn(args, input)) return "";
      const v = args[input] as Json;
      return (Array.isArray(v) ? v : [v])
        .map((x) => `<${name}>${scalar(x)}</${name}>`)
        .join("");
    }
    if (Array.isArray(node)) return node.map((x) => element(name, x)).join("");
    if (node === null) return `<${name}/>`;
    if (typeof node !== "object")
      return `<${name}>${scalar(typeof node === "string" ? literal(node) : node)}</${name}>`;
    let attrs = "",
      inner = "";
    for (const [k, v] of Object.entries(node)) {
      if (k.startsWith("@") || k === "#text") {
        const x = fill(v, args);
        if (x === GONE) continue;
        if (k === "#text") inner += scalar(x as Json);
        else attrs += ` ${k.slice(1)}="${scalar(x as Json)}"`;
      } else inner += element(k, v);
    }
    return `<${name}${attrs}>${inner}</${name}>`;
  };
  const roots = Object.entries(t as Record<string, Json>);
  if (roots.length !== 1) throw new Error("one root element");
  const [name, node] = roots[0] as [string, Json];
  return `<?xml version="1.0" encoding="UTF-8"?>${element(name, node)}`;
}
