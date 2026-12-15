// The GraphQL library is loaded only for a configuration with api.graphql
// and the commands that write one (specs/209-more-sources, decision 8; user
// story 3 of #228). Only src/graphql and src/cli/graphql.ts import it, and
// nothing imports them but with `await import(...)`, so a program that never
// names a GraphQL endpoint never loads it.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "..", "src");

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? files(join(dir, entry.name))
      : entry.name.endsWith(".ts")
        ? [join(dir, entry.name)]
        : [],
  );
}

/** The modules a file loads when it is loaded: imports and re-exports that are not type-only. */
function staticImports(text: string): string[] {
  const found: string[] = [];
  const pattern =
    /^(?:import|export)\s+(?!type\b)(?:[^;'"]*?\sfrom\s+)?["']([^"']+)["']/gm;
  for (const match of text.matchAll(pattern))
    if (match[1] !== undefined) found.push(match[1]);
  return found;
}

const ALLOWED = (path: string) =>
  path.startsWith("graphql/") || path === "cli/graphql.ts";

describe("the GraphQL library", () => {
  it("is imported only by the GraphQL modules, which are loaded on demand", () => {
    const offending: string[] = [];
    for (const file of files(SRC)) {
      const path = relative(SRC, file).split("\\").join("/");
      if (ALLOWED(path)) continue;
      for (const spec of staticImports(readFileSync(file, "utf8")))
        if (
          spec === "graphql" ||
          spec.startsWith("graphql/") ||
          /(^|\/)graphql\/[^/]+\.js$/.test(spec) ||
          /(^|\/)cli\/graphql\.js$/.test(spec) ||
          (path.startsWith("cli/") && spec === "./graphql.js")
        )
          offending.push(`${path} imports ${spec}`);
    }
    expect(offending).toEqual([]);
  });

  it("finds a static import when there is one", () => {
    expect(
      staticImports(
        'import { parse } from "graphql";\nimport type { X } from "graphql";\n',
      ),
    ).toEqual(["graphql"]);
    expect(
      staticImports('export { a } from "../graphql/source.js";\n'),
    ).toEqual(["../graphql/source.js"]);
  });
});
