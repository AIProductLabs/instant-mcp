import { describe, expect, it } from "vitest";
import { MAX_PATH_LENGTH, parsePath } from "../../src/response/index.js";

function steps(text: string): string[] {
  const parsed = parsePath(text);
  if (!parsed.ok) throw new Error(parsed.problem);
  return parsed.steps.map((s) => (s.kind === "key" ? s.key : "[]"));
}

function problem(text: string): string {
  const parsed = parsePath(text);
  if (parsed.ok) throw new Error("expected a malformed path");
  return parsed.problem;
}

describe("parsePath", () => {
  it.each([
    ["name", ["name"]],
    ["properties.periods[].name", ["properties", "periods", "[]", "name"]],
    ["[]", ["[]"]],
    ["[].id", ["[]", "id"]],
    ["grid[][]", ["grid", "[]", "[]"]],
    ["[][].x", ["[]", "[]", "x"]],
    ["@context", ["@context"]],
    ["a b.c-d", ["a b", "c-d"]],
    ["geo\\.lat", ["geo.lat"]],
    ["a\\[0\\].b\\\\c", ["a[0]", "b\\c"]],
    ["__proto__.x", ["__proto__", "x"]],
  ])("parses %s", (text, expected) => {
    expect(steps(text)).toEqual(expected);
  });

  it.each([
    ["", "it is empty"],
    [".a", "a missing key at character 1"],
    ["a..b", "a missing key at character 3"],
    ["a.", 'a "." at the end at character 2'],
    ["a.[]", "a missing key at character 3"],
    ["a[0]", 'a "[" that is not followed by "]" at character 2'],
    ["a[", 'a "[" that is not followed by "]" at character 2'],
    ["a]", 'a "]" without a "[" before it at character 2'],
    ["a[]b", 'a character other than "." or "[]" after "[]" at character 4'],
    ["a\\x", 'a "\\" that is not followed by'],
    ["a\\", 'a "\\" that is not followed by'],
    ["x".repeat(MAX_PATH_LENGTH + 1), "it is longer than"],
  ])("rejects %j", (text, expected) => {
    expect(problem(text)).toContain(expected);
  });

  it("never quotes the path in a problem", () => {
    expect(problem("s3cr3t-SENTINEL..value")).not.toContain("SENTINEL");
  });
});
