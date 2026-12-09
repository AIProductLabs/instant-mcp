// scripts/release-approval-notice.mjs comments on the merged release pull
// request when the Release workflow's publish job is waiting for an approval.
// These tests run the script against a local stand-in for the GitHub API.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const REPO = resolve(__dirname, "..");
const SCRIPT = join(REPO, "scripts/release-approval-notice.mjs");
const WORKFLOW = join(REPO, ".github/workflows/release.yml");
const SHA = "0123456789abcdef0123456789abcdef01234567";
const RUN_ID = "4242";
const RUN_URL = `https://github.example/acme/widget/actions/runs/${RUN_ID}`;
const MARKER = `<!-- instant-mcp release approval: run ${RUN_ID} -->`;

interface Api {
  /** How many times the run is "not waiting yet" before it is waiting. */
  pendingMisses?: number;
  /** The environments the run waits in, once it waits. Default: npm. */
  pending?: unknown[];
  pulls?: unknown[];
  comments?: { body: string }[];
  /** Status for the request that creates the comment. Default: 201. */
  postStatus?: number;
}

interface Seen {
  pending: number;
  posted: { path: string; body: string }[];
  authorization: Set<string>;
}

const NPM_PENDING = {
  environment: { id: 1, name: "npm" },
  reviewers: [
    { type: "User", reviewer: { login: "octo-cat" } },
    { type: "Team", reviewer: { slug: "releasers" } },
  ],
};
const RELEASE_PULL = {
  number: 77,
  merged_at: "2026-01-01T00:00:00Z",
  merge_commit_sha: SHA,
};

const servers: Server[] = [];

async function startApi(
  options: Api = {},
): Promise<{ url: string; seen: Seen }> {
  const seen: Seen = { pending: 0, posted: [], authorization: new Set() };
  const json = (
    response: import("node:http").ServerResponse,
    status: number,
    value: unknown,
  ) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(value));
  };
  const server = createServer((request, response) => {
    seen.authorization.add(request.headers.authorization ?? "");
    const path = (request.url ?? "").split("?")[0] ?? "";
    if (
      path === `/repos/acme/widget/actions/runs/${RUN_ID}/pending_deployments`
    ) {
      seen.pending += 1;
      const waiting = seen.pending > (options.pendingMisses ?? 0);
      json(response, 200, waiting ? (options.pending ?? [NPM_PENDING]) : []);
      return;
    }
    if (path === `/repos/acme/widget/commits/${SHA}/pulls`) {
      json(response, 200, options.pulls ?? [RELEASE_PULL]);
      return;
    }
    const comments = /^\/repos\/acme\/widget\/issues\/(\d+)\/comments$/.exec(
      path,
    );
    if (comments && request.method === "GET") {
      json(response, 200, options.comments ?? []);
      return;
    }
    if (comments && request.method === "POST") {
      let text = "";
      request.setEncoding("utf8").on("data", (chunk) => (text += chunk));
      request.on("end", () => {
        seen.posted.push({
          path,
          body: (JSON.parse(text) as { body: string }).body,
        });
        json(response, options.postStatus ?? 201, { id: 1 });
      });
      return;
    }
    json(response, 404, { message: "Not Found" });
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, seen };
}

interface Result {
  status: number | null;
  stdout: string;
  stderr: string;
}

// Not spawnSync: the API runs in this process and has to answer.
function runNotice(
  api: string,
  args: string[] = ["--tag", "v1.2.3"],
  env: Record<string, string | undefined> = {},
): Promise<Result> {
  return new Promise((done, failed) => {
    const child = spawn(
      process.execPath,
      [SCRIPT, ...args, "--wait-ms", "10", "--timeout-seconds", "1"],
      {
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          PATH: process.env.PATH,
          GITHUB_TOKEN: "test-token",
          GITHUB_REPOSITORY: "acme/widget",
          GITHUB_RUN_ID: RUN_ID,
          GITHUB_SHA: SHA,
          GITHUB_SERVER_URL: "https://github.example",
          GITHUB_API_URL: api,
          ...env,
        },
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (text) => (stdout += text));
    child.stderr.setEncoding("utf8").on("data", (text) => (stderr += text));
    child.on("error", failed);
    child.on("close", (status) => done({ status, stdout, stderr }));
  });
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
});

