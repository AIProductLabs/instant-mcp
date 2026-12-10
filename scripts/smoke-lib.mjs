// The checks that both smoke tests run against an installed instant-mcp:
//
//   scripts/pack-smoke.mjs       the tarball packed from this checkout
//   scripts/published-smoke.mjs  a version installed from the npm registry
//
// scripts/docker-smoke.mjs, which checks the container image, uses the
// JSON-RPC helpers exported here.
//
// Keeping them here means the check before a publish and the check after it
// are the same. Nothing here calls the upstream API: `validate` and `serve`
// read the committed OpenAPI document, and only `initialize` and `tools/list`
// are sent.
//
// The package is also a library (docs/library.md). `smokeLibrary` imports it
// by its name from the empty project it was installed into, as another
// program would. `smokeLambdaEntry` does the same for `instant-mcp/lambda`,
// which scripts/lambda-smoke.mjs runs in Lambda's own runtime image.
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";
import { URL, fileURLToPath } from "node:url";

const { AbortSignal, fetch } = globalThis;

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WINDOWS = process.platform === "win32";
// PACK_SMOKE_SHELL=1 forces the shell path elsewhere, to exercise the quoting.
const USE_SHELL = WINDOWS || process.env.PACK_SMOKE_SHELL === "1";

const NWS_CONFIG = join(ROOT, "examples", "nws", "instant-mcp.yaml");
/** The names the library entry exports: see test/library.test.ts. */
const LIBRARY_EXPORTS = join(ROOT, "test", "library-exports.json");
const NWS_TOOLS = ["alerts_active_area", "gridpoint_forecast", "point"];
const PROTOCOL_VERSION = "2025-06-18";
/** Longest wait for a server to start, to answer, or to stop. */
export const STEP_TIMEOUT_MS = 20_000;

/**
 * Quotes one word for cmd.exe so that spaces and shell metacharacters in a
 * path do not split it. A double quote cannot appear in a Windows path and is
 * not needed by any argument here, so it is refused instead of escaped.
 */
function quoteForShell(word) {
  if (word.includes('"')) {
    throw new Error(
      `cannot pass an argument containing a double quote: ${word}`,
    );
  }
  return `"${word}"`;
}

/** Runs a command and returns its stdout. A non-zero exit throws. */
export function runCommand(command, args, cwd) {
  const options = {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  };
  if (!USE_SHELL) {
    return execFileSync(command, args, options);
  }
  // npm and the installed bin are .cmd shims on Windows, which need a shell.
  // Node joins the command and arguments with spaces and does not quote them,
  // so every word is quoted here. A command that is only a name (`npm`) is
  // the exception: cmd finds it on PATH, and for a quoted name it tells the
  // script it found that it is in the current directory (`%~dp0`), where
  // npm.cmd then looks for npm and does not find it.
  const name = /^[A-Za-z0-9_.-]+$/.test(command);
  return execFileSync(
    name ? command : quoteForShell(command),
    args.map(quoteForShell),
    {
      ...options,
      shell: true,
    },
  );
}

/**
 * Installs one package (a tarball path or a registry spec such as
 * `instant-mcp@1.2.3`) into a new, empty project at `installDir`, with
 * runtime dependencies only.
 */
export function installInto(installDir, spec) {
  mkdirSync(installDir, { recursive: true });
  writeFileSync(join(installDir, "package.json"), '{ "private": true }\n');
  runCommand(
    "npm",
    // --prefer-online: for a registry spec, npm asks the registry again
    // instead of reusing cached metadata that may not list a new version.
    [
      "install",
      "--no-audit",
      "--no-fund",
      "--omit=dev",
      "--prefer-online",
      spec,
    ],
    installDir,
  );
}

export function withTimeout(promise, what) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`timed out waiting for ${what}`)),
      STEP_TIMEOUT_MS,
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export function request(id, method, params = {}) {
  return { jsonrpc: "2.0", id, method, params };
}

export const INITIALIZE = request(1, "initialize", {
  protocolVersion: PROTOCOL_VERSION,
  capabilities: {},
  clientInfo: { name: "instant-mcp-smoke", version: "0.0.0" },
});
export const TOOLS_LIST = request(2, "tools/list");

/** Checks an `initialize` response and returns nothing. */
export function checkInitialize(response, transport) {
  if (response?.result?.serverInfo?.name === undefined) {
    throw new Error(
      `${transport}: initialize did not return serverInfo: ${JSON.stringify(response)}`,
    );
  }
}

