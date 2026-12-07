// scripts/wait-for-npm.mjs holds the Release workflow's verify-published job
// until npm serves the new version. These tests run the script against a
// local registry that starts serving the version only after some requests.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const REPO = resolve(__dirname, "..");
const SCRIPT = join(REPO, "scripts/wait-for-npm.mjs");
const WORKFLOW = join(REPO, ".github/workflows/release.yml");
const INSTALL_METADATA = "application/vnd.npm.install-v1+json";
const VERSION = "1.2.3";

/** How many requests of each kind answer "not there yet" before they succeed. */
interface Registry {
  installMisses?: number;
  fullMisses?: number;
  tarballMisses?: number;
  /** What the tarball URL answers while it is missing. Default: 404. */
  tarballMissStatus?: number;
}

interface Requests {
  install: number;
  full: number;
  tarball: number;
  tarballMethods: string[];
}

const servers: Server[] = [];

async function startRegistry(
  options: Registry = {},
): Promise<{ url: string; requests: Requests }> {
  const requests: Requests = {
    install: 0,
    full: 0,
    tarball: 0,
    tarballMethods: [],
  };
  let url = "";
  const metadata = (listed: boolean) =>
    JSON.stringify({
      name: "instant-mcp",
      versions: {
        "1.2.2": {
          dist: { tarball: `${url}/instant-mcp/-/instant-mcp-1.2.2.tgz` },
        },
        ...(listed
          ? {
              [VERSION]: {
                dist: {
                  tarball: `${url}/instant-mcp/-/instant-mcp-${VERSION}.tgz`,
                },
              },
            }
          : {}),
      },
    });
  const server = createServer((request, response) => {
    if (request.url === "/instant-mcp") {
      const install = request.headers.accept === INSTALL_METADATA;
      const seen = install ? ++requests.install : ++requests.full;
      const misses = install
        ? (options.installMisses ?? 0)
        : (options.fullMisses ?? 0);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(metadata(seen > misses));
      return;
    }
    if (request.url === `/instant-mcp/-/instant-mcp-${VERSION}.tgz`) {
      requests.tarball += 1;
      requests.tarballMethods.push(request.method ?? "");
      const served = requests.tarball > (options.tarballMisses ?? 0);
      response.writeHead(served ? 200 : (options.tarballMissStatus ?? 404));
      response.end();
      return;
    }
    response.writeHead(404);
    response.end();
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, requests };
}

interface Result {
  status: number | null;
  stdout: string;
  stderr: string;
}

// Not spawnSync: the registry runs in this process and has to answer.
function runWait(args: string[]): Promise<Result> {
  return new Promise((done, failed) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (text) => (stdout += text));
    child.stderr.setEncoding("utf8").on("data", (text) => (stderr += text));
    child.on("error", failed);
    child.on("close", (status) => done({ status, stdout, stderr }));
  });
}

/** Short waits, so a test takes milliseconds instead of minutes. */
function fast(url: string, timeoutSeconds = 20): string[] {
  return [
    VERSION,
    "--registry",
    url,
    "--first-wait-ms",
    "10",
    "--timeout-seconds",
    String(timeoutSeconds),
  ];
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
});

describe("wait-for-npm", () => {
  it("passes at once when the version and its tarball are served", async () => {
    const { url, requests } = await startRegistry();
    const result = await runWait(fast(url));
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`serves instant-mcp@${VERSION}`);
    expect(requests).toMatchObject({ install: 1, full: 1, tarball: 1 });
    // The tarball is not downloaded.
    expect(requests.tarballMethods).toEqual(["HEAD"]);
  });

  it("waits while the install metadata does not list the version (ETARGET)", async () => {
    // What happened for v0.3.0: `npm view` listed the version while the
    // metadata that npx reads did not.
    const { url, requests } = await startRegistry({ installMisses: 3 });
    const result = await runWait(fast(url));
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      `the install metadata does not list ${VERSION}`,
    );
    expect(requests.install).toBe(4);
    // The tarball is asked for only once the metadata lists the version.
    expect(requests.tarball).toBe(1);
  });

  it("waits while the full metadata does not list the version", async () => {
    const { url, requests } = await startRegistry({ fullMisses: 2 });
    const result = await runWait(fast(url));
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      `the full metadata does not list ${VERSION}`,
    );
    expect(requests.full).toBe(3);
  });

  it("waits while the tarball URL answers 404 (E404)", async () => {
    const { url, requests } = await startRegistry({ tarballMisses: 3 });
    const result = await runWait(fast(url));
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("the tarball answers HTTP 404");
    expect(requests.tarball).toBe(4);
  });

  it("waits through a server error on the tarball URL", async () => {
    const { url } = await startRegistry({
      tarballMisses: 1,
      tarballMissStatus: 503,
    });
    const result = await runWait(fast(url));
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("the tarball answers HTTP 503");
  });

  it("stops at the time limit and says that a re-run is safe", async () => {
    const { url, requests } = await startRegistry({ tarballMisses: Infinity });
    const started = Date.now();
    const result = await runWait(fast(url, 0.5));
    expect(result.status).toBe(1);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(requests.tarball).toBeGreaterThan(1);
    expect(result.stderr).toMatch(
      new RegExp(
        `^::error::npm did not serve instant-mcp@${VERSION} within .* minutes: the tarball answers HTTP 404\\.$`,
        "m",
      ),
    );
    expect(result.stderr).toContain("Re-running the failed jobs is safe");
  });

  it("stops at the time limit when the registry cannot be reached", async () => {
    const { url } = await startRegistry();
    for (const server of servers.splice(0)) {
      await new Promise((done) => server.close(done));
    }
    const result = await runWait(fast(url, 0.3));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("the request failed");
  });

  it.each([
    [[]],
    [["latest"]],
    [["^1.2.3"]],
    [["1.2.3", "1.2.4"]],
    [["1.2.3", "--registry", "file:///tmp"]],
    [["1.2.3", "--timeout-seconds", "0"]],
    [["1.2.3", "--unknown"]],
  ])("rejects the arguments %j", async (args) => {
    const result = await runWait(args);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("usage:");
  });
});

describe("the verify-published job", () => {
  const workflow = readFileSync(WORKFLOW, "utf8");
  // The job's lines without its comments, which also mention npx.
  const job = workflow
    .slice(workflow.indexOf("\n  verify-published:"))
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n");

  it("waits for npm before it runs the published version", () => {
    const checkout = job.indexOf("actions/checkout@");
    const wait = job.indexOf('node scripts/wait-for-npm.mjs "$VERSION"');
    const run = job.indexOf("npx ");
    expect(checkout).toBeGreaterThan(-1);
    // The script comes from the checkout.
    expect(wait).toBeGreaterThan(checkout);
    expect(run).toBeGreaterThan(wait);
    expect(job.indexOf("node scripts/published-smoke.mjs")).toBeGreaterThan(
      wait,
    );
  });

  it("bounds the wait with a step time limit longer than the script's own", () => {
    const step = job.slice(
      job.indexOf("- name: Wait for npm to serve the version"),
      job.indexOf("- name: Run the published version"),
    );
    const minutes = Number(/timeout-minutes: (\d+)/.exec(step)?.[1]);
    // The script gives up after 20 minutes with a message; the step limit
    // only matters if the script itself hangs.
    expect(minutes).toBeGreaterThan(20);
    expect(minutes).toBeLessThanOrEqual(30);
  });

  it("runs npx with --prefer-online", () => {
    const calls = job.split("\n").filter((line) => /\bnpx /.test(line));
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls.filter((line) => !line.includes("echo"))) {
      expect(call).toContain("--prefer-online");
    }
  });
});
