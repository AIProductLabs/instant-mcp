// scripts/release-check.mjs gates every release: it decides whether the tag,
// package.json, package-lock.json and CHANGELOG.md agree. These tests run the
// script against small fixture directories. It also checks that server.json,
// the MCP Registry listing, agrees with package.json.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = resolve(__dirname, "../scripts/release-check.mjs");

interface Fixture {
  version?: string;
  lockVersion?: string;
  changelog?: string;
  /** Replaces fields of the fixture's server.json. */
  server?: Record<string, unknown>;
  /** The version of the npm package that server.json lists. */
  serverPackageVersion?: string;
  mcpName?: string | null;
}

const MCP_NAME = "io.github.example/thing";
const DESCRIPTION = "Does a thing.";

const dirs: string[] = [];

function changelogFor(version: string, date: string): string {
  return [
    "# Changelog",
    "",
    `## [${version}] - ${date}`,
    "",
    "### Added",
    "",
    "- A new thing.",
    "",
    "## [0.0.1] - 2026-01-01",
    "",
    "- The first thing.",
    "",
    `[${version}]: https://example.test/releases/v${version}`,
    "[0.0.1]: https://example.test/releases/v0.0.1",
    "",
  ].join("\n");
}

function fixture(options: Fixture = {}): string {
  const version = options.version ?? "1.2.3";
  const lockVersion = options.lockVersion ?? version;
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-release-check-"));
  dirs.push(dir);
  const mcpName = options.mcpName === undefined ? MCP_NAME : options.mcpName;
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name: "thing",
      version,
      description: DESCRIPTION,
      ...(mcpName === null ? {} : { mcpName }),
    }),
  );
  writeFileSync(
    join(dir, "server.json"),
    JSON.stringify({
      name: MCP_NAME,
      description: DESCRIPTION,
      version,
      packages: [
        {
          registryType: "npm",
          identifier: "thing",
          version: options.serverPackageVersion ?? version,
        },
      ],
      ...options.server,
    }),
  );
  writeFileSync(
    join(dir, "package-lock.json"),
    JSON.stringify({
      version: lockVersion,
      packages: { "": { version: lockVersion } },
    }),
  );
  writeFileSync(
    join(dir, "CHANGELOG.md"),
    options.changelog ?? changelogFor(version, "2026-12-06"),
  );
  return dir;
}

function runCheck(
  dir: string,
  args: string[] = [],
  env: Record<string, string> = {},
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [SCRIPT, "--root", dir, ...args], {
    encoding: "utf8",
    // GITHUB_OUTPUT is cleared so that running these tests inside GitHub
    // Actions cannot write to the real step output file.
    env: { ...process.env, GITHUB_OUTPUT: "", ...env },
  });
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

