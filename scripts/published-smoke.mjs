// Installs a published version of instant-mcp from the npm registry into an
// empty directory and runs the same checks as `npm run smoke:pack`. The
// Release workflow runs this after publishing, so a release fails if the
// package on npm cannot list its tools over stdio or HTTP.
//
//   node scripts/published-smoke.mjs 1.2.3
//
// Run it from a checkout of the version's tag: the configuration it serves is
// examples/nws from the checkout, which is not part of the package.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { PASSED, installInto, smokeInstalled } from "./smoke-lib.mjs";

const [version, ...rest] = process.argv.slice(2);
// An exact version only: a range or a dist-tag could install something else.
if (
  version === undefined ||
  rest.length > 0 ||
  !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)
) {
  process.stderr.write("usage: node scripts/published-smoke.mjs <version>\n");
  process.exit(2);
}

const work = mkdtempSync(join(tmpdir(), "instant-mcp-published-"));
try {
  const installDir = join(work, "install");
  installInto(installDir, `instant-mcp@${version}`);
  const failures = await smokeInstalled(installDir, version);
  for (const failure of failures) {
    process.stderr.write(`published-smoke: ${failure}\n`);
  }
  if (failures.length > 0) {
    process.exitCode = 1;
  } else if (process.exitCode === undefined) {
    process.stdout.write(`instant-mcp@${version} from npm: ${PASSED}\n`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
