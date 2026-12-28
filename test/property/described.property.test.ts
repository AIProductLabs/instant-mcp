// Properties of a call described by hand (specs/289-describe-http-call):
// whatever an agent passes, the request outside the places of its arguments
// is the one the operator wrote, and the value read back is the value given.
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../../src/config/index.js";
import { describeConfiguration } from "../../src/described/source.js";
import {
  ArgumentError,
  ArgumentValidator,
  buildRequest,
  type ToolArguments,
} from "../../src/executor/index.js";
import type { NormalizedOperation } from "../../src/openapi/index.js";
import { readXml } from "../helpers/xml.js";
import { check, hostileString, PROTO_KEYS, TIMEOUT_MS } from "./support.js";

const BASE = "https://api.example.com/v1";

function operation(request: Record<string, unknown>): NormalizedOperation {
  const config = parseConfig(
    {
      version: 1,
      api: { baseUrl: BASE },
      operations: { op: { allowWrite: true, request } },
    },
    { source: "/tmp/instant-mcp.yaml", env: {} },
  );
  const [op] = describeConfiguration({
    ...config,
    api: { baseUrl: BASE },
  }).operations;
  if (op === undefined) throw new Error("no operation");
  return op;
}

const validator = new ArgumentValidator();

/** The request, or undefined when the arguments are refused. */
function build(op: NormalizedOperation, args: unknown) {
  const checked = validator.check(op, args);
  if (!checked.ok) return undefined;
  try {
    return buildRequest(BASE, op, checked.args as ToolArguments);
  } catch (error) {
    if (error instanceof ArgumentError) return undefined;
    throw error;
  }
}

const decode = (body: Uint8Array | undefined) => new TextDecoder().decode(body);

const key = fc.oneof(hostileString, fc.constantFrom(...PROTO_KEYS));
/** Any JSON value, with hostile text and names. -0 is written as 0. */
const json = fc
  .letrec<{ value: unknown }>((tie) => ({
    value: fc.oneof(
      { maxDepth: 3, withCrossShrink: true },
      hostileString,
      fc.double({ noNaN: true, noDefaultInfinity: true }),
      fc.boolean(),
      fc.constant(null),
      fc.array(tie("value"), { maxLength: 3 }),
      fc
        .array(fc.tuple(key, tie("value")), { maxLength: 3 })
        .map((entries) => Object.fromEntries(entries)),
    ),
  }))
  .value.map((value) => JSON.parse(JSON.stringify(value)) as unknown);

describe("a described call", () => {
  it(
    "keeps the shape of a JSON body",
    async () => {
      const op = operation({
        method: "POST",
        path: "/rpc",
        body: {
          json: {
            method: "note.add",
            params: { a: "{a}", list: ["x", "{b}", "y"], fixed: "{{a}}" },
            id: 1,
          },
        },
        inputs: { a: { schema: {} }, b: { schema: {}, optional: true } },
      });
      await check(
        fc.property(json, fc.option(json, { nil: undefined }), (a, b) => {
          const given = b !== undefined;
          const request = build(op, { body: { a, ...(given && { b }) } });
          expect(JSON.parse(decode(request?.body))).toEqual({
            method: "note.add",
            params: {
              a,
              list: given ? ["x", b, "y"] : ["x", "y"],
              fixed: "{a}",
            },
            id: 1,
          });
        }),
      );
    },
    TIMEOUT_MS,
  );

  it(
    "keeps the fields of a form body",
    async () => {
      const op = operation({
        method: "POST",
        path: "/f",
        body: { form: { action: "add", a: "{a}", more: ["x", "{b}"], z: "1" } },
        inputs: { a: { schema: {} }, b: { schema: {}, optional: true } },
      });
      await check(
        fc.property(json, hostileString, (a, b) => {
          const request = build(op, { body: { a, b } });
          const items = Array.isArray(a) ? (a as unknown[]) : [a];
          const plain =
            items.length > 0 &&
            items.every((v) => v !== null && typeof v !== "object");
          const whole = [...items, b].every(
            (v) => typeof v !== "string" || !/[\uD800-\uDFFF]/u.test(v),
          );
          if (!plain || !whole) {
            expect(request).toBeUndefined();
            return;
          }
          expect([...new URLSearchParams(decode(request?.body))]).toEqual([
            ["action", "add"],
            ...items.map((item) => ["a", String(item)]),
            ["more", "x"],
            ["more", b],
            ["z", "1"],
          ]);
        }),
      );
    },
    TIMEOUT_MS,
  );

  it(
    "keeps the shape of an XML body",
    async () => {
      const op = operation({
        method: "POST",
        path: "/x",
        body: {
          xml: {
            "p:root": {
              "@xmlns:p": "urn:p",
              "@id": "{id}",
              fixed: "<{{a}}>",
              a: "{a}",
              b: { "@kind": "k", "#text": "{b}" },
              end: "",
            },
          },
        },
        inputs: {
          id: { schema: {}, optional: true },
          a: { schema: {} },
          b: { type: "string" },
        },
      });
      const plain = (v: unknown) => v !== null && typeof v !== "object";
      const carried = (v: unknown) =>
        // eslint-disable-next-line no-control-regex
        !/[\0-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]/u.test(String(v));
      await check(
        fc.property(
          fc.option(json, { nil: undefined }),
          json,
          hostileString,
          (id, a, b) => {
            const given = id !== undefined;
            const request = build(op, { body: { a, b, ...(given && { id }) } });
            const items = Array.isArray(a) ? (a as unknown[]) : [a];
            const values = [...items, b, ...(given ? [id] : [])];
            if (
              items.length === 0 ||
              !values.every((v) => plain(v) && carried(v))
            ) {
              expect(request).toBeUndefined();
              return;
            }
            const leaf = (name: string, text: string, attributes = {}) => ({
              name,
              attributes,
              children: text === "" ? [] : [text],
            });
            expect(readXml(decode(request?.body))).toEqual({
              name: "p:root",
              attributes: {
                "xmlns:p": "urn:p",
                ...(given && { id: String(id) }),
              },
              children: [
                leaf("fixed", "<{a}>"),
                ...items.map((item) => leaf("a", String(item))),
                leaf("b", b, { kind: "k" }),
                leaf("end", ""),
              ],
            });
          },
        ),
      );
    },
    TIMEOUT_MS,
  );

  it(
    "keeps the fixed parts of the query, the headers and the path",
    async () => {
      const op = operation({
        method: "GET",
        path: "/files/{id}.pdf",
        query: { action: "get", a: "{a}", z: "1" },
        headers: { "X-Fixed": "yes", "X-Given": "{h}" },
        inputs: {
          id: { type: "string" },
          a: { schema: {} },
          h: { type: "string" },
        },
      });
      await check(
        fc.property(hostileString, json, hostileString, (id, a, h) => {
          const request = build(op, {
            path: { id },
            query: { a },
            header: { "X-Given": h },
          });
          if (request === undefined) return;
          const { url, headers } = request;
          expect(url.origin).toBe("https://api.example.com");
          expect(decodeURIComponent(url.pathname)).toBe(`/v1/files/${id}.pdf`);
          expect(url.pathname.split("/")).toHaveLength(4);
          expect(url.searchParams.getAll("action")).toEqual(["get"]);
          expect(url.searchParams.getAll("z")).toEqual(["1"]);
          expect(headers).toEqual({ "x-fixed": "yes", "x-given": h });
          expect(h).not.toMatch(/[\r\n]/);
        }),
      );
    },
    TIMEOUT_MS,
  );
});
