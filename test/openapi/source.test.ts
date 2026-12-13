import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_DOCUMENT_BYTES,
  OpenApiFileSource,
  OpenApiLoadError,
  type ApiDescriptionSource,
} from "../../src/openapi/index.js";
import { readBoundedBytes } from "../../src/openapi/parse.js";

const fixture = (name: string) =>
  fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

const dirs: string[] = [];
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "instant-mcp-openapi-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of dirs.splice(0))
    await rm(dir, { recursive: true, force: true });
});

async function tempFile(
  name: string,
  content: string | Buffer,
): Promise<string> {
  const dir = await tempDir();
  const path = join(dir, name);
  await writeFile(path, content);
  return path;
}

async function loadError(
  source: ApiDescriptionSource,
): Promise<OpenApiLoadError> {
  const error = await source.load().then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(OpenApiLoadError);
  return error as OpenApiLoadError;
}

describe("OpenApiFileSource", () => {
  it.each(["petstore.yaml", "petstore.json"])(
    "normalizes the petstore sample (%s)",
    async (name) => {
      const api = await new OpenApiFileSource(fixture(name)).load();

      expect(api.title).toBe("Petstore");
      expect(api.version).toBe("1.0.0");
      expect(
        api.operations.map((op) => [
          op.operationId,
          op.method,
          op.pathTemplate,
          op.isWrite,
        ]),
      ).toEqual([
        ["listPets", "GET", "/pets", false],
        ["createPet", "POST", "/pets", true],
        ["showPetById", "GET", "/pets/{petId}", false],
        ["updatePet", "PUT", "/pets/{petId}", true],
        ["deletePet", "DELETE", "/pets/{petId}", true],
        ["petOptions", "OPTIONS", "/pets/{petId}", false],
        ["petExists", "HEAD", "/pets/{petId}", false],
        ["patchPhotos", "PATCH", "/pets/{petId}/photos", true],
      ]);
      expect(api.warnings).toEqual([
        {
          code: "missing-operation-id",
          message: "GET /health skipped: no operationId",
          operation: "GET /health",
        },
      ]);
    },
  );

  it("produces self-contained parameter and body schemas", async () => {
    const api = await new OpenApiFileSource(fixture("petstore.yaml")).load();
    const byId = new Map(api.operations.map((op) => [op.operationId, op]));

    expect(byId.get("listPets")?.parameters).toEqual([
      {
        name: "limit",
        in: "query",
        required: false,
        description: "How many items to return at one time (max 100)",
        style: "form",
        explode: true,
        schema: { type: "integer", format: "int32", maximum: 100 },
      },
    ]);
    expect(byId.get("showPetById")?.parameters).toEqual([
      {
        name: "petId",
        in: "path",
        required: true,
        description: "The id of the pet",
        style: "simple",
        explode: false,
        schema: { type: "string" },
      },
    ]);
    expect(
      byId.get("deletePet")?.parameters.map((p) => `${p.in}:${p.name}`),
    ).toEqual(["path:petId", "header:X-Request-Id"]);

    const newPet = {
      type: "object",
      required: ["name"],
      properties: {
        name: { type: "string" },
        tag: { type: ["string", "null"] },
      },
    };
    expect(byId.get("createPet")?.requestBody).toEqual({
      required: true,
      contentType: "application/json",
      schema: newPet,
    });
    expect(byId.get("updatePet")?.requestBody?.schema).toEqual({
      allOf: [
        newPet,
        {
          type: "object",
          required: ["id"],
          properties: { id: { type: "integer", format: "int64" } },
        },
      ],
    });
    expect(byId.get("patchPhotos")?.requestBody).toEqual({
      required: false,
      contentType: "application/json",
      schema: {
        type: "array",
        items: {
          type: "object",
          properties: { url: { type: "string", format: "uri" } },
        },
      },
    });
    expect(JSON.stringify(api.operations)).not.toContain("$ref");
  });

  it("rejects a missing file", async () => {
    expect(
      (await loadError(new OpenApiFileSource("/nonexistent/openapi.yaml")))
        .code,
    ).toBe("file-not-found");
  });

  it("rejects a directory", async () => {
    const dir = await tempDir();
    await mkdir(join(dir, "spec.yaml"));
    expect(
      (await loadError(new OpenApiFileSource(join(dir, "spec.yaml")))).code,
    ).toBe("not-a-file");
  });

  // Opening a FIFO that has no writer must fail at once, not wait for one.
  it.skipIf(process.platform === "win32")(
    "rejects a FIFO without blocking",
    async () => {
      const dir = await tempDir();
      const path = join(dir, "spec.yaml");
      execFileSync("mkfifo", [path]);
      expect((await loadError(new OpenApiFileSource(path))).code).toBe(
        "not-a-file",
      );
    },
    5000,
  );

  it("rejects documents over the size limit", async () => {
    const path = await tempFile(
      "big.json",
      JSON.stringify({ openapi: "3.1.0", padding: "x".repeat(2048) }),
    );
    const error = await loadError(
      new OpenApiFileSource(path, { maxBytes: 1024 }),
    );
    expect(error.code).toBe("too-large");
  });

  // A file can hold more than its size said when it was opened: it grew, or,
  // like the files under /proc, it never reported a size. The limit is
  // applied to the bytes read, not only to that size.
  describe.skipIf(process.platform !== "linux")(
    "a file larger than its reported size",
    () => {
      const path = "/proc/self/status";

      it("is refused over the size limit", async () => {
        expect((await stat(path)).size).toBe(0);
        const error = await readBoundedBytes(path, 16).then(
          () => undefined,
          (e: unknown) => e,
        );
        expect(error).toBeInstanceOf(OpenApiLoadError);
        expect((error as OpenApiLoadError).code).toBe("too-large");
        expect((error as OpenApiLoadError).message).toContain("16-byte limit");
      });

      it("is read whole under the size limit", async () => {
        const bytes = await readBoundedBytes(path, 1024 * 1024);
        expect(Buffer.from(bytes).toString("utf8")).toMatch(/^Name:/);
      });
    },
  );

  it("accepts documents at the size limit", async () => {
    const doc = JSON.stringify({
      openapi: "3.1.0",
      info: { title: "t", version: "1" },
    });
    const path = await tempFile("ok.json", doc);
    const api = await new OpenApiFileSource(path, {
      maxBytes: Buffer.byteLength(doc),
    }).load();
    expect(api.operations).toEqual([]);
  });

  it("loads a document over the default limit when the limit is raised", async () => {
    const doc = JSON.stringify({
      openapi: "3.1.0",
      info: { title: "t", version: "1" },
      "x-padding": "x".repeat(DEFAULT_MAX_DOCUMENT_BYTES),
    });
    const path = await tempFile("large.json", doc);
    expect((await loadError(new OpenApiFileSource(path))).code).toBe(
      "too-large",
    );
    const api = await new OpenApiFileSource(path, {
      maxBytes: DEFAULT_MAX_DOCUMENT_BYTES * 2,
    }).load();
    expect(api.title).toBe("t");
  });

  it("rejects invalid UTF-8", async () => {
    const path = await tempFile(
      "bad.yaml",
      Buffer.from([0x6f, 0x3a, 0x20, 0xff, 0xfe]),
    );
    expect((await loadError(new OpenApiFileSource(path))).code).toBe(
      "parse-error",
    );
  });

  it.each([
    ["bad.json", "{ not json"],
    ["dupe.yaml", "openapi: 3.0.0\nopenapi: 3.1.0\n"],
    ["multi.yaml", "openapi: 3.0.0\n---\nopenapi: 3.1.0\n"],
    ["tag.yaml", "openapi: !!js/function x\n"],
    ["merge.yaml", "a: &a { x: 1 }\nb:\n  <<: *a\n"],
  ])("rejects unparseable or unsafe input (%s)", async (name, content) => {
    const path = await tempFile(name, content);
    expect((await loadError(new OpenApiFileSource(path))).code).toMatch(
      /parse-error|unsupported-version|invalid-document/,
    );
  });

  it("rejects YAML alias bombs", async () => {
    const lines = ["a0: &a0 [x, x, x, x, x, x, x, x, x, x]"];
    for (let i = 1; i < 12; i++) {
      lines.push(
        `a${i}: &a${i} [${Array.from({ length: 10 }, () => `*a${i - 1}`).join(", ")}]`,
      );
    }
    const path = await tempFile("bomb.yaml", lines.join("\n") + "\n");
    expect((await loadError(new OpenApiFileSource(path))).code).toBe(
      "parse-error",
    );
  });
});

describe("OpenApiFileSource expectedSha256", () => {
  const path = fixture("petstore.json");

  it("loads a file whose hash matches, in either letter case", async () => {
    const { createHash } = await import("node:crypto");
    const { readFile } = await import("node:fs/promises");
    const hash = createHash("sha256")
      .update(await readFile(path))
      .digest("hex");
    for (const expectedSha256 of [hash, hash.toUpperCase()]) {
      const api = await new OpenApiFileSource(path, { expectedSha256 }).load();
      expect(api.title).toBe("Petstore");
    }
  });

  it("rejects a file whose hash differs, before parsing it", async () => {
    const file = await tempFile("broken.json", "{ not json");
    const error = await loadError(
      new OpenApiFileSource(file, { expectedSha256: "0".repeat(64) }),
    );
    expect(error.code).toBe("hash-mismatch");
    expect(error.message).toContain(`expected ${"0".repeat(64)}`);
    expect(error.message).toMatch(/actual [0-9a-f]{64}/);
  });
});
