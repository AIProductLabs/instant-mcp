// Run: install saxes@6 in a directory, then SAX_DIR=<it> npx vitest run --config specs/269-describe-by-hand/prototype/vitest.config.ts
// REAL=1 also calls one public SOAP test service.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import * as fc from "fast-check";
import { parse } from "yaml";
import { expect, test } from "vitest";
import { ApiExecutor } from "../../../src/executor/executor.js";
import {
  ArgumentValidator,
  buildInputSchema,
} from "../../../src/executor/arguments.js";
import { normalizeOpenApiDocument } from "../../../src/openapi/normalize.js";
import { describe as d, fill, xml, type Request } from "./describe.js";
import { readXml } from "./read-xml.js";

const calls = parse(
  readFileSync(new URL("./calls.yaml", import.meta.url), "utf8"),
) as Record<string, { request: Request }>;
const api = parse(
  readFileSync(new URL("./same.openapi.yaml", import.meta.url), "utf8"),
);

test("P1 same tool schema as the OpenAPI file, for the calls both can say", () => {
  const theirs = normalizeOpenApiDocument(api);
  expect(theirs.warnings).toEqual([]);
  for (const id of ["listInvoices", "getInvoice"]) {
    const mine = d(id, calls[id]!.request);
    const other = theirs.operations.find((o) => o.operationId === id)!;
    expect(buildInputSchema(mine.operation)).toEqual(buildInputSchema(other));
    expect(mine.operation.isWrite).toBe(other.isWrite);
  }
  console.log(
    "addNote",
    JSON.stringify(
      buildInputSchema(d("addNote", calls["addNote"]!.request).operation),
    ),
  );
});

test("P2 a described GET through ApiExecutor", async () => {
  const seen: string[] = [];
  const s = createServer((q, r) => {
    seen.push(q.url!);
    r.setHeader("content-type", "application/json");
    r.end('{"ok":1}');
  });
  await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok));
  const ex = new ApiExecutor({
    baseUrl: `http://127.0.0.1:${(s.address() as AddressInfo).port}/api`,
    http: {
      timeoutMs: 5000,
      maxResponseBytes: 10000,
      allowPrivateNetwork: true,
    } as never,
  });
  const op = d("getInvoice", calls["getInvoice"]!.request).operation;
  expect((await ex.execute(op, { path: { number: "A 1?x=#" } })).ok).toBe(true);
  for (const bad of ["../x", "a/b", "%2e%2e%2fx"])
    expect((await ex.execute(op, { path: { number: bad } })).errorCode).toBe(
      "invalid-arguments",
    );
  s.close();
  expect(seen).toEqual(["/api/invoices/A%201%3Fx%3D%23"]);
});

test("P3 no value changes the structure of a JSON body", () => {
  const { template } = d("addNote", calls["addNote"]!.request);
  fc.assert(
    fc.property(fc.jsonValue(), fc.string({ unit: "binary" }), (a, b) => {
      const out = JSON.parse(
        JSON.stringify(fill(template!, { text: a, author: b } as never)),
      );
      expect(Object.keys(out)).toEqual(["note", "source"]);
      expect(Object.keys(out.note)).toEqual(["text", "author"]);
      expect(out.note.text).toEqual(JSON.parse(JSON.stringify(a)));
      expect(out.source).toBe("agent");
    }),
    { numRuns: 5000 },
  );
});

test("P4 no value changes the structure of an XML body", () => {
  const t = {
    "o:order": {
      "@xmlns:o": "urn:x",
      "@id": "{id}",
      customer: "{c}",
      item: "{items}",
      fixed: "a&b",
    },
  };
  let refused = 0;
  fc.assert(
    fc.property(
      fc.string({ unit: "binary" }),
      fc.string({
        unit: fc.constantFrom(
          "<",
          ">",
          "&",
          "]",
          '"',
          "'",
          "\r",
          "\n",
          "\t",
          " ",
          "a",
          "!",
          "-",
          "[",
          "\u0000",
        ),
      }),
      fc.array(fc.string({ unit: "grapheme" }), { minLength: 1 }),
      (id, c, items) => {
        let text: string;
        try {
          text = xml(t, { id, c, items });
        } catch (e) {
          expect(String(e)).toContain("cannot carry");
          refused++;
          return;
        }
        expect(readXml(text, new Set(["order.item"]))).toEqual({
          order: { "@id": id, customer: c, item: items, fixed: "a&b" },
        });
      },
    ),
    { numRuns: 5000 },
  );
  console.log("P4 refused as not XML characters:", refused, "of 5000");
});

