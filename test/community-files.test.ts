// The files GitHub shows to a first-time visitor: the issue forms, the pull
// request template, the code of conduct and the support page. GitHub does not
// report a form it cannot read; it leaves the form out of the "New issue"
// page. These tests read the files the way GitHub does.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = resolve(__dirname, "..");
const FORMS = join(ROOT, ".github/ISSUE_TEMPLATE");
const PRIVATE_REPORT =
  "https://github.com/AIProductLabs/instant-mcp/security/advisories/new";

interface FormField {
  type: string;
  id?: string;
  attributes?: { label?: string; value?: string };
  validations?: { required?: boolean };
}

interface Form {
  name: string;
  description: string;
  labels?: string[];
  body: FormField[];
}

function read(path: string): string {
  return readFileSync(join(ROOT, path), "utf8");
}

function form(file: string): Form {
  return parse(readFileSync(join(FORMS, file), "utf8")) as Form;
}

function requiredIds(file: string): string[] {
  return form(file).body.flatMap((field) =>
    field.validations?.required === true && field.id !== undefined
      ? [field.id]
      : [],
  );
}

const formFiles = readdirSync(FORMS)
  .filter((name) => name !== "config.yml")
  .sort();

describe("issue forms", () => {
  it("are the three the new issue page offers, in this order", () => {
    expect(formFiles.map((file) => form(file).name)).toEqual([
      "Bug report",
      "An API description that does not load",
      "Feature request",
    ]);
  });

  it.each(formFiles)("%s is a form GitHub can show", (file) => {
    const parsed = form(file);
    expect(parsed.description.length).toBeGreaterThan(0);
    const inputs = parsed.body.filter((field) => field.type !== "markdown");
    // A form needs at least one field that is not text, and GitHub rejects a
    // form in which two fields share an id or a label.
    expect(inputs.length).toBeGreaterThan(0);
    for (const field of inputs) {
      expect(["input", "textarea", "dropdown", "checkboxes"]).toContain(
        field.type,
      );
      expect(field.id).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(field.attributes?.label ?? "").not.toBe("");
    }
    const ids = inputs.map((field) => field.id);
    const labels = inputs.map((field) => field.attributes?.label);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("the bug report asks for what a maintainer needs to reproduce it", () => {
    expect(requiredIds("1-bug-report.yml")).toEqual([
      "what-happened",
      "version",
      "node-version",
      "operating-system",
      "client",
      "configuration",
      "log",
    ]);
  });

  it("the description form asks for the link and the validate output", () => {
    expect(requiredIds("2-api-description-does-not-load.yml")).toEqual(
      expect.arrayContaining(["description-link", "validate-output"]),
    );
  });

  it("the bug report sends a vulnerability to the security policy", () => {
    const intro = form("1-bug-report.yml").body[0];
    expect(intro?.type).toBe("markdown");
    expect(intro?.attributes?.value).toContain("SECURITY.md");
  });

  it("config.yml points security reports to the private form", () => {
    const config = parse(readFileSync(join(FORMS, "config.yml"), "utf8")) as {
      contact_links: { name: string; url: string; about: string }[];
    };
    const security = config.contact_links.find((link) =>
      /security/i.test(link.name),
    );
    expect(security?.url).toBe(PRIVATE_REPORT);
    for (const link of config.contact_links) {
      expect(link.about.length).toBeGreaterThan(0);
      expect(link.url).toMatch(/^https:\/\//);
    }
  });
});

describe("community files", () => {
  it("the pull request template has the checklist", () => {
    const template = read(".github/PULL_REQUEST_TEMPLATE.md");
    expect(template).toContain("## What changed and why");
    expect(template).toContain("## How it was tested");
    for (const item of ["Spec", "Tests", "Docs", "Changelog"]) {
      expect(template).toContain(`- [ ] **${item}:**`);
    }
  });

  it("the code of conduct names a way to report, not a placeholder", () => {
    const conduct = read("CODE_OF_CONDUCT.md");
    expect(conduct).toContain("Contributor Covenant");
    expect(conduct).not.toMatch(/\[INSERT [^\]]*\]/);
    expect(conduct).toContain(PRIVATE_REPORT);
  });

  it.each([
    "SUPPORT.md",
    "CONTRIBUTING.md",
    "README.md",
    "docs/compatibility.md",
  ])("every file %s links to exists", (file) => {
    const links = [...read(file).matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)]
      .map((match) => match[1] ?? "")
      .filter((target) => !/^[a-z]+:/.test(target));
    expect(links.length).toBeGreaterThan(0);
    for (const target of links) {
      const path = join(ROOT, dirname(file), target);
      expect(existsSync(path), `${file}: ${target}`).toBe(true);
    }
  });

  it("the changelog has no Unreleased section", () => {
    expect(read("CHANGELOG.md")).not.toMatch(/^##\s+\[?unreleased/im);
  });
});
