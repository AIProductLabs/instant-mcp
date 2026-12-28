// `response.xmlToJson` in the executor: which answers are converted, what
// becomes of the others, redaction, and that the parser is loaded only then.
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { ResponseOptions } from "../../src/response/index.js";
import {
  ApiExecutor,
  type ExecutionLogEntry,
} from "../../src/executor/index.js";
import { httpSettings, operation } from "./helpers.js";

interface Answer {
  readonly status?: number;
  readonly type?: string;
  readonly truncated?: boolean;
  readonly secret?: string;
}

async function call(
  body: string | Uint8Array,
  response: ResponseOptions | undefined,
  answer: Answer = {},
) {
  const entries: ExecutionLogEntry[] = [];
  const { secret } = answer;
  const executor = new ApiExecutor({
    baseUrl: "https://api.example.com",
    http: httpSettings(),
    ...(response !== undefined && {
      responses: new Map([["testOp", response]]),
    }),
    logger: { log: (entry) => entries.push(entry) },
    ...(secret !== undefined && {
      credentialProvider: {
        resolve: () =>
          Promise.resolve({
            headers: { "x-api-key": "header-value" },
            secrets: [secret],
          }),
        secrets: () => [secret],
      },
    }),
    httpClient: {
      send: () =>
        Promise.resolve({
          status: answer.status ?? 200,
          statusText: "",
          headers: { "content-type": answer.type ?? "text/xml" },
          body:
            typeof body === "string" ? new TextEncoder().encode(body) : body,
          truncated: answer.truncated ?? false,
        }),
    },
  });
  const result = await executor.execute(operation(), {});
  return { result, entry: entries[0] };
}

const ON = { xmlToJson: true } as const;
const ORDER = "<order><id>007</id><item><sku>a</sku></item></order>";