/** Returns the sorted tool names of a `tools/list` response. */
export function toolNames(response, transport) {
  const tools = response?.result?.tools;
  if (!Array.isArray(tools)) {
    throw new Error(
      `${transport}: tools/list did not return tools: ${JSON.stringify(response)}`,
    );
  }
  return tools.map((tool) => tool.name).sort();
}

/**
 * Starts `serve` from the installed package. The server is run with `node`
 * and the package's bin file, not through the `.bin` shim, so that the
 * process started here is the server itself and stopping it leaves nothing
 * behind (the shim is a shell script on Windows).
 */
function startServe(installDir, args) {
  const packageDir = join(installDir, "node_modules", "instant-mcp");
  const manifest = JSON.parse(
    readFileSync(join(packageDir, "package.json"), "utf8"),
  );
  const child = spawn(
    process.execPath,
    [join(packageDir, manifest.bin["instant-mcp"]), "serve", ...args],
    { cwd: installDir, stdio: ["pipe", "pipe", "pipe"] },
  );
  const server = { child, stderr: "", exited: false };
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (text) => (server.stderr += text));
  // Resolves when the server is gone, and never rejects: a server that could
  // not be started ("error") counts as exited, with the reason in `stderr`,
  // so every wait below ends and the caller's cleanup still runs.
  server.exit = new Promise((resolve) => {
    child.once("exit", (code, signal) => {
      server.exited = true;
      resolve({ code, signal });
    });
    child.on("error", (error) => {
      if (child.pid !== undefined) return; // started; "exit" follows
      server.exited = true;
      server.stderr += `could not start serve: ${error.message}\n`;
      resolve({ code: null, signal: null });
    });
  });
  // A write to a server that has already exited must not crash the script;
  // the missing response is reported instead.
  child.stdin.on("error", () => {});
  return server;
}

/** Waits for the server to exit; kills it if it does not. */
async function stopServe(server, stop) {
  if (!server.exited) stop();
  try {
    return await withTimeout(server.exit, "serve to exit");
  } finally {
    if (!server.exited) {
      server.child.kill("SIGKILL");
      await server.exit;
    }
  }
}

/**
 * Runs `body` against a started server, then stops the server whatever
 * happened. A failure in `body` is reported first; otherwise a server that
 * was still running must exit 0 when stopped.
 */
async function withServe(server, { transport, stop, how, checkExit }, body) {
  let result;
  let failure;
  try {
    result = await body();
  } catch (error) {
    failure = error;
  }
  const running = !server.exited;
  let exit;
  try {
    exit = await stopServe(server, stop);
  } catch (error) {
    failure ??= error;
  }
  if (failure !== undefined) throw failure;
  if (running && checkExit && exit.code !== 0) {
    throw new Error(
      `${transport}: serve exited with ${exit.code ?? exit.signal} ${how}:\n${server.stderr}`,
    );
  }
  return result;
}

/** Sends one JSON-RPC message to `POST /mcp`; anything but 200 throws. */
export async function postMcp(url, message, headers = {}) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL_VERSION,
      ...headers,
    },
    body: JSON.stringify(message),
    signal: AbortSignal.timeout(STEP_TIMEOUT_MS),
  });
  const text = await response.text();
  if (response.status !== 200) {
    throw new Error(
      `http: ${message.method} returned ${response.status}: ${text}`,
    );
  }
  return JSON.parse(text);
}

/** `serve --transport http` on a free loopback port: /healthz, initialize, tools/list. */
async function toolsOverHttp(installDir) {
  const server = startServe(installDir, [
    "--config",
    NWS_CONFIG,
    "--transport",
    "http",
    "--host",
    "127.0.0.1",
    "--port",
    "0",
  ]);
  return withServe(
    server,
    {
      transport: "http",
      stop: () => server.child.kill("SIGTERM"),
      how: "after SIGTERM",
      // Windows has no SIGTERM: the process is ended, with no exit code.
      checkExit: !WINDOWS,
    },
    async () => {
      // serve prints the endpoint, with the port it was given, once it listens.
      const listening = /over http at (\S+)/;
      const url = await withTimeout(
        new Promise((resolve, reject) => {
          const look = () => {
            const found = listening.exec(server.stderr)?.[1];
            if (found !== undefined) resolve(found);
          };
          server.child.stderr.on("data", look);
          void server.exit.then(() =>
            reject(
              new Error(
                `http: serve exited before listening:\n${server.stderr}`,
              ),
            ),
          );
          look();
        }),
        "serve --transport http to listen",
      );

      const health = await fetch(new URL("/healthz", url), {
        signal: AbortSignal.timeout(STEP_TIMEOUT_MS),
      });
      if (health.status !== 200) {
        throw new Error(`http: GET /healthz returned ${health.status}`);
      }
      await health.arrayBuffer();

      checkInitialize(await postMcp(url, INITIALIZE), "http");
      return toolNames(await postMcp(url, TOOLS_LIST), "http");
    },
  );
}

