// Checks that the repository is in a releasable state, and prepares what the
// Release workflow needs. It never publishes anything.
//
//   node scripts/release-check.mjs                    (CI: every push and PR)
//   node scripts/release-check.mjs --tag v1.2.3 \
//     --notes-out notes.md                            (Release workflow)
//
// Always checked:
//   - package.json and package-lock.json agree on the version
//   - server.json (the MCP Registry listing) agrees with package.json: the
//     server name is package.json's mcpName, which is how the registry checks
//     who owns the npm package; both versions are the package version; the
//     package is the npm package; and the description is the same text
//   - CHANGELOG.md has a section for the version, with content. Two heading
//     forms are accepted:
//       "## [<version>](<url>) (<date>)"   written by Release Please
//       "## [<version>] - <date or Unreleased>"   written by hand, which also
//                                          needs a "[<version>]: <url>" line
//
//   - CHANGELOG.md has no "## [Unreleased]" section. Release Please writes the
//     file from pull request titles and inserts each version above the first
//     section, so entries under such a heading would be left out of every
//     release. See "The changelog has no Unreleased section" in
//     CONTRIBUTING.md.
//
// With --tag, additionally:
//   - the tag is "v" followed by the package.json version
//   - the CHANGELOG section has a release date, not "Unreleased"
//
// --notes-out <file> writes the CHANGELOG section body (the release notes).
// --root <dir> reads the four files from another directory (used by tests).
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

/**
 * The line numbers of headings such as "## [Unreleased]" or "## Unreleased".
 * A version's own heading that ends in "- Unreleased" is not one of them.
 */
function findUnreleasedHeadings(changelog) {
  return changelog
    .split(/\r?\n/)
    .flatMap((line, index) =>
      /^##\s+\[?unreleased\]?(?:\s|\(|$)/i.test(line) ? [index + 1] : [],
    );
}

/**
 * What must be true of server.json for the MCP Registry to accept it as this
 * package's listing. The registry reads mcpName from the package on npm and
 * refuses a server.json whose name differs.
 */
function checkServerJson(server, pkg) {
  const problems = [];
  const version = pkg.version;
  if (typeof pkg.mcpName !== "string" || pkg.mcpName.length === 0) {
    problems.push("package.json has no mcpName (the MCP Registry server name)");
  } else if (server.name !== pkg.mcpName) {
    problems.push(
      `server.json name "${server.name}" is not package.json mcpName "${pkg.mcpName}"`,
    );
  }
  if (server.version !== version) {
    problems.push(
      `server.json version "${server.version}" is not the package.json version ${version}`,
    );
  }
  if (server.description !== pkg.description) {
    problems.push(
      "server.json description is not the package.json description; they must be the same text",
    );
  }
  const packages = Array.isArray(server.packages) ? server.packages : [];
  const npmPackages = packages.filter((entry) => entry?.registryType === "npm");
  if (npmPackages.length !== 1 || packages.length !== 1) {
    problems.push("server.json must list exactly one package, the npm package");
  }
  for (const entry of npmPackages) {
    if (entry.identifier !== pkg.name) {
      problems.push(
        `server.json package identifier "${entry.identifier}" is not the package.json name "${pkg.name}"`,
      );
    }
    if (entry.version !== version) {
      problems.push(
        `server.json package version "${entry.version}" is not the package.json version ${version}`,
      );
    }
  }
  return problems;
}

function check(options) {
  const problems = [];
  const pkg = readJson(join(options.root, "package.json"));
  const lock = readJson(join(options.root, "package-lock.json"));
  const changelog = readFileSync(join(options.root, "CHANGELOG.md"), "utf8");
  const server = readJson(join(options.root, "server.json"));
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

  problems.push(...checkServerJson(server, pkg));

  for (const line of findUnreleasedHeadings(changelog)) {
    problems.push(
      `CHANGELOG.md line ${line} is an "Unreleased" heading; remove the section. The changelog is written by Release Please from pull request titles: see "The changelog has no Unreleased section" in CONTRIBUTING.md`,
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
