// Starting a browser for `auth login`: the address is one argument, no shell
// reads it, and a browser that does not start is noticed. The program is a
// stand-in on PATH.
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openBrowser } from "../src/cli/browser.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

const URL_WITH_SHELL_WORDS =
  "https://auth.example.com/a?x=1&y=$(touch pwned);`id`&z='%20\"";

function program(end: string) {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-browser-"));
  dirs.push(dir);
  const out = join(dir, "arguments");
  const file = join(dir, "xdg-open");
  writeFileSync(
    file,
    `#!/bin/sh\nprintf '%s\\n' "$#" "$1" "secret=$SECRET" > '${out}.part'\nmv '${out}.part' '${out}'\n${end}\n`,
  );
  chmodSync(file, 0o755);
  return {
    env: { PATH: `${dir}:/usr/bin:/bin`, DISPLAY: ":0" },
    read: () => (existsSync(out) ? readFileSync(out, "utf8") : undefined),
  };
}

describe.skipIf(process.platform === "win32")("opening a browser", () => {
  it("gives the address as one argument, and only the environment it is given", async () => {
    const { env, read } = program("exit 0");
    expect(await openBrowser(URL_WITH_SHELL_WORDS, env, "linux")).toBe(true);
    expect(read()).toBe(`1\n${URL_WITH_SHELL_WORDS}\nsecret=\n`);
  });

  it("does not wait for a browser that stays in front", async () => {
    const { env, read } = program("exec sleep 2");
    expect(await openBrowser("https://a.example", env, "linux", 100)).toBe(
      true,
    );
    await expect.poll(read).toContain("https://a.example");
  });

  it("says when none could be started", async () => {
    const { env } = program("exit 3");
    expect(await openBrowser("https://a.example", env, "linux")).toBe(false);
    const nowhere = { ...env, PATH: "/nonexistent" };
    expect(await openBrowser("https://a.example", nowhere, "linux")).toBe(
      false,
    );
  });

  it("starts nothing without a display, or for what is not a web address", async () => {
    const { env, read } = program("exit 0");
    const { PATH } = env;
    expect(await openBrowser("https://a.example", { PATH }, "linux")).toBe(
      false,
    );
    expect(await openBrowser("file:///etc/passwd", env, "linux")).toBe(false);
    expect(read()).toBeUndefined();
  });

  it("names the system's own program on Windows, by its full path", async () => {
    // It is not here, so nothing starts.
    expect(
      await openBrowser(
        "https://a.example",
        { SystemRoot: "/nonexistent" },
        "win32",
      ),
    ).toBe(false);
  });
});
