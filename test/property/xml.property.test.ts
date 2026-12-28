// The XML reader: a text written from a value reads back as that value, and
// no text makes it throw.
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { redactXml } from "../../src/executor/result.js";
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

describe("redactXml", () => {
  // How one character is written: as it is where XML allows it, or as a reference.
  const names: Readonly<Record<string, string>> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&apos;",
  };
  const written = (ch: string, way: number): string => {
    const code = ch.codePointAt(0) ?? 0;
    if (way === 0) return `&#${code};`;
    if (way === 1) return `&#x00${code.toString(16)};`;
    if (way === 2 || ch === "&" || ch === "<") return names[ch] ?? ch;
    return ch;
  };
  const character = fc.constantFrom(..."&<>\"'ab\u00e9\u{1f600}");
  const piece = fc.tuple(character, fc.nat({ max: 3 }));

  it(
    "finds a secret however each character is written, and nothing else",
    async () => {
      await check(
        fc.property(
          fc.array(piece, { minLength: 1, maxLength: 8 }),
          fc.array(
            fc.constantFrom("|", "&amp;amp;", "&#33;", "&no;", "&#x110000;"),
            {
              maxLength: 4,
            },
          ),
          (pieces, around) => {
            const secret = pieces.map(([ch]) => ch).join("");
            const form = pieces.map(([ch, way]) => written(ch, way)).join("");
            // Not a secret that is part of what is around it.
            fc.pre(!"&amp;".includes(secret) && !/^[&a]+$/.test(secret));
            const side = `|${around.join("")}|`;
            expect(redactXml(`${side}${form}${side}${form}`, [secret])).toBe(
              `${side}[REDACTED]${side}[REDACTED]`,
            );
          },
        ),
      );
    },
    TIMEOUT_MS,
  );

  it("replaces secrets that overlap as one", () => {
    expect(redactXml("x a&#98;cd y", ["abc", "bcd"])).toBe("x [REDACTED] y");
    expect(redactXml("x&#38;y", ["x&", "x&y"])).toBe("[REDACTED]");
  });
});
