// Checks that the repository is in a releasable state, and prepares what the
// Release workflow needs. It never publishes anything.
//
//   node scripts/release-check.mjs                    (CI: every push and PR)
//   node scripts/release-check.mjs --tag v1.2.3 \
//     --notes-out notes.md                            (Release workflow)
//
// Always checked:
//   - package.json and package-lock.json agree on the version
//   - CHANGELOG.md has a section for the version, with content. Two heading
//     forms are accepted:
//       "## [<version>](<url>) (<date>)"   written by Release Please
//       "## [<version>] - <date or Unreleased>"   written by hand, which also
//                                          needs a "[<version>]: <url>" line
//
// With --tag, additionally:
//   - the tag is "v" followed by the package.json version
//   - the CHANGELOG section has a release date, not "Unreleased"
//
// --notes-out <file> writes the CHANGELOG section body (the release notes).
// --root <dir> reads the three files from another directory (used by tests).
// When GITHUB_OUTPUT is set, writes version, dist_tag and prerelease to it.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

/** A plain semantic version, with an optional pre-release part. */
const VERSION_PATTERN = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function parseArgs(argv) {
  const options = { root: process.cwd(), tag: undefined, notesOut: undefined };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = argv[i + 1];
    if (arg === "--tag" || arg === "--notes-out" || arg === "--root") {
      if (value === undefined) throw new Error(`${arg} needs a value`);
      if (arg === "--tag") options.tag = value;
      if (arg === "--notes-out") options.notesOut = value;
      if (arg === "--root") options.root = value;
      i += 1;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return options;
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function escapeForRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Finds the CHANGELOG section for a version. Returns its date text (a date or
 * "Unreleased"), whether the heading itself carries the link (the Release
 * Please form), and its body; or undefined if there is no such section.
 */
function findChangelogSection(changelog, version) {
  const lines = changelog.split(/\r?\n/);
  const escaped = escapeForRegExp(version);
  // "## [1.2.3](https://...) (2026-12-06)" or "## 1.2.3 (2026-12-06)"
  const generated = new RegExp(
    `^## (?:\\[${escaped}\\]\\(\\S+\\)|${escaped}) \\((\\S+)\\)\\s*$`,
  );
  // "## [1.2.3] - 2026-12-06" or "## [1.2.3] - Unreleased"
  const handWritten = new RegExp(`^## \\[${escaped}\\] - (\\S+)\\s*$`);
  let start = -1;
  let date;
  let linkInHeading = false;
  for (let i = 0; i < lines.length; i += 1) {
    const match = generated.exec(lines[i]) ?? handWritten.exec(lines[i]);
    if (match) {
      start = i;
      date = match[1];
      linkInHeading = generated.test(lines[i]);
      break;
    }
  }
  if (start === -1) return undefined;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    // The section ends at the next version heading or at the link lines.
    if (/^## /.test(lines[i]) || /^\[[^\]]+\]: /.test(lines[i])) {
      end = i;
      break;
    }
  }
  const body = lines
    .slice(start + 1, end)
    .join("\n")
    .trim();
  return { date, linkInHeading, body };
}

function check(options) {
  const problems = [];
  const pkg = readJson(join(options.root, "package.json"));
  const lock = readJson(join(options.root, "package-lock.json"));
  const changelog = readFileSync(join(options.root, "CHANGELOG.md"), "utf8");
  const version = pkg.version;

  if (typeof version !== "string" || !VERSION_PATTERN.test(version)) {
    return {
      problems: [`package.json version "${version}" is not X.Y.Z`],
    };
  }

  const lockVersions = [lock.version, lock.packages?.[""]?.version];
  if (lockVersions.some((value) => value !== version)) {
    problems.push(
      `package-lock.json does not say version ${version}; run "npm install --package-lock-only"`,
    );
  }

  const section = findChangelogSection(changelog, version);
  if (section === undefined) {
    problems.push(`CHANGELOG.md has no section for version ${version}`);
  } else {
    if (section.body.length === 0) {
      problems.push(`the CHANGELOG.md section for ${version} is empty`);
    }
    const dated = DATE_PATTERN.test(section.date);
    if (!dated && section.date !== "Unreleased") {
      problems.push(
        `the CHANGELOG.md heading for ${version} must end with a YYYY-MM-DD date or "Unreleased", not "${section.date}"`,
      );
    }
    if (options.tag !== undefined && !dated) {
      problems.push(
        `the CHANGELOG.md heading for ${version} has no release date; set it before tagging`,
      );
    }
  }
  if (
    section?.linkInHeading !== true &&
    !new RegExp(`^\\[${escapeForRegExp(version)}\\]: \\S+`, "m").test(changelog)
  ) {
    problems.push(`CHANGELOG.md has no "[${version}]: <url>" link line`);
  }

  if (options.tag !== undefined && options.tag !== `v${version}`) {
    problems.push(
      `tag ${options.tag} does not match package.json version ${version} (expected v${version})`,
    );
  }

  return { problems, version, notes: section?.body ?? "" };
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`release-check: ${error.message}\n`);
    return 2;
  }

  const result = check(options);
  if (result.problems.length > 0) {
    for (const problem of result.problems) {
      process.stderr.write(`release-check: ${problem}\n`);
    }
    return 1;
  }

  // A pre-release (1.2.3-rc.1) is published under the "next" dist-tag so that
  // "npx instant-mcp" keeps resolving to the latest stable version.
  const prerelease = result.version.includes("-");
  const distTag = prerelease ? "next" : "latest";

  if (options.notesOut !== undefined) {
    writeFileSync(options.notesOut, `${result.notes}\n`);
  }
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `version=${result.version}\ndist_tag=${distTag}\nprerelease=${prerelease}\n`,
    );
  }
  process.stdout.write(
    `release-check: ${result.version} is consistent (npm dist-tag "${distTag}")\n`,
  );
  return 0;
}

process.exitCode = main();
