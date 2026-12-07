// Waits until the npm registry serves a published version of instant-mcp, so
// that the checks after it in the Release workflow do not run too early. npm
// accepts an upload before every part of the registry serves it: for some
// minutes `npx instant-mcp@<version>` can fail with ETARGET (the metadata does
// not list the version yet) or with E404 (the tarball is not served yet).
//
//   node scripts/wait-for-npm.mjs 1.2.3
//
// The version is served when all three of these hold in the same round:
//
//   - the metadata that `npm install` and `npx` read lists the version
//   - the full metadata, which `npm view` reads, lists the version
//   - the version's tarball URL answers 200
//
// The registry is asked again after 5 seconds, then after waits that grow to
// 30 seconds, for up to 20 minutes. Nothing is installed and the npm cache is
// not used, so a "not found" answer here is not reused by a later step.
//
// --registry <url>         another registry (used by tests)
// --timeout-seconds <n>    how long to wait in total. Default: 1200
// --first-wait-ms <n>      the first wait between rounds. Default: 5000
//
// Exit status: 0 the version is served, 1 it was not served in time, 2 the
// arguments are wrong.
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";

const { AbortSignal, fetch } = globalThis;

const PACKAGE = "instant-mcp";
const DEFAULT_REGISTRY = "https://registry.npmjs.org";
const DEFAULT_TIMEOUT_SECONDS = 20 * 60;
const DEFAULT_FIRST_WAIT_MS = 5_000;
const LONGEST_WAIT_MS = 30_000;
const WAIT_GROWTH = 1.5;
/** One request that takes longer than this counts as "not served yet". */
const REQUEST_TIMEOUT_MS = 30_000;
/** The metadata `npm install` and `npx` ask for. */
const INSTALL_METADATA = "application/vnd.npm.install-v1+json";

function usage() {
  process.stderr.write(
    "usage: node scripts/wait-for-npm.mjs <version> [--registry <url>] [--timeout-seconds <n>] [--first-wait-ms <n>]\n",
  );
  return 2;
}

function parseArguments(argv) {
  const options = {
    version: undefined,
    registry: DEFAULT_REGISTRY,
    timeoutSeconds: DEFAULT_TIMEOUT_SECONDS,
    firstWaitMs: DEFAULT_FIRST_WAIT_MS,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const word = argv[i];
    if (word === "--registry") {
      options.registry = argv[++i];
    } else if (word === "--timeout-seconds") {
      options.timeoutSeconds = Number(argv[++i]);
    } else if (word === "--first-wait-ms") {
      options.firstWaitMs = Number(argv[++i]);
    } else if (options.version === undefined && !word.startsWith("--")) {
      options.version = word;
    } else {
      return undefined;
    }
  }
  // An exact version only, as in published-smoke.mjs.
  if (
    options.version === undefined ||
    !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(options.version)
  ) {
    return undefined;
  }
  if (
    typeof options.registry !== "string" ||
    !/^https?:\/\//.test(options.registry)
  ) {
    return undefined;
  }
  if (!(options.timeoutSeconds > 0) || !(options.firstWaitMs > 0)) {
    return undefined;
  }
  options.registry = options.registry.replace(/\/+$/, "");
  return options;
}

/**
 * Asks for the package's metadata in one of its two forms. Returns the
 * version's tarball URL, or a string saying what is missing.
 */
async function tarballFromMetadata(registry, version, accept, label) {
  let response;
  try {
    response = await fetch(`${registry}/${PACKAGE}`, {
      headers: { accept, "cache-control": "no-cache" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    return { missing: `${label}: the request failed (${reason(error)})` };
  }
  if (!response.ok) {
    await response.body?.cancel();
    return { missing: `${label}: HTTP ${response.status}` };
  }
  let metadata;
  try {
    metadata = await response.json();
  } catch (error) {
    return { missing: `${label}: the answer is not JSON (${reason(error)})` };
  }
  const entry = metadata?.versions?.[version];
  if (entry === undefined || entry === null) {
    return { missing: `${label} does not list ${version}` };
  }
  const tarball = entry.dist?.tarball;
  if (typeof tarball !== "string" || !/^https?:\/\//.test(tarball)) {
    return { missing: `${label} has no tarball URL for ${version}` };
  }
  return { tarball };
}

/** Returns undefined when the tarball URL answers 200, or what it answered. */
async function tarballProblem(url) {
  let response;
  try {
    response = await fetch(url, {
      method: "HEAD",
      headers: { "cache-control": "no-cache" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    return `the tarball request failed (${reason(error)})`;
  }
  await response.body?.cancel();
  if (response.status !== 200) {
    return `the tarball answers HTTP ${response.status}`;
  }
  return undefined;
}

function reason(error) {
  const cause = error instanceof Error ? (error.cause ?? error) : error;
  return cause instanceof Error ? cause.message : String(cause);
}

/** One round. Returns undefined when the version is served, or what is missing. */
async function whatIsMissing(registry, version) {
  const [install, full] = await Promise.all([
    tarballFromMetadata(
      registry,
      version,
      INSTALL_METADATA,
      "the install metadata",
    ),
    tarballFromMetadata(
      registry,
      version,
      "application/json",
      "the full metadata",
    ),
  ]);
  if (install.missing !== undefined) return install.missing;
  if (full.missing !== undefined) return full.missing;
  return await tarballProblem(install.tarball);
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  if (options === undefined) return usage();
  const { version, registry } = options;
  const spec = `${PACKAGE}@${version}`;

  const started = Date.now();
  const deadline = started + options.timeoutSeconds * 1000;
  let wait = options.firstWaitMs;
  let missing;
  for (;;) {
    missing = await whatIsMissing(registry, version);
    const seconds = Math.round((Date.now() - started) / 1000);
    if (missing === undefined) {
      process.stdout.write(
        `wait-for-npm: ${registry} serves ${spec} and its tarball, after ${seconds} s\n`,
      );
      return 0;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const pause = Math.min(wait, remaining);
    process.stdout.write(
      `wait-for-npm: after ${seconds} s, ${missing}; asking again in ${Math.ceil(pause / 1000)} s\n`,
    );
    await sleep(pause);
    wait = Math.min(Math.ceil(wait * WAIT_GROWTH), LONGEST_WAIT_MS);
  }

  const minutes = Math.round(options.timeoutSeconds / 6) / 10;
  process.stderr.write(
    [
      `::error::npm did not serve ${spec} within ${minutes} minutes: ${missing}.`,
      `wait-for-npm: the publish itself is not affected. npm has not finished making ${spec}`,
      "wait-for-npm: available. Re-running the failed jobs is safe: a version that is already on npm",
      'wait-for-npm: is not published again. See "If a release run fails" in CONTRIBUTING.md.',
      "",
    ].join("\n"),
  );
  return 1;
}

process.exitCode = await main();
