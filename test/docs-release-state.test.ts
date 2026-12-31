// Words such as "in no release yet" are true when they are written and wrong
// after the next release, and nobody comes back to change them. The pages name
// a version instead ("in releases after 0.23.0"), which stays true. See
// "Documentation and the released version" in CONTRIBUTING.md.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "..");
const FOLDERS = ["docs", "examples", "deploy", "plugin", "presets"];

// Matched against a whole page, since a phrase can be wrapped over two lines
// ("in\nno release yet"), also inside a quote ("in\n> no release yet").
const GAP = String.raw`(?:\s|\*\*|>)+`;
const STALE = [
  "in no release",
  "no release yet",
  "not released yet",
  "not yet released",
  "not in a release",
  "not yet in a release",
  "still unreleased",
  "is unreleased",
  "are unreleased",
  "being built",
  "before the next release",
  "until the next release",
].map((phrase) => new RegExp(phrase.split(" ").join(GAP), "gi"));

function staleClaims(text: string): { line: number; words: string }[] {
  return STALE.flatMap((pattern) =>
    [...text.matchAll(pattern)].map((match) => ({
      line: text.slice(0, match.index).split("\n").length,
      words: match[0],
    })),
  );
}

function markdownFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules") return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return markdownFiles(path);
    return entry.name.endsWith(".md") ? [path] : [];
  });
}

describe("the release state of a feature in the documentation", () => {
  it("is given as a version, not in words that a release makes wrong", () => {
    const files = [
      join(ROOT, "README.md"),
      ...FOLDERS.flatMap((folder) => markdownFiles(join(ROOT, folder))),
    ];
    const found = files.flatMap((file) =>
      staleClaims(readFileSync(file, "utf8")).map(
        ({ line, words }) =>
          `${relative(ROOT, file).split(sep).join("/")}:${line}: "${words}"; write "in releases after X.Y.Z"`,
      ),
    );
    expect(found).toEqual([]);
  });

  it.each([
    ["on one line", "**Shipped, in no release yet:** x", 1],
    ["wrapped", "a\nit is in\nno release yet", 2],
    ["wrapped in a quote", "> it is in\n> no release yet", 1],
    ["in bold", "- **Being built:** x", 1],
  ])("is found %s", (_name, text, line) => {
    expect(staleClaims(text)[0]?.line).toBe(line);
  });

  it("accepts a version", () => {
    expect(staleClaims("In releases after 0.23.0.")).toEqual([]);
  });
});
