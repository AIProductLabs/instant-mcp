// Which character set an XML answer is read in.
import { describe, expect, it } from "vitest";
import { decodeXml } from "../../src/xml/decode.js";

const latin1 = (text: string) => new Uint8Array(Buffer.from(text, "latin1"));
const utf8 = (text: string) => new Uint8Array(Buffer.from(text, "utf8"));
const utf16le = (text: string) => new Uint8Array(Buffer.from(text, "utf16le"));
const utf16be = (text: string) =>
  new Uint8Array(Buffer.from(text, "utf16le").swap16());
const declaring = (encoding: string) =>
  `<?xml version="1.0" encoding="${encoding}"?><a>é</a>`;

describe("decodeXml", () => {
  it.each<[string, Uint8Array, string]>([
    ["UTF-8 by default", utf8("<a>é</a>"), "text/xml"],
    ["the charset", latin1("<a>é</a>"), "text/xml; charset=ISO-8859-1"],
    ["a quoted charset", latin1("<a>é</a>"), 'text/xml; Charset="iso-8859-1"'],
    ["the declaration", latin1(declaring("ISO-8859-1")), "text/xml"],
    [
      "the charset before the declaration",
      utf8(declaring("ISO-8859-1")),
      "text/xml; charset=utf-8",
    ],
    [
      "a byte order mark before the charset",
      utf8("\ufeff<a>é</a>"),
      "text/xml; charset=iso-8859-1",
    ],
    ["UTF-16 with a mark", utf16le("\ufeff<a>é</a>"), "text/xml"],
    ["big-endian UTF-16 with a mark", utf16be("\ufeff<a>é</a>"), "text/xml"],
    ["UTF-16 without a mark", utf16le("<a>é</a>"), "text/xml; charset=utf-16"],
    ["big-endian, no mark", utf16be("<a>é</a>"), "text/xml; charset=utf-16"],
    ["UTF-8 that is declared as UTF-16", utf8(declaring("utf-16")), "text/xml"],
  ])("%s", (_name, bytes, contentType) => {
    const { text, problem } = decodeXml(bytes, contentType);
    expect(problem).toBeUndefined();
    expect(text).toContain("<a>é</a>");
    expect(text.startsWith("<")).toBe(true);
  });

  it("says when it does not know the character set", () => {
    expect(decodeXml(utf8("<a>é</a>"), "text/xml; charset=x-none")).toEqual({
      text: "<a>é</a>",
      problem: "unknown-character-set",
    });
  });

  it.each<[string, number[], string]>([
    ["UTF-8", [0x3c, 0x61, 0x3e, 0xff, 0x3c, 0x2f, 0x61, 0x3e], "text/xml"],
    ["UTF-16, half a pair", [0x3c, 0, 0x00, 0xd8, 0x3e, 0], "text/xml"],
    ["UTF-16, an odd byte", [0x3c, 0, 0x61, 0, 0x3e], "text/xml"],
    ["Shift_JIS", [0x3c, 0x61, 0x3e, 0x81], "text/xml; charset=shift_jis"],
  ])("says when bytes are not valid in %s", (_name, bytes, contentType) => {
    const decoded = decodeXml(new Uint8Array(bytes), contentType);
    expect(decoded.problem).toBe("invalid-bytes");
    expect(decoded.text).toMatch(/^<.*\ufffd/);
  });

  it("accepts U+FFFD that was sent", () => {
    expect(decodeXml(utf8("<a>\ufffd</a>"), "text/xml")).toEqual({
      text: "<a>\ufffd</a>",
    });
  });
});
