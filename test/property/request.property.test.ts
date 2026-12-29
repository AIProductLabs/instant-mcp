// Properties of the request builder (constitution, principle II): whatever an
// agent passes as tool arguments, the request goes to the configured origin
// and base path, with the path shape the API description gave it.
//
// The operations are not built by hand: each case writes an OpenAPI document
// and loads it, so the properties also cover what the loader lets through.
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  ApiExecutor,
  ArgumentError,
  ArgumentValidator,
  buildRequest,
  EnvCredentialProvider,
  type HttpRequest,
  type ToolArguments,
} from "../../src/executor/index.js";
import {
  normalizeOpenApiDocument,
  type NormalizedOperation,
} from "../../src/openapi/index.js";
import { queryPairName, sameQueryName } from "../../src/openapi/query-name.js";
import type { Json } from "../../src/openapi/refs.js";
import { httpSettings } from "../executor/helpers.js";
import { check, hostileString, RUNS, TIMEOUT_MS } from "./support.js";

const BASES = [
  "https://api.example.com",
  "https://api.example.com/",
  "https://api.example.com/v1",
  "https://api.example.com/v1/",
  "http://h.test:8080/a/b",
  "https://[2001:db8::1]:8443/api",
  "https://api.example.com/a%20b",
  "http://203.0.113.7:3000",
] as const;

type Kind = "string" | "number" | "boolean" | "array" | "object" | "any";

interface ParamSpec {
  readonly name: string;
  readonly in: "path" | "query" | "header";
  readonly kind: Kind;
  readonly explode: boolean | undefined;
}

const SCHEMAS: Readonly<Record<Kind, Json>> = {
  string: { type: "string" },
  number: { type: "number" },
  boolean: { type: "boolean" },
  array: { type: "array", items: { type: "string" } },
  object: { type: "object", additionalProperties: { type: "string" } },
  any: {},
};

const kind: fc.Arbitrary<Kind> = fc.constantFrom(
  "string",
  "string",
  "string",
  "number",
  "boolean",
  "array",
  "object",
  "any",
);
const explode = fc.constantFrom(undefined, true, false);

const pathParamName = fc.oneof(
  fc.constantFrom("id", "a", "b", "__proto__", "constructor", "x.y", "x-y"),
  fc.stringMatching(/^[A-Za-z0-9_.~-]{1,6}$/),
);

/** One piece of a path segment: literal text, a template variable, or a brace on its own. */
type Piece = { readonly literal: string } | { readonly variable: string };

const piece: fc.Arbitrary<Piece> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc
      .stringMatching(/^[A-Za-z0-9\-._~!$&'()*+,;=:@%]{0,4}$/)
      .map((literal) => ({ literal })),
  },
  {
    weight: 2,
    arbitrary: fc
      .constantFrom(".", "..", "%2e", "%2E%2e", ".%2E", "%2f", "%5c", "{", "}")
      .map((literal) => ({ literal })),
  },
  { weight: 5, arbitrary: pathParamName.map((variable) => ({ variable })) },
);

interface Template {
  readonly text: string;
  readonly variables: readonly string[];
}

const template: fc.Arbitrary<Template> = fc
  .array(fc.array(piece, { maxLength: 3 }), { minLength: 1, maxLength: 4 })
  .map((segments) => ({
    text: segments
      .map(
        (pieces) =>
          "/" +
          pieces
            .map((p) => ("literal" in p ? p.literal : `{${p.variable}}`))
            .join(""),
      )
      .join(""),
    variables: [
      ...new Set(
        segments.flat().flatMap((p) => ("variable" in p ? [p.variable] : [])),
      ),
    ],
  }));

const queryName = fc.constantFrom(
  "q",
  "limit",
  "__proto__",
  "constructor",
  "a b",
  "a&b",
  "a=b",
  "q[]",
  "caf\u00e9",
  "#",
  "?",
  "a+b",
  "'",
  "%2f",
);
const headerName = fc.constantFrom(
  "x-a",
  "X-Trace",
  "x-api-key",
  "__proto__",
  "if-none-match",
);

interface Case {
  readonly template: string;
  readonly params: readonly ParamSpec[];
}