describe("release-check", () => {
  it("passes when version, lockfile and changelog agree", () => {
    const result = runCheck(fixture());
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("1.2.3 is consistent");
  });

  it("accepts an Unreleased changelog section when no tag is given", () => {
    const dir = fixture({ changelog: changelogFor("1.2.3", "Unreleased") });
    expect(runCheck(dir).status).toBe(0);
  });

  it("rejects an Unreleased changelog section when releasing a tag", () => {
    const dir = fixture({ changelog: changelogFor("1.2.3", "Unreleased") });
    const result = runCheck(dir, ["--tag", "v1.2.3"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("has no release date");
  });

  it("rejects a tag that does not match package.json", () => {
    const result = runCheck(fixture(), ["--tag", "v1.2.4"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "tag v1.2.4 does not match package.json version 1.2.3",
    );
  });

  it("rejects a tag without the v prefix", () => {
    const result = runCheck(fixture(), ["--tag", "1.2.3"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("expected v1.2.3");
  });

  it("rejects a lockfile with a different version", () => {
    const result = runCheck(fixture({ lockVersion: "1.2.2" }));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("package-lock.json");
  });

  it("rejects a server.json with a different version", () => {
    const result = runCheck(fixture({ server: { version: "1.2.2" } }));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'server.json version "1.2.2" is not the package.json version 1.2.3',
    );
  });

  it("rejects a server.json that lists a different package version", () => {
    const result = runCheck(fixture({ serverPackageVersion: "1.2.2" }));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'server.json package version "1.2.2" is not the package.json version 1.2.3',
    );
  });

  it("rejects a server.json name that is not package.json mcpName", () => {
    const result = runCheck(
      fixture({ server: { name: "io.github.other/thing" } }),
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `server.json name "io.github.other/thing" is not package.json mcpName "${MCP_NAME}"`,
    );
  });

  it("rejects a package.json without mcpName", () => {
    const result = runCheck(fixture({ mcpName: null }));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("package.json has no mcpName");
  });

  it("rejects a server.json description that differs from package.json", () => {
    const result = runCheck(
      fixture({ server: { description: "Does another thing." } }),
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("server.json description");
  });

  it("rejects a server.json that lists another package", () => {
    const result = runCheck(
      fixture({
        server: {
          packages: [
            { registryType: "npm", identifier: "other", version: "1.2.3" },
          ],
        },
      }),
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'server.json package identifier "other" is not the package.json name "thing"',
    );
  });

  it("rejects a version with no changelog section", () => {
    const dir = fixture({
      version: "1.3.0",
      changelog: changelogFor("1.2.3", "2026-12-06"),
    });
    const result = runCheck(dir);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("no section for version 1.3.0");
    expect(result.stderr).toContain('no "[1.3.0]: <url>" link line');
  });

  it("accepts the heading Release Please writes, without a link line", () => {
    const changelog = [
      "# Changelog",
      "",
      "## [1.2.3](https://example.test/compare/v1.2.2...v1.2.3) (2026-12-06)",
      "",
      "### Added",
      "",
      "- a generated entry ([#12](https://example.test/issues/12))",
      "",
      "## [1.2.2] - 2026-11-01",
      "",
      "- An older, hand-written entry.",
      "",
      "[1.2.2]: https://example.test/releases/v1.2.2",
      "",
    ].join("\n");
    const dir = fixture({ changelog });
    const notes = join(dir, "notes.md");
    const result = runCheck(dir, ["--tag", "v1.2.3", "--notes-out", notes]);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    const written = readFileSync(notes, "utf8");
    expect(written).toContain("a generated entry");
    expect(written).not.toContain("older, hand-written");
  });

  it.each(["## [Unreleased]", "## Unreleased", "## [unreleased] - TBD"])(
    "rejects a changelog with the section %s",
    (heading) => {
      const changelog = changelogFor("1.2.3", "2026-12-06").replace(
        "## [1.2.3]",
        `${heading}\n\n- An entry no release would list.\n\n## [1.2.3]`,
      );
      const result = runCheck(fixture({ changelog }));
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('CHANGELOG.md line 3 is an "Unreleased"');
      expect(result.stderr).toContain("CONTRIBUTING.md");
    },
  );

  it("does not take the word Unreleased in an entry for a heading", () => {
    const changelog = changelogFor("1.2.3", "2026-12-06").replace(
      "- A new thing.",
      "- A new thing.\n- Unreleased sections are no longer accepted.\n\n### Unreleased\n",
    );
    const result = runCheck(fixture({ changelog }));
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });

  it("accepts a generated heading without a compare link", () => {
    const changelog = [
      "# Changelog",
      "",
      "## 1.2.3 (2026-12-06)",
      "",
      "### Fixed",
      "",
      "- a first generated entry",
      "",
    ].join("\n");
    const result = runCheck(fixture({ changelog }), ["--tag", "v1.2.3"]);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });

  it("still requires the link line for a hand-written heading", () => {
    const changelog = [
      "# Changelog",
      "",
      "## [1.2.3] - 2026-12-06",
      "",
      "- A thing.",
      "",
    ].join("\n");
    const result = runCheck(fixture({ changelog }));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('no "[1.2.3]: <url>" link line');
  });

  it("rejects an empty changelog section", () => {
    const changelog = [
      "# Changelog",
      "",
      "## [1.2.3] - 2026-12-06",
      "",
      "## [0.0.1] - 2026-01-01",
      "",
      "- The first thing.",
      "",
      "[1.2.3]: https://example.test/releases/v1.2.3",
      "",
    ].join("\n");
    const result = runCheck(fixture({ changelog }));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("section for 1.2.3 is empty");
  });

  it("does not treat a longer version as a match", () => {
    // 1.2.30 must not satisfy a check for 1.2.3.
    const dir = fixture({ changelog: changelogFor("1.2.30", "2026-12-06") });
    expect(runCheck(dir).status).toBe(1);
  });

  it("writes only this version's notes", () => {
    const dir = fixture();
    const notes = join(dir, "notes.md");
    const result = runCheck(dir, ["--tag", "v1.2.3", "--notes-out", notes]);
    expect(result.status).toBe(0);
    const written = readFileSync(notes, "utf8");
    expect(written).toContain("- A new thing.");
    expect(written).not.toContain("The first thing");
    expect(written).not.toContain("example.test");
    expect(written).not.toContain("## [");
  });

  it("reports a stable release under the latest dist-tag", () => {
    const dir = fixture();
    const output = join(dir, "github-output");
    writeFileSync(output, "");
    const result = runCheck(dir, ["--tag", "v1.2.3"], {
      GITHUB_OUTPUT: output,
    });
    expect(result.status).toBe(0);
    expect(readFileSync(output, "utf8")).toBe(
      "version=1.2.3\ndist_tag=latest\nprerelease=false\n",
    );
  });

  it("reports a pre-release under the next dist-tag", () => {
    const dir = fixture({ version: "1.3.0-rc.1" });
    const output = join(dir, "github-output");
    writeFileSync(output, "");
    const result = runCheck(dir, ["--tag", "v1.3.0-rc.1"], {
      GITHUB_OUTPUT: output,
    });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(readFileSync(output, "utf8")).toBe(
      "version=1.3.0-rc.1\ndist_tag=next\nprerelease=true\n",
    );
  });

  it("rejects an unknown argument", () => {
    const result = runCheck(fixture(), ["--publish"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("unknown argument: --publish");
  });
});
