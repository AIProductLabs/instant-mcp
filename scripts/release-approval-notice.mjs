// Tells the maintainer that a release is waiting for an approval, in a comment
// on the pull request whose merge was tagged. The Release workflow's `publish`
// job waits in the `npm` environment until a required reviewer approves it,
// and nothing else says that it is waiting: the tag and the GitHub Release
// already exist, and the version is not on npm.
//
//   node scripts/release-approval-notice.mjs --tag v1.2.3
//
// It asks GitHub which environments this run is waiting in. When the `npm`
// environment is one of them, it finds the merged pull request of the tagged
// commit and comments there with a link to the run, mentioning the required
// reviewers. A comment for the same run is posted once, so a re-run adds
// nothing. When the run is not waiting (the environment has no required
// reviewer, or the run was approved already) it posts nothing.
//
// Read from the environment, as GitHub Actions sets them: GITHUB_TOKEN,
// GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_SHA, and GITHUB_SERVER_URL and
// GITHUB_API_URL when set.
//
// --tag <tag>              the version tag of the release. Required
// --environment <name>     the environment that asks for approval. Default: npm
// --timeout-seconds <n>    how long to wait for the run to start waiting.
//                          Default: 120
// --wait-ms <n>            the wait between two questions. Default: 5000
//
// Exit status: 0 a comment was posted, or there was nothing to say; 1 GitHub
// could not be asked or refused the comment; 2 the arguments or the
// environment are wrong.
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";

const { AbortSignal, fetch } = globalThis;

const DEFAULT_ENVIRONMENT = "npm";
const DEFAULT_TIMEOUT_SECONDS = 120;
const DEFAULT_WAIT_MS = 5_000;
const REQUEST_TIMEOUT_MS = 30_000;

function usage(problem) {
  if (problem !== undefined) {
    process.stderr.write(`release-approval-notice: ${problem}\n`);
  }
  process.stderr.write(
    "usage: node scripts/release-approval-notice.mjs --tag <tag> [--environment <name>] [--timeout-seconds <n>] [--wait-ms <n>]\n",
  );
  return 2;
}

function parseArguments(argv) {
  const options = {
    tag: undefined,
    environment: DEFAULT_ENVIRONMENT,
    timeoutSeconds: DEFAULT_TIMEOUT_SECONDS,
    waitMs: DEFAULT_WAIT_MS,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const word = argv[i];
    if (word === "--tag") {
      options.tag = argv[++i];
    } else if (word === "--environment") {
      options.environment = argv[++i];
    } else if (word === "--timeout-seconds") {
      options.timeoutSeconds = Number(argv[++i]);
    } else if (word === "--wait-ms") {
      options.waitMs = Number(argv[++i]);
    } else {
      return undefined;
    }
  }
  // The tag goes into the comment, so it is held to the form of a version tag.
  if (
    typeof options.tag !== "string" ||
    !/^v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(options.tag)
  ) {
    return undefined;
  }
  if (typeof options.environment !== "string" || options.environment === "") {
    return undefined;
  }
  if (!(options.timeoutSeconds >= 0) || !(options.waitMs > 0)) {
    return undefined;
  }
  return options;
}

/** What the script needs from the workflow run, or the name of what is missing. */
function readRun(env) {
  const run = {
    token: env.GITHUB_TOKEN,
    repository: env.GITHUB_REPOSITORY,
    runId: env.GITHUB_RUN_ID,
    sha: env.GITHUB_SHA,
    server: (env.GITHUB_SERVER_URL || "https://github.com").replace(/\/+$/, ""),
    api: (env.GITHUB_API_URL || "https://api.github.com").replace(/\/+$/, ""),
  };
  if (!run.token) return { missing: "GITHUB_TOKEN" };
  if (!/^[\w.-]+\/[\w.-]+$/.test(run.repository ?? "")) {
    return { missing: "GITHUB_REPOSITORY" };
  }
  if (!/^\d+$/.test(run.runId ?? "")) return { missing: "GITHUB_RUN_ID" };
  if (!/^[0-9a-f]{40}$/.test(run.sha ?? "")) return { missing: "GITHUB_SHA" };
  return { run };
}

class ApiError extends Error {}

