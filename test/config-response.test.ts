// The `response` section of an operation: what loads, what is refused, and
// that a refusal names the operation and the path without quoting it.
import { describe, expect, it } from "vitest";
import {
  ConfigError,
  MAX_RESPONSE_PATHS,
  parseConfig,
} from "../src/config/index.js";

const SOURCE = "/etc/instant-mcp/config.yaml";

function load(operations: Record<string, unknown>) {
  return parseConfig(
    {
      version: 1,
      api: { openapi: "./openapi.json", baseUrl: "https://api.example.com" },
      operations,
    },
    { source: SOURCE, env: {} },
  );
}

function issues(operations: Record<string, unknown>) {
  try {
    load(operations);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return (error as ConfigError).issues;
  }
  throw new Error("expected ConfigError");
}

describe("operations.<id>.response", () => {
  it("loads select, omit, and maxBytes", () => {
    const config = load({
      gridpoint_forecast: {
        response: {
          select: [
            "properties.periods[].name",
            "properties.periods[].detailedForecast",
          ],
          omit: ["properties.periods[].icon"],
          maxBytes: 4000,
        },
      },
      point: null,
    });
    expect(config.operations.get("gridpoint_forecast")).toEqual({
      allowWrite: false,
      response: {
        select: [
          "properties.periods[].name",
          "properties.periods[].detailedForecast",
        ],
        omit: ["properties.periods[].icon"],
        maxBytes: 4000,
      },
    });
    expect(config.operations.get("point")).toEqual({ allowWrite: false });
  });

  it("loads xmlToJson, and treats false as not there", () => {
    expect(
      load({ a: { response: { xmlToJson: true } } }).operations.get("a"),
    ).toEqual({ allowWrite: false, response: { xmlToJson: true } });
    expect(
      load({ a: { response: { xmlToJson: false } } }).operations.get("a"),
    ).toEqual({ allowWrite: false });
    expect(issues({ a: { response: { xmlToJson: "yes" } } })).toEqual([
      {
        path: "operations.a.response.xmlToJson",
        message: "must be true or false",
      },
    ]);
  });

  it.each([
    ["api.mcp", { mcp: { url: "https://mcp.example.com/mcp" } }],
    ["api.graphql", { graphql: { url: "https://api.example.com/graphql" } }],
  ])("refuses xmlToJson with %s", (name, api) => {
    const upstream = Object.values(api)[0];
    const pin = "a".repeat(64);
    let found: readonly { path: string; message: string }[] = [];
    try {
      parseConfig(
        {
          version: 1,
          api: {
            [name.slice(4)]: {
              ...upstream,
              ...(name === "api.mcp"
                ? { tools: "./tools.json", sha256: pin }
                : {
                    schema: "./schema.json",
                    sha256: pin,
                    documents: "./operations.graphql",
                  }),
            },
          },
          operations: {
            a: {
              response: { xmlToJson: true, files: ["image/png"], stream: {} },
            },
          },
        },
        { source: SOURCE, env: {} },
      );
    } catch (error) {
      found = (error as ConfigError).issues;
    }
    expect(found).toEqual([
      {
        path: "operations.a.response.xmlToJson",
        message: `is not used with ${name}: only an HTTP API answers in XML`,
      },
      {
        path: "operations.a.response.files",
        message: `is not used with ${name}: only the files of an HTTP API are returned`,
      },
      {
        path: "operations.a.response.stream",
        message: `is not used with ${name}: only an HTTP API's answer is read as a stream`,
      },
    ]);
  });

  it("treats an empty section as no section", () => {
    expect(load({ a: { response: {} } }).operations.get("a")).toEqual({
      allowWrite: false,
    });
  });

  it("reads files and maxFileBytes", () => {
    const response = { files: ["image/*", "application/pdf"], maxFileBytes: 9 };
    expect(load({ a: { response } }).operations.get("a")).toEqual({
      allowWrite: false,
      response,
    });
  });

  it.each([
    [{}],
    [{ maxItems: 5, maxMs: 1000, endEvent: "done", endData: "[DONE]" }],
  ])("reads stream: %j", (stream) => {
    const response = { stream };
    expect(load({ a: { response } }).operations.get("a")).toEqual({
      allowWrite: false,
      response,
    });
  });

  it("reads headers", () => {
    const response = {
      headers: ["Link", "Location", "Retry-After", "X-Next-Page-Token"],
    };
    expect(load({ a: { response } }).operations.get("a")).toEqual({
      allowWrite: false,
      response,
    });
  });

  it.each([
    "Set-Cookie",
    "set-cookie2",
    "Cookie",
    "Authorization",
    "Proxy-Authorization",
    "Proxy-Authenticate",
    "WWW-Authenticate",
    "Authentication-Info",
    "X-Api-Key",
    "X-Auth-Token",
    "X-Subject-Token",
    "X-CSRF-Token",
    "X-Amz-Security-Token",
    "Mcp-Session-Id",
  ])("refuses the header %s", (name) => {
    expect(issues({ a: { response: { headers: ["Link", name] } } })).toEqual([
      {
        path: "operations.a.response.headers[1]",
        message: "must not be a header that carries a credential or a cookie",
      },
    ]);
  });

  it("keeps allowWrite next to response", () => {
    expect(
      load({
        a: { allowWrite: true, response: { maxBytes: 10 } },
      }).operations.get("a"),
    ).toEqual({ allowWrite: true, response: { maxBytes: 10 } });
  });

  it("names the operation and the path of a malformed path", () => {
    const found = issues({
      gridpoint_forecast: {
        response: { select: ["properties.periods[].name", "SENTINEL..name"] },
      },
    });
    expect(found).toEqual([
      {
        path: "operations.gridpoint_forecast.response.select[1]",
        message: "is not a valid path: a missing key at character 10",
      },
    ]);
  });

  it("reports every malformed path, in select and in omit", () => {
    const found = issues({
      "pets.list": { response: { select: ["a[0]"], omit: ["", "ok", "b."] } },
    });
    expect(found.map((i) => i.path)).toEqual([
      'operations["pets.list"].response.select[0]',
      'operations["pets.list"].response.omit[0]',
      'operations["pets.list"].response.omit[2]',
    ]);
  });

  it.each([
    [{ select: [] }, "response.select", "must list at least one path"],
    [{ omit: [] }, "response.omit", "must list at least one path"],
    [{ select: "a.b" }, "response.select", "must be a list of paths"],
    [{ select: [3] }, "response.select[0]", "must be a path string"],
    [
      { select: Array.from({ length: MAX_RESPONSE_PATHS + 1 }, () => "a") },
      "response.select",
      `must list at most ${MAX_RESPONSE_PATHS} paths`,
    ],
    [{ maxBytes: 0 }, "response.maxBytes", "must be greater than 0"],
    [{ maxBytes: 1.5 }, "response.maxBytes", "must be an integer"],
    [{ maxBytes: "4000" }, "response.maxBytes", "must be a number"],
    [{ transform: "x" }, "response", "unknown field 'transform'"],
    [{ files: [] }, "response.files", "must list at least one media type"],
    [{ files: "image/png" }, "response.files", "must be a list of media types"],
    [
      { files: ["image/*", "*/*"] },
      "response.files[1]",
      "must not be */*: name the types that may be returned",
    ],
    [
      { files: ["text/csv"] },
      "response.files[0]",
      "is a type of text, which is always returned as text",
    ],
    [
      { files: ["application/pdf; x=1"] },
      "response.files[0]",
      "must be one media type without parameters, such as application/pdf, or a range, such as image/*",
    ],
    [{ maxFileBytes: 10 }, "response.maxFileBytes", "is used only with files"],
    [{ headers: [] }, "response.headers", "must list at least one header"],
    [
      { stream: true },
      "response.stream",
      "must be a mapping with maxItems, maxMs, endEvent, or endData",
    ],
    [
      { stream: { maxItems: 0 } },
      "response.stream.maxItems",
      "must be greater than 0",
    ],
    [
      { stream: { endData: "" } },
      "response.stream.endData",
      "must not be empty",
    ],
    [
      { stream: { endEvent: " done" } },
      "response.stream.endEvent",
      "must be one line, without space at its start or end",
    ],
    [{ headers: "Link" }, "response.headers", "must be a list of header names"],
    [
      { headers: ["a b"] },
      "response.headers[0]",
      "must be a valid HTTP header name",
    ],
    [
      { headers: ["Content-Type"] },
      "response.headers[0]",
      "is always returned, so it is not listed",
    ],
    [
      { headers: ["Link", "link"] },
      "response.headers[1]",
      "is given twice; header names do not differ by case",
    ],
  ])("rejects %j", (response, path, message) => {
    expect(issues({ a: { response } })).toEqual([
      { path: `operations.a.${path}`, message },
    ]);
  });

  it("rejects a response section that is not a mapping", () => {
    expect(issues({ a: { response: ["a"] } })).toEqual([
      {
        path: "operations.a.response",
        message:
          "must be a mapping with select, omit, maxBytes, xmlToJson, files, maxFileBytes, headers, or stream",
      },
    ]);
  });
});
