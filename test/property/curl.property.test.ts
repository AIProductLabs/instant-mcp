// `import curl` on generated commands: no value of the command is in what
// comes out, and any text either converts or is refused in one way.
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { CurlImportError, parseCurl } from "../../src/curl/index.js";
import { shellWords } from "../../src/curl/words.js";
import {
  convertCollection,
  PostmanImportError,
} from "../../src/postman/index.js";
import { check, HOSTILE_STRINGS, TIMEOUT_MS } from "./support.js";

const quoted = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;
const secret = fc
  .stringMatching(/^[A-Za-z0-9_$.*+()[\]-]{8,40}$/)
  .map((text) => `Zq7${text}`);

describe("import curl", () => {
  it(
    "reads a quoted word back as it was",
    () =>
      check(
        fc.property(
          fc.array(fc.string({ unit: "binary" }), { minLength: 1 }),
          (words) => {
            const plain = words.map((word) => word.replace(/\r/g, ""));
            expect(shellWords(plain.map(quoted).join(" "))).toEqual(plain);
          },
        ),
      ),
    TIMEOUT_MS,
  );

  it(
    "lets no value out, wherever it is and wherever it is quoted",
    () =>
      check(
        fc.property(
          fc.array(secret, { minLength: 8, maxLength: 8 }),
          fc.constantFrom("POST", "GET"),
          (s, method) => {
            // A path is no secret by itself: this one is a value too.
            const [query, any, key, user, pass, cookie, cert, note] = s;
            const names = Object.fromEntries(s.map((value) => [value, 1]));
            const command = [
              ...["curl", "-X", method, "-u", `${user}:${pass}`],
              `https://h/a/${query}?q=${encodeURIComponent(query ?? "")}`,
              ...["-H", `X-Any: ${any}`, "-H", `X-Api-Key: ${key}`],
              ...["-b", `a=${cookie}`, "--cert", `c.pem:${cert}`],
              ...["--json", JSON.stringify({ note, ...names })],
            ];
            const text = JSON.stringify(
              convertCollection(parseCurl(command.map(quoted).join(" "))),
            );
            for (const value of s) expect(text).not.toContain(value);
          },
        ),
      ),
    TIMEOUT_MS,
  );

  it(
    "converts any text, or refuses it with its own error",
    () => {
      const part = fc.constantFrom(
        ...HOSTILE_STRINGS,
        ...["'", '"', "\\", "$", "${A}", "$'", "`", "\n", "|", ">", "&", "#"],
        ...[" ", " ", "https://h/a", "-d", "-H", "--json", "-u", "-sX", "@f"],
        ...["a=1", "{}", "X-A: b", "--url", "-G", "--", "<id>", "{{v}}", "%"],
      );
      return check(
        fc.property(fc.array(part, { maxLength: 20 }), (parts) => {
          try {
            convertCollection(parseCurl(`curl ${parts.join("")}`));
          } catch (error) {
            if (
              !(error instanceof CurlImportError) &&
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
