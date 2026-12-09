// Packs the package, installs the tarball into an empty directory, and runs
// the installed CLI. This catches a package that builds but does not run once
// installed (a missing file, a broken bin entry, a dependency left in
// devDependencies). The checks on the installed CLI are in smoke-lib.mjs,
// which published-smoke.mjs runs against the version on npm after a release.
//
//   npm run smoke:pack
//
// The script builds first, then packs with --ignore-scripts so that lifecycle
// output cannot mix into the JSON that `npm pack --json` prints.
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import {
  PASSED,
  ROOT,
  installInto,
  runCommand,
  smokeInstalled,
} from "./smoke-lib.mjs";

const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));

// The JSON Schemas the package ships: the configuration's, which editors read
// from node_modules, and the one for the CLI's --json output.
const SCHEMAS = [
  "schema/instant-mcp.v1.schema.json",
  "schema/cli-output.v1.schema.json",
];

function fail(message) {
  process.stderr.write(`pack-smoke: ${message}\n`);
  process.exitCode = 1;
}

const work = mkdtempSync(join(tmpdir(), "instant-mcp-pack-"));
try {
  const packDir = join(work, "pack");
  const installDir = join(work, "install");
  mkdirSync(packDir);

  // 1. Pack, and check that only the intended files are in the tarball.
  runCommand("npm", ["run", "build"], ROOT);
  const packed = JSON.parse(
    runCommand(
      "npm",
      ["pack", "--json", "--ignore-scripts", "--pack-destination", packDir],
      ROOT,
    ),
  )[0];
  const paths = packed.files.map((file) => file.path);
  const unexpected = paths.filter(
    (path) =>
      !path.startsWith("dist/") &&
      !["package.json", "README.md", "LICENSE", ...SCHEMAS].includes(path),
  );
  if (unexpected.length > 0) {
    fail(`unexpected files in the tarball: ${unexpected.join(", ")}`);
  }
  for (const required of [
    "package.json",
    "README.md",
    "LICENSE",
    "dist/cli/main.js",
    ...SCHEMAS,
  ]) {
    if (!paths.includes(required)) {
      fail(`the tarball is missing ${required}`);
    }
  }
  process.stdout.write(`packed ${packed.filename}: ${paths.length} files\n`);

  // 2. Install the tarball into an empty project, with runtime dependencies only.
  installInto(installDir, join(packDir, packed.filename));

  // 3. Run the installed CLI from outside the checkout.
  for (const failure of await smokeInstalled(installDir, pkg.version)) {
    fail(failure);
  }

  if (process.exitCode === undefined) {
    process.stdout.write(`installed instant-mcp ${pkg.version}: ${PASSED}\n`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
