import { describe, expect, it } from "vitest";
import {
  ResponseShaper,
  shapingNote,
  type ResponseOptions,
} from "../../src/response/index.js";

function shape(options: ResponseOptions, value: unknown) {
  const body = typeof value === "string" ? value : JSON.stringify(value);
  return new ResponseShaper(options).shape(body);
}

function shaped(options: ResponseOptions, value: unknown): unknown {
  return JSON.parse(shape(options, value).text);
}

const FORECAST = {
  "@context": ["https://geojson.org/geojson-ld/geojson-context.jsonld"],
  type: "Feature",
  geometry: { type: "Polygon", coordinates: [[[-97.1, 39.7]]] },
  properties: {
    units: "us",
    periods: [
      { number: 1, name: "Tonight", detailedForecast: "Clear.", icon: "a" },
      { number: 2, name: "Friday", detailedForecast: "Sunny.", icon: "b" },
    ],
  },
};

describe("select", () => {
  it("keeps only the listed paths, for every array element", () => {
    expect(
      shaped(
        {
          select: [
            "properties.periods[].name",
            "properties.periods[].detailedForecast",
          ],
        },
        FORECAST,
      ),
    ).toEqual({
      properties: {
        periods: [
          { name: "Tonight", detailedForecast: "Clear." },
          { name: "Friday", detailedForecast: "Sunny." },
        ],
      },
    });
  });

  it("keeps a whole subtree at the end of a path", () => {
    expect(shaped({ select: ["geometry", "type"] }, FORECAST)).toEqual({
      type: "Feature",
      geometry: FORECAST.geometry,
    });
  });

  it("keeps the order of the response, not of the paths", () => {
    expect(shape({ select: ["b", "a"] }, { a: 1, b: 2, c: 3 }).text).toBe(
      '{"a":1,"b":2}',
    );
  });

  it("lets a shorter path win over a longer one", () => {
    expect(shaped({ select: ["a.b", "a"] }, { a: { b: 1, c: 2 } })).toEqual({
      a: { b: 1, c: 2 },
    });
  });

  it("selects from a response that is an array", () => {
    expect(
      shaped({ select: ["[].id"] }, [
        { id: 1, x: 1 },
        { id: 2, x: 2 },
      ]),
    ).toEqual([{ id: 1 }, { id: 2 }]);
    expect(shaped({ select: ["[]"] }, [1, 2])).toEqual([1, 2]);
  });

  it("gives an empty object when no path matches", () => {
    expect(shaped({ select: ["nope.deeper"] }, FORECAST)).toEqual({});
    expect(shaped({ select: ["a"] }, [1, 2])).toEqual({});
    expect(shaped({ select: ["a"] }, '"text"')).toEqual({});
    expect(shaped({ select: ["a"] }, null)).toEqual({});
  });

  it("does not look inside an array without [] or an object with []", () => {
    expect(
      shaped(
        { select: ["list.id", "map[].id", "kept"] },
        {
          list: [{ id: 1 }],
          map: { id: 1 },
          kept: true,
        },
      ),
    ).toEqual({ kept: true });
  });

  it("drops array elements a path cannot apply to", () => {
    expect(
      shaped({ select: ["items[].id"] }, { items: [{ id: 1 }, 7, {}, null] }),
    ).toEqual({ items: [{ id: 1 }, {}] });
  });

  it("treats __proto__ and constructor as ordinary keys", () => {
    const body = '{"__proto__":{"polluted":true},"constructor":1,"x":2}';
    const out = shape({ select: ["__proto__", "constructor"] }, body);
    expect(out.text).toBe('{"__proto__":{"polluted":true},"constructor":1}');
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
  });
});

describe("omit", () => {
  it("drops the listed paths and keeps the rest", () => {
    expect(
      shaped(
        { omit: ["@context", "geometry", "properties.periods[].icon"] },
        FORECAST,
      ),
    ).toEqual({
      type: "Feature",
      properties: {
        units: "us",
        periods: [
          { number: 1, name: "Tonight", detailedForecast: "Clear." },
          { number: 2, name: "Friday", detailedForecast: "Sunny." },
        ],
      },
    });
  });

  it("leaves a response alone when no path matches", () => {
    expect(
      shaped({ omit: ["nope", "type.deeper", "geometry[]"] }, FORECAST),
    ).toEqual(FORECAST);
    expect(shaped({ omit: ["a"] }, [1])).toEqual([1]);
    expect(shaped({ omit: ["a"] }, 3)).toBe(3);
  });

  it("empties an array whose elements are all omitted", () => {
    expect(shaped({ omit: ["a[]", "[]"] }, { a: [1, 2] })).toEqual({ a: [] });
    expect(shaped({ omit: ["[]"] }, [1, 2])).toEqual([]);
  });

  it("applies after select", () => {
    expect(
      shaped(
        {
          select: ["properties.periods"],
          omit: ["properties.periods[].icon", "properties.periods[].number"],
        },
        FORECAST,
      ),
    ).toEqual({
      properties: {
        periods: [
          { name: "Tonight", detailedForecast: "Clear." },
          { name: "Friday", detailedForecast: "Sunny." },
        ],
      },
    });
  });
});

describe("numbers", () => {
  it("writes a number back as the upstream wrote it", () => {
    const body =
      '{"id":12345678901234567890,"price":1.10,"big":1e400,"n":-0.0,"drop":1}';
    expect(shape({ omit: ["drop"] }, body).text).toBe(
      '{"id":12345678901234567890,"price":1.10,"big":1e400,"n":-0.0}',
    );
    expect(shape({ select: ["id"] }, body).text).toBe(
      '{"id":12345678901234567890}',
    );
  });

  it("does not treat a kept number as an object to look inside", () => {
    const body = '{"id":12345678901234567890}';
    expect(shape({ select: ["id.x"] }, body).text).toBe("{}");
    expect(shape({ omit: ["id.x"] }, body).text).toBe(body);
  });
});

