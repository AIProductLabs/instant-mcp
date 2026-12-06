// Packs the package, installs the tarball into an empty directory, and runs
// the installed CLI. This catches a package that builds but does not run once
// installed (a missing file, a broken bin entry, a dependency left in
// devDependencies).
//
//   npm run smoke:pack
//
// The script builds first, then packs with --ignore-scripts so that lifecycle
// output cannot mix into the JSON that `npm pack --json` prints.
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WINDOWS = process.platform === "win32";
// PACK_SMOKE_SHELL=1 forces the shell path elsewhere, to exercise the quoting.
const USE_SHELL = WINDOWS || process.env.PACK_SMOKE_SHELL === "1";
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));

/**
 * Quotes one word for cmd.exe so that spaces and shell metacharacters in a
 * path do not split it. A double quote cannot appear in a Windows path and is
 * not needed by any argument here, so it is refused instead of escaped.
 */
function quoteForShell(word) {
  if (word.includes('"')) {
    throw new Error(
      `cannot pass an argument containing a double quote: ${word}`,
    );
  }
  return `"${word}"`;
}

/** Runs a command and returns its stdout. A non-zero exit throws. */
function runCommand(command, args, cwd) {
  const options = {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  };
  if (!USE_SHELL) {
    return execFileSync(command, args, options);
  }
  // npm and the installed bin are .cmd shims on Windows, which need a shell.
  // Node joins the command and arguments with spaces and does not quote them,
  // so every word is quoted here.
  return execFileSync(quoteForShell(command), args.map(quoteForShell), {
    ...options,
    shell: true,
  });
}

function fail(message) {
  process.stderr.write(`pack-smoke: ${message}\n`);
  process.exitCode = 1;
}

const work = mkdtempSync(join(tmpdir(), "instant-mcp-pack-"));
try {
  const packDir = join(work, "pack");
  const installDir = join(work, "install");
  mkdirSync(packDir);
  mkdirSync(installDir);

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
      !["package.json", "README.md", "LICENSE"].includes(path),
  );
  if (unexpected.length > 0) {
    fail(`unexpected files in the tarball: ${unexpected.join(", ")}`);
  }
  for (const required of [
    "package.json",
    "README.md",
    "LICENSE",
    "dist/cli/main.js",
  ]) {
    if (!paths.includes(required)) {
      fail(`the tarball is missing ${required}`);
    }
  }
  process.stdout.write(`packed ${packed.filename}: ${paths.length} files\n`);

  // 2. Install the tarball into an empty project, with runtime dependencies only.
  writeFileSync(join(installDir, "package.json"), '{ "private": true }\n');
  runCommand(
    "npm",
    [
      "install",
      "--no-audit",
      "--no-fund",
      "--omit=dev",
      join(packDir, packed.filename),
    ],
    installDir,
  );

  // 3. Run the installed CLI from outside the checkout.
  const bin = join(
    installDir,
    "node_modules",
    ".bin",
    WINDOWS ? "instant-mcp.cmd" : "instant-mcp",
  );

  const help = runCommand(bin, ["--help"], installDir);
  if (!help.includes("instant-mcp")) {
    fail("--help did not print the usage text");
  }

  const version = runCommand(bin, ["--version"], installDir).trim();
  if (version !== pkg.version) {
    fail(`--version printed "${version}", expected "${pkg.version}"`);
  }

  const validate = runCommand(
    bin,
    ["validate", "--config", join(ROOT, "examples", "nws", "instant-mcp.yaml")],
    installDir,
  );
  if (!validate.includes("Tools (3):")) {
    fail("validate did not list the three NWS tools");
  }

  if (process.exitCode === undefined) {
    process.stdout.write(
      `installed instant-mcp ${version}: --help, --version and validate passed\n`,
    );
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
