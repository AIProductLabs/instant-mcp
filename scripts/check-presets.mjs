// Checks every preset against its upstream: runs `instant-mcp init <name>`
// from the build in dist/ into a temporary directory, which downloads the
// description the preset names, and reports whether it is still the one the
// preset was checked against and whether every allowlisted operation is
// still in it.
//
//   npm run presets:check                 # all presets
//   node scripts/check-presets.mjs nws    # one (after `npm run build`)
//
// This is the only place the presets are run against the outside network.
// The Presets workflow runs it on a schedule; it gates no pull request. The
// tests in test/presets.test.ts use local fixtures.
//
// Prints a Markdown report. Exit status: 0 when every preset is as it was
// checked, 1 when at least one needs a look, 2 when the script could not run.
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(ROOT, "dist", "cli", "main.js");

/** Runs the CLI with --json and returns the document it printed. */
function cli(args) {
  const result = spawnSync(process.execPath, [CLI, ...args, "--json"], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.error !== undefined) throw result.error;
  try {
    return JSON.parse(result.stdout);
  } catch {
    throw new Error(
      `instant-mcp ${args.join(" ")} printed no JSON document:\n${result.stderr}`,
    );
  }
}

/** One preset's state: `status` is unchanged, changed or broken. */
function check(name, work) {
  const doc = cli(["init", name, "--out", join(work, name)]);
  if (!doc.ok) {
    return {
      name,
      status: "broken",
      detail: doc.errors.map((e) => `${e.code}: ${e.message}`).join("\n"),
    };
  }
  const operations = doc.selected.map((op) => op.operationId);
  if (doc.preset.verified) return { name, status: "unchanged", operations };
  return {
    name,
    status: "changed",
    operations,
    url: doc.document.url,
    api: `${doc.api.title} ${doc.api.version}`,
    before: doc.preset.verifiedSha256,
    after: doc.document.sha256,
  };
}

function report(results) {
  const lines = [];
  for (const r of results) {
    if (r.status === "unchanged") {
      lines.push(
        `- **${r.name}**: unchanged. The description is the one the preset was checked against.`,
      );
    } else if (r.status === "changed") {
      lines.push(
        `- **${r.name}**: the description changed upstream (${r.api}).`,
        `  - Source: ${r.url}`,
        `  - SHA-256 the preset was checked against: \`${r.before}\``,
        `  - SHA-256 now: \`${r.after}\``,
        `  - All ${r.operations.length} allowlisted operations are still in it and are still allowed as the preset allows them: ${r.operations.map((id) => `\`${id}\``).join(", ")}.`,
        `  - \`init ${r.name}\` works, with a warning. To update the preset: run it, call each tool once, then set \`api.source.sha256\` in \`presets/${r.name}/instant-mcp.yaml\` and the "Last verified" line in its README.`,
      );
    } else {
      lines.push(
        `- **${r.name}**: BROKEN. \`init ${r.name}\` fails, so the preset needs a fix:`,
        "",
        "  ```text",
        ...r.detail.split("\n").map((line) => `  ${line}`),
        "  ```",
      );
    }
  }
  return lines.join("\n");
}

const work = mkdtempSync(join(tmpdir(), "instant-mcp-presets-check-"));
try {
  const asked = process.argv.slice(2);
  const names =
    asked.length > 0 ? asked : cli(["presets"]).presets.map((p) => p.name);
  const results = names.map((name) => check(name, work));
  const text = report(results);
  process.stdout.write(`${text}\n`);

  const attention = results.filter((r) => r.status !== "unchanged");
  // For the workflow: whether to open an issue, and how to title it.
  if (process.env.GITHUB_OUTPUT !== undefined) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `attention=${attention.length > 0}\nbroken=${results.some((r) => r.status === "broken")}\n`,
    );
  }
  process.exitCode = attention.length > 0 ? 1 : 0;
} catch (error) {
  process.stderr.write(
    `check-presets: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 2;
} finally {
  rmSync(work, { recursive: true, force: true });
}
