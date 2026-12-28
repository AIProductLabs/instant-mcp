// Response shaping end to end (issue #51): the NWS forecast through the
// runtime, and what `validate` and `serve` say about a `response` section.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { run, type CliIo } from "../src/cli/run.js";
import { parseConfig } from "../src/config/index.js";
import type {
  ExecutionLogEntry,
  HttpClient,
  HttpRequest,
} from "../src/executor/index.js";
import { createRuntime } from "../src/runtime/index.js";
import { textOf } from "./executor/helpers.js";

const NWS = resolve(__dirname, "../examples/nws");

function capture(): CliIo & { out: string; err: string } {
  const io = {
    out: "",
    err: "",
    stdout: (t: string) => void (io.out += t),
    stderr: (t: string) => void (io.err += t),
  };
  return io;
}

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function writeConfig(response: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-shaping-"));
  dirs.push(dir);
  const path = join(dir, "instant-mcp.yaml");
  writeFileSync(
    path,
    [
      "version: 1",
      "api:",
      `  openapi: ${JSON.stringify(join(NWS, "openapi.json"))}`,
      "  baseUrl: https://api.weather.gov",
      "operations:",
      "  point:",
      "  gridpoint_forecast:",
      "    response:",
      ...response.map((line) => `      ${line}`),
      "",
    ].join("\n"),
  );
  return path;
}

/** A forecast the size and shape of the one api.weather.gov returns. */
function forecast(): string {
  const period = (number: number) => ({
    number,
    name: `Period ${number}`,
    startTime: "2026-12-07T18:00:00-06:00",
    endTime: "2026-12-08T06:00:00-06:00",
    isDaytime: number % 2 === 0,
    temperature: 30 + number,
    temperatureUnit: "F",
    temperatureTrend: "",
    probabilityOfPrecipitation: { unitCode: "wmoUnit:percent", value: 10 },
    windSpeed: "5 to 10 mph",
    windDirection: "NW",
    icon: "https://api.weather.gov/icons/land/night/few?size=medium",
    shortForecast: "Mostly Clear",
    detailedForecast: `Mostly clear, with a low around ${30 + number}. Northwest wind 5 to 10 mph.`,
  });
  return JSON.stringify(
    {
      "@context": [
        "https://geojson.org/geojson-ld/geojson-context.jsonld",
        {
          "@version": "1.1",
          wx: "https://api.weather.gov/ontology#",
          geo: "http://www.opengis.net/ont/geosparql#",
          unit: "http://codes.wmo.int/common/unit/",
          "@vocab": "https://api.weather.gov/ontology#",
        },
      ],
      type: "Feature",
      geometry: {
        type: "Polygon",
        coordinates: [
          Array.from({ length: 5 }, (_, i) => [
            -97.1 - i / 100,
            39.7 + i / 100,
          ]),
        ],
      },
      properties: {
        units: "us",
        forecastGenerator: "BaselineForecastGenerator",
        generatedAt: "2026-12-07T22:10:11+00:00",
        updateTime: "2026-12-07T20:27:27+00:00",
        validTimes: "2026-12-07T14:00:00+00:00/P7DT11H",
        elevation: { unitCode: "wmoUnit:m", value: 441.96 },
        periods: Array.from({ length: 14 }, (_, i) => period(i + 1)),
      },
    },
    null,
    4,
  );
}

function upstream(
  status: number,
  body: string,
): HttpClient & {
  requests: HttpRequest[];
} {
  const requests: HttpRequest[] = [];
  return {
    requests,
    send: (request) => {
      requests.push(request);
      return Promise.resolve({
        status,
        statusText: status === 200 ? "OK" : "Not Found",
        headers: {
          "content-type":
            status === 200
              ? "application/geo+json"
              : "application/problem+json",
        },
        body: new TextEncoder().encode(body),
        truncated: false,
      });
    },
  };
}

async function nwsRuntime(
  response: Record<string, unknown> | undefined,
  client: HttpClient,
) {
  const entries: ExecutionLogEntry[] = [];
  const config = parseConfig(
    {
      version: 1,
      api: { openapi: "./openapi.json", baseUrl: "https://api.weather.gov" },
      operations: {
        gridpoint_forecast: response === undefined ? null : { response },
      },
    },
    { source: join(NWS, "instant-mcp.yaml"), env: {} },
  );
  const runtime = await createRuntime({
    config,
    httpClient: client,
    logger: { log: (entry) => entries.push(entry) },
  });
  return { runtime, entries };
}

const ARGS = { wfo: "TOP", x: 31, y: 80 };
const SELECT = [
  "properties.periods[].name",
  "properties.periods[].detailedForecast",
];

