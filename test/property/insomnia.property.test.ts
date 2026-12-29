// `import insomnia` on generated exports: no value of the export is in what
// comes out, and any document either converts or is refused in one way.
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  InsomniaImportError,
  parseInsomnia,
} from "../../src/insomnia/index.js";
import {
  convertCollection,
  PostmanImportError,
} from "../../src/postman/index.js";
import { check, HOSTILE_STRINGS, TIMEOUT_MS } from "./support.js";

const secret = fc
  .stringMatching(/^[A-Za-z0-9_$.*+()[\]-]{8,40}$/)
  .map((text) => `Zq7${text}`);

describe("import insomnia", () => {
  it(
    "lets no saved value out, wherever it is and wherever it is quoted",
    () =>
      check(
        fc.property(
          fc.array(secret, { minLength: 12, maxLength: 12 }),
          fc.constantFrom("bearer", "apikey", "basic", "hawk", "oauth2", "x"),
          fc.constantFrom("token", "key", "password", "id", "clientSecret"),
          fc.boolean(),
          (s, type, member, asUrl) => {
            const credential = asUrl ? `https://${s[0]}/${s[0]}` : s[0];
            const quoted = `Use ${[credential, ...s.slice(1)].join(" or ")}.`;
            const pair = (i: number, name: string) => ({
              ...{ id: "pair_1", name, value: s[i], description: quoted },
            });
            // For an API key, "key" is the name of a header.
            const attribute = type === "apikey" ? "value" : member;
            const source = JSON.stringify({
              type: "collection.insomnia.rest/5.0",
              name: `API ${credential}`,
              meta: { description: quoted },
              authentication: { type, [attribute]: credential },
              environments: {
                data: { a: { b: [s[1]] } },
                subEnvironments: [{ data: { password: s[2] } }],
              },
              cookieJar: { cookies: [{ key: "a", value: s[3] }] },
              collection: [
                {
                  name: `Folder ${s[4]}`,
                  environment: { c: s[4] },
                  headers: [pair(5, "X-Folder")],
                  children: [
                    {
                      name: `Call ${s[6]}`,
                      meta: { id: "req_1", description: quoted },
                      method: "POST",
                      url: `{{ _.h }}/a/:id/${s[7]}`,
                      parameters: [pair(7, "q")],
                      pathParameters: [pair(8, "id")],
                      headers: [pair(6, "X-Any"), pair(9, "X-Api-Key")],
                      body: {
                        mimeType: "application/json",
                        text: JSON.stringify({ n: s[10], [s[10] ?? ""]: 1 }),
                      },
                      examples: [
                        { response: { body: JSON.stringify({ n: s[11] }) } },
                      ],
                    },
                  ],
                },
              ],
            });
            const text = JSON.stringify(
              convertCollection(parseInsomnia(source)),
            );
            for (const value of s) expect(text).not.toContain(value);
          },
        ),
      ),
    TIMEOUT_MS,
  );

  it(
    "converts any document, or refuses it with its own error",
    () => {
      const word = fc.constantFrom(
        ...HOSTILE_STRINGS,
        ...["a", "{{ _.v }}", "{% t 'x' %}", ":id", "h/a?b=1", "fld_1"],
        ...["request", "request_group", "workspace", "application/json"],
      );
      const { tree } = fc.letrec((tie) => ({
        tree: fc.oneof(
          { maxDepth: 6 },
          word,
          fc.constantFrom(null, 0, 1.5, true),
          fc.array(tie("tree"), { maxLength: 3 }),
          fc.dictionary(
            fc.constantFrom(
              ...["name", "url", "method", "headers", "parameters", "value"],
              ...["body", "text", "params", "mimeType", "authentication"],
              ...["children", "meta", "id", "_id", "_type", "parentId"],
              ...["data", "environment", "scripts", "key", "type"],
              ...["confidentialKeys", "description", "__proto__"],
            ),
            tie("tree"),
          ),
        ),
      }));
      return check(
        fc.property(fc.array(tree), tree, fc.boolean(), (items, any, is4) => {
          const list = [...items, { name: "r", url: any, body: any }];
          const source = JSON.stringify(
            is4
              ? { _type: "export", __export_format: 4, resources: list }
              : {
                  type: "collection.insomnia.rest/5.0",
                  name: any,
                  meta: any,
                  collection: list,
                  environments: any,
                },
          );
          try {
            convertCollection(parseInsomnia(source));
          } catch (error) {
            if (
              !(error instanceof InsomniaImportError) &&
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
});
