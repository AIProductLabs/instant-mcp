// `import har` on generated sessions: no value of a session is in what comes
// out, and any file either converts or is refused in one way.
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { HarImportError, parseHar } from "../../src/har/index.js";
import {
  convertCollection,
  PostmanImportError,
} from "../../src/postman/index.js";
import { check, HOSTILE_STRINGS, TIMEOUT_MS } from "./support.js";

const API = "https://api.example.com";
const secret = fc
  .stringMatching(/^[A-Za-z0-9_$.*+()[\]-]{8,40}$/)
  .map((text) => `Zq7${text}`);
const convert = (entries: unknown): string => {
  const { collection, recorded } = parseHar(
    JSON.stringify({ log: { entries } }),
    API,
  );
  return JSON.stringify(convertCollection(collection, { recorded }));
};

describe("import har", () => {
  it(
    "lets no value out, wherever it is and wherever it is quoted",
    () =>
      check(
        fc.property(
          fc.array(secret, { minLength: 9, maxLength: 9 }),
          fc.constantFrom(API, "https://other.example"),
          fc.boolean(),
          (s, site, encoded) => {
            const [query, header, cookie, sent, answer, form, hash, set, part] =
              s;
            const field = (name: string, value = "") => [{ name, value }];
            const text = JSON.stringify({ a: answer });
            const holder = {
              request: {
                method: "POST",
                url: `${site}/x?q=${encodeURIComponent(query ?? "")}#t=${hash}`,
                headers: field("X-Any", header),
                cookies: field("c", cookie),
                postData: {
                  mimeType: "application/json",
                  text: JSON.stringify({ sent }),
                  params: field("p", form),
                },
              },
              response: {
                headers: field("Set-Cookie", `s=${set}; Path=/`),
                content: {
                  mimeType: "application/json",
                  text: encoded ? Buffer.from(text).toString("base64") : text,
                  ...(encoded && { encoding: "base64" }),
                },
              },
            };
            const upload = {
              request: {
                method: "POST",
                url: `${site}/up`,
                postData: {
                  mimeType: "multipart/form-data; boundary=x",
                  text: `--x\r\nContent-Disposition: form-data; name="a"\r\n\r\n${part}\r\n--x--`,
                },
              },
            };
            // Each is a part of a path, and a name, somewhere else.
            const quoting = s.map((value) => ({
              request: {
                method: "PUT",
                url: `${API}/a/${encodeURIComponent(value)}?${encodeURIComponent(value)}=1`,
                postData: {
                  mimeType: "application/json",
                  text: JSON.stringify({ [value]: 1 }),
                },
              },
            }));
            const out = convert([holder, upload, ...quoting]);
            for (const value of s) {
              expect(out).not.toContain(value);
              expect(out).not.toContain(encodeURIComponent(value));
            }
            expect(out).not.toContain("other.example");
          },
        ),
      ),
    TIMEOUT_MS,
  );

  it(
    "converts any file, or refuses it with its own error",
    () => {
      const word = fc.oneof(
        fc.constantFrom(
          ...HOSTILE_STRINGS,
          ...[`${API}/a`, `${API}/%`, `${API}/{{a}}?{{b}}`, "wss://x", "{", ""],
          ...["application/json", "multipart/x", "GET", "base64", "__proto__"],
        ),
        fc.string({ unit: "binary" }),
      );
      const node = fc.letrec((tie) => ({
        any: fc.oneof(
          { maxDepth: 5 },
          word,
          fc.constantFrom(null, 0, 7, true),
          fc.array(tie("any"), { maxLength: 3 }),
          fc.dictionary(
            fc.constantFrom(
              ...["request", "response", "url", "method", "headers", "name"],
              ...["value", "cookies", "postData", "params", "text", "content"],
              ...["mimeType", "encoding", "_webSocketMessages", "data"],
              ...["query", "extensions", "bodySize", "queryString"],
            ),
            tie("any"),
          ),
        ),
      })).any;
      const entry = fc.record({
        request: fc.record({
          url: fc.oneof(
            word.map((it) => `${API}/${it}`),
            node,
          ),
          method: fc.oneof(fc.constantFrom("GET", "POST"), node),
          headers: node,
          postData: node,
          bodySize: node,
        }),
        response: node,
        _resourceType: node,
      });
      return check(
        fc.property(fc.array(fc.oneof(entry, node)), (entries) => {
          try {
            convert(entries);
          } catch (error) {
            if (
              !(error instanceof HarImportError) &&
              !(error instanceof PostmanImportError)
            )
              throw error;
          }
        }),
      );
    },
    TIMEOUT_MS,
  );
});
