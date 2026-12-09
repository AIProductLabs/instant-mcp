import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

// The lint rule behind the "Agent protocols" boundary in
// docs/architecture.md: the MCP SDK is imported only under src/transport
// and src/cli. These lint text as if it were a file at the given path,
// with the repository's own eslint.config.js.
const root = fileURLToPath(new URL("..", import.meta.url));
const eslint = new ESLint({ cwd: root });

const BOUNDARY_RULES = ["no-restricted-imports", "no-restricted-syntax"];

async function boundaryErrors(
  filePath: string,
  code: string,
): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  if (result === undefined) throw new Error(`${filePath} was not linted`);
  return result.messages
    .filter(
      (message) =>
        message.severity === 2 &&
        message.ruleId !== null &&
        BOUNDARY_RULES.includes(message.ruleId),
    )
    .map((message) => message.message);
}

const FORMS: readonly (readonly [string, string])[] = [
  [
    "an import of a subpath",
    'import { Server } from "@modelcontextprotocol/sdk/server/index.js";\nexport const s = Server;\n',
  ],
  [
    "a type-only import",
    'import type { Tool } from "@modelcontextprotocol/sdk/types.js";\nexport type T = Tool;\n',
  ],
  [
    "an import of the package root",
    'import * as sdk from "@modelcontextprotocol/sdk";\nexport const s = sdk;\n',
  ],
  [
    "a re-export",
    'export { McpError } from "@modelcontextprotocol/sdk/types.js";\n',
  ],
  [
    "a dynamic import",
    'export const s = await import("@modelcontextprotocol/sdk/types.js");\n',
  ],
  [
    "an import type expression",
    'export type T = import("@modelcontextprotocol/sdk/types.js").Tool;\n',
  ],
  [
    "a require call",
    'export const s = require("@modelcontextprotocol/sdk/types.js");\n',
  ],
];

describe("lint: MCP SDK imports", () => {
  describe.each([
    "src/runtime/example.ts",
    "src/executor/example.ts",
    "src/manage/nested/example.ts",
    "src/index.ts",
  ])("in %s", (filePath) => {
    it.each(FORMS)("fails on %s", async (_name, code) => {
      const errors = await boundaryErrors(filePath, code);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain("src/transport");
    });
  });

  describe.each([
    "src/transport/example.ts",
    "src/transport/nested/example.ts",
    "src/cli/example.ts",
    "test/example.test.ts",
    "scripts/example.mjs",
  ])("in %s", (filePath) => {
    it.each(FORMS)("allows %s", async (_name, code) => {
      expect(await boundaryErrors(filePath, code)).toEqual([]);
    });
  });

  it("leaves other packages alone outside the allowed directories", async () => {
    expect(
      await boundaryErrors(
        "src/runtime/example.ts",
        'import { z } from "zod";\nimport sdk from "@modelcontextprotocol/sdk-other";\nexport const s = [z, sdk];\n',
      ),
    ).toEqual([]);
  });
});
