// `import postman` on generated collections: no value of the collection is in
// what comes out, and any JSON either converts or is refused in one way.
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { JsonObject } from "../../src/openapi/refs.js";
import {
  convertCollection,
  parseCollection,
  PostmanImportError,
} from "../../src/postman/index.js";
import { check, HOSTILE_STRINGS, TIMEOUT_MS } from "./support.js";

const schema =
  "https://schema.getpostman.com/json/collection/v2.1.0/collection.json";
const secret = fc
  .stringMatching(/^[A-Za-z0-9_$.*+()[\]-]{8,40}$/)
  .map((text) => `Zq7${text}`);
const word = fc.constantFrom(...HOSTILE_STRINGS, "a", "token", "{{v}}", ":id");

describe("import postman", () => {
  it(
    "lets no saved value out, wherever it is and wherever it is quoted",
    () =>
      check(
        fc.property(
          fc.array(secret, { minLength: 8, maxLength: 8 }),
          fc.constantFrom("bearer", "apikey", "basic", "oauth2", "custom"),
          fc.constantFrom("POST", "GET"),
          (s, type, method) => {
            const quoted = `Use ${s.join(" or ")}.`;
            const entry = (i: number, key: string) => ({
              key,
              value: s[i],
              description: quoted,
            });
            const root = parseCollection(
              JSON.stringify({
                info: { name: `API ${s[0]}`, description: quoted, schema },
                auth: { type, [type]: [entry(0, "value")] },
                variable: [entry(1, "v"), entry(2, "password")],
                item: [
                  {
                    name: `Call ${s[3]}`,
                    request: {
                      method,
                      description: quoted,
                      header: [entry(3, "X-Any"), entry(4, "X-Api-Key")],
                      url: {
                        host: ["{{base}}"],
                        path: ["a", ":id", s[5]],
                        query: [entry(5, "q")],
                        variable: [entry(6, "id")],
                      },
                      body: {
                        mode: "raw",
                        raw: JSON.stringify({ note: s[7], [s[7] ?? ""]: 1 }),
                      },
                    },
                    response: [{ body: quoted }],
                  },
                ],
              }),
            );
            const text = JSON.stringify(convertCollection(root));
            for (const value of s)
              expect(text).not.toContain(JSON.stringify(value).slice(1, -1));
          },
        ),
      ),
    TIMEOUT_MS,
  );

  it(
    "converts any JSON, or refuses it with its own error",
    () => {
      const { tree } = fc.letrec((tie) => ({
        tree: fc.oneof(
          { maxDepth: 6 },
          word,
          fc.constantFrom(null, 0, 1.5, true),
          fc.array(tie("tree"), { maxLength: 3 }),
          fc.dictionary(
            fc.constantFrom(
              ...["name", "item", "request", "url", "host", "path", "query"],
              ...["key", "value", "variable", "header", "body", "mode", "raw"],
              ...["urlencoded", "method", "auth", "event", "description"],
              "__proto__",
            ),
            tie("tree"),
          ),
        ),
      }));
      return check(
        fc.property(fc.array(tree), tree, (item, url) => {
          const root = JSON.parse(
            JSON.stringify({
              info: { name: "x", schema },
              item: [...item, { name: "r", request: { url, body: url } }],
            }),
          ) as JsonObject;
          try {
            convertCollection(root);
          } catch (error) {
            if (!(error instanceof PostmanImportError)) throw error;
          }
          expect(Object.keys(Object.prototype)).toEqual([]);
        }),
      );
    },
    TIMEOUT_MS,
  );
});