/** `serve` over stdio: initialize, tools/list, then end of input. */
async function toolsOverStdio(installDir) {
  const server = startServe(installDir, ["--config", NWS_CONFIG]);
  return withServe(
    server,
    {
      transport: "stdio",
      // End of input is how an MCP client stops a stdio server.
      stop: () => server.child.stdin.end(),
      how: "at end of input",
      checkExit: true,
    },
    async () => {
      const responses = new Map();
      const waiting = new Map();
      // Set when stdout carried something that is not a JSON-RPC message.
      // Nothing may throw inside the listener: that would end this script
      // without stopping the server. The pending call is rejected instead.
      let broken;
      let buffer = "";
      server.child.stdout.setEncoding("utf8");
      server.child.stdout.on("data", (text) => {
        if (broken !== undefined) return;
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
            message = undefined;
          }
          if (message === null || typeof message !== "object") {
            broken = new Error(
              `stdio: serve wrote a line to stdout that is not a JSON-RPC message: ${line.slice(0, 200)}`,
            );
            for (const { reject } of waiting.values()) reject(broken);
            return;
          }
          if (message.id === undefined) continue;
          responses.set(message.id, message);
          waiting.get(message.id)?.resolve(message);
        }
      });
      const send = (message) =>
        server.child.stdin.write(`${JSON.stringify(message)}\n`);
      const call = (message) => {
        send(message);
        return withTimeout(
          new Promise((resolve, reject) => {
            waiting.set(message.id, { resolve, reject });
            void server.exit.then(() =>
              reject(
                new Error(
                  `stdio: serve exited before answering ${message.method}:\n${server.stderr}`,
                ),
              ),
            );
            if (broken !== undefined) reject(broken);
            const early = responses.get(message.id);
            if (early !== undefined) resolve(early);
          }),
          `the stdio response to ${message.method}`,
        );
      };

      checkInitialize(await call(INITIALIZE), "stdio");
      send({ jsonrpc: "2.0", method: "notifications/initialized" });
      return toolNames(await call(TOOLS_LIST), "stdio");
    },
  );
}

/**
 * Runs the installed CLI in `installDir`: `--help`, `--version`, `validate`
 * against the NWS example, and `serve` over HTTP and over stdio; then imports
 * the package as a library ({@link smokeLibrary}). Returns the list of
 * failures, empty when everything passed.
 */