const operationCase: fc.Arbitrary<Case> = fc
  .record({
    template,
    pathKinds: fc.array(fc.tuple(kind, explode), {
      minLength: 8,
      maxLength: 8,
    }),
    query: fc.uniqueArray(fc.tuple(queryName, kind, explode), {
      maxLength: 3,
      selector: ([name]) => name,
    }),
    header: fc.uniqueArray(fc.tuple(headerName, kind, explode), {
      maxLength: 2,
      selector: ([name]) => name.toLowerCase(),
    }),
  })
  .map(({ template: t, pathKinds, query, header }) => ({
    template: t.text,
    params: [
      ...t.variables.map((name, i): ParamSpec => {
        const [k, e] = pathKinds[i % pathKinds.length] ?? ["string", undefined];
        return { name, in: "path", kind: k, explode: e };
      }),
      ...query.map(([name, k, e]): ParamSpec => ({
        name,
        in: "query",
        kind: k,
        explode: e,
      })),
      ...header.map(([name, k, e]): ParamSpec => ({
        name,
        in: "header",
        kind: k,
        explode: e,
      })),
    ],
  }));

/** The one operation of a document written for `c`, or undefined when the loader refused it. */
function load(c: Case): NormalizedOperation | undefined {
  const document: Json = {
    openapi: "3.0.3",
    info: { title: "Property test", version: "1" },
    paths: {
      [c.template]: {
        get: {
          operationId: "op",
          parameters: c.params.map((p) => ({
            name: p.name,
            in: p.in,
            required: p.in === "path",
            ...(p.explode !== undefined && { explode: p.explode }),
            schema: SCHEMAS[p.kind],
          })),
          responses: {},
        },
      },
    },
  };
  return normalizeOpenApiDocument(document).operations[0];
}

const stringMap = fc.dictionary(hostileString, hostileString, { maxKeys: 3 });

function valueFor(k: Kind): fc.Arbitrary<unknown> {
  switch (k) {
    case "string":
      return hostileString;
    case "number":
      return fc.oneof(fc.integer(), fc.double());
    case "boolean":
      return fc.boolean();
    case "array":
      return fc.array(hostileString, { maxLength: 3 });
    case "object":
      return stringMap;
    case "any":
      return fc.oneof(
        hostileString,
        fc.array(hostileString, { maxLength: 3 }),
        stringMap,
        fc.jsonValue({ maxDepth: 3 }),
      );
  }
}

/** Arguments of the right shape for `c`; optional parameters are sometimes left out. */
function argumentsFor(c: Case): fc.Arbitrary<ToolArguments> {
  const group = (location: ParamSpec["in"]) => {
    const params = c.params.filter((p) => p.in === location);
    if (params.length === 0) return fc.constant(undefined);
    return fc
      .tuple(
        ...params.map((p) =>
          p.in === "path"
            ? valueFor(p.kind).map((value) => ({ value }))
            : fc.option(
                valueFor(p.kind).map((value) => ({ value })),
                { freq: 4 },
              ),
        ),
      )
      .map((values) => {
        const out: Record<string, unknown> = {};
        values.forEach((entry, i) => {
          const name = params[i]?.name;
          if (entry !== null && name !== undefined)
            Object.defineProperty(out, name, {
              value: entry.value,
              enumerable: true,
            });
        });
        return out;
      });
  };
  return fc
    .record({
      path: group("path"),
      query: group("query"),
      header: group("header"),
    })
    .map(({ path, query, header }) => ({
      ...(path !== undefined && { path }),
      ...(query !== undefined && { query }),
      ...(header !== undefined && { header }),
    }));
}

const caseWithArguments = operationCase.chain((c) =>
  fc.tuple(fc.constant(c), argumentsFor(c), fc.constantFrom(...BASES)),
);

/** Every string a value contributes to the request: itself, its items, or its keys and values. */
function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (typeof value === "object" && value !== null)
    return Object.entries(value).flatMap(([k, v]) => [k, ...strings(v)]);
  return [];
}

/** False for text with a lone surrogate, which has no UTF-8 form. */
function isWellFormed(text: string): boolean {
  try {
    encodeURIComponent(text);
    return true;
  } catch {
    return false;
  }
}

function basePath(base: string): string {
  return new URL(base).pathname.replace(/\/+$/, "");
}