describe("maxBytes", () => {
  it("cuts a longer body and reports it", () => {
    const out = shape({ maxBytes: 10 }, { a: "0123456789" });
    expect(out.text).toBe('{"a":"0123');
    expect(out).toMatchObject({ bytes: 10, cut: true, filtered: false });
  });

  it("leaves a body that fits untouched, byte for byte", () => {
    const body = '{ "a" : 1.0 }';
    expect(shape({ maxBytes: 13 }, body)).toEqual({
      text: body,
      bytes: 13,
      filtered: false,
      notJson: false,
      cut: false,
    });
  });

  it("never cuts inside a character", () => {
    // "é" is 2 bytes and "€" is 3.
    expect(shape({ maxBytes: 3 }, '"é€"').text).toBe('"é');
    expect(shape({ maxBytes: 4 }, '"é€"').text).toBe('"é');
    expect(shape({ maxBytes: 6 }, '"é€"').text).toBe('"é€');
  });

  it("applies after select", () => {
    const out = shape({ select: ["a"], maxBytes: 5 }, { a: 12345, b: "x" });
    expect(out.text).toBe('{"a":');
    expect(out).toMatchObject({ filtered: true, cut: true, bytes: 5 });
  });
});

describe("redaction of the rewritten text", () => {
  const redact = (text: string) => text.split("abc123").join("[REDACTED]");
  // Each copy is escaped, so it is only found once the body is written back.
  const body = `{"x":"${"\\u0061bc123".repeat(10)}","y":1}`;

  it("comes before maxBytes and before the size is measured", () => {
    const shaper = new ResponseShaper({ select: ["x"], maxBytes: 70 });
    expect(shaper.shape(body)).toMatchObject({ bytes: 68, cut: false });
    const out = shaper.shape(body, redact);
    expect(out.text).toBe(`{"x":"${"[REDACTED]".repeat(6)}[RED`);
    expect(out).toMatchObject({ bytes: 70, cut: true, filtered: true });
  });

  it("is counted in the size when nothing is cut", () => {
    const out = new ResponseShaper({ select: ["x"] }).shape(body, redact);
    expect(out.text).toBe(`{"x":"${"[REDACTED]".repeat(10)}"}`);
    expect(out).toMatchObject({ bytes: 108, cut: false });
  });

  it("is not applied to a body that was not rewritten", () => {
    const untouched = new ResponseShaper({ maxBytes: 500 }).shape(body, redact);
    expect(untouched.text).toBe(body);
    const invalid = new ResponseShaper({ select: ["x"] }).shape(
      "abc123 {",
      redact,
    );
    expect(invalid).toMatchObject({ text: "abc123 {", notJson: true });
  });
});

describe("a body that is not JSON", () => {
  it("is returned as it is, and says so", () => {
    const out = shape({ select: ["a"] }, '{"a": 1, "b"');
    expect(out).toEqual({
      text: '{"a": 1, "b"',
      bytes: 12,
      filtered: false,
      notJson: true,
      cut: false,
    });
  });

  it("is still cut to maxBytes", () => {
    const out = shape({ omit: ["a"], maxBytes: 4 }, "not json");
    expect(out).toMatchObject({ text: "not ", notJson: true, cut: true });
  });
});

describe("ResponseShaper.active", () => {
  it("is false when the options change nothing", () => {
    expect(new ResponseShaper({}).active).toBe(false);
    expect(new ResponseShaper({ select: [], omit: [] }).active).toBe(false);
    expect(new ResponseShaper({ maxBytes: 1 }).active).toBe(true);
    expect(new ResponseShaper({ omit: ["a"] }).active).toBe(true);
  });

  it("refuses a malformed path", () => {
    expect(() => new ResponseShaper({ select: ["a..b"] })).toThrow(
      /not a valid path/,
    );
  });
});

describe("shapingNote", () => {
  const base = {
    text: "",
    bytes: 40,
    filtered: false,
    notJson: false,
    cut: false,
  };

  it("says nothing when nothing changed", () => {
    expect(shapingNote(base, 40, 100)).toBeUndefined();
  });

  it("says fields were left out, with both sizes", () => {
    expect(shapingNote({ ...base, filtered: true }, 13000, undefined)).toBe(
      "[response shaped by the server configuration: fields were left out; 40 of 13000 bytes returned]",
    );
  });

  it("says the result was cut", () => {
    expect(shapingNote({ ...base, cut: true }, 13000, 40)).toBe(
      "[response shaped by the server configuration: the result was cut to its first 40 bytes; 40 of 13000 bytes returned]",
    );
    expect(shapingNote({ ...base, filtered: true, cut: true }, 13000, 40)).toBe(
      "[response shaped by the server configuration: fields were left out and the result was cut to its first 40 bytes; 40 of 13000 bytes returned]",
    );
  });

  it("says when a body could not be shaped", () => {
    expect(shapingNote({ ...base, notJson: true }, 40, undefined)).toBe(
      "[response not shaped: the body is not valid JSON, so no fields were left out]",
    );
    expect(
      shapingNote({ ...base, notJson: true, cut: true }, 90, 40),
    ).toContain(
      "the result was cut to its first 40 bytes; 40 of 90 bytes returned",
    );
  });
});