describe("release-approval-notice", () => {
  it("comments on the merged pull request with a link to the run", async () => {
    const { url, seen } = await startApi();
    const result = await runNotice(url);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(seen.posted).toHaveLength(1);
    const { path, body } = seen.posted[0] ?? { path: "", body: "" };
    expect(path).toBe("/repos/acme/widget/issues/77/comments");
    expect(body).toContain(MARKER);
    expect(body).toContain(`[the Release run](${RUN_URL})`);
    expect(body).toContain("instant-mcp 1.2.3 is waiting for an approval");
    expect(body).toContain("**Review deployments**");
    // The people and teams that can approve are mentioned, so GitHub
    // notifies them whatever their settings for deployment reviews are.
    expect(body).toContain("@octo-cat @acme/releasers: open");
    expect(result.stdout).toContain("::notice::v1.2.3 is waiting");
    expect(result.stdout).toContain(RUN_URL);
    expect([...seen.authorization]).toEqual(["Bearer test-token"]);
  });

  it("asks again until the publish job is waiting", async () => {
    const { url, seen } = await startApi({ pendingMisses: 3 });
    const result = await runNotice(url);
    expect(result.status).toBe(0);
    expect(seen.pending).toBe(4);
    expect(seen.posted).toHaveLength(1);
  });

  it("says nothing when the run is not waiting for an approval", async () => {
    const { url, seen } = await startApi({ pending: [] });
    const result = await runNotice(url);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("not waiting for an approval");
    expect(seen.posted).toHaveLength(0);
  });

  it("ignores a wait in another environment", async () => {
    const { url, seen } = await startApi({
      pending: [{ environment: { name: "staging" }, reviewers: [] }],
    });
    const result = await runNotice(url);
    expect(result.status).toBe(0);
    expect(seen.posted).toHaveLength(0);
  });

  it("does not comment twice for one run", async () => {
    const { url, seen } = await startApi({
      comments: [{ body: "thanks" }, { body: `${MARKER}\nwaiting` }],
    });
    const result = await runNotice(url);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("already has the comment");
    expect(seen.posted).toHaveLength(0);
  });

  it("comments again for another run of the same release", async () => {
    const { url, seen } = await startApi({
      comments: [
        { body: "<!-- instant-mcp release approval: run 1 -->\nwaiting" },
      ],
    });
    const result = await runNotice(url);
    expect(result.status).toBe(0);
    expect(seen.posted).toHaveLength(1);
  });

  it("picks the pull request whose merge is the tagged commit", async () => {
    const { url, seen } = await startApi({
      pulls: [
        { number: 5, merged_at: null, merge_commit_sha: null },
        {
          number: 6,
          merged_at: "2026-01-01T00:00:00Z",
          merge_commit_sha: "f".repeat(40),
        },
        RELEASE_PULL,
      ],
    });
    const result = await runNotice(url);
    expect(result.status).toBe(0);
    expect(seen.posted[0]?.path).toBe("/repos/acme/widget/issues/77/comments");
  });

  it("prints the link when the commit has no merged pull request", async () => {
    const { url, seen } = await startApi({ pulls: [] });
    const result = await runNotice(url);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("::warning::v1.2.3 is waiting");
    expect(result.stdout).toContain(RUN_URL);
    expect(seen.posted).toHaveLength(0);
  });

  it("leaves out the mention when no reviewer is listed", async () => {
    const { url, seen } = await startApi({
      pending: [{ environment: { name: "npm" }, reviewers: [] }],
    });
    const result = await runNotice(url);
    expect(result.status).toBe(0);
    expect(seen.posted[0]?.body).toContain("\nOpen [the Release run]");
    expect(seen.posted[0]?.body).not.toMatch(/(^|\s)@/m);
  });

  it("fails with the link when GitHub refuses the comment", async () => {
    const { url } = await startApi({ postStatus: 403 });
    const result = await runNotice(url);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("::warning::");
    expect(result.stderr).toContain("HTTP 403");
    expect(result.stderr).toContain(RUN_URL);
    expect(result.stderr).not.toContain("test-token");
  });

  it("rejects a tag that is not a version tag", async () => {
    const { url, seen } = await startApi();
    for (const tag of ["1.2.3", "v1.2", "v1.2.3 @everyone", "main"]) {
      const result = await runNotice(url, ["--tag", tag]);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("usage:");
    }
    expect(seen.pending).toBe(0);
  });

  it("names the variable that is missing", async () => {
    const { url } = await startApi();
    const result = await runNotice(url, undefined, { GITHUB_RUN_ID: "" });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("GITHUB_RUN_ID");
  });
});

describe("the Release workflow's approval-notice job", () => {
  const workflow = readFileSync(WORKFLOW, "utf8");
  const start = workflow.indexOf("\n  approval-notice:");
  const job = workflow.slice(start, workflow.indexOf("\n  github-release:"));

  it("runs beside the publish job, and only when there is one", () => {
    expect(start).toBeGreaterThan(-1);
    expect(job).toContain("needs: verify\n");
    expect(job).toContain("needs.verify.outputs.already_published != 'true'");
    expect(job).toContain(
      'node scripts/release-approval-notice.mjs --tag "$TAG"',
    );
  });

  it("cannot fail or hold up the release", () => {
    expect(job).toContain("continue-on-error: true");
    expect(job).toMatch(/timeout-minutes: \d+/);
    // No job waits for it.
    expect(workflow).not.toMatch(/needs:.*approval-notice/);
  });

  it("has only the permissions the comment needs", () => {
    const permissions = /permissions:\n((?: {6}.*\n)+)/.exec(job)?.[1] ?? "";
    const names = permissions
      .split("\n")
      .map((line) => line.trim().split(":")[0])
      .filter((name) => name !== "");
    expect(names.sort()).toEqual(["actions", "contents", "pull-requests"]);
    expect(permissions).toContain("pull-requests: write");
    expect(permissions).not.toMatch(/(actions|contents): write/);
  });
});
