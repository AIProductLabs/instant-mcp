// The XML reader: a text written from a value reads back as that value, and
// no text makes it throw.
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { xmlToJson } from "../../src/xml/read.js";
import { check, hostileString, TIMEOUT_MS } from "./support.js";

// What XML 1.0 can carry, without the line breaks a reader changes.
const allowed = /^[\t\n\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]$/u;
const text = hostileString.map((value) =>
  [...value].filter((ch) => allowed.test(ch)).join(""),
);
const escaped = (value: string) =>
  value.replace(/[&<>"\t\n]/g, (ch) => `&#${ch.charCodeAt(0)};`);

describe("xmlToJson", () => {
  it(
    "gives back every value as it was, in its own place",
    async () => {
      await check(
        fc.property(
          fc.array(text, { minLength: 1, maxLength: 4 }),
          text,
          (items, attribute) => {
            const xml = `<r a="${escaped(attribute)}">${items
              .map((item) => `<i>${escaped(item)}</i>`)
              .join("")}<end/></r>`;
            expect(xmlToJson(xml, (path) => path.at(-1) === "i")).toEqual({
              ok: true,
              value: { r: { "@a": attribute, i: items, end: "" } },
            });
          },
        ),
      );
    },
    TIMEOUT_MS,
  );

  it(
    "answers for any text, and refuses every DOCTYPE",
    async () => {
      const piece = fc.oneof(
        hostileString,
        fc.constantFrom(
          "<a>",
          "</a>",
          "<a",
          "&",
          "&lt;",
          "<!--",
          "]]>",
          "<?",
          "<![CDATA[",
        ),
      );
      await check(
        fc.property(fc.array(piece, { maxLength: 8 }), (pieces) => {
          const body = pieces.join("");
          expect(typeof xmlToJson(body).ok).toBe("boolean");
          expect(xmlToJson(`<!DOCTYPE a>${body}`).ok).toBe(false);
        }),
      );
    },
    TIMEOUT_MS,
  );
});
