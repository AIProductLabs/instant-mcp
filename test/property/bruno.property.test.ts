// `import bruno` on generated collections: no value of a collection is in what
// comes out, and any file either converts or is refused in one way.
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { BruSyntaxError, parseBru } from "../../src/bruno/bru.js";
import { bruValues, looseValues } from "../../src/bruno/values.js";
import {
  BrunoImportError,
  convertBruno,
  parseBruno,
} from "../../src/bruno/index.js";
import {
  convertCollection,
  PostmanImportError,
} from "../../src/postman/index.js";
import { check, HOSTILE_STRINGS, TIMEOUT_MS } from "./support.js";

const secret = fc
  .stringMatching(/^[A-Za-z0-9_$.*+()[\]-]{8,40}$/)
  .map((text) => `Zq7${text}`);

describe("import bruno", () => {
  it(
    "lets no saved value out, wherever it is and wherever it is quoted",
    () =>
      check(
        fc.property(
          fc.array(secret, { minLength: 12, maxLength: 12 }),
          fc.constantFrom("bearer", "apikey", "basic", "oauth2", "new"),
          fc.constantFrom("token", "password", "clientSecret", "username"),
          fc.boolean(),
          (s, type, member, asUrl) => {
            const credential = asUrl ? `https://${s[0]}/x` : (s[0] ?? "");
            const quoted = `Use ${[credential, ...s.slice(1)].join(" or ")}.`;
            const pair = (i: number, name: string) => ({
              ...{ name, value: s[i], description: quoted },
            });
            const source = stringify({
              opencollection: "1.0.0",
              info: { name: `API ${credential}` },
              docs: { content: quoted },
              config: {
                environments: [{ name: "a", variables: [pair(1, "a")] }],
                clientCertificates: [{ passphrase: s[2] }],
              },
              request: {
                auth: { type, [member]: credential },
                variables: [pair(3, "b")],
              },
              items: [
                {
                  info: { name: `Folder ${s[4]}`, type: "folder" },
                  request: { headers: [pair(4, "X-Folder")] },
                  items: [
                    {
                      info: { name: `Call ${s[5]}`, type: "http" },
                      docs: quoted,
                      http: {
                        method: "POST",
                        url: `{{ h }}/a/:id/${s[6]}?q=${encodeURIComponent(s[7] ?? "")}`,
                        params: [
                          { ...pair(7, "q"), type: "query" },
                          { ...pair(8, "id"), type: "path" },
                          { ...pair(6, "off"), disabled: true },
                        ],
                        headers: [pair(5, "X-Any"), pair(9, "X-Api-Key")],
                        body: {
                          type: "json",
                          data: JSON.stringify({ n: s[10], [s[10] ?? ""]: 1 }),
                        },
                      },
                      examples: [
                        {
                          response: {
                            body: { data: JSON.stringify({ n: s[11] }) },
                          },
                        },
                      ],
                    },
                  ],
                },
              ],
            });
            const text = JSON.stringify(convertCollection(parseBruno(source)));
            for (const value of s) expect(text).not.toContain(value);
          },
        ),
      ),
    TIMEOUT_MS,
  );

  it(
    "reads back what a Bru file is written with, and knows its values",
    () => {
      const name = fc.stringMatching(/^[A-Za-z"{][A-Za-z0-9 :"{}_-]{0,20}$/);
      const pair = fc.record({
        name,
        value: secret,
        disabled: fc.boolean(),
        description: fc.stringMatching(/^[a-z"\\ ]{1,20}$/),
      });
      return check(
        fc.property(
          fc.array(pair),
          secret,
          fc.boolean(),
          (pairs, text, crlf) => {
            const lines = pairs.flatMap((it, i) => [
              `  @description("${it.description.replace(/["\\]/g, "\\$&")}")`,
              `  ${it.disabled ? "~" : ""}"${it.name.replaceAll('"', '\\"')}": ${i % 2 === 0 ? it.value : `'''\n    ${it.value}\n  '''`}`,
            ]);
            const body = `{\n  "n": "${text}"\n}`;
            const source = [
              ...["headers {", ...lines, "}", "", "body:json {"],
              ...body.split("\n").map((line) => `  ${line}`),
              "}",
            ].join(crlf ? "\r\n" : "\n");
            const blocks = parseBru(source);
            expect(blocks).toEqual([
              { name: "headers", pairs, text: "" },
              { name: "body:json", pairs: [], text: body },
            ]);
            for (const values of [bruValues(blocks), looseValues(source)])
              for (const { value } of pairs)
                expect(JSON.stringify(values)).toContain(value);
          },
        ),
      );
    },
    TIMEOUT_MS,
  );

  it(
    "converts any document, or refuses it with its own error",
    () => {
      const word = fc.constantFrom(
        ...HOSTILE_STRINGS,
        ...["a", "{{ v }}", "{{?a b}}", ":id", "h/a?b=1", "folder", "http"],
        ...["json", "form-urlencoded", "path", "script", "grpc", "graphql"],
      );
      const { tree } = fc.letrec((tie) => ({
        tree: fc.oneof(
          { maxDepth: 6 },
          word,
          fc.constantFrom(null, 0, 1.5, true),
          fc.array(tie("tree"), { maxLength: 3 }),
          fc.dictionary(
            fc.constantFrom(
              ...["info", "name", "type", "http", "url", "method", "headers"],
              ...["params", "value", "body", "data", "auth", "docs", "items"],
              ...["request", "runtime", "scripts", "code", "examples"],
              ...["description", "content", "selected", "__proto__"],
            ),
            tie("tree"),
          ),
        ),
      }));
      return check(
        fc.property(fc.array(tree), tree, (items, any) => {
          const http = { url: any, body: any, params: any, headers: any };
          const root = JSON.parse(
            JSON.stringify({
              opencollection: "1.0.0",
              ...{ info: any, docs: any, config: any, request: any },
              items: [...items, { info: any, http, runtime: any }],
            }),
          ) as Parameters<typeof convertBruno>[0]["root"];
          for (const read of [
            () => parseBruno(JSON.stringify(root)),
            () => convertBruno({ root, values: [] }),
          ])
            try {
              convertCollection(read());
            } catch (error) {
              if (
                !(error instanceof BrunoImportError) &&
                !(error instanceof PostmanImportError)
              )
                throw error;
            }
          expect(Object.keys(Object.prototype)).toEqual([]);
        }),
      );
    },
    TIMEOUT_MS,
  );

  it(
    "reads any text as Bru, or says that it is not",
    () => {
      const piece = fc.constantFrom(
        ...["get {", "docs {", "}", "\n", "\n}", "  ", "~", '"', "'''", "["],
        ...["]", "@a(", ")", "@b", ":", "a", "\\", "\r\n", "\t", "example {"],
      );
      return check(
        fc.property(fc.array(piece, { maxLength: 40 }), (pieces) => {
          const text = pieces.join("");
          looseValues(text);
          try {
            bruValues(parseBru(text));
          } catch (error) {
            expect(error).toBeInstanceOf(BruSyntaxError);
          }
        }),
      );
    },
    TIMEOUT_MS,
  );
});
