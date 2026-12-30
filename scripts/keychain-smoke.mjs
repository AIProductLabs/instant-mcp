// Runs the built CLI against the real keychain of this machine: the macOS
// Keychain, Windows Credential Manager, or the Secret Service on Linux. The
// unit tests use stand-ins for each platform's tool; this is the check that
// the tools themselves do what the code expects of them.
//
//   npm run smoke:keychain                  on a machine with a keychain
//   npm run smoke:keychain -- --unavailable on one without (a container, CI)
//
// It stores a random value under a name of its own, serves a small API on
// this machine that asks for that value as a bearer token, starts
// `instant-mcp serve` over stdio with no credential variable set, and calls
// a tool. Then it replaces the value, stores a private key in its place and
// checks the token signed with it, deletes the entry, and checks that a server
// no longer starts. The entry is deleted whatever happens. With
// --unavailable it checks instead that every command fails and names
// credentials.env. Nothing leaves this machine.
import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { generateKeyPairSync, randomBytes, verify } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";
import { URL, fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CLI = join(ROOT, "dist", "cli", "main.js");
const UNAVAILABLE = process.argv.includes("--unavailable");
// The first run on Windows compiles the script's helper.
const TIMEOUT_MS = 90_000;

const NAME = `instant-mcp-smoke/run-${randomBytes(4).toString("hex")}`;
// Printable ASCII with the characters a quoting mistake would trip on.
const TOKEN = `smoke-${randomBytes(12).toString("hex")} "q' \\b $x %y%`;
const NEXT = `smoke-next-${randomBytes(12).toString("base64url")}`;

function say(text) {
  process.stdout.write(`${text}\n`);
}

function fail(message) {
  throw new Error(message);
}

/** Runs the CLI; resolves to its exit code and output. */
function cli(args, stdin = "") {
  return new Promise((done, failed) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      failed(new Error(`instant-mcp ${args.join(" ")} did not finish`));
    }, TIMEOUT_MS);
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", failed);
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code, stdout, stderr });
    });
    child.stdin.end(stdin);
  });
}

function expect(what, result, code, ...texts) {
  const output = result.stdout + result.stderr;
  if (result.code !== code)
    fail(`${what}: exit code ${result.code}, expected ${code}\n${output}`);
  for (const text of texts)
    if (!output.includes(text))
      fail(`${what}: the output does not contain "${text}"\n${output}`);
  for (const secret of [TOKEN, NEXT])
    if (output.includes(secret)) fail(`${what}: the output holds the secret`);
  say(`ok   ${what}`);
}

/** An API that tells whether the request carried the expected token. */
function startApi(seen) {
  const server = http.createServer((req, res) => {
    seen.push(req.headers.authorization ?? "");
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ echoed: req.headers.authorization ?? null }));
  });
  return new Promise((done) =>
    server.listen(0, "127.0.0.1", () => done(server)),
  );
}

function writeConfig(
  dir,
  origin,
  credentials = ["  type: bearer", `  keychain: ${NAME}`],
) {
  writeFileSync(
    join(dir, "openapi.json"),
    JSON.stringify({
      openapi: "3.0.3",
      info: { title: "Keychain smoke", version: "1" },
      paths: {
        "/whoami": {
          get: {
            operationId: "whoami",
            responses: { 200: { description: "ok" } },
          },
        },
      },
    }),
  );
  const config = join(dir, "instant-mcp.yaml");
  writeFileSync(
    config,
    [
      "version: 1",
      "api:",
      "  openapi: ./openapi.json",
      `  baseUrl: ${origin}`,
      "operations:",
      "  whoami:",
      "credentials:",
      ...credentials,
      "http:",
      "  allowPrivateNetwork: true",
      "",
    ].join("\n"),
  );
  return config;
}

/** Starts `serve` over stdio, calls the tool once, and returns the result's text. */
function callTool(config) {
  return new Promise((done, failed) => {
    const child = spawn(process.execPath, [CLI, "serve", "--config", config], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      failed(new Error(`serve did not answer\n${stderr}`));
    }, TIMEOUT_MS);
    const send = (message) =>
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", failed);
    child.on("close", (code) => {
      clearTimeout(timer);
      failed(new Error(`serve exited with ${code}\n${stderr}`));
    });
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      for (;;) {
        const end = stdout.indexOf("\n");
        if (end === -1) return;
        const message = JSON.parse(stdout.slice(0, end));
        stdout = stdout.slice(end + 1);
        if (message.id === 1) {
          send({ method: "notifications/initialized" });
          send({
            id: 2,
            method: "tools/call",
            params: { name: "whoami", arguments: {} },
          });
        } else if (message.id === 2) {
          clearTimeout(timer);
          child.removeAllListeners("close");
          child.stdin.end();
          done({ text: JSON.stringify(message), stderr });
        }
      }
    });
    send({
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "keychain-smoke", version: "1" },
      },
    });
  });
}

