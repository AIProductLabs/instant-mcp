// Runs the AWS Lambda function of deploy/lambda in Lambda's own Node.js
// runtime image, on this machine. The image contains the runtime interface
// emulator, which takes an event over HTTP and calls the handler as Lambda
// does. No AWS account is used and nothing leaves the machine: the upstream
// API is the pet store mock, started inside the same container.
//
//   node scripts/lambda-smoke.mjs [--package instant-mcp@<x.y.z>]
//   node scripts/lambda-smoke.mjs --measure <n> [--memory <MB>]
//                                 [--description <file> --operations <ids>]
//
// The function's package is built the way deploy/lambda/README.md says:
// deploy/lambda/function with its dependency installed, and the API
// description next to it. The dependency is a tarball packed from this
// checkout, or with --package the version on npm.
//
// It checks, with the events a function URL and an API Gateway HTTP API send
// (test/fixtures/lambda), that:
//
//   1. the handler loads in the runtime, from a package and a file system
//      that cannot be written;
//   2. /healthz answers without a token, /mcp refuses a caller without it,
//      and with it lists the tools and calls one against the mock;
//   3. an event that is not an HTTP request is answered 400;
//   4. a function with no inbound authentication answers 503 and says why
//      in its log.
//
// --measure starts the function <n> times and prints how long the runtime
// took to initialize it each time (the emulator's INIT REPORT), which is the
// part of a cold start that this package decides. --memory limits the
// container to that much memory and to the share of a CPU that Lambda gives
// a function of that size. These are measurements of this machine, not of
// Lambda.
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { ROOT, STEP_TIMEOUT_MS, runCommand, toolNames } from "./smoke-lib.mjs";

const { AbortSignal, fetch } = globalThis;

/** The runtime deploy/lambda/template.yaml names. */
const IMAGE = "public.ecr.aws/lambda/nodejs:22";
const FUNCTION_DIR = join(ROOT, "deploy", "lambda", "function");
const PETSTORE_DIR = join(ROOT, "examples", "petstore");
const PETSTORE_TOOLS = ["listPets", "showPetById"];
const UPSTREAM_TOKEN = "lambda-smoke-upstream-token";
/** Lambda gives a function one virtual CPU for each 1,769 MB of memory. */
const MB_PER_CPU = 1769;
const DOCKER_TIMEOUT_MS = 180_000;

function usage() {
  process.stderr.write(
    "usage: node scripts/lambda-smoke.mjs [--package instant-mcp@<x.y.z>]\n" +
      "       node scripts/lambda-smoke.mjs --measure <n> [--memory <MB>] [--description <file> --operations <ids>]\n",
  );
  process.exit(2);
}

const options = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 2) {
  const name = argv[i];
  const value = argv[i + 1];
  if (
    ![
      "--package",
      "--measure",
      "--memory",
      "--description",
      "--operations",
    ].includes(name) ||
    value === undefined
  )
    usage();
  options[name.slice(2)] = value;
}
const runs =
  options.measure === undefined ? undefined : Number(options.measure);
const memory =
  options.memory === undefined ? undefined : Number(options.memory);
if (
  (runs !== undefined && !(Number.isInteger(runs) && runs > 0)) ||
  (memory !== undefined && !(Number.isInteger(memory) && memory >= 128)) ||
  (options.description === undefined) !== (options.operations === undefined) ||
  (runs === undefined &&
    (memory !== undefined || options.description !== undefined)) ||
  (options.package !== undefined &&
    !/^instant-mcp@\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(options.package))
)
  usage();

function docker(args) {
  const result = spawnSync("docker", args, {
    encoding: "utf8",
    timeout: DOCKER_TIMEOUT_MS,
  });
  if (result.error !== undefined)
    throw new Error(`could not run docker ${args[0]}: ${result.error.message}`);
  return result;
}

function dockerOk(args) {
  const result = docker(args);
  if (result.status !== 0)
    throw new Error(
      `docker ${args.join(" ")} exited with ${result.status}:\n${result.stderr}`,
    );
  return result.stdout.trim();
}

