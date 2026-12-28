// Packs the package, installs the tarball into an empty directory, and runs
// the installed CLI. This catches a package that builds but does not run once
// installed (a missing file, a broken bin entry, a dependency left in
// devDependencies), and a library entry that does not resolve or has no
// types. The checks on the installed CLI are in smoke-lib.mjs,
// which published-smoke.mjs runs against the version on npm after a release.
//
//   npm run smoke:pack
//
// The script builds first, then packs with --ignore-scripts so that lifecycle
// output cannot mix into the JSON that `npm pack --json` prints.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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

// The presets the package ships: a configuration and a README each. The
// OpenAPI description a preset names is downloaded by `init <name>` and is
// never in the tarball (GitHub's is about 14.5 MB).
const PRESET_FILE =
  /^presets\/[a-z0-9][a-z0-9-]*\/(instant-mcp\.yaml|README\.md)$/;
const PRESETS = ["github", "nws"].flatMap((name) => [
  `presets/${name}/instant-mcp.yaml`,
  `presets/${name}/README.md`,
]);

/**
 * Type-checks a program that imports the installed package by its name, with
 * the TypeScript of this checkout: the declarations resolve through
 * "exports", every type test/library-exports.json lists is there, and the
 * functions are typed (a wrong argument is an error, so nothing is `any`).
 * Only here and not after a release: this needs the development tools.
 */
function checkTypes(installDir) {
  const { types } = JSON.parse(
    readFileSync(join(ROOT, "test", "library-exports.json"), "utf8"),
  );
  writeFileSync(
    join(installDir, "library-types.ts"),
    [
      'import http from "node:http";',
      "import {",
      "  buildCatalog,",
      "  createHttpHandler,",
      "  createRuntime,",
      "  loadApiDescription,",
      "  loadConfig,",
      "  loadDescribedOperations,",
      '} from "instant-mcp";',
      `import type {\n${types.map((name) => `  ${name},`).join("\n")}\n} from "instant-mcp";`,
      'import type { LambdaHandler, LambdaHttpEvent, LambdaHttpResult } from "instant-mcp/lambda";',
      "export type Lambda = [LambdaHandler, LambdaHttpEvent, LambdaHttpResult];",
      `export type All = [\n${types.map((name) => `  ${name},`).join("\n")}\n];`,
      "",
      'const loaded = await loadConfig("instant-mcp.yaml");',
      "if (loaded.ok) {",
      "  const config: RuntimeConfig = loaded.config;",
      "  // Without openapi, api is an MCP server, a GraphQL endpoint, or an API whose calls are in the configuration.",
      "  const description: ApiDescription =",
      "    config.api.openapi === undefined",
      "      ? await loadDescribedOperations(config)",
      "      : await loadApiDescription(config.api.openapi);",
      "  const names: string[] = buildCatalog(config, description).tools.map((tool) => tool.name);",
      "  const runtime: Runtime = await createRuntime(config, { env: process.env });",
      "  http.createServer(await createHttpHandler(runtime));",
      "  // @ts-expect-error a number is not a tool name",
      "  const wrong: number = names[0];",
      "  // @ts-expect-error the catalog is not part of the public runtime",
      "  runtime.catalog;",
      "  void wrong;",
      "} else {",
      "  const issues: readonly ConfigIssue[] = loaded.issues;",
      "  void issues;",
      "}",
      "// @ts-expect-error a description is not loaded from a number",
      "void loadApiDescription(42);",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(installDir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        typeRoots: [join(ROOT, "node_modules", "@types")],
        types: ["node"],
      },
      files: ["library-types.ts"],
    }),
  );
  writeFileSync(
    join(installDir, "package.json"),
    '{ "private": true, "type": "module" }\n',
  );
  const tsc = join(ROOT, "node_modules", "typescript", "bin", "tsc");
  if (!existsSync(tsc)) {
    fail("TypeScript is not installed in the checkout; run npm ci first");
    return;
  }
  try {
    runCommand(process.execPath, [tsc, "-p", installDir], installDir);
  } catch (error) {
    fail(
      `a program that imports "instant-mcp" does not type-check:\n${error.stdout ?? error.message}`,
    );
  }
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
      !PRESET_FILE.test(path) &&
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
    // The library entry and its declarations ("exports" in package.json).
    "dist/index.js",
    "dist/index.d.ts",
    // The Lambda entry ("./lambda" in "exports").
    "dist/lambda/index.js",
    "dist/lambda/index.d.ts",
    ...SCHEMAS,
    ...PRESETS,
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

  // 4. Type-check a program that imports the package.
  checkTypes(installDir);

  if (process.exitCode === undefined) {
    process.stdout.write(`installed instant-mcp ${pkg.version}: ${PASSED}\n`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
