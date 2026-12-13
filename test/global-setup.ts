// Gives the run a temporary directory of its own and builds dist/ once, before
// the tests; checks after them that no test left a directory behind.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export default function setup(): () => void {
  // Built here and not in the files under test/e2e that start the built CLI
  // as a process: they run in parallel, and one must not start a file another
  // is writing.
  const root = resolve(__dirname, "..");
  execFileSync(
    process.execPath,
    [
      join(root, "node_modules/typescript/bin/tsc"),
      "-p",
      "tsconfig.build.json",
    ],
    { cwd: root, stdio: "inherit" },
  );

  // The workers inherit these, and os.tmpdir() reads them: TMPDIR, or TEMP
  // and TMP on Windows. With a directory of its own, the check below does not
  // see what another run on the same machine is using.
  const temp = mkdtempSync(join(tmpdir(), "instant-mcp-test-"));
  for (const name of ["TMPDIR", "TEMP", "TMP"]) process.env[name] = temp;

  return () => {
    const left = readdirSync(temp).filter((name) =>
      name.startsWith("instant-mcp-"),
    );
    rmSync(temp, { recursive: true, force: true });
    if (left.length > 0) {
      throw new Error(
        `The tests left ${left.length} temporary directories behind. ` +
          `Remove each one in afterEach or finally: ${left.join(", ")}`,
      );
    }
  };
}