/** deploy/lambda/function, with instant-mcp installed and a description. */
function buildPackage(work, description) {
  const dir = join(work, "function");
  cpSync(FUNCTION_DIR, dir, { recursive: true });
  let spec = options.package;
  if (spec === undefined) {
    const packDir = join(work, "pack");
    mkdirSync(packDir);
    runCommand("npm", ["run", "build"], ROOT);
    const packed = JSON.parse(
      runCommand(
        "npm",
        ["pack", "--json", "--ignore-scripts", "--pack-destination", packDir],
        ROOT,
      ),
    )[0];
    spec = join(packDir, packed.filename);
  }
  runCommand(
    "npm",
    [
      "install",
      "--no-audit",
      "--no-fund",
      "--omit=dev",
      "--ignore-scripts",
      spec,
    ],
    dir,
  );
  const name = basename(description);
  cpSync(description, join(dir, name));
  return { dir, name, sha256: sha256(description) };
}

const sha256 = (file) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");

/**
 * Start the function. Lambda's file system is read-only apart from /tmp, and
 * so is this container's. Returns the URL events are posted to.
 */
function startFunction(name, pkg, env) {
  const limits =
    memory === undefined
      ? []
      : ["--memory", `${memory}m`, "--cpus", (memory / MB_PER_CPU).toFixed(2)];
  dockerOk([
    "run",
    "--detach",
    "--name",
    name,
    "--read-only",
    "--tmpfs",
    "/tmp",
    ...limits,
    "--publish",
    "127.0.0.1::8080",
    "--volume",
    `${pkg.dir}:/var/task:ro`,
    "--volume",
    `${PETSTORE_DIR}:/opt/petstore:ro`,
    ...Object.entries(env).flatMap(([key, value]) => [
      "--env",
      `${key}=${value}`,
    ]),
    IMAGE,
    "index.handler",
  ]);
  const address = dockerOk(["port", name, "8080"]).split("\n")[0];
  return `http://${address}/2015-03-31/functions/function/invocations`;
}

/** Call the handler with one event. The emulator answers once it is up. */
async function invoke(url, event) {
  const deadline = Date.now() + STEP_TIMEOUT_MS;
  for (;;) {
    try {
      const response = await fetch(url, {
        method: "POST",
        body: JSON.stringify(event),
        signal: AbortSignal.timeout(STEP_TIMEOUT_MS),
      });
      return await response.json();
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await sleep(100);
    }
  }
}

const MCP_HEADERS = {
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
};

/** The documented event of a trigger, as one request. */
function eventOf(template, method, path, headers = {}, body = null) {
  return {
    ...template,
    rawPath: path,
    rawQueryString: "",
    headers: { host: "function.example", ...headers },
    requestContext: {
      ...template.requestContext,
      domainName: "function.example",
      http: { ...template.requestContext.http, method },
    },
    body,
    isBase64Encoded: false,
  };
}

const rpc = (method, params = {}) =>
  JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });

function variables(pkg, token) {
  return {
    INSTANT_MCP_API: pkg.name,
    INSTANT_MCP_API_SHA256: pkg.sha256,
    INSTANT_MCP_OPERATIONS: options.operations ?? PETSTORE_TOOLS.join(","),
    // The mock API runs in the function's own container.
    INSTANT_MCP_BASE_URL: "http://127.0.0.1:4010/v1",
    INSTANT_MCP_ALLOW_PRIVATE_NETWORK: "true",
    INSTANT_MCP_MAX_DOCUMENT_BYTES: String(64 * 1024 * 1024),
    INSTANT_MCP_TOKEN: UPSTREAM_TOKEN,
    ...(token !== undefined && { INSTANT_MCP_SERVER_TOKEN: token }),
  };
}

