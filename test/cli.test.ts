import { describe, expect, it } from "vitest";
import { run, type CliIo } from "../src/cli/run.js";
import { readVersion } from "../src/cli/version.js";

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

describe("cli", () => {
  it("prints help", () => {
    const io = capture();
    expect(run(["--help"], io)).toBe(0);
    expect(io.out).toContain("Usage: instant-mcp");
    expect(io.out).toContain("serve");
  });

  it("prints the package version", () => {
    const io = capture();
    expect(run(["--version"], io)).toBe(0);
    expect(io.out.trim()).toBe(readVersion());
  });

  it("reports serve as not implemented", () => {
    const io = capture();
    expect(run(["serve"], io)).toBe(1);
    expect(io.err).toContain("not implemented");
  });

  it("rejects unknown commands", () => {
    const io = capture();
    expect(run(["bogus"], io)).toBe(2);
    expect(io.err).toContain("unknown command 'bogus'");
  });
});
