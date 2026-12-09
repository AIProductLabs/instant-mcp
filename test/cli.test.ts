import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { run, type CliIo } from "../src/cli/run.js";
import { readVersion } from "../src/cli/version.js";
import type { TransportAdapter } from "../src/transport/index.js";
import { startServer } from "./executor/helpers.js";

const PETSTORE = resolve(__dirname, "openapi/fixtures/petstore.yaml");

function capture(): CliIo & { out: string; err: string } {
  const io = {
    out: "",
    err: "",
    stdout: (text: string) => {
      io.out += text;
    },
    stderr: (text: string) => {
      io.err += text;
    },
  };
  return io;
}

const dirs: string[] = [];
function writeConfig(body: string): string {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-cli-"));
  dirs.push(dir);
  const path = join(dir, "config.yaml");
  writeFileSync(path, body);
  return path;
}

const VALID = `
version: 1
api:
  openapi: ${JSON.stringify(PETSTORE)}
  baseUrl: https://api.example.com/v1
operations:
  listPets:
  showPetById: {}
  deletePet: {}
`;

afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

describe("cli", () => {
  it("prints help", async () => {
    const io = capture();
    expect(await run(["--help"], io)).toBe(0);
    expect(io.out).toContain("Usage: instant-mcp");
    expect(io.out).toContain("serve");
    expect(io.out).toContain("validate");
  });

  it("prints the package version", async () => {
    const io = capture();
    expect(await run(["--version"], io)).toBe(0);
    expect(io.out.trim()).toBe(readVersion());
  });

  it("prints command help", async () => {
    const io = capture();
    expect(await run(["serve", "--help"], io)).toBe(0);
    expect(io.out).toContain("--config");
  });

  it("requires --config for validate", async () => {
    const io = capture();
    expect(await run(["validate"], io)).toBe(2);
    expect(io.err).toContain("--config is required");
  });

  it("requires --config or --api for serve", async () => {
    const io = capture();
    expect(await run(["serve"], io)).toBe(2);
    expect(io.err).toContain("--config or --api is required");
  });

  it("rejects unknown commands", async () => {
    const io = capture();
    expect(await run(["bogus"], io)).toBe(2);
    expect(io.err).toContain("unknown command 'bogus'");
    expect(await run(["toString"], io)).toBe(2);
  });

  it("rejects stray positional arguments", async () => {
    const io = capture();
    expect(await run(["validate", "extra", "--config", "x.yaml"], io)).toBe(2);
    expect(io.err).toContain("unexpected argument 'extra'");
  });

  describe("validate", () => {
    it("lists exposed tools and excluded writes", async () => {
      const io = capture();
      expect(await run(["validate", "--config", writeConfig(VALID)], io)).toBe(
        0,
      );
      expect(io.out).toContain("API: Petstore 1.0.0");
      expect(io.out).toContain("Tools (2):");
      expect(io.out).toMatch(/listPets\s+read\s+GET \/pets +\d+ +\d+\n/);
      expect(io.out).toMatch(
        /showPetById\s+read\s+GET \/pets\/\{petId\} +\d+ +\d+\n/,
      );
      expect(io.out).toContain("deletePet: write operation");
      expect(io.out).not.toMatch(/createPet/);
    });

    it("fails on an invalid configuration", async () => {
      const io = capture();
      const path = writeConfig("version: 2\n");
      expect(await run(["validate", "-c", path], io)).toBe(1);
      expect(io.err).toContain("Invalid configuration");
      expect(io.out).toBe("");
    });

    it("fails on a missing configuration file", async () => {
      const io = capture();
      expect(
        await run(["validate", "--config", "/nonexistent/instant.yaml"], io),
      ).toBe(1);
      expect(io.err).toContain("instant-mcp validate:");
    });

    it("fails when an allowlisted operation is not in the description", async () => {
      const io = capture();
      const path = writeConfig(VALID.replace("listPets:", "noSuchOp:"));
      expect(await run(["validate", "--config", path], io)).toBe(1);
      expect(io.err).toContain("noSuchOp");
    });

    describe("document size limit", () => {
      // A valid document just over the default 5 MiB limit.
      function largeDocument(): string {
        const dir = mkdtempSync(join(tmpdir(), "instant-mcp-cli-"));
        dirs.push(dir);
        const path = join(dir, "large.json");
        writeFileSync(
          path,
          JSON.stringify({
            openapi: "3.1.0",
            info: { title: "Large", version: "1" },
            "x-padding": "x".repeat(5 * 1024 * 1024),
            paths: {
              "/repos/{org}": {
                get: {
                  operationId: "repos/list-for-org",
                  parameters: [
                    {
                      name: "org",
                      in: "path",
                      required: true,
                      schema: { type: "string" },
                    },
                  ],
                },
              },
            },
          }),
        );
        return path;
      }
      const config = (doc: string, extra = "") => `
version: 1
api:
  openapi: ${JSON.stringify(doc)}
  baseUrl: https://api.example.com${extra}
operations:
  repos/list-for-org:
`;

      it("rejects a document over the default limit", async () => {
        const io = capture();
        const path = writeConfig(config(largeDocument()));
        expect(await run(["validate", "--config", path], io)).toBe(1);
        expect(io.err).toContain("the limit is 5242880");
      });

      it("loads it when api.maxDocumentBytes is raised", async () => {
        const io = capture();
        const path = writeConfig(
          config(largeDocument(), "\n  maxDocumentBytes: 10485760"),
        );
        expect(await run(["validate", "--config", path], io)).toBe(0);
        expect(io.out).toMatch(
          /repos_list-for-org\s+read\s+GET \/repos\/\{org\}/,
        );
      });

      it("loads it when --max-document-bytes is raised", async () => {
        const io = capture();
        const path = writeConfig(config(largeDocument()));
        expect(
          await run(
            ["validate", "--config", path, "--max-document-bytes", "10485760"],
            io,
          ),
        ).toBe(0);
        expect(io.out).toContain("repos_list-for-org");
      });

      it("lets --max-document-bytes override the configuration", async () => {
        const io = capture();
        const path = writeConfig(
          config(largeDocument(), "\n  maxDocumentBytes: 10485760"),
        );
        expect(
          await run(
            ["validate", "--config", path, "--max-document-bytes", "1024"],
            io,
          ),
        ).toBe(1);
        expect(io.err).toContain("the limit is 1024");
      });

      it.each(["0", "-1", "1.5", "5MB", "", String(64 * 1024 * 1024 + 1)])(
        "rejects --max-document-bytes %j",
        async (value) => {
          const io = capture();
          const path = writeConfig(VALID);
          expect(
            await run(
              ["validate", "--config", path, `--max-document-bytes=${value}`],
              io,
            ),
          ).toBe(2);
          expect(io.err).toContain("--max-document-bytes must be an integer");
        },
      );
    });

    it("fails when the OpenAPI document cannot be loaded", async () => {
      const io = capture();
      const path = writeConfig(
        VALID.replace(JSON.stringify(PETSTORE), "/nonexistent.yaml"),
      );
      expect(await run(["validate", "--config", path], io)).toBe(1);
      expect(io.err).toContain("cannot load the OpenAPI document");
    });
  });

  describe("serve", () => {
    it("loads the configuration and hands the server to the transport", async () => {
      const io = capture();
      let served: Server | undefined;
      const transport: TransportAdapter = {
        serve: (server) => {
          served = server;
          return Promise.resolve();
        },
        close: () => Promise.resolve(),
      };
      const code = await run(["serve", "--config", writeConfig(VALID)], io, {
        transport: () => transport,
      });
      expect(code).toBe(0);
      expect(served).toBeDefined();
      expect(io.out).toBe("");
      expect(io.err).toContain("serving 2 tool(s)");
    });

    it("resolves credentials from the injected environment", async () => {
      const upstream = await startServer((_req, res) => {
        res.setHeader("content-type", "application/json");
        res.end("{}");
      });
      const name = "CLI_TEST_INJECTED_TOKEN";
      vi.stubEnv(name, "host-token");
      try {
        const path = writeConfig(
          [
            "version: 1",
            "api:",
            `  openapi: ${JSON.stringify(PETSTORE)}`,
            `  baseUrl: ${upstream.origin}/v1`,
            "operations:",
            "  showPetById: {}",
            "credentials:",
            "  type: bearer",
            `  env: ${name}`,
            "http:",
            "  allowPrivateNetwork: true",
            "",
          ].join("\n"),
        );
        const client = new Client({ name: "test", version: "0" });
        const transport: TransportAdapter = {
          serve: async (server) => {
            const [clientSide, serverSide] =
              InMemoryTransport.createLinkedPair();
            await server.connect(serverSide);
            await client.connect(clientSide);
            const result = await client.callTool({
              name: "showPetById",
              arguments: { petId: "1" },
            });
            expect(result.isError).not.toBe(true);
            await client.close();
          },
          close: () => Promise.resolve(),
        };
        const io = capture();
        const code = await run(["serve", "--config", path], io, {
          env: { [name]: "injected-token" },
          transport: () => transport,
        });
        expect(code).toBe(0);
        expect(upstream.requests).toHaveLength(1);
        expect(upstream.requests[0]?.headers.authorization).toBe(
          "Bearer injected-token",
        );
      } finally {
        vi.unstubAllEnvs();
        await upstream.close();
      }
    });

    it("does not start a transport when configuration is invalid", async () => {
      const io = capture();
      let started = false;
      const code = await run(
        ["serve", "--config", writeConfig("version: 1\n")],
        io,
        {
          transport: () => {
            started = true;
            throw new Error("must not be called");
          },
        },
      );
      expect(code).toBe(1);
      expect(started).toBe(false);
      expect(io.out).toBe("");
    });
  });
});
