// Builds the Claude Desktop extension: one file, instant-mcp.mcpb, that a
// person opens in Claude Desktop to install Instant MCP, fill in a short form
// and call a tool. Then checks the file that was built.
//
//   npm run smoke:extension                  (CI: this checkout's code)
//   node scripts/build-extension.mjs \
//     --package instant-mcp@1.2.3 --out dir  (Release workflow: from npm)
//
// The bundle holds extension/manifest.json (the form and how to start the
// server), extension/server/ (the entry that maps the form to `serve --api`)
// and the instant-mcp package with its runtime dependencies. The package is
// installed, never compiled here: from npm with --package, or else from a
// tarball packed from this checkout.
//
// The format and the packaging tool are Anthropic's MCP Bundles (MCPB),
// https://github.com/modelcontextprotocol/mcpb. The tool validates the
// manifest and packs the file. It is pinned below by version and by the
// integrity hash npm records for it.
//
// Checks, after packing: the file is unpacked again and its server entry is
// started twice, as Claude Desktop starts it. Once with the form filled in
// (API, operations, no token), which must list exactly those operations as
// tools; once with the API left empty, which must stop with the reason.
// Nothing calls an API: the description is examples/nws/openapi.json.
import { spawn } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import {
  INITIALIZE,
  ROOT,
  TOOLS_LIST,
  checkInitialize,
  runCommand,
  toolNames,
  withTimeout,
} from "./smoke-lib.mjs";

/** The file attached to a GitHub Release. The README links it by this name. */
export const BUNDLE_NAME = "instant-mcp.mcpb";

// To upgrade: change both. The hash is printed by
// `npm view @anthropic-ai/mcpb@<version> dist.integrity`.
const MCPB_VERSION = "2.1.2";
const MCPB_INTEGRITY =
  "sha512-goRbBC8ySo7SWb7tRzr+tL6FxDc4JPTRCdgfD2omba7freofvjq5rom1lBnYHZHo6Mizs1jAHJeN53aZbDoy8A==";

const DESCRIPTION = join(ROOT, "examples", "nws", "openapi.json");
const OPERATIONS = ["point", "gridpoint_forecast"];
/** Copied into the bundle under the name the manifest's "icon" gives. */
const ICON = join(
  ROOT,
  "assets",
  "brand",
  "marketplace",
  "instant-mcp-icon-512.png",
);

function parseArgs(argv) {
  const options = { package: undefined, out: undefined };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = argv[i + 1];
    if (arg !== "--package" && arg !== "--out") {
      throw new Error(`unknown argument: ${arg}`);
    }
    if (value === undefined) throw new Error(`${arg} needs a value`);
    if (arg === "--package") options.package = value;
    if (arg === "--out") options.out = value;
    i += 1;
  }
  return options;
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

const NPM_INSTALL = [
  "install",
  "--no-audit",
  "--no-fund",
  "--omit=dev",
  "--ignore-scripts",
  "--prefer-online",
];

/** Installs the pinned packaging tool and returns the path of its CLI. */
function installMcpb(dir) {
  mkdirSync(dir);
  writeFileSync(join(dir, "package.json"), '{ "private": true }\n');
  runCommand(
    "npm",
    [...NPM_INSTALL, `@anthropic-ai/mcpb@${MCPB_VERSION}`],
    dir,
  );
  const locked = readJson(join(dir, "package-lock.json")).packages[
    "node_modules/@anthropic-ai/mcpb"
  ];
  if (locked?.version !== MCPB_VERSION || locked.integrity !== MCPB_INTEGRITY) {
    throw new Error(
      `@anthropic-ai/mcpb@${MCPB_VERSION} is not the package that was pinned: npm installed ${locked?.version} with integrity ${locked?.integrity}`,
    );
  }
  const packageDir = join(dir, "node_modules", "@anthropic-ai", "mcpb");
  return join(packageDir, readJson(join(packageDir, "package.json")).bin);
}

/**
 * Lays out the bundle's files in `stage` and returns the version of the
 * instant-mcp package inside, which becomes the bundle's version.
 */
