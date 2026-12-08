// Builds dist/ once before the tests, for the files under test/e2e that
// start the built CLI as a process. Done here and not in those files: they
// run in parallel, and one must not start a file another is writing.
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";

export default function setup(): void {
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
}