async function unavailable() {
  const advice = "name it with credentials.env";
  expect("secret list fails", await cli(["secret", "list"]), 1, advice);
  expect(
    "secret set fails",
    await cli(["secret", "set", NAME], TOKEN),
    1,
    advice,
  );
  expect(
    "secret delete fails",
    await cli(["secret", "delete", NAME]),
    1,
    advice,
  );
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-keychain-smoke-"));
  try {
    const config = writeConfig(dir, "http://127.0.0.1:9");
    for (const command of ["validate", "serve"])
      expect(
        `${command} does not start`,
        await cli([command, "--config", config]),
        1,
        "credentials.keychain:",
        advice,
      );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A private key: the longest value an entry is given. */
async function signingKey(dir, api, seen) {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const file = join(dir, "key.pem");
  const pem = privateKey.export({ type: "pkcs8", format: "pem" });
  writeFileSync(file, pem, { mode: 0o600 });
  expect(
    "secret set --key stores a private key",
    await cli(["secret", "set", NAME, "--key", file]),
    0,
    `Replaced ${NAME} in `,
    "RSA, 2048 bits",
  );
  rmSync(file);
  const config = writeConfig(dir, `http://127.0.0.1:${api.address().port}`, [
    "  type: signed-jwt",
    "  jwt:",
    `    key: { keychain: ${NAME} }`,
    "    issuer: smoke",
  ]);
  await callTool(config);
  const [head, claims, signature] = (seen.at(-1) ?? "")
    .replace("Bearer ", "")
    .split(".");
  if (
    signature === undefined ||
    !verify(
      "sha256",
      Buffer.from(`${head}.${claims}`),
      publicKey,
      Buffer.from(signature, "base64url"),
    )
  )
    fail("the API did not get a token signed with the stored key");
  say("ok   a tool call sends a token signed with the stored key");
}

async function available() {
  const seen = [];
  const api = await startApi(seen);
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-keychain-smoke-"));
  try {
    const config = writeConfig(dir, `http://127.0.0.1:${api.address().port}`);

    expect(
      "validate stops before the entry is stored",
      await cli(["validate", "--config", config]),
      1,
      `has no entry named ${NAME}`,
      `instant-mcp secret set ${NAME}`,
    );
    expect(
      "secret set stores a value from standard input",
      await cli(["secret", "set", NAME], `${TOKEN}\n`),
      0,
      `Stored ${NAME} in `,
    );
    expect("secret list names it", await cli(["secret", "list"]), 0, NAME);
    expect(
      "validate passes with no credential variable",
      await cli(["validate", "--config", config]),
      0,
    );

    const first = await callTool(config);
    if (seen.at(-1) !== `Bearer ${TOKEN}`)
      fail("the API did not get the stored value as a bearer token");
    if (first.text.includes(TOKEN) || first.stderr.includes(TOKEN))
      fail("the tool result or the log holds the secret");
    if (!first.text.includes("[REDACTED]"))
      fail(`the echoed token was not redacted: ${first.text}`);
    say("ok   a tool call sends the stored value, and it is redacted");

    expect(
      "secret set replaces the value",
      await cli(["secret", "set", NAME], NEXT),
      0,
      `Replaced ${NAME} in `,
    );
    await callTool(config);
    if (seen.at(-1) !== `Bearer ${NEXT}`)
      fail("the API did not get the replaced value");
    say("ok   a new server sends the replaced value");

    await signingKey(dir, api, seen);

    expect(
      "secret delete removes it",
      await cli(["secret", "delete", NAME]),
      0,
      `Deleted ${NAME} from `,
    );
    expect(
      "secret delete says when there is nothing",
      await cli(["secret", "delete", NAME]),
      0,
      "nothing was changed",
    );
    const listed = await cli(["secret", "list"]);
    if (listed.code !== 0 || listed.stdout.includes(NAME))
      fail(
        `secret list still names the deleted entry\n${listed.stdout}${listed.stderr}`,
      );
    say("ok   secret list no longer names it");
    expect(
      "serve does not start without the entry",
      await cli(["serve", "--config", config]),
      1,
      `has no entry named ${NAME}`,
    );
  } finally {
    // Whatever failed, nothing of this run stays in the keychain.
    await cli(["secret", "delete", NAME]).catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
    api.closeAllConnections();
    api.close();
  }
}

try {
  await (UNAVAILABLE ? unavailable() : available());
  say(
    UNAVAILABLE
      ? "keychain smoke passed: without a keychain every command says so"
      : "keychain smoke passed",
  );
} catch (error) {
  say(`keychain smoke FAILED: ${error.message}`);
  process.exitCode = 1;
}
