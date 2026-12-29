// `response.files`: which answers are returned as a file, what is said of the
// others, the credential, and what a client and the library are given.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildToolCatalog } from "../src/catalog/index.js";
import {
  ApiExecutor,
  buildRequest,
  type ExecutionLogEntry,
} from "../src/executor/index.js";
import { loadOpenApiBytes } from "../src/openapi/index.js";
import type { ResponseOptions } from "../src/response/index.js";
import type { Runtime } from "../src/runtime/index.js";
import { callRuntimeTool, toMcpToolResult } from "../src/transport/index.js";
import { httpSettings, operation } from "./executor/helpers.js";

const bytes = (text: string) => Uint8Array.from(Buffer.from(text, "latin1"));
const PNG = bytes("\x89PNG\r\n\x1a\nrest");
const PDF = bytes("%PDF-1.7\n\xff\xfe");
const ON = { files: ["image/*", "audio/mpeg", "application/pdf"] };

async function call(
  body: Uint8Array,
  type: string,
  response: ResponseOptions | undefined = ON,
  answer: { status?: number; truncated?: boolean; secret?: string } = {},
) {
  const entries: ExecutionLogEntry[] = [];
  const accepts: (string | undefined)[] = [];
  const { secret } = answer;
  const executor = new ApiExecutor({
    baseUrl: "https://api.example.com",
    http: httpSettings(),
    ...(response !== undefined && {
      responses: new Map([["testOp", response]]),
    }),
    logger: { log: (entry) => entries.push(entry) },
    ...(secret !== undefined && {
      credentialProvider: {
        resolve: () => Promise.resolve({ headers: { "x-api-key": secret } }),
        secrets: () => [secret],
      },
    }),
    httpClient: {
      send: (request) => {
        accepts.push(request.headers["accept"]);
        return Promise.resolve({
          status: answer.status ?? 200,
          statusText: "",
          headers: { "content-type": type },
          body,
          truncated: answer.truncated ?? false,
        });
      },
    },
  });
  const result = await executor.execute(operation(), {});
  return { result, entry: entries[0], accept: accepts[0] };
}

const base64 = (data: Uint8Array) => Buffer.from(data).toString("base64");

describe("response.files", () => {
  it("returns an image as image content", async () => {
    const { result, entry, accept } = await call(PNG, "Image/PNG; q=1");
    expect(result.file).toEqual({ mimeType: "image/png", data: PNG });
    expect(result.truncated).toBe(false);
    expect(toMcpToolResult(result).content).toEqual([
      {
        type: "text",
        text: "HTTP 200\nContent-Type: Image/PNG; q=1\n\n(file of 12 bytes, image/png, attached)",
      },
      { type: "image", mimeType: "image/png", data: base64(PNG) },
    ]);
    expect(entry).toMatchObject({ responseBytes: 12, returnedBytes: 16 });
    expect(accept).toBe(
      "image/*, audio/mpeg, application/pdf, application/json;q=0.9, */*;q=0.5",
    );
  });

  it("returns a PDF as an embedded resource", async () => {
    const { result } = await call(PDF, "application/pdf");
    const content = toMcpToolResult(result).content[1];
    expect(content).toEqual({
      type: "resource",
      resource: {
        uri: expect.stringMatching(
          /^instant-mcp:\/\/file\/[0-9a-f]{32}$/,
        ) as string,
        mimeType: "application/pdf",
        blob: base64(PDF),
      },
    });
  });

  it.each([
    ["audio/mpeg", "audio"],
    ["image/tiff", "resource"],
    ["image/svg+xml", "resource"],
  ])("returns %s as %s", async (type, kind) => {
    const { result } = await call(PDF, type);
    expect(toMcpToolResult(result).content[1]?.type).toBe(kind);
  });

  it("returns only the bytes of a view into a larger buffer", async () => {
    const larger = new Uint8Array([1, 2, ...PDF, 3]);
    const { result } = await call(
      larger.subarray(2, 2 + PDF.byteLength),
      "application/pdf",
    );
    expect(toMcpToolResult(result).content[1]).toMatchObject({
      resource: { blob: base64(PDF) },
    });
  });

  it("without the option, says only how large the file is", async () => {
    const { result, entry, accept } = await call(PNG, "image/png", {
      maxBytes: 5,
    });
    expect(result.body).toBe("(binary body of 12 bytes omitted)");
    expect(result.file).toBeUndefined();
    expect(entry).not.toHaveProperty("returnedBytes");
    expect(accept).toBe("application/json, */*;q=0.5");
  });

  it("does not return a type that is not allowed", async () => {
    const { result } = await call(PDF, "application/zip");
    expect(result.file).toBeUndefined();
    expect(result.body).toBe(
      "(file of 11 bytes not returned: its type is not one that the operation's response.files allows)",
    );
  });

  it("counts the limit after base64", async () => {
    const at = await call(PNG, "image/png", { ...ON, maxFileBytes: 16 });
    expect(at.result.file).toBeDefined();
    const over = await call(PNG, "image/png", { ...ON, maxFileBytes: 15 });
    expect(over.result.file).toBeUndefined();
    expect(over.result.body).toBe(
      "(file of 12 bytes not returned: it is 16 bytes as base64, and the operation's response.maxFileBytes is 15)",
    );
  });

  it("has a limit of 1 MiB when none is given", async () => {
    const most = (1024 * 1024 * 3) / 4;
    const file = async (size: number) =>
      (await call(new Uint8Array(size), "application/pdf")).result.file;
    expect(await file(most)).toBeDefined();
    expect(await file(most + 1)).toBeUndefined();
  });

  it("does not return a file that was cut", async () => {
    const { result } = await call(PNG, "image/png", ON, { truncated: true });
    expect(result.file).toBeUndefined();
    expect(result.truncated).toBe(true);
    expect(result.body).toBe(
      "(file not returned: it is larger than http.maxResponseBytes (12 bytes))",
    );
  });

  it("does not return something else labelled as an image", async () => {
    const { result } = await call(PDF, "image/png");
    expect(result.file).toBeUndefined();
    expect(result.body).toContain("not the image/png that its Content-Type");
  });

  it.each([
    ["image/jpeg", "\xff\xd8\xff\xe0"],
    ["image/gif", "GIF89a.."],
    ["image/webp", "RIFF....WEBPVP8 "],
  ])("knows %s by its first bytes", async (type, start) => {
    const { result } = await call(bytes(start), type);
    expect(toMcpToolResult(result).content[1]?.type).toBe("image");
  });

  it("leaves an error and text as they were", async () => {
    const error = await call(PNG, "image/png", ON, { status: 404 });
    expect(error.result.body).toBe("(binary body of 12 bytes omitted)");
    const json = await call(bytes('{"a":1}'), "application/json");
    expect(json.result).toMatchObject({ body: '{"a":1}' });
    expect(json.result.file).toBeUndefined();
  });
});

