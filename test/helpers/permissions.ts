// Whether a test can take access to a directory away with chmod.
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function probe(): boolean {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-permissions-"));
  try {
    chmodSync(dir, 0o555);
    writeFileSync(join(dir, "probe"), "");
    return false;
  } catch {
    return true;
  } finally {
    chmodSync(dir, 0o755);
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * True where a directory made read-only with chmod refuses a new file.
 *
 * False for root, which no mode stops, and on Windows, where chmod changes
 * only a file's read-only flag and a directory stays writable. The tests of
 * "this directory cannot be written" need such a directory and have no other
 * way to make one, so they run where this is true: see
 * "Platforms and Node.js versions" in CONTRIBUTING.md.
 */
export const CAN_DENY_ACCESS = probe();
