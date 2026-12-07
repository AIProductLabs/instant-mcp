// Checks a container image of instant-mcp that is already in the local Docker
// engine. The Docker workflow runs this on pull requests that change the
// image, and the Release workflow runs it before an image is pushed.
//
//   node scripts/docker-smoke.mjs <image> [--version <x.y.z>]
//
// It checks that:
//
//   1. the image's version label is the version `instant-mcp --version`
//      prints (and <x.y.z>, when given), and the image does not run as root;
//   2. with a configuration that has no server.auth, the default command
//      exits non-zero and says why on stderr;
//   3. examples/docker/compose.yaml starts the image beside the pet store
//      mock: Docker reports the container healthy, /healthz answers, /mcp
//      refuses a caller without the token, and with the token it lists the
//      tools and calls one;
//   4. `docker run -i` serves the NWS example over stdio.
//
// Nothing leaves the machine: the only upstream API is the mock.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import process from "node:process";
import { URL } from "node:url";
import {
  INITIALIZE,
  ROOT,
  STEP_TIMEOUT_MS,
  TOOLS_LIST,
  checkInitialize,
  postMcp,
  request,
  toolNames,
  withTimeout,
} from "./smoke-lib.mjs";

const { AbortSignal, fetch } = globalThis;

const NWS_DIR = join(ROOT, "examples", "nws");
const NWS_TOOLS = ["alerts_active_area", "gridpoint_forecast", "point"];
const COMPOSE_FILE = join(ROOT, "examples", "docker", "compose.yaml");
const PETSTORE_TOOLS = ["listPets", "showPetById"];
/** Longest wait for `docker compose up --wait` and for one `docker run`. */
const DOCKER_TIMEOUT_MS = 120_000;

const args = process.argv.slice(2);
const image = args[0];
const expectedVersion = args[1] === "--version" ? args[2] : undefined;
if (
  image === undefined ||
  image.startsWith("-") ||
  (args.length !== 1 && (args.length !== 3 || expectedVersion === undefined))
) {
  process.stderr.write(
    "usage: node scripts/docker-smoke.mjs <image> [--version <x.y.z>]\n",
  );
  process.exit(2);
}