export async function smokeInstalled(installDir, expectedVersion) {
  const failures = [];
  const bin = join(
    installDir,
    "node_modules",
    ".bin",
    WINDOWS ? "instant-mcp.cmd" : "instant-mcp",
  );

  const help = runCommand(bin, ["--help"], installDir);
  if (!help.includes("instant-mcp")) {
    failures.push("--help did not print the usage text");
  }

  const version = runCommand(bin, ["--version"], installDir).trim();
  if (version !== expectedVersion) {
    failures.push(
      `--version printed "${version}", expected "${expectedVersion}"`,
    );
  }

  const validate = runCommand(
    bin,
    ["validate", "--config", NWS_CONFIG],
    installDir,
  );
  if (
    !validate.includes("Tools (3):") ||
    !NWS_TOOLS.every((name) => validate.includes(name))
  ) {
    failures.push("validate did not list the three NWS tools");
  }

  // The presets are read from the installed package, not from a checkout.
  const presets = runCommand(bin, ["presets"], installDir);
  if (!/^ {2}github /m.test(presets) || !/^ {2}nws /m.test(presets)) {
    failures.push("presets did not list github and nws");
  }

  const expected = NWS_TOOLS.join(", ");
  const listed = {};
  for (const [transport, list] of [
    ["http", toolsOverHttp],
    ["stdio", toolsOverStdio],
  ]) {
    try {
      listed[transport] = (await list(installDir)).join(", ");
      if (listed[transport] !== expected) {
        failures.push(
          `serve over ${transport} listed [${listed[transport]}], expected [${expected}]`,
        );
      }
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (
    listed.http !== undefined &&
    listed.stdio !== undefined &&
    listed.http !== listed.stdio
  ) {
    failures.push(
      `the tools differ: [${listed.http}] over http, [${listed.stdio}] over stdio`,
    );
  }
  failures.push(...(await smokeLibrary(installDir)));
  failures.push(...smokeLambdaEntry(installDir));
  return failures;
}

/**
 * The program `smokeLambdaEntry` runs. Importing `instant-mcp/lambda` builds
 * the runtime from the environment, so the variables are set by the caller.
 * It calls the handler with the events a function URL sends, and prints one
 * line of JSON.
 */
const LAMBDA_PROGRAM = `
import * as entry from "instant-mcp/lambda";

const event = (method, path, headers = {}, body = null) => ({
  version: "2.0",
  rawPath: path,
  rawQueryString: "",
  headers: { host: "smoke.lambda-url.us-east-1.on.aws", ...headers },
  requestContext: {
    domainName: "smoke.lambda-url.us-east-1.on.aws",
    stage: "$default",
    http: { method },
  },
  body,
  isBase64Encoded: false,
});
const mcp = {
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
};
const list = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
const health = await entry.handler(event("GET", "/healthz"));
const refused = await entry.handler(event("POST", "/mcp", mcp, list));
const listed = await entry.handler(
  event(
    "POST",
    "/mcp",
    { ...mcp, authorization: "Bearer " + process.env.INSTANT_MCP_SERVER_TOKEN },
    list,
  ),
);
process.stdout.write(
  JSON.stringify({
    names: Object.keys(entry).sort(),
    health: health.statusCode,
    refused: refused.statusCode,
    listed: listed.statusCode,
    tools: listed.statusCode === 200 ? JSON.parse(listed.body) : null,
  }) + "\\n",
);
`;

/**
 * Imports `instant-mcp/lambda` from `installDir`, as a Lambda function's
 * own module does, with the variables of a function that serves the NWS
 * example: the entry resolves through "exports", exports `handler` only,
 * and the handler answers `/healthz`, refuses a caller without the token,
 * and lists the tools. Nothing calls the upstream API. Returns the list of
 * failures.
 */
export function smokeLambdaEntry(installDir) {
  const failures = [];
  const script = join(installDir, "lambda-smoke.mjs");
  writeFileSync(script, LAMBDA_PROGRAM);
  const description = join(ROOT, "examples", "nws", "openapi.json");
  let out;
  try {
    out = JSON.parse(
      execFileSync(process.execPath, [script], {
        cwd: installDir,
        encoding: "utf8",
        // What the function logs when it starts is kept out of the output;
        // a failure quotes it.
        stdio: ["ignore", "pipe", "pipe"],
        timeout: STEP_TIMEOUT_MS,
        env: {
          ...process.env,
          INSTANT_MCP_API: description,
          INSTANT_MCP_API_SHA256: createHash("sha256")
            .update(readFileSync(description))
            .digest("hex"),
          INSTANT_MCP_BASE_URL: "https://api.weather.gov",
          INSTANT_MCP_OPERATIONS: NWS_TOOLS.join(","),
          INSTANT_MCP_SERVER_TOKEN: randomBytes(32).toString("base64url"),
        },
      }),
    );
  } catch (error) {
    return [
      `lambda: the program that imports "instant-mcp/lambda" failed: ${error instanceof Error ? error.message : String(error)}\n${error?.stderr ?? ""}`,
    ];
  }
  if (out.names.join(", ") !== "handler") {
    failures.push(
      `lambda: the entry exports [${out.names.join(", ")}], expected [handler]`,
    );
  }
  for (const [what, status, expected] of [
    ["GET /healthz", out.health, 200],
    ["POST /mcp without the token", out.refused, 401],
    ["POST /mcp with the token", out.listed, 200],
  ]) {
    if (status !== expected) {
      failures.push(`lambda: ${what} returned ${status}, expected ${expected}`);
    }
  }
  if (out.listed === 200) {
    const listed = toolNames(out.tools, "lambda").join(", ");
    if (listed !== NWS_TOOLS.join(", ")) {
      failures.push(
        `lambda: the handler listed [${listed}], expected [${NWS_TOOLS.join(", ")}]`,
      );
    }
  }
  return failures;
}

/**
 * The program `smokeLibrary` runs in the project the package was installed
 * into. It prints one line of JSON and nothing else: anything the package
 * wrote while being imported would be in front of it.
 */
const LIBRARY_PROGRAM = `
import http from "node:http";
import { readFileSync } from "node:fs";
import * as library from "instant-mcp";

const [config, exportsFile] = process.argv.slice(2);
const out = { names: Object.keys(library).sort() };
out.expected = [...JSON.parse(readFileSync(exportsFile, "utf8")).values].sort();

// The acceptance example: the tools of a configuration, without a server.
const loaded = await library.loadConfig(config);
if (!loaded.ok) throw new Error(JSON.stringify(loaded.issues));
const description = await library.loadApiDescription(loaded.config.api.openapi);
out.catalog = library
  .buildCatalog(loaded.config, description)
  .tools.map((tool) => tool.name)
  .sort();

// A path inside the package is not an entry point.
out.deep = {};
for (const path of ["dist/cli/run.js", "dist/index.js"]) {
  try {
    await import("instant-mcp/" + path);
    out.deep[path] = "resolved";
  } catch (error) {
    out.deep[path] = error.code;
  }
}

// serve --transport http, in this process.
const runtime = await library.createRuntime(loaded.config);
const server = http.createServer(await library.createHttpHandler(runtime));
await new Promise((done) => server.listen(0, "127.0.0.1", done));
out.url = "http://127.0.0.1:" + server.address().port + "/mcp";
process.stdout.write(JSON.stringify(out) + "\\n");
process.stdin.resume();
process.stdin.once("end", () => server.close(() => process.exit(0)));
`;

/**
 * Imports the installed package as a library, from `installDir`: the
 * exported names, the tools of the NWS example, that a deep import does not
 * resolve, and `initialize` and `tools/list` against a server built with
 * `createHttpHandler`. Returns the list of failures.
 */
export async function smokeLibrary(installDir) {
  const failures = [];
  const script = join(installDir, "library-smoke.mjs");
  writeFileSync(script, LIBRARY_PROGRAM);
  const child = spawn(process.execPath, [script, NWS_CONFIG, LIBRARY_EXPORTS], {
    cwd: installDir,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const server = { child, stdout: "", stderr: "", exited: false };
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (text) => (server.stdout += text));
  child.stderr.on("data", (text) => (server.stderr += text));
  child.stdin.on("error", () => {});
  server.exit = new Promise((resolve) => {
    child.once("exit", (code, signal) => {
      server.exited = true;
      resolve({ code, signal });
    });
    child.on("error", (error) => {
      if (child.pid !== undefined) return;
      server.exited = true;
      server.stderr += `could not start: ${error.message}\n`;
      resolve({ code: null, signal: null });
    });
  });
  try {
    await withServe(
      server,
      {
        transport: "library",
        stop: () => child.stdin.end(),
        how: "at end of input",
        checkExit: true,
      },
      async () => {
        await withTimeout(
          new Promise((resolve, reject) => {
            const look = () => server.stdout.includes("\n") && resolve();
            child.stdout.on("data", look);
            void server.exit.then(() =>
              reject(
                new Error(
                  `library: the program exited before it listened:\n${server.stderr}`,
                ),
              ),
            );
            look();
          }),
          "the library program to listen",
        );
        let out;
        try {
          out = JSON.parse(server.stdout);
        } catch {
          throw new Error(
            `library: importing the package wrote to stdout: ${server.stdout.slice(0, 200)}`,
          );
        }
        if (server.stderr !== "") {
          failures.push(
            `library: importing the package wrote to stderr: ${server.stderr.slice(0, 200)}`,
          );
        }
        if (out.names.join(", ") !== out.expected.join(", ")) {
          failures.push(
            `library: the package exports [${out.names.join(", ")}], test/library-exports.json lists [${out.expected.join(", ")}]`,
          );
        }
        const expected = NWS_TOOLS.join(", ");
        if (out.catalog.join(", ") !== expected) {
          failures.push(
            `library: buildCatalog listed [${out.catalog.join(", ")}], expected [${expected}]`,
          );
        }
        for (const [path, outcome] of Object.entries(out.deep)) {
          if (outcome !== "ERR_PACKAGE_PATH_NOT_EXPORTED") {
            failures.push(
              `library: import "instant-mcp/${path}" gave ${outcome}, expected ERR_PACKAGE_PATH_NOT_EXPORTED`,
            );
          }
        }
        const health = await fetch(new URL("/healthz", out.url), {
          signal: AbortSignal.timeout(STEP_TIMEOUT_MS),
        });
        if (health.status !== 200) {
          failures.push(`library: GET /healthz returned ${health.status}`);
        }
        await health.arrayBuffer();
        checkInitialize(await postMcp(out.url, INITIALIZE), "library");
        const listed = toolNames(
          await postMcp(out.url, TOOLS_LIST),
          "library",
        ).join(", ");
        if (listed !== expected) {
          failures.push(
            `library: createHttpHandler listed [${listed}], expected [${expected}]`,
          );
        }
      },
    );
  } catch (error) {
    failures.push(error instanceof Error ? error.message : String(error));
  }
  return failures;
}

/** What a passing run printed, for the last line of each script. */
export const PASSED =
  "--help, --version, validate, tools/list over http and stdio, the library entry and the Lambda entry passed";
