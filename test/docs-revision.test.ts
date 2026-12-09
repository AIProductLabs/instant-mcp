// The MCP authorization revision that inbound OAuth was checked against is
// stated in one place, docs/configuration.md, and a checklist for that
// revision is in the repository. A later check changes that one line and
// adds a checklist; this fails when a second page starts to name a revision.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "..");
const AUTHORIZATION_PAGE =
  /modelcontextprotocol\.io\/specification\/(\d{4}-\d{2}-\d{2})\/basic\/authorization/g;

function markdownFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return markdownFiles(path);
    return entry.name.endsWith(".md") ? [path] : [];
  });
}

describe("the authorization revision checked against", () => {
  const named = [
    join(ROOT, "README.md"),
    ...markdownFiles(join(ROOT, "docs")),
  ].flatMap((file) =>
    [...readFileSync(file, "utf8").matchAll(AUTHORIZATION_PAGE)].map(
      (match) => ({ file: relative(ROOT, file), revision: match[1] ?? "" }),
    ),
  );

  it("is stated once, in docs/configuration.md", () => {
    expect(named.map((entry) => entry.file)).toEqual(["docs/configuration.md"]);
  });

  it("has a checklist, and the page links to it", () => {
    const revision = named[0]?.revision ?? "";
    const specs = readdirSync(join(ROOT, "specs")).filter((name) =>
      name.endsWith(`-mcp-authorization-${revision}`),
    );
    expect(specs).toHaveLength(1);
    const file = `specs/${specs[0] ?? ""}/checklists/resource-server.md`;
    expect(existsSync(join(ROOT, file))).toBe(true);
    expect(readFileSync(join(ROOT, file), "utf8")).toContain(
      `# Resource-server requirements of MCP authorization ${revision}`,
    );
    const page = readFileSync(join(ROOT, "docs/configuration.md"), "utf8");
    expect(page).toContain(`Checked against revision \`${revision}\``);
    expect(page).toContain(`(../${file})`);
  });
});
