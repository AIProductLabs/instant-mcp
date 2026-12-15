// What is saved for a downloaded document: a Discovery document in canonical
// form, everything else exactly as received.
import { describe, expect, it } from "vitest";
import {
  discoveryFileName,
  savedDescriptionBytes,
} from "../../src/discovery/index.js";

const BOM = String.fromCharCode(0xfeff);
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

const DISCOVERY = {
  kind: "discovery#restDescription",
  name: "tiny",
  protocol: "rest",
  b: [3, 1, { z: 1, a: 2 }],
  a: "é",
};

describe("savedDescriptionBytes", () => {
  it("writes a Discovery document with sorted members, two-space indent and a final newline", () => {
    const saved = decode(
      savedDescriptionBytes(encode(JSON.stringify(DISCOVERY))),
    );
    expect(saved).toBe(
      [
        "{",
        '  "a": "é",',
        '  "b": [',
        "    3,",
        "    1,",
        "    {",
        '      "a": 2,',
        '      "z": 1',
        "    }",
        "  ],",
        '  "kind": "discovery#restDescription",',
        '  "name": "tiny",',
        '  "protocol": "rest"',
        "}",
        "",
      ].join("\n"),
    );
  });

  it("gives the same bytes for the same content in any order, after a BOM and white space", () => {
    const one = savedDescriptionBytes(encode(JSON.stringify(DISCOVERY)));
    const two = savedDescriptionBytes(
      encode(
        `${BOM} \n${JSON.stringify({
          a: "é",
          protocol: "rest",
          b: [3, 1, { a: 2, z: 1 }],
          name: "tiny",
          kind: "discovery#restDescription",
        })}`,
      ),
    );
    expect(decode(two)).toBe(decode(one));
  });

  it("keeps a member named __proto__", () => {
    const text = `{"kind":"discovery#restDescription","__proto__":{"x":1}}`;
    expect(decode(savedDescriptionBytes(encode(text)))).toContain(
      '"__proto__": {',
    );
  });

  it("leaves every other document as received", () => {
    for (const text of [
      '{"openapi":"3.1.0","info":{"title":"t","version":"1"},"paths":{}}',
      "openapi: 3.1.0\ninfo: {title: t, version: '1'}\n",
      '{"kind":"discovery#restDescription",',
      '{"kind":"discovery#directoryList"}',
      "",
    ]) {
      const bytes = encode(text);
      expect(savedDescriptionBytes(bytes)).toBe(bytes);
    }
    const invalid = new Uint8Array([0x7b, 0xff, 0x7d]);
    expect(savedDescriptionBytes(invalid)).toBe(invalid);
  });

  it("leaves a document too deep to write as received", () => {
    const text = `{"kind":"discovery#restDescription","x":${"[".repeat(300)}${"]".repeat(300)}}`;
    const bytes = encode(text);
    expect(savedDescriptionBytes(bytes)).toBe(bytes);
  });
});

describe("discoveryFileName", () => {
  it("names the file after the API", () => {
    expect(discoveryFileName(encode(JSON.stringify(DISCOVERY)))).toBe(
      "tiny.discovery.json",
    );
  });

  it("uses a plain name when the API's name cannot be a file name", () => {
    for (const name of ["../x", "", 7, "a b"])
      expect(
        discoveryFileName(encode(JSON.stringify({ ...DISCOVERY, name }))),
      ).toBe("discovery.json");
  });

  it("gives nothing for another document", () => {
    expect(discoveryFileName(encode('{"openapi":"3.1.0"}'))).toBeUndefined();
    expect(discoveryFileName(encode("openapi: 3.1.0"))).toBeUndefined();
  });
});