describe("response.xmlToJson", () => {
  it.each([
    "text/xml",
    "application/xml; charset=utf-8",
    "application/atom+xml",
    "image/svg+xml",
    "model/x3d+xml; charset=utf-8",
  ])("converts %s, and says the body is JSON", async (type) => {
    const { result, entry } = await call(ORDER, ON, { type });
    expect(result.body).toBe('{"order":{"id":"007","item":{"sku":"a"}}}');
    expect(result.contentType).toBe("application/json");
    expect(entry).toMatchObject({
      outcome: "ok",
      responseBytes: ORDER.length,
      returnedBytes: result.body.length,
    });
  });

  it("applies select, with [] for a list of one, and maxBytes", async () => {
    const select = await call(ORDER, { ...ON, select: ["order.item[]"] });
    expect(select.result.body).toBe(
      '{"order":{"item":[{"sku":"a"}]}}\n\n' +
        "[response shaped by the server configuration: fields were left out; 32 of 43 bytes returned]",
    );
    const omit = await call(ORDER, { ...ON, omit: ["order.item"] });
    expect(omit.result.body).toContain('{"order":{"id":"007"}}');
    const cut = await call(ORDER, { ...ON, maxBytes: 9 });
    expect(cut.result.body).toMatch(/^\{"order":\n\n\[response shaped/);
  });

  it("reads the character set", async () => {
    const { result } = await call(Buffer.from("<a>é</a>", "latin1"), ON, {
      type: "text/xml; charset=ISO-8859-1",
    });
    expect(result.body).toBe('{"a":"é"}');
  });

  it.each<[string, string, Answer, string]>([
    ["a DOCTYPE", "<!DOCTYPE a><a/>", {}, "it has a DOCTYPE, which is refused"],
    ["an unknown entity", "<a>&x;</a>", {}, "it is not well-formed XML"],
    [
      "deep nesting",
      "<a>".repeat(65) + "</a>".repeat(65),
      {},
      "its elements are nested too deeply",
    ],
    [
      "an unknown character set",
      "<a/>",
      { type: "text/xml; charset=x-none" },
      "its character set is not known",
    ],
  ])("returns %s as text with a note", async (_name, body, answer, why) => {
    const { result } = await call(body, { ...ON, select: ["a"] }, answer);
    expect(result.ok).toBe(true);
    expect(result.contentType).toMatch(/^text\/xml/);
    expect(result.body).toBe(
      `${body}\n\n[XML answer not converted to JSON: ${why}]`,
    );
  });

  it("returns invalid bytes as text with a note, not as JSON", async () => {
    const bytes = Buffer.from("<a>\xff</a>", "latin1");
    const { result } = await call(bytes, ON);
    expect(result.contentType).toBe("text/xml");
    expect(result.body).toBe(
      "<a>\ufffd</a>\n\n[XML answer not converted to JSON: it has bytes that are not valid in its character set]",
    );
  });

  it("leaves image/svg+xml out without the option", async () => {
    const { result } = await call("<svg/>", undefined, {
      type: "image/svg+xml",
    });
    expect(result.body).toBe("(binary body of 6 bytes omitted)");
  });

  it("does not convert an answer that was cut, even one that parses", async () => {
    const { result } = await call(ORDER, ON, { truncated: true });
    expect(result.body.startsWith(`${ORDER}\n\n[response truncated`)).toBe(
      true,
    );
    expect(result.body).toContain(
      "[XML answer not converted to JSON: it was cut at http.maxResponseBytes]",
    );
  });

  it("still applies maxBytes to an answer that stays text", async () => {
    const { result } = await call("<a>&x;</a>", { ...ON, maxBytes: 3 });
    expect(result.body).toBe(
      "<a>\n\n[XML answer not converted to JSON: it is not well-formed XML; the result was cut to its first 3 bytes]",
    );
  });

  it("leaves errors, JSON and empty answers as they are", async () => {
    const error = await call("<e/>", ON, { status: 500 });
    expect(error.result).toMatchObject({
      body: "<e/>",
      contentType: "text/xml",
    });
    const json = await call('{"a": 1}', ON, { type: "application/json" });
    expect(json.result.body).toBe('{"a": 1}');
    const empty = await call("", ON);
    expect(empty.result.body).toBe("(empty body)");
  });

  it("changes nothing without the option", async () => {
    const without = await call(ORDER, { select: ["order.id"] });
    expect(without.result.body).toBe(ORDER);
    expect(without.result.contentType).toBe("text/xml");
    expect((await call(ORDER, undefined)).result.body).toBe(ORDER);
  });
});

describe("response.xmlToJson: secrets", () => {
  const secret = `s&<k>"y'1`;

  // Every character can be written as it is, by name or by number.
  it.each([
    "s&amp;&lt;k&gt;\"y'1",
    "s&amp;&lt;k>\"y'1",
    "s&amp;&lt;k>&quot;y'1",
    "s&amp;&lt;k&gt;&quot;y&apos;1",
    "s&#38;&#60;k>&#34;y&#39;1",
    "&#x73;&#x26;&#x003C;k&#x3e;&quot;y&#39;&#49;",
  ])("redacts %s in an answer that stays text", async (form) => {
    for (const [body, answer] of [
      [`<a>${form}&x;</a>`, {}],
      [`<!DOCTYPE a><a b="${form}">&amp;</a>`, {}],
      [`<a>&lt;${form}`, { truncated: true }],
    ] as const) {
      const { result } = await call(body, ON, { ...answer, secret });
      expect(result.body.startsWith(body.replace(form, "[REDACTED]"))).toBe(
        true,
      );
    }
  });

  it("redacts one that appears only once converted", async () => {
    const plain = "topsecret";
    const hidden = "<a><b>top&#115;ecret</b><c>top<!-- -->secret</c></a>";
    const { result } = await call(hidden, ON, { secret: plain });
    expect(result.body).toBe('{"a":{"b":"[REDACTED]","c":"[REDACTED]"}}');
  });
});

describe("the XML parser", () => {
  // A process of its own, on the built files: the test runner has loaded
  // the parser already.
  const loaded = (options: string) =>
    execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { createRequire } from "node:module";
         const { ApiExecutor } = await import(${JSON.stringify(resolve(__dirname, "../../dist/executor/index.js"))});
         const executor = new ApiExecutor({
           baseUrl: "https://api.example.com",
           http: { timeoutMs: 1000, maxResponseBytes: 1000, allowPrivateNetwork: false },
           responses: new Map([["op", ${options}]]),
           httpClient: { send: async () => ({ status: 200, statusText: "", headers: { "content-type": "text/xml" }, body: new TextEncoder().encode("<a/>"), truncated: false }) },
         });
         await executor.execute({ operationId: "op", kind: "http", method: "GET", pathTemplate: "/", parameters: [], isWrite: false, inputSchema: { type: "object" } }, {});
         const cache = Object.keys(createRequire(import.meta.url).cache);
         console.log(cache.some((file) => file.includes("saxes")));`,
      ],
      { encoding: "utf8" },
    ).trim();

  it("is loaded only with the option", () => {
    expect(loaded('{ select: ["a"] }')).toBe("false");
    expect(loaded("{ xmlToJson: true }")).toBe("true");
  });
});
