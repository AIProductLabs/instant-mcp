import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { StoreError } from "./types.js";

/** The file that exists while a process has the store open for writing. */
export function lockPath(path: string): string {
  return `${path}.lock`;
}

// The locks this process holds, so that a second open of the same file in
// one process is refused too, and so that they are removed when it exits.
const held = new Set<string>();
let exitHook = false;

function ioReason(error: unknown): string {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT"
    ? "its directory does not exist"
    : code === "EACCES" || code === "EPERM" || code === "EROFS"
      ? "permission denied"
      : `cannot write the file (${code ?? "unknown error"})`;
}

/** The process id a lock file names; undefined when it names none. */
function lockOwner(lock: string): number | "released" | undefined {
  let text: string;
  try {
    text = readFileSync(lock, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "released";
    return undefined;
  }
  return /^[1-9][0-9]{0,9}\n?$/.test(text) ? Number(text) : undefined;
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: there is such a process, and it belongs to another user.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Takes the lock of the store at `path`, and returns what releases it. One
 * process may have a store open for writing: it keeps the records in memory,
 * so a second writer would silently undo the first one's changes. A lock
 * left by a process that no longer runs is taken over.
 */
export function acquireStoreLock(path: string): () => void {
  const lock = lockPath(path);
  if (held.has(lock))
    throw new StoreError(
      "in-use",
      `the store ${path} is already open in this process`,
    );
  let owner: number | undefined;
  for (const attempt of [1, 2]) {
    try {
      writeFileSync(lock, `${process.pid}\n`, { flag: "wx", mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST")
        throw new StoreError(
          "io",
          `cannot lock the store ${path}: ${ioReason(error)}`,
        );
      const found = lockOwner(lock);
      // Released since the attempt above: try once more.
      if (found === "released") continue;
      owner = found;
      // Left by a process that was killed. Its id may be this process's own:
      // in a container the server is process 1 on every start.
      const stale =
        found !== undefined && (found === process.pid || !isRunning(found));
      if (!stale || attempt === 2) break;
      rmSync(lock, { force: true });
      continue;
    }
    held.add(lock);
    if (!exitHook) {
      exitHook = true;
      process.on("exit", () => {
        for (const path of held) rmSync(path, { force: true });
      });
    }
    return () => {
      if (!held.delete(lock)) return;
      try {
        rmSync(lock, { force: true });
      } catch {
        // It stays, and is taken over: it names a process that no longer
        // holds it.
      }
    };
  }
  throw new StoreError(
    "in-use",
    `the store ${path} is in use by another instant-mcp process${
      owner === undefined ? "" : ` (pid ${owner})`
    }: stop that process first. If no such process is running, delete ${lock}`,
  );
}