test("P5 reading XML", () => {
  expect(readXml("<a><b>007</b></a>")).toEqual({ a: { b: "007" } });
  expect(readXml("<a><b>1</b></a>", new Set(["a.b"]))).toEqual({
    a: { b: ["1"] },
  });
  expect(readXml("<a><b>1</b><b>2</b></a>")).toEqual({ a: { b: ["1", "2"] } });
  expect(() => readXml('<!DOCTYPE a [<!ENTITY x "y">]><a>&x;</a>')).toThrow(
    "DOCTYPE",
  );
  expect(() => readXml("<a>&x;</a>")).toThrow();
  expect(() => readXml("<a>".repeat(100000))).toThrow("too deep");
  expect(() => readXml("<a><b></a>")).toThrow();
  expect(
    Object.hasOwn(
      (readXml("<a><__proto__>1</__proto__><b/></a>") as { a: object }).a,
      "__proto__",
    ),
  ).toBe(true);
  for (const [label, item] of [
    ["rows", "<row id='1'><name>abc</name><n>12</n></row>"],
    ["empty elements", "<a/>"],
    ["empty, distinct", null],
  ] as const) {
    const big = `<r>${item === null ? Array.from({ length: 500000 }, (_, i) => `<a${i}/>`).join("") : item.repeat(Math.floor((5 * 1024 * 1024) / item.length))}</r>`;
    const t0 = performance.now();
    const out = JSON.stringify(readXml(big));
    console.log(
      "P5",
      label,
      "MiB in",
      (big.length / 1048576).toFixed(1),
      "out",
      (out.length / 1048576).toFixed(1),
      Math.round(performance.now() - t0),
      "ms",
    );
  }
});

test("P6 what is refused at load", () => {
  const base = {
    method: "GET",
    path: "/a/{x}",
    inputs: { x: { type: "string" } },
  };
  expect(() => d("a", { ...base, path: "/a" })).toThrow("not used");
  expect(() => d("a", { ...base, inputs: {} })).toThrow("not declared");
  expect(() => d("a", { ...base, query: { q: "{x}" } })).toThrow("used twice");
  expect(() => d("a", { ...base, path: "/a/../{x}" })).toThrow("..");
  expect(() =>
    d("a", {
      method: "POST",
      path: "/a",
      inputs: { x: {} },
      body: { json: { a: "Hello {x}" } },
    }),
  ).toThrow("whole value");
  // Unquoted braces are a YAML mapping, not text.
  console.log(
    "P6 unquoted:",
    JSON.stringify(parse("json:\n  text: {text}\n")),
    JSON.stringify(parse("path: /invoices/{number}")),
  );
  for (const y of ["{ path: /invoices/{number} }"]) {
    try {
      console.log("P6 flow:", JSON.stringify(parse(y)));
    } catch (e) {
      console.log("P6 flow error:", String(e).split("\n")[0]);
    }
  }
});

test.runIf(process.env["REAL"])(
  "P7 one public SOAP service",
  async () => {
    const body = xml(
      {
        "soap:Envelope": {
          "@xmlns:soap": "http://schemas.xmlsoap.org/soap/envelope/",
          "soap:Body": {
            Add: { "@xmlns": "http://tempuri.org/", intA: "{a}", intB: "{b}" },
          },
        },
      },
      { a: 2, b: 40 },
    );
    const r = await fetch("http://www.dneonline.com/calculator.asmx", {
      method: "POST",
      headers: {
        "content-type": "text/xml; charset=utf-8",
        soapaction: "http://tempuri.org/Add",
      },
      body,
    });
    const text = await r.text();
    console.log(
      "P7",
      r.status,
      r.headers.get("content-type"),
      JSON.stringify(readXml(text)),
    );
  },
  30000,
);
void ArgumentValidator;

test("P8 two calls with one method and path", () => {
  const at = (id: string) =>
    d(id, {
      method: "POST",
      path: "/rpc",
      body: { json: { jsonrpc: "2.0", id: 1, method: id } },
    });
  expect(
    [at("a.list"), at("b.get")].map((x) => [
      x.operation.operationId,
      x.operation.pathTemplate,
      JSON.stringify(fill(x.template!, {})),
    ]),
  ).toEqual([
    ["a.list", "/rpc", '{"jsonrpc":"2.0","id":1,"method":"a.list"}'],
    ["b.get", "/rpc", '{"jsonrpc":"2.0","id":1,"method":"b.get"}'],
  ]);
  console.log(
    "P8 body schema",
    JSON.stringify(buildInputSchema(at("a.list").operation)),
  );
});
