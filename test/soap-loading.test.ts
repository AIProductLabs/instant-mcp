// The reader of a WSDL, with the XML parser, is loaded only for a
// configuration with api.soap and the commands that write one (#302). Nothing
// imports src/soap or src/cli/soap.ts but with `await import(...)`.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "..", "src");

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? files(join(dir, entry.name))
      : entry.name.endsWith(".ts")
        ? [join(dir, entry.name)]
        : [],
  );

/** The modules a file loads when it is loaded: not those of `import type`. */
const staticImports = (text: string): string[] =>
  [
    ...text.matchAll(
      /^(?:import|export)\s+(?!type\b)(?:[^;'"]*?\sfrom\s+)?["']([^"']+)["']/gm,
    ),
  ].flatMap((match) => match[1] ?? []);

const isSoap = (path: string) =>
  path.startsWith("soap/") || path === "cli/soap.ts";

/** What a module loads, by its path from src/. */
const loads = (path: string): string[] =>
  staticImports(readFileSync(join(SRC, path), "utf8")).map((spec) =>
    spec.startsWith(".")
      ? relative(SRC, join(SRC, path, "..", spec)).replace(/\.js$/, ".ts")
      : spec,
  );

describe("the reader of a WSDL", () => {
  it("is imported only by its own modules", () => {
    const offending = files(SRC)
      .map((file) => relative(SRC, file).split("\\").join("/"))
      .filter((path) => !isSoap(path))
      .flatMap((path) =>
        loads(path)
          .filter(isSoap)
          .map((spec) => `${path} imports ${spec}`),
      );
    expect(offending).toEqual([]);
  });

  it("is not reached, nor the XML parser, from the library or the CLI", () => {
    const seen = new Set<string>();
    const pending = ["index.ts", "cli/run.ts"];
    for (let path = pending.pop(); path !== undefined; path = pending.pop()) {
      if (seen.has(path)) continue;
      seen.add(path);
      if (path.endsWith(".ts")) pending.push(...loads(path));
    }
    // The walk finds modules, or it would prove nothing.
    expect(seen.has("config/loader.ts")).toBe(true);
    expect([...seen].filter(isSoap)).toEqual([]);
    expect(seen.has("saxes")).toBe(false);
  });
});