async function check(work) {
  const failures = [];
  const expect = (what, actual, expected) => {
    if (actual !== expected)
      failures.push(
        `${what}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`,
      );
  };
  const pkg = buildPackage(work, join(PETSTORE_DIR, "openapi.yaml"));
  const token = randomBytes(32).toString("base64url");
  const name = `instant-mcp-lambda-smoke-${process.pid}`;
  const authorized = { ...MCP_HEADERS, authorization: `Bearer ${token}` };
  try {
    const url = startFunction(name, pkg, variables(pkg, token));
    dockerOk([
      "exec",
      "--detach",
      "--env",
      `PETSTORE_TOKEN=${UPSTREAM_TOKEN}`,
      name,
      "node",
      "/opt/petstore/mock-api.mjs",
    ]);
    for (const file of ["function-url.json", "api-gateway-http.json"]) {
      const template = JSON.parse(
        readFileSync(join(ROOT, "test", "fixtures", "lambda", file), "utf8"),
      );
      const send = (...request) => invoke(url, eventOf(template, ...request));
      const health = await send("GET", "/healthz");
      expect(`${file}: GET /healthz`, health.statusCode, 200);
      expect(
        `${file}: /healthz tools`,
        JSON.parse(health.body ?? "{}").tools,
        PETSTORE_TOOLS.length,
      );
      const refused = await send(
        "POST",
        "/mcp",
        MCP_HEADERS,
        rpc("tools/list"),
      );
      expect(`${file}: POST /mcp without the token`, refused.statusCode, 401);
      const listed = await send("POST", "/mcp", authorized, rpc("tools/list"));
      expect(`${file}: tools/list`, listed.statusCode, 200);
      if (listed.statusCode === 200)
        expect(
          `${file}: the tools`,
          toolNames(JSON.parse(listed.body), "lambda").join(", "),
          PETSTORE_TOOLS.join(", "),
        );
      const called = await send(
        "POST",
        "/mcp",
        authorized,
        rpc("tools/call", { name: "showPetById", arguments: { petId: "1" } }),
      );
      expect(`${file}: tools/call`, called.statusCode, 200);
      if (!String(called.body).includes("Rex"))
        failures.push(
          `${file}: the tool call did not return the pet: ${called.body}`,
        );
    }
    const other = await invoke(url, { key1: "value1" });
    expect("an event that is not an HTTP request", other.statusCode, 400);
    const log = docker(["logs", name]);
    const text = log.stdout + log.stderr;
    for (const secret of [token, UPSTREAM_TOKEN])
      if (text.includes(secret))
        failures.push("a token is in the function's log");
    if (!text.includes('"event":"tool-call"'))
      failures.push("the function's log has no line for the tool call");
  } finally {
    docker(["rm", "--force", name]);
  }

  // 4. No inbound authentication.
  try {
    const url = startFunction(name, pkg, variables(pkg, undefined));
    const health = await invoke(
      url,
      eventOf(
        { version: "2.0", requestContext: { http: {} } },
        "GET",
        "/healthz",
      ),
    );
    expect("without a token variable, GET /healthz", health.statusCode, 503);
    const log = docker(["logs", name]);
    if (!(log.stdout + log.stderr).includes("without inbound authentication"))
      failures.push("without a token variable, the log does not say why");
  } finally {
    docker(["rm", "--force", name]);
  }
  return failures;
}

async function measure(work) {
  const description = resolve(
    options.description ?? join(PETSTORE_DIR, "openapi.yaml"),
  );
  const pkg = buildPackage(work, description);
  const token = randomBytes(32).toString("base64url");
  const name = `instant-mcp-lambda-measure-${process.pid}`;
  const durations = [];
  for (let run = 0; run < runs; run++) {
    try {
      const url = startFunction(name, pkg, variables(pkg, token));
      // The emulator initializes the function when the first event arrives.
      const health = await invoke(
        url,
        eventOf(
          { version: "2.0", requestContext: { http: {} } },
          "GET",
          "/healthz",
        ),
      );
      const log = docker(["logs", name]);
      const text = log.stdout + log.stderr;
      if (health.statusCode !== 200)
        throw new Error(`the function did not start:\n${text}`);
      const report = /INIT REPORT\(durationMs: ([0-9.]+)\)/.exec(text);
      if (report === null)
        throw new Error(`no INIT REPORT in the log:\n${text}`);
      durations.push(Number(report[1]));
    } finally {
      docker(["rm", "--force", name]);
    }
  }
  durations.sort((a, b) => a - b);
  const middle = durations[Math.floor(durations.length / 2)];
  process.stdout.write(
    `${basename(description)} (${readFileSync(description).length} bytes), ` +
      `${memory === undefined ? "no limit" : `${memory} MB, ${(memory / MB_PER_CPU).toFixed(2)} CPU`}: ` +
      `init ${middle.toFixed(0)} ms median of ${runs} (${durations[0].toFixed(0)} to ${durations[durations.length - 1].toFixed(0)})\n`,
  );
}

const work = mkdtempSync(join(tmpdir(), "instant-mcp-lambda-"));
try {
  if (runs !== undefined) {
    await measure(work);
  } else {
    const failures = await check(work);
    for (const failure of failures)
      process.stderr.write(`lambda-smoke: ${failure}\n`);
    if (failures.length > 0) process.exitCode = 1;
    else
      process.stdout.write(
        `the function in ${IMAGE}: /healthz, the token check, tools/list and a tool call passed for both events\n`,
      );
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
