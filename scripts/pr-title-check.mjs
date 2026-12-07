// Checks that a pull request title is a conventional commit. `main` accepts
// squash merges only, and the squash commit's first line is the pull request
// title: Release Please reads that line to choose the next version and to
// write the changelog entry. A title in any other form is left out of both.
//
//   PR_TITLE="feat: add a thing" node scripts/pr-title-check.mjs
//
// The title must be
//
//   <type>(<optional scope>)<optional !>: <subject>
//
// where <type> is one of the types under "changelog-sections" in
// release-please-config.json.
//
// The title is read from the PR_TITLE environment variable and nowhere else.
// Anyone who can open a pull request chooses it, so it is treated as text: it
// is never passed to a shell, and it is printed only inside a quoted string
// after this script's own prefix, so it cannot start a workflow command
// ("::error::...") in the job log.
//
// --root <dir> reads release-please-config.json from another directory (used
// by tests).
//
// Exit status: 0 the title is accepted, 1 it is not, 2 the check could not run.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

const CONFIG_FILE = "release-please-config.json";

/**
 * type, optional (scope), optional !, a colon, one space, then a subject on
 * the same line. Without the "s" flag "." does not match a line break, so a
 * title of more than one line is rejected.
 */
const TITLE_PATTERN =
  /^(?<type>[A-Za-z]+)(?:\((?<scope>[^()\s]+)\))?(?<breaking>!)?: (?<subject>\S.*)$/;

function parseArgs(argv) {
  const options = { root: process.cwd() };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--root") {
      const value = argv[i + 1];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      options.root = value;
      i += 1;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return options;
}

/** The commit types Release Please is configured to know about. */
function readTypes(root) {
  const config = JSON.parse(readFileSync(join(root, CONFIG_FILE), "utf8"));
  const sections = config["changelog-sections"];
  const types = Array.isArray(sections)
    ? sections
        .map((section) => section?.type)
        .filter((type) => typeof type === "string" && type !== "")
    : [];
  if (types.length === 0) {
    throw new Error(`${CONFIG_FILE} lists no types under "changelog-sections"`);
  }
  return [...new Set(types)];
}

/** Returns undefined when the title is accepted, or what is wrong with it. */
function problemWith(title, types) {
  const match = TITLE_PATTERN.exec(title);
  if (!match) {
    return "it is not in the form `<type>(<optional scope>)<optional !>: <subject>`";
  }
  const { type } = match.groups;
  if (!types.includes(type)) {
    return `${JSON.stringify(type)} is not one of the types in ${CONFIG_FILE}`;
  }
  return undefined;
}

function main() {
  let types;
  try {
    const options = parseArgs(process.argv.slice(2));
    types = readTypes(options.root);
  } catch (error) {
    process.stderr.write(`pr-title-check: ${error.message}\n`);
    return 2;
  }

  const title = process.env.PR_TITLE;
  if (title === undefined || title === "") {
    process.stderr.write(
      "pr-title-check: the PR_TITLE environment variable is not set\n",
    );
    return 2;
  }

  // JSON.stringify quotes the title and escapes line breaks and control
  // characters, so it stays on this line of the log.
  const quoted = JSON.stringify(title);
  const problem = problemWith(title, types);
  if (problem !== undefined) {
    process.stderr.write(
      [
        `pr-title-check: the pull request title ${quoted} is not accepted: ${problem}.`,
        "pr-title-check: the title becomes the squash commit, which Release Please reads to choose",
        "pr-title-check: the next version and to write the changelog entry.",
        `pr-title-check: types: ${types.join(", ")}`,
        "pr-title-check: examples: `feat: add a thing`, `fix(http): close the socket`, `feat!: drop Node 20`",
        'pr-title-check: edit the title to re-run this check. See "Pull request titles" in CONTRIBUTING.md.',
        "",
      ].join("\n"),
    );
    return 1;
  }

  process.stdout.write(`pr-title-check: ${quoted} is a conventional commit\n`);
  return 0;
}

process.exitCode = main();
