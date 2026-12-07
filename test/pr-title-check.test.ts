// scripts/pr-title-check.mjs decides whether a pull request title is a
// conventional commit. The title is chosen by whoever opens the pull request,
// so these tests also check that it is only ever treated as text.
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const REPO = resolve(__dirname, "..");
const SCRIPT = join(REPO, "scripts/pr-title-check.mjs");
const WORKFLOW = join(REPO, ".github/workflows/pr-title.yml");

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-pr-title-check-"));
  dirs.push(dir);
  return dir;
}

interface RunOptions {
  /** Directory holding release-please-config.json. Default: the repository. */
  root?: string;
  cwd?: string;
}

function runCheck(title: string | undefined, options: RunOptions = {}) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.PR_TITLE;
  if (title !== undefined) env.PR_TITLE = title;
  const result = spawnSync(
    process.execPath,
    [SCRIPT, "--root", options.root ?? REPO],
    { cwd: options.cwd ?? REPO, env, encoding: "utf8" },
  );
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("pr-title-check", () => {
  it.each([
    "feat: add thing",
    "fix: handle an empty response",
    "fix(http): close the socket on SIGTERM",
    "feat!: drop Node 20",
    "feat(config)!: rename `server.auth`",
    "docs: bring the README up to date for 0.3.0",
    "ci(release): list tools over stdio and HTTP with the published package",
    "revert: feat: add thing",
    // Release Please's own pull request.
    "chore(main): release 0.3.0",
    "chore(main): release 1.0.0-rc.1",
    // Dependabot, with the prefixes set in .github/dependabot.yml.
    "chore(deps-dev): Bump @types/node from 22.20.7 to 26.6.11",
    "chore(deps): bump the runtime group with 2 updates",
    "ci(deps): bump the actions group with 3 updates",
  ])("accepts %j", (title) => {
    const result = runCheck(title);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("is a conventional commit");
  });

  it.each([
    ["no type", "Add thing"],
    ["a type that is not in the configuration", "feature: add thing"],
    ["an upper-case type", "Feat: add thing"],
    ["no space after the colon", "feat:add thing"],
    ["two spaces after the colon", "feat:  add thing"],
    ["no subject", "feat: "],
    ["no colon", "feat add thing"],
    ["an empty scope", "feat(): add thing"],
    ["a scope with a space", "feat(http server): add thing"],
    ["a space before the colon", "feat : add thing"],
    ["the ! before the scope", "feat!(http): add thing"],
    ["leading whitespace", " feat: add thing"],
    ["a second line", "feat: add thing\n\nBREAKING CHANGE: everything"],
    ["a first line that is not the title", "Add thing\nfeat: add thing"],
    ["GitHub's default revert title", 'Revert "feat: add thing"'],
  ])("rejects a title with %s", (_what, title) => {
    const result = runCheck(title);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("is not accepted");
    expect(result.stderr).toContain("CONTRIBUTING.md");
  });

  it("names the types from release-please-config.json when it rejects a title", () => {
    const config = JSON.parse(
      readFileSync(join(REPO, "release-please-config.json"), "utf8"),
    ) as { "changelog-sections": { type: string }[] };
    const types = config["changelog-sections"].map((section) => section.type);
    expect(types).toContain("feat");

    const result = runCheck("feature: add thing");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`types: ${types.join(", ")}`);
    for (const type of types) {
      expect(runCheck(`${type}: do a thing`).status).toBe(0);
    }
  });

  it("takes the types from the configuration, not from a built-in list", () => {
    const root = tempDir();
    writeFileSync(
      join(root, "release-please-config.json"),
      JSON.stringify({ "changelog-sections": [{ type: "feat" }] }),
    );
    expect(runCheck("feat: add thing", { root }).status).toBe(0);
    expect(runCheck("fix: mend thing", { root }).status).toBe(1);
  });

  it("exits 2 when the title is missing or the configuration cannot be used", () => {
    const missing = runCheck(undefined);
    expect(missing.status).toBe(2);
    expect(missing.stderr).toContain("PR_TITLE");
    expect(runCheck("").status).toBe(2);

    const empty = tempDir();
    expect(runCheck("feat: add thing", { root: empty }).status).toBe(2);

    const noTypes = tempDir();
    writeFileSync(
      join(noTypes, "release-please-config.json"),
      JSON.stringify({ "changelog-sections": [] }),
    );
    const result = runCheck("feat: add thing", { root: noTypes });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("lists no types");
  });

  describe("a title with shell metacharacters", () => {
    // Each of these would create a file named "pwned" in the working directory
    // if the title reached a shell.
    const payloads = [
      "$(touch pwned)",
      "`touch pwned`",
      "; touch pwned",
      "&& touch pwned",
      "| touch pwned",
      '"; touch pwned; echo "',
      "'; touch pwned; echo '",
      "> pwned",
      "\ntouch pwned\n",
    ];

    it.each(payloads)("does not run a command: accepted, %j", (payload) => {
      const cwd = tempDir();
      // A single-line payload leaves a valid title; the multi-line one is
      // rejected for having a second line. Neither may run anything.
      const result = runCheck(`feat: add thing ${payload}`, { cwd });
      expect(result.status).toBe(payload.includes("\n") ? 1 : 0);
      expect(readdirSync(cwd)).toEqual([]);
    });

    it.each(payloads)("does not run a command: rejected, %j", (payload) => {
      const cwd = tempDir();
      const result = runCheck(`Add thing ${payload}`, { cwd });
      expect(result.status).toBe(1);
      expect(readdirSync(cwd)).toEqual([]);
    });

    it("prints the title quoted, on one line", () => {
      const title = "$(touch pwned) `id`\n::error::made up";
      const result = runCheck(title);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(JSON.stringify(title));
    });

    // A line of job output that starts with "::" is a workflow command.
    it.each([
      "::error::made up",
      "feat: add thing\n::add-mask::secret",
      "feat: add thing\r::stop-commands::x",
      "feat: ::warning::made up",
    ])("cannot start a workflow command in the log: %j", (title) => {
      const result = runCheck(title);
      const lines = `${result.stdout}\n${result.stderr}`.split(/\r\n|\r|\n/);
      for (const line of lines) {
        expect(line === "" || line.startsWith("pr-title-check: ")).toBe(true);
      }
    });
  });
});

describe("the PR title workflow", () => {
  const workflow = readFileSync(WORKFLOW, "utf8");

  it("passes the title through an environment variable only", () => {
    // A ${{ }} expression in a `run:` line is pasted into the shell script, so
    // the title must appear in the workflow once, as the value of PR_TITLE.
    const lines = workflow
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("#"))
      .filter((line) => /pull_request\s*\.\s*title|\.title\b/.test(line));
    expect(lines).toEqual([
      "          PR_TITLE: ${{ github.event.pull_request.title }}",
    ]);
  });

  it("has no expression in a run step", () => {
    const runLines = workflow
      .split("\n")
      .filter((line) => /^\s*(- )?run:/.test(line));
    expect(runLines).toEqual(["        run: node scripts/pr-title-check.mjs"]);
  });

  it("runs when the title is edited, without a new push", () => {
    expect(workflow).toMatch(
      /pull_request:\n\s+types: \[opened, edited, synchronize, reopened\]/,
    );
  });

  it("uses no third-party action", () => {
    const uses = [...workflow.matchAll(/uses:\s*(\S+)/g)].map((m) => m[1]);
    expect(uses.length).toBeGreaterThan(0);
    for (const action of uses) {
      expect(action).toMatch(/^actions\/[a-z-]+@[0-9a-f]{40}$/);
    }
  });
});