describe("a credential in a file", () => {
  const secret = "s3cret/value";
  it.each([
    ["as it is", Buffer.from(secret)],
    ["percent-encoded", Buffer.from(encodeURIComponent(secret))],
    ["in UTF-16LE", Buffer.from(secret, "utf16le")],
    ["in UTF-16BE", Buffer.from(secret, "utf16le").swap16()],
  ])("is not returned %s", async (_how, written) => {
    const data = new Uint8Array(Buffer.concat([PDF, written, PDF]));
    const { result } = await call(data, "application/pdf", ON, { secret });
    expect(result.file).toBeUndefined();
    expect(result.body).toBe(
      `(file of ${data.byteLength} bytes not returned: it contains a credential)`,
    );
    const other = await call(data, "application/pdf", ON, { secret: "other" });
    expect(other.result.file).toBeDefined();
  });

  it("is not returned in the media type", async () => {
    const { result } = await call(PDF, "image/s3cret", ON, {
      secret: "S3cret",
    });
    expect(result.file).toBeUndefined();
  });

  it("is not returned when it is the caller's token", async () => {
    const { result } = await call(bytes("a token b"), "application/pdf");
    const runtime = {
      callTool: () => Promise.resolve(result),
    } as unknown as Runtime;
    const run = (secrets: string[]) =>
      callRuntimeTool(
        runtime,
        { name: "x" },
        new AbortController().signal,
        secrets,
      );
    expect((await run(["token"])).content).toEqual([
      {
        type: "text",
        text: "HTTP 200\nContent-Type: application/pdf\n\n(file of 9 bytes not returned: it contains a credential)",
      },
    ]);
    expect((await run(["other"])).content).toHaveLength(2);
  });

  it.each(["callertoken", "CallerToken"])(
    "is not returned when the caller's token %s is in the media type",
    async (token) => {
      const { result } = await call(PDF, `image/${token}`);
      expect(result.file).toBeDefined();
      const given = await callRuntimeTool(
        { callTool: () => Promise.resolve(result) } as unknown as Runtime,
        { name: "x" },
        new AbortController().signal,
        [token],
      );
      expect(given.content).toEqual([
        {
          type: "text",
          text: "HTTP 200\nContent-Type: image/[REDACTED]\n\n(file of 11 bytes not returned: it contains a credential)",
        },
      ]);
    },
  );
});

describe("alt=media of a Google API", () => {
  const document = JSON.parse(
    readFileSync(
      fileURLToPath(
        new URL("./discovery/fixtures/small.discovery.json", import.meta.url),
      ),
      "utf8",
    ),
  ) as Record<string, unknown>;
  document["methods"] = {
    download: {
      id: "small.download",
      path: "v1/files/{fileId}",
      httpMethod: "GET",
      supportsMediaDownload: true,
      parameters: {
        fileId: { type: "string", location: "path", required: true },
      },
    },
    list: { id: "small.list", path: "v1/files", httpMethod: "GET" },
  };
  const description = loadOpenApiBytes(
    Buffer.from(JSON.stringify(document)),
    "json",
  );
  const catalog = (response?: ResponseOptions) =>
    buildToolCatalog({
      description,
      operations: new Map(
        ["small.download", "small.list"].map((id) => [
          id,
          { allowWrite: false, ...(response !== undefined && { response }) },
        ]),
      ),
    });

  it("is offered for a method that has it, where files are returned", () => {
    const tool = catalog(ON).get("small.download");
    expect(tool?.inputSchema.properties["alt"]).toMatchObject({
      enum: ["json", "media"],
    });
    expect(tool?.inputSchema.required).toEqual(["fileId"]);
    if (tool === undefined) throw new Error("no tool");
    const { url } = buildRequest(
      "https://small.example.com",
      tool.operation,
      { path: { fileId: "f1" }, query: { alt: "media" } },
      httpSettings(),
    );
    expect(url.href).toBe("https://small.example.com/v1/files/f1?alt=media");
    expect(
      catalog(ON).get("small.list")?.inputSchema.properties,
    ).not.toHaveProperty("alt");
  });

  it("is not offered otherwise", () => {
    expect(
      catalog().get("small.download")?.inputSchema.properties,
    ).not.toHaveProperty("alt");
  });
});
