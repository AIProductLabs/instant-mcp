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
import { execFileSync, spawn } from "node:child_process";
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
  // so every word is quoted here.
  return execFileSync(quoteForShell(command), args.map(quoteForShell), {
    ...options,
    shell: true,
  });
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
 * against the NWS example, and `serve` over HTTP and over stdio. Returns the
 * list of failures, empty when everything passed.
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
  return failures;
}

/** What a passing run printed, for the last line of each script. */
export const PASSED =
  "--help, --version, validate, and tools/list over http and stdio passed";