describe("the NWS forecast with select", () => {
  it("contains only the listed fields, at a fraction of the size", async () => {
    const body = forecast();
    const original = Buffer.byteLength(body);
    expect(original).toBeGreaterThan(8_000);
    const { runtime, entries } = await nwsRuntime(
      { select: SELECT },
      upstream(200, body),
    );
    const result = await runtime.callTool("gridpoint_forecast", ARGS);
    expect(result.ok).toBe(true);

    const [, json = "", note = ""] = textOf(result).split("\n\n");
    const shaped = JSON.parse(json) as {
      properties: { periods: Record<string, unknown>[] };
    };
    expect(Object.keys(shaped)).toEqual(["properties"]);
    expect(Object.keys(shaped.properties)).toEqual(["periods"]);
    expect(shaped.properties.periods).toHaveLength(14);
    for (const period of shaped.properties.periods)
      expect(Object.keys(period)).toEqual(["name", "detailedForecast"]);

    const returned = Buffer.byteLength(json);
    expect(returned).toBeLessThan(original / 4);
    expect(note).toBe(
      `[response shaped by the server configuration: fields were left out; ${returned} of ${original} bytes returned]`,
    );
    expect(entries).toEqual([
      expect.objectContaining({
        operationId: "gridpoint_forecast",
        outcome: "ok",
        responseBytes: original,
        returnedBytes: returned,
      }),
    ]);
  });

  it("returns a non-2xx response unshaped", async () => {
    const problem = JSON.stringify({
      type: "https://api.weather.gov/problems/NotFound",
      title: "Not Found",
      status: 404,
      detail: "No forecast for that grid.",
    });
    const { runtime, entries } = await nwsRuntime(
      { select: SELECT, maxBytes: 10 },
      upstream(404, problem),
    );
    const result = await runtime.callTool("gridpoint_forecast", ARGS);
    expect(result.ok).toBe(false);
    expect(textOf(result)).toBe(
      `HTTP 404 Not Found\nContent-Type: application/problem+json\n\n${problem}`,
    );
    expect(entries[0]).not.toHaveProperty("returnedBytes");
  });

  it("is byte for byte what it was without a response section", async () => {
    const body = forecast();
    const { runtime, entries } = await nwsRuntime(
      undefined,
      upstream(200, body),
    );
    const result = await runtime.callTool("gridpoint_forecast", ARGS);
    expect(textOf(result)).toBe(
      `HTTP 200 OK\nContent-Type: application/geo+json\n\n${body}`,
    );
    expect(entries[0]).not.toHaveProperty("returnedBytes");
  });
});

describe("validate and a response section", () => {
  it("accepts paths the description documents, without a warning", async () => {
    const io = capture();
    const path = writeConfig([
      "select:",
      "  - properties.periods[].name",
      "  - properties.periods[].detailedForecast",
      "maxBytes: 4000",
    ]);
    expect(await run(["validate", "--config", path], io)).toBe(0);
    expect(io.out).toContain("Tools (2):");
    expect(io.err).toBe("");
  });

  it("warns about a path the documented response cannot match", async () => {
    const io = capture();
    const path = writeConfig([
      "select:",
      "  - properties.periods[].name",
      "  - properties.periods[].detailedForcast",
      "omit:",
      "  - geometri",
    ]);
    expect(await run(["validate", "--config", path], io)).toBe(0);
    expect(io.err).toBe(
      'instant-mcp validate: warning: operations.gridpoint_forecast.response.select[1]: path "properties.periods[].detailedForcast" matches nothing in the response the OpenAPI document describes for this operation; check its spelling\n' +
        'instant-mcp validate: warning: operations.gridpoint_forecast.response.omit[0]: path "geometri" matches nothing in the response the OpenAPI document describes for this operation; check its spelling\n',
    );
  });

  it("does not compare the paths of an XML answer with the JSON one", async () => {
    const io = capture();
    const path = writeConfig(["xmlToJson: true", "select:", "  - dwml.data[]"]);
    expect(await run(["validate", "--config", path], io)).toBe(0);
    expect(io.err).toBe("");
  });

  it.each(["validate", "serve"])(
    "%s stops on a malformed path, naming the operation and the path",
    async (command) => {
      const io = capture();
      const path = writeConfig(["select:", "  - properties..periods"]);
      expect(await run([command, "--config", path], io)).toBe(1);
      expect(io.out).toBe("");
      expect(io.err).toContain("Invalid configuration");
      expect(io.err).toContain(
        "operations.gridpoint_forecast.response.select[0]: is not a valid path: a missing key at character 12",
      );
    },
  );
});