function stageBundle(stage, spec) {
  mkdirSync(join(stage, "server"), { recursive: true });
  for (const file of ["index.js", "launch.js"]) {
    cpSync(
      join(ROOT, "extension", "server", file),
      join(stage, "server", file),
    );
  }
  cpSync(join(ROOT, "LICENSE"), join(stage, "LICENSE"));
  cpSync(ICON, join(stage, "icon.png"));
  // "type": "module" is what makes Node.js read server/*.js as ES modules.
  writeFileSync(
    join(stage, "package.json"),
    `${JSON.stringify({ private: true, type: "module" }, null, 2)}\n`,
  );
  runCommand("npm", [...NPM_INSTALL, spec], stage);

  const installed = readJson(
    join(stage, "node_modules", "instant-mcp", "package.json"),
  );
  const manifest = readJson(join(ROOT, "extension", "manifest.json"));
  manifest.version = installed.version;
  writeFileSync(
    join(stage, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  return installed.version;
}

/**
 * Starts the bundle's server entry with `env` in place of the form values.
 * `body` gets a function that sends one JSON-RPC request and returns the
 * response. Returns what `body` returned, with the exit code and stderr.
 */
async function withServer(bundleDir, manifest, env, body) {
  const config = manifest.server.mcp_config;
  const args = config.args.map((arg) =>
    arg.replaceAll("${__dirname}", bundleDir),
  );
  const child = spawn(process.execPath, args, {
    cwd: bundleDir,
    env: { ...process.env, ...env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (text) => (stderr += text));
  child.stdin.on("error", () => {});
  const exit = new Promise((done) => {
    child.once("exit", (code) => done(code));
    child.once("error", () => done(null));
  });

  const waiting = new Map();
  let buffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (text) => {
    buffer += text;
    for (;;) {
      const end = buffer.indexOf("\n");
      if (end === -1) break;
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      if (line === "") continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        message = { broken: line.slice(0, 200) };
      }
      const pending = waiting.get(message.id) ?? [...waiting.values()][0];
      if (message.broken !== undefined) {
        pending?.reject(
          new Error(`the server wrote to stdout: ${message.broken}`),
        );
      } else if (message.id !== undefined) {
        pending?.resolve(message);
      }
    }
  });
  const call = (message) => {
    const answer = new Promise((resolve, reject) => {
      waiting.set(message.id, { resolve, reject });
      void exit.then((code) =>
        reject(
          new Error(
            `the server exited with ${code} before answering ${message.method}:\n${stderr}`,
          ),
        ),
      );
    });
    child.stdin.write(`${JSON.stringify(message)}\n`);
    return withTimeout(answer, `the response to ${message.method}`);
  };

  let result;
  try {
    result = await body(call);
  } finally {
    // End of input is how an MCP client stops a stdio server.
    child.stdin.end();
    try {
      await withTimeout(exit, "the server to exit");
    } catch {
      child.kill("SIGKILL");
    }
  }
  return { result, code: await exit, stderr };
}

/** Starts the unpacked bundle as Claude Desktop does. Throws on a failure. */
async function smokeBundle(bundleDir, cacheDir) {
  const manifest = readJson(join(bundleDir, "manifest.json"));
  if (!readFileSync(join(bundleDir, manifest.icon)).equals(readFileSync(ICON)))
    throw new Error("the bundle's icon is not the brand icon");
  const variables = manifest.server.mcp_config.env;
  // A setting left empty reaches the server as the placeholder itself.
  const form = (values) => ({
    INSTANT_MCP_CACHE_DIR: cacheDir,
    ...Object.fromEntries(
      Object.entries(variables).map(([name, placeholder]) => {
        const key = /^\$\{user_config\.([^}]+)\}$/.exec(placeholder)?.[1];
        return [name, values[key] ?? placeholder];
      }),
    ),
  });

  const filled = await withServer(
    bundleDir,
    manifest,
    form({ api_url: DESCRIPTION, operations: OPERATIONS.join(", ") }),
    async (call) => {
      checkInitialize(await call(INITIALIZE), "extension");
      return toolNames(await call(TOOLS_LIST), "extension");
    },
  );
  const expected = [...OPERATIONS].sort().join(", ");
  if (filled.result.join(", ") !== expected) {
    throw new Error(
      `the bundle listed [${filled.result.join(", ")}], expected [${expected}]`,
    );
  }
  if (filled.code !== 0) {
    throw new Error(
      `the bundle's server exited with ${filled.code} at end of input:\n${filled.stderr}`,
    );
  }

  const empty = await withServer(bundleDir, manifest, form({}), () =>
    Promise.resolve(),
  );
  if (empty.code !== 1 || !empty.stderr.includes("API URL setting is empty")) {
    throw new Error(
      `with no API URL the bundle's server exited with ${empty.code} and printed:\n${empty.stderr}`,
    );
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const work = mkdtempSync(join(tmpdir(), "instant-mcp-extension-"));
  try {
    let spec = options.package;
    if (spec === undefined) {
      // This checkout's code, as the tarball `npm publish` would upload.
      runCommand("npm", ["run", "build"], ROOT);
      const packed = JSON.parse(
        runCommand(
          "npm",
          ["pack", "--json", "--ignore-scripts", "--pack-destination", work],
          ROOT,
        ),
      )[0];
      spec = join(work, packed.filename);
    }

    const mcpb = installMcpb(join(work, "mcpb"));
    const stage = join(work, "stage");
    const version = stageBundle(stage, spec);

    process.stdout.write(
      runCommand(
        process.execPath,
        [mcpb, "validate", join(stage, "manifest.json")],
        work,
      ),
    );
    const outDir = resolve(options.out ?? work);
    mkdirSync(outDir, { recursive: true });
    const bundle = join(outDir, BUNDLE_NAME);
    rmSync(bundle, { force: true });
    runCommand(process.execPath, [mcpb, "pack", stage, bundle], work);

    // What a person installs is the packed file, so that is what is run.
    const unpacked = join(work, "unpacked");
    runCommand(process.execPath, [mcpb, "unpack", bundle, unpacked], work);
    await smokeBundle(unpacked, join(work, "cache"));

    const megabytes = (statSync(bundle).size / 1024 / 1024).toFixed(1);
    process.stdout.write(
      `built ${BUNDLE_NAME} with instant-mcp ${version} (${megabytes} MB): the manifest is valid, and the packed server listed [${OPERATIONS.join(", ")}] and refused an empty API URL\n`,
    );
    if (options.out !== undefined) process.stdout.write(`${bundle}\n`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

main().catch((error) => {
  process.stderr.write(
    `build-extension: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});