/** Runs docker and returns its exit code and output. Never throws on a non-zero exit. */
function docker(dockerArgs, env = process.env) {
  const result = spawnSync("docker", dockerArgs, {
    encoding: "utf8",
    env,
    timeout: DOCKER_TIMEOUT_MS,
  });
  if (result.error !== undefined) {
    throw new Error(
      `could not run docker ${dockerArgs[0]}: ${result.error.message}`,
    );
  }
  return {
    code: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

/** Like docker(), but a non-zero exit throws with the command's stderr. */
function dockerOk(dockerArgs, env) {
  const result = docker(dockerArgs, env);
  if (result.code !== 0) {
    throw new Error(
      `docker ${dockerArgs.join(" ")} exited with ${result.code}:\n${result.stderr}`,
    );
  }
  return result.stdout.trim();
}

/** 1. The version label, the version the CLI prints, and the user. */
function checkMetadata() {
  const failures = [];
  const config = JSON.parse(
    dockerOk(["image", "inspect", "--format", "{{json .Config}}", image]),
  );
  const label = config.Labels?.["org.opencontainers.image.version"];
  const printed = dockerOk(["run", "--rm", image, "--version"]);
  if (label !== printed) {
    failures.push(
      `the version label is "${label}" but --version printed "${printed}"`,
    );
  }
  if (expectedVersion !== undefined && printed !== expectedVersion) {
    failures.push(
      `--version printed "${printed}", expected "${expectedVersion}"`,
    );
  }
  const uid = dockerOk(["run", "--rm", "--entrypoint", "id", image, "-u"]);
  if (!/^[1-9][0-9]*$/.test(uid)) {
    failures.push(`the image runs as user id "${uid}", expected a non-root id`);
  }
  // A platform that requires a non-root image reads this, not /etc/passwd.
  if (!/^[1-9][0-9]*(:[0-9]+)?$/.test(config.User ?? "")) {
    failures.push(`the image's USER is "${config.User}", expected a number`);
  }
  return failures;
}

/** 2. No server.auth: the default command must refuse to listen. */
function checkRefusesWithoutAuth() {
  const result = docker(["run", "--rm", "-v", `${NWS_DIR}:/config:ro`, image]);
  if (result.code === 0) {
    return ["without server.auth the container exited 0, expected a failure"];
  }
  if (!result.stderr.includes("without inbound authentication")) {
    return [
      `without server.auth the container did not say why it stopped:\n${result.stderr}`,
    ];
  }
  return [];
}

/** 3. The Compose example: health, the token check, tools/list, one call. */
async function checkCompose() {
  const failures = [];
  const token = randomBytes(32).toString("base64url");
  const project = `instant-mcp-smoke-${process.pid}`;
  const env = {
    ...process.env,
    INSTANT_MCP_IMAGE: image,
    INSTANT_MCP_SERVER_TOKEN: token,
    // 0: Docker picks a free port on this machine.
    INSTANT_MCP_PORT: "0",
  };
  const compose = (...rest) => [
    "compose",
    "-p",
    project,
    "-f",
    COMPOSE_FILE,
    ...rest,
  ];
  try {
    // --wait returns once every service with a health check is healthy, and
    // fails if one becomes unhealthy or exits.
    const up = docker(compose("up", "--detach", "--wait"), env);
    if (up.code !== 0) {
      const logs = docker(compose("logs", "--no-color"), env);
      return [
        `docker compose up --wait exited with ${up.code}:\n${up.stderr}\n${logs.stdout}${logs.stderr}`,
      ];
    }
    const id = dockerOk(compose("ps", "--quiet", "instant-mcp"), env);
    const health = dockerOk([
      "inspect",
      "--format",
      "{{.State.Health.Status}}",
      id,
    ]);
    if (health !== "healthy") {
      failures.push(`Docker reports the container as "${health}"`);
    }

    const address = dockerOk(compose("port", "instant-mcp", "3000"), env);
    const base = `http://${address}`;
    const healthz = await fetch(new URL("/healthz", base), {
      signal: AbortSignal.timeout(STEP_TIMEOUT_MS),
    });
    const body = await healthz.json();
    if (healthz.status !== 200 || body.status !== "ok") {
      failures.push(
        `GET /healthz returned ${healthz.status} ${JSON.stringify(body)}`,
      );
    }

    const url = new URL("/mcp", base);
    const refused = await fetch(url, {
      method: "POST",
      signal: AbortSignal.timeout(STEP_TIMEOUT_MS),
    });
    await refused.arrayBuffer();
    if (refused.status !== 401) {
      failures.push(
        `POST /mcp without a token returned ${refused.status}, expected 401`,
      );
    }

    const headers = { authorization: `Bearer ${token}` };
    checkInitialize(await postMcp(url, INITIALIZE, headers), "http");
    const names = toolNames(await postMcp(url, TOOLS_LIST, headers), "http");
    if (names.join(", ") !== PETSTORE_TOOLS.join(", ")) {
      failures.push(
        `tools/list returned [${names.join(", ")}], expected [${PETSTORE_TOOLS.join(", ")}]`,
      );
    }
    const called = await postMcp(
      url,
      request(3, "tools/call", { name: "listPets", arguments: {} }),
      headers,
    );
    const text = called?.result?.content?.[0]?.text ?? "";
    if (called?.result?.isError === true || !text.includes('"name":"Rex"')) {
      failures.push(
        `listPets did not return the pets: ${JSON.stringify(called)}`,
      );
    }

    // The token must not be in the logs.
    const logs = docker(compose("logs", "--no-color"), env);
    if (`${logs.stdout}${logs.stderr}`.includes(token)) {
      failures.push("the server token appears in the container logs");
    }
  } finally {
    docker(compose("down", "--volumes", "--timeout", "10"), env);
  }
  return failures;
}

/** 4. `docker run -i ... serve` over stdio: initialize, then tools/list. */
async function checkStdio() {
  const child = spawn(
    "docker",
    [
      "run",
      "-i",
      "--rm",
      "--no-healthcheck",
      "-v",
      `${NWS_DIR}:/config:ro`,
      image,
      "serve",
      "--config",
      "/config/instant-mcp.yaml",
    ],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (text) => (stderr += text));
  child.stdin.on("error", () => {});
  const exit = new Promise((resolve) => {
    child.once("exit", (code) => resolve(code));
    child.once("error", (error) => {
      stderr += `could not start docker: ${error.message}\n`;
      resolve(null);
    });
  });
  try {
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
          for (const { reject } of waiting.values()) {
            reject(
              new Error(
                `stdio: stdout carried a line that is not JSON: ${line.slice(0, 200)}`,
              ),
            );
          }
          return;
        }
        waiting.get(message?.id)?.resolve(message);
      }
    });
    const call = (message) =>
      withTimeout(
        new Promise((resolve, reject) => {
          waiting.set(message.id, { resolve, reject });
          void exit.then(() =>
            reject(
              new Error(
                `stdio: the container exited before answering ${message.method}:\n${stderr}`,
              ),
            ),
          );
          child.stdin.write(`${JSON.stringify(message)}\n`);
        }),
        `the stdio response to ${message.method}`,
      );

    checkInitialize(await call(INITIALIZE), "stdio");
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
    );
    const names = toolNames(await call(TOOLS_LIST), "stdio");
    if (names.join(", ") !== NWS_TOOLS.join(", ")) {
      return [
        `stdio: tools/list returned [${names.join(", ")}], expected [${NWS_TOOLS.join(", ")}]`,
      ];
    }
    // End of input is how an MCP client stops a stdio server.
    child.stdin.end();
    const code = await withTimeout(exit, "the stdio container to exit");
    return code === 0
      ? []
      : [
          `stdio: the container exited with ${code} at end of input:\n${stderr}`,
        ];
  } finally {
    // Ends `docker run`, which removes the container (--rm).
    if (child.exitCode === null) child.kill("SIGKILL");
  }
}

const failures = [];
for (const [name, check] of [
  ["metadata", checkMetadata],
  ["no inbound authentication", checkRefusesWithoutAuth],
  ["compose", checkCompose],
  ["stdio", checkStdio],
]) {
  try {
    failures.push(...(await check()));
  } catch (error) {
    failures.push(
      `${name}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
for (const failure of failures) {
  process.stderr.write(`docker-smoke: ${failure}\n`);
}
if (failures.length > 0) {
  process.exitCode = 1;
} else {
  process.stdout.write(
    `${image}: version label, non-root user, refusal without server.auth, ` +
      "the Compose example (healthy, token check, tools/list, tools/call) " +
      "and stdio passed\n",
  );
}