async function api(run, method, path, body) {
  let response;
  try {
    response = await fetch(`${run.api}${path}`, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${run.token}`,
        "x-github-api-version": "2022-11-28",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    const cause = error instanceof Error ? (error.cause ?? error) : error;
    throw new ApiError(
      `${method} ${path}: the request failed (${cause instanceof Error ? cause.message : String(cause)})`,
    );
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new ApiError(`${method} ${path}: HTTP ${response.status}`);
  }
  try {
    return await response.json();
  } catch {
    throw new ApiError(`${method} ${path}: the answer is not JSON`);
  }
}

/**
 * Waits until the run is waiting in the environment. Returns the pending
 * deployment, or undefined when the run did not start waiting in time. This
 * job starts when the publish job does, so the first answer can come before
 * GitHub has recorded that the publish job is waiting.
 */
async function pendingDeployment(run, options) {
  const path = `/repos/${run.repository}/actions/runs/${run.runId}/pending_deployments`;
  const deadline = Date.now() + options.timeoutSeconds * 1000;
  for (;;) {
    const pending = await api(run, "GET", path);
    const found = Array.isArray(pending)
      ? pending.find(
          (entry) => entry?.environment?.name === options.environment,
        )
      : undefined;
    if (found !== undefined) return found;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return undefined;
    await sleep(Math.min(options.waitMs, remaining));
  }
}

/** `@login` for each person, `@org/team` for each team, that can approve. */
function mentions(deployment, repository) {
  const owner = repository.split("/")[0];
  const names = [];
  for (const entry of deployment.reviewers ?? []) {
    const reviewer = entry?.reviewer;
    if (entry?.type === "User" && /^[\w-]+$/.test(reviewer?.login ?? "")) {
      names.push(`@${reviewer.login}`);
    } else if (
      entry?.type === "Team" &&
      /^[\w.-]+$/.test(reviewer?.slug ?? "")
    ) {
      names.push(`@${owner}/${reviewer.slug}`);
    }
  }
  return [...new Set(names)];
}

/** The merged pull request that put the tagged commit on the default branch. */
async function mergedPullRequest(run) {
  const pulls = await api(
    run,
    "GET",
    `/repos/${run.repository}/commits/${run.sha}/pulls?per_page=100`,
  );
  if (!Array.isArray(pulls)) return undefined;
  const merged = pulls.filter((pull) => typeof pull?.merged_at === "string");
  return merged.find((pull) => pull.merge_commit_sha === run.sha) ?? merged[0];
}

/** Says which run a comment is for. Hidden when the comment is displayed. */
function marker(run) {
  return `<!-- instant-mcp release approval: run ${run.runId} -->`;
}

async function alreadyCommented(run, number) {
  for (let page = 1; page <= 10; page += 1) {
    const comments = await api(
      run,
      "GET",
      `/repos/${run.repository}/issues/${number}/comments?per_page=100&page=${page}`,
    );
    if (!Array.isArray(comments) || comments.length === 0) return false;
    if (
      comments.some(
        (comment) =>
          typeof comment?.body === "string" &&
          comment.body.includes(marker(run)),
      )
    ) {
      return true;
    }
    if (comments.length < 100) return false;
  }
  return false;
}

function commentBody(run, options, runUrl, names) {
  const version = options.tag.slice(1);
  const who = names.length > 0 ? `${names.join(" ")}: open` : "Open";
  return [
    marker(run),
    `**instant-mcp ${version} is waiting for an approval before it is published to npm.**`,
    "",
    `${who} [the Release run](${runUrl}), choose **Review deployments**, select \`${options.environment}\` and approve.`,
    "",
    `Until then the tag \`${options.tag}\` and its GitHub Release exist, but \`npm install instant-mcp@${version}\` finds no such version. GitHub cancels a run that nobody approves within 30 days.`,
    "",
  ].join("\n");
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  if (options === undefined) return usage();
  const { run, missing } = readRun(process.env);
  if (run === undefined) return usage(`${missing} is not set or is not valid`);

  const runUrl = `${run.server}/${run.repository}/actions/runs/${run.runId}`;
  try {
    const deployment = await pendingDeployment(run, options);
    if (deployment === undefined) {
      process.stdout.write(
        `release-approval-notice: the run is not waiting for an approval in the ${options.environment} environment; nothing to say\n`,
      );
      return 0;
    }
    const names = mentions(deployment, run.repository);
    const pull = await mergedPullRequest(run);
    if (pull === undefined || !Number.isInteger(pull.number)) {
      process.stdout.write(
        `::warning::${options.tag} is waiting for an approval in the ${options.environment} environment, and commit ${run.sha} has no merged pull request to comment on. Approve at ${runUrl}\n`,
      );
      return 0;
    }
    if (await alreadyCommented(run, pull.number)) {
      process.stdout.write(
        `release-approval-notice: pull request #${pull.number} already has the comment for this run\n`,
      );
      return 0;
    }
    await api(
      run,
      "POST",
      `/repos/${run.repository}/issues/${pull.number}/comments`,
      { body: commentBody(run, options, runUrl, names) },
    );
    process.stdout.write(
      `::notice::${options.tag} is waiting for an approval in the ${options.environment} environment. Commented on pull request #${pull.number} with a link to ${runUrl}\n`,
    );
    return 0;
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    process.stderr.write(
      [
        `::warning::Could not tell the maintainer that ${options.tag} is waiting for an approval: ${error.message}. Approve at ${runUrl}`,
        "release-approval-notice: the release itself is not affected.",
        "",
      ].join("\n"),
    );
    return 1;
  }
}

process.exitCode = await main();