function decodeOnce(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** The properties every built request has, for any operation and any arguments. */
function expectPinned(
  url: URL,
  base: string,
  operation: NormalizedOperation,
): void {
  const configured = new URL(base);
  expect(url.origin).toBe(configured.origin);
  expect(url.protocol).toBe(configured.protocol);
  expect(url.hostname).toBe(configured.hostname);
  expect(url.port).toBe(configured.port);
  expect(url.username).toBe("");
  expect(url.password).toBe("");
  expect(url.hash).toBe("");
  const prefix = basePath(base);
  expect(url.pathname.startsWith(`${prefix}/`)).toBe(true);
  // No argument added or removed a path segment.
  expect(url.pathname.split("/").length).toBe(
    `${prefix}${operation.pathTemplate}`.split("/").length,
  );
  expect(url.pathname).not.toContain("\\");
  for (const segment of url.pathname.split("/")) {
    const decoded = decodeOnce(segment);
    expect(decoded === "." || decoded === "..", url.pathname).toBe(false);
  }
  // Parsing the text again gives the same URL: nothing is left to normalize.
  expect(new URL(url.href).href).toBe(url.href);
}

describe("buildRequest: properties", () => {
  it(
    "keeps the origin, the base path and the number of path segments, for any operation the loader accepts and any valid arguments",
    async () => {
      const validator = new ArgumentValidator();
      let built = 0;
      await check(
        fc.property(caseWithArguments, ([c, args, base]) => {
          const operation = load(c);
          if (operation === undefined) return;
          const checked = validator.check(operation, args);
          if (!checked.ok) return;

          let prepared;
          try {
            prepared = buildRequest(base, operation, checked.args);
          } catch (error) {
            // A refusal is always about an argument. An OriginPinError here
            // would mean the loader accepted an operation that cannot be
            // called, or an argument got as far as the final check.
            expect(error).toBeInstanceOf(ArgumentError);
            return;
          }
          built++;
          expectPinned(prepared.url, base, operation);

          for (const [name, value] of Object.entries(prepared.headers)) {
            expect(name).toBe(name.toLowerCase());
            expect(value).toMatch(/^[\t\x20-\x7e]*$/);
          }
        }),
      );
      // The generator must not make the property pass by never building.
      expect(built).toBeGreaterThan(RUNS / 10);
    },
    TIMEOUT_MS,
  );

  it(
    "sends a scalar query argument as exactly one pair that decodes to the argument",
    async () => {
      await check(
        fc.property(
          queryName,
          hostileString.filter(isWellFormed),
          fc.constantFrom(...BASES),
          (name, value, base) => {
            const operation = load({
              template: "/items",
              params: [
                { name, in: "query", kind: "string", explode: undefined },
              ],
            });
            expect(operation).toBeDefined();
            if (operation === undefined) return;
            const query: Record<string, unknown> = {};
            Object.defineProperty(query, name, { value, enumerable: true });
            const { url } = buildRequest(base, operation, { query });
            expectPinned(url, base, operation);
            expect([...url.searchParams.entries()]).toEqual([[name, value]]);
          },
        ),
      );
    },
    TIMEOUT_MS,
  );

  /**
   * Decoding round by round, the plain way to say what a server that decodes
   * any number of times would read. The builder must agree with it, without
   * taking a round per level of encoding.
   */
  function decodedRoundByRound(raw: string): string {
    let text = raw;
    for (;;) {
      const next = text.replace(/%(25|2e|2f|5c)/gi, (_match, hex: string) =>
        String.fromCharCode(parseInt(hex, 16)),
      );
      if (next === text) return text;
      text = next;
    }
  }

  it(
    "refuses a path value exactly when decoding it any number of times gives a separator",
    async () => {
      const item = load({
        template: "/items/{id}/detail",
        params: [{ name: "id", in: "path", kind: "any", explode: undefined }],
      });
      expect(item).toBeDefined();
      if (item === undefined) return;
      // Short strings over the characters escapes are made of, so that most
      // of them hold escapes, nested and broken ones included.
      const piece = fc.constantFrom(
        "%",
        "25",
        "2",
        "5",
        "2e",
        "2E",
        "2f",
        "2F",
        "5c",
        "5C",
        "%25",
        "%2e",
        "%2f",
        ".",
        "x",
      );
      let refused = 0;
      let built = 0;
      await check(
        fc.property(
          fc.array(piece, { minLength: 1, maxLength: 12 }),
          (pieces) => {
            const id = pieces.join("");
            const decoded = decodedRoundByRound(id);
            const expected =
              decoded.includes("/") ||
              decoded.includes("\\") ||
              decoded.includes("..") ||
              decoded === ".";
            let error: unknown;
            try {
              buildRequest(BASES[0], item, { path: { id } });
            } catch (caught) {
              error = caught;
            }
            if (expected) {
              refused++;
              expect(error, id).toBeInstanceOf(ArgumentError);
            } else {
              built++;
              expect(error, id).toBeUndefined();
            }
          },
        ),
      );
      expect(refused).toBeGreaterThan(RUNS / 10);
      expect(built).toBeGreaterThan(RUNS / 10);
    },
    TIMEOUT_MS,
  );

  /**
   * A separator hidden in a path value: "/", "\" or "..", as written or
   * percent-encoded one to three times, in either letter case.
   */
  const hiddenSeparator: fc.Arbitrary<string> = fc
    .record({
      separator: fc.constantFrom("/", "\\", ".."),
      // Which of the separator's characters the first round encodes.
      mask: fc.array(fc.boolean(), { minLength: 2, maxLength: 2 }),
      rounds: fc.integer({ min: 0, max: 3 }),
      upper: fc.boolean(),
    })
    .map(({ separator, mask, rounds, upper }) => {
      if (rounds === 0) return separator;
      const hex = (c: string) => {
        const code = c.charCodeAt(0).toString(16);
        return `%${upper ? code.toUpperCase() : code}`;
      };
      let text = [...separator]
        // A dot may stay as written; a slash or backslash is always encoded.
        .map((c, i) => (c === "." && mask[i] === false ? c : hex(c)))
        .join("");
      for (let round = 1; round < rounds; round++)
        text = text.replaceAll("%", "%25");
      return text;
    });

  const safeText = fc.stringMatching(/^[A-Za-z0-9_~-]{0,6}$/);

  it(
    'refuses a path value that holds "/", "\\" or "..", written as is or percent-encoded, anywhere in the value',
    async () => {
      const item = load({
        template: "/items/{id}/detail",
        params: [{ name: "id", in: "path", kind: "any", explode: undefined }],
      });
      expect(item).toBeDefined();
      if (item === undefined) return;
      await check(
        fc.property(
          fc.tuple(safeText, hiddenSeparator, safeText).map((p) => p.join("")),
          fc.constantFrom("scalar", "item", "key", "value"),
          fc.constantFrom(...BASES),
          (bad, where, base) => {
            const id =
              where === "scalar"
                ? bad
                : where === "item"
                  ? ["ok", bad]
                  : where === "key"
                    ? { [bad]: "ok" }
                    : { ok: bad };
            expect(() => buildRequest(base, item, { path: { id } })).toThrow(
              ArgumentError,
            );
          },
        ),
      );
    },
    TIMEOUT_MS,
  );

  it(
    "refuses a header value with a line break or another control character",
    async () => {
      const operation = load({
        template: "/items",
        params: [
          { name: "x-a", in: "header", kind: "any", explode: undefined },
        ],
      });
      expect(operation).toBeDefined();
      if (operation === undefined) return;
      const breaker = fc.constantFrom(
        "\r",
        "\n",
        "\r\n",
        "\u0000",
        "\u000b",
        "\u007f",
        "\u0085",
        "\u2028",
      );
      await check(
        fc.property(
          fc
            .tuple(hostileString, breaker, hostileString)
            .map((p) => p.join("")),
          fc.constantFrom("scalar", "item", "key", "value"),
          (bad, where) => {
            const value =
              where === "scalar"
                ? bad
                : where === "item"
                  ? ["ok", bad]
                  : where === "key"
                    ? { [bad]: "ok" }
                    : { ok: bad };
            expect(() =>
              buildRequest(BASES[0], operation, { header: { "x-a": value } }),
            ).toThrow(ArgumentError);
          },
        ),
      );
    },
    TIMEOUT_MS,
  );
});

describe("ApiExecutor: properties", () => {
  const secret = fc.stringMatching(/^[A-Za-z0-9_-]{16,40}$/);

  it(
    "never puts the credential in the URL, and sends it in the configured header only",
    async () => {
      let sent = 0;
      await check(
        fc.property(
          caseWithArguments,
          secret,
          fc.boolean(),
          async ([c, args, base], token, bearer) => {
            const operation = load(c);
            if (operation === undefined) return;
            // An agent does not know the credential, so it is not an argument.
            fc.pre(!strings(args).some((s) => s.includes(token)));

            const header = bearer ? "authorization" : "x-api-key";
            const value = bearer ? `Bearer ${token}` : token;
            const requests: HttpRequest[] = [];
            const executor = new ApiExecutor({
              baseUrl: base,
              http: httpSettings(),
              credentialProvider: new EnvCredentialProvider(
                bearer
                  ? { type: "bearer", env: "TOKEN" }
                  : { type: "header", env: "TOKEN", header },
                { TOKEN: token },
              ),
              httpClient: {
                send: (request) => {
                  requests.push(request);
                  return Promise.resolve({
                    status: 200,
                    statusText: "OK",
                    headers: { "content-type": "application/json" },
                    body: new TextEncoder().encode("{}"),
                    truncated: false,
                  });
                },
              },
            });
            await executor.execute(operation, args);

            for (const request of requests) {
              sent++;
              expectPinned(request.url, base, operation);
              expect(request.url.href).not.toContain(token);
              expect(decodeOnce(request.url.href)).not.toContain(token);
              // The configured credential wins over a header parameter of
              // the same name, and reaches no other header.
              expect(request.headers[header]).toBe(value);
              for (const [name, sentValue] of Object.entries(request.headers))
                if (name !== header) expect(sentValue).not.toContain(token);
            }
          },
        ),
      );
      expect(sent).toBeGreaterThan(RUNS / 10);
    },
    TIMEOUT_MS,
  );
});

describe("a credential in the query (specs/266-query-credentials)", () => {
  const KEY = "query-key-266/+ '&=";
  const name = fc.constantFrom("api_key", "key", "$key", "a.b");
  // The name itself and the ways a loose server reads as the same one.
  const spelled = (parameter: string) =>
    fc.oneof(
      fc.constantFrom(
        parameter,
        parameter.toUpperCase(),
        ` ${parameter}`,
        `${parameter}[]`,
        `${parameter}[0]`,
        `${parameter}\u0000x`,
        parameter.replace("_", "."),
        `${parameter}=x&${parameter}`,
        `x&${parameter}`,
        encodeURIComponent(parameter),
      ),
      hostileString,
    );
  const scenario = name.chain((parameter) =>
    fc.record({
      parameter: fc.constant(parameter),
      explode: fc.boolean(),
      text: fc.oneof(
        hostileString,
        fc.constantFrom(
          `&${parameter}=x`,
          `x&${parameter}=x#`,
          `;${parameter}=x`,
        ),
      ),
      filter: fc.dictionary(spelled(parameter), hostileString, { maxKeys: 3 }),
    }),
  );

  it(
    "no argument changes, repeats or removes the parameter",
    async () => {
      let sent = 0;
      let refused = 0;
      await check(
        fc.asyncProperty(
          scenario,
          async ({ parameter, explode, text, filter }) => {
            const operation = load({
              template: "/items",
              params: [
                { name: "q", in: "query", kind: "string", explode: undefined },
                { name: "filter", in: "query", kind: "object", explode },
              ],
            });
            if (operation === undefined) throw new Error("the operation loads");
            const requests: HttpRequest[] = [];
            const executor = new ApiExecutor({
              baseUrl: "https://api.example.com/v1",
              http: httpSettings(),
              credentialParameters: [parameter],
              credentialProvider: new EnvCredentialProvider(
                { type: "query", parameter, env: "K" },
                { K: KEY },
              ),
              httpClient: {
                send: (request) => {
                  requests.push(request);
                  return Promise.resolve({
                    status: 200,
                    statusText: "OK",
                    headers: { "content-type": "text/plain" },
                    body: new TextEncoder().encode(request.url.href),
                    truncated: false,
                  });
                },
              },
            });
            const result = await executor.execute(operation, {
              query: { q: text, filter },
            });
            expect(result.body).not.toContain(KEY);
            expect(result.body).not.toContain(encodeURIComponent(KEY));
            const [request] = requests;
            if (request === undefined) {
              expect(result.errorCode).toBe("invalid-arguments");
              refused++;
              return;
            }
            sent++;
            const same = request.url.search
              .slice(1)
              .split("&")
              .filter((pair) => sameQueryName(queryPairName(pair), parameter));
            expect(same).toHaveLength(1);
            expect(request.url.searchParams.getAll(parameter)).toEqual([KEY]);
          },
        ),
      );
      // Both outcomes happened, so neither check was empty.
      expect(sent).toBeGreaterThan(0);
      expect(refused).toBeGreaterThan(0);
    },
    TIMEOUT_MS,
  );
});
