// Names and values a keychain takes, and the runner that starts a
// platform's tool (specs/049-os-keychain). The tool here is Node.js itself.
import { describe, expect, it } from "vitest";
import {
  formatSecretName,
  isSecretName,
  MAX_SECRET_LENGTH,
  parseSecretName,
  runTool,
  secretValueProblem,
} from "../../src/keychain/index.js";

const node = process.execPath;

describe("a keychain entry name", () => {
  it("is <service>/<account>", () => {
    expect(parseSecretName("instant-mcp/github")).toEqual({
      service: "instant-mcp",
      account: "github",
    });
    expect(formatSecretName({ service: "a.b_c", account: "d-9" })).toBe(
      "a.b_c/d-9",
    );
    expect(isSecretName(`${"a".repeat(64)}/${"b".repeat(64)}`)).toBe(true);
  });

  it.each([
    "",
    "github",
    "/github",
    "instant-mcp/",
    "a/b/c",
    "-a/b",
    "a/.b",
    "a b/c",
    "a/b c",
    "a'/b",
    'a/"b"',
    "a/$(id)",
    "a/b\n",
    `${"a".repeat(65)}/b`,
    "ghp_0123456789abcdefghijABCDEFGHIJ012345",
  ])("refuses %j", (name) => {
    expect(isSecretName(name)).toBe(false);
    expect(parseSecretName(name)).toBeUndefined();
  });
});

describe("a value to store", () => {
  it("is printable ASCII with no space at either end", () => {
    expect(secretValueProblem("ghp_abc DEF-123.~!\"'\\")).toBeUndefined();
    expect(secretValueProblem("x".repeat(MAX_SECRET_LENGTH))).toBeUndefined();
  });

  it.each([
    ["", "empty"],
    ["x".repeat(MAX_SECRET_LENGTH + 1), "longer than 2048"],
    ["two\nlines", "printable ASCII"],
    ["tab\there", "printable ASCII"],
    ["café", "printable ASCII"],
    ["\u001b[200~pasted", "printable ASCII"],
    [" padded", "space"],
    ["padded ", "space"],
  ])("refuses %j without repeating it", (value, reason) => {
    const problem = secretValueProblem(value) ?? "";
    expect(problem).toContain(reason);
    if (value.trim() !== "") expect(problem).not.toContain(value.trim());
  });
});

describe("runTool", () => {
  it("gives the tool its input and returns what it wrote and its exit code", async () => {
    const result = await runTool(
      node,
      [
        "-e",
        "let t='';process.stdin.on('data',c=>t+=c).on('end',()=>{process.stdout.write(t.toUpperCase());process.stderr.write('note');process.exitCode=7})",
      ],
      { stdin: "secret", timeoutMs: 20_000 },
    );
    expect(result).toEqual({
      code: 7,
      stdout: "SECRET",
      stderr: "note",
      missing: false,
      timedOut: false,
    });
  });

  it("closes the input of a tool that is given none", async () => {
    const result = await runTool(
      node,
      [
        "-e",
        "process.stdin.resume().on('end',()=>process.stdout.write('eof'))",
      ],
      { timeoutMs: 20_000 },
    );
    expect(result.stdout).toBe("eof");
    expect(result.code).toBe(0);
  });

  it("says a tool that is not installed is missing", async () => {
    const result = await runTool("instant-mcp-no-such-tool", [], {
      timeoutMs: 20_000,
    });
    expect(result.missing).toBe(true);
    expect(result.code).toBeUndefined();
  });

  it("ends a tool that takes too long", async () => {
    const result = await runTool(node, ["-e", "setInterval(()=>{},1000)"], {
      timeoutMs: 300,
    });
    expect(result.timedOut).toBe(true);
    expect(result.code).toBeUndefined();
  });

  it("ends a tool when the signal aborts, before or while it runs", async () => {
    const controller = new AbortController();
    const running = runTool(node, ["-e", "setInterval(()=>{},1000)"], {
      timeoutMs: 20_000,
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 200);
    const result = await running;
    expect(result).toMatchObject({ code: undefined, timedOut: false });

    const already = await runTool(node, ["-e", "setInterval(()=>{},1000)"], {
      timeoutMs: 20_000,
      signal: AbortSignal.abort(),
    });
    expect(already).toMatchObject({ code: undefined, timedOut: false });
  });

  it("is not stopped by a tool that exits without reading its input", async () => {
    const result = await runTool(node, ["-e", "process.exit(3)"], {
      stdin: "x".repeat(1_000_000),
      timeoutMs: 20_000,
    });
    expect(result.code).toBe(3);
  });
});
