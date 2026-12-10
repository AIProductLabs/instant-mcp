import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { StoreError } from "./types.js";

/** The file that exists while a process has the store open for writing. */
export function lockPath(path: string): string {
  return `${path}.lock`;
}

// The locks this process holds, so that a second open of the same file in
// one process is refused too, and so that they are removed when it exits.
// Each is kept with the identity of its file (device and inode), because a
// path does not identify a lock: the same file is reached through a linked
// directory, or under another spelling where names ignore case.
const held = new Map<string, string>();

/** What identifies the file at `lock`, whatever path leads to it. */
function fileIdentity(lock: string): string | undefined {
  try {
    const stat = statSync(lock, { bigint: true });
    return `${stat.dev}:${stat.ino}`;
  } catch {
    return undefined;
  }
}

/** True when the file at `lock` is a lock this process holds. */
function heldHere(lock: string): boolean {
  if (held.has(lock)) return true;
  const identity = fileIdentity(lock);
  return identity !== undefined && [...held.values()].includes(identity);
}
// The takeover file this process holds, for the same reason.
const takeovers = new Set<string>();
let exitHook = false;

function ioReason(error: unknown): string {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT"
    ? "its directory does not exist"
    : code === "EACCES" || code === "EPERM" || code === "EROFS"
      ? "permission denied"
      : `cannot write the file (${code ?? "unknown error"})`;
}

/** The file that exists for the moment a process takes over a stale lock. */
export function takeoverPath(path: string): string {
  return `${lockPath(path)}.takeover`;
}

/** The process id a lock file names; undefined when it names none. */
function lockOwner(lock: string): number | "released" | undefined {
  let fd: number;
  try {
    // Not through a link, and without waiting: something that is not a
    // file (a named pipe) must not hold the start up.
    fd = openSync(
      lock,
      constants.O_RDONLY |
        ((constants.O_NOFOLLOW as number | undefined) ?? 0) |
        ((constants.O_NONBLOCK as number | undefined) ?? 0),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "released";
    return undefined;
  }
  let text: string;
  try {
    if (!fstatSync(fd).isFile()) return undefined;
    const buffer = Buffer.alloc(32);
    text = buffer.toString("utf8", 0, readSync(fd, buffer, 0, 32, 0));
  } catch {
    return undefined;
  } finally {
    closeSync(fd);
  }
  return /^[1-9][0-9]{0,9}\n?$/.test(text) ? Number(text) : undefined;
}

/**
 * True when the lock names a process that no longer holds it: one that has
 * ended, or this process, which does not hold it (in a container the server
 * is process 1 on every start).
 */
function isStale(
  owner: number | "released" | undefined,
  lock: string,
): owner is number {
  if (typeof owner !== "number") return false;
  // Its own id says nothing by itself: this process may hold that very
  // file, opened under another path.
  return owner === process.pid ? !heldHere(lock) : !isRunning(owner);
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
 * Removes a lock whose process is gone, one process at a time. Two that
 * start together both see the stale lock; if each removed it and made its
 * own, the second would remove the first one's new lock and both would hold
 * the store. So the lock is removed only by the process that holds the
 * takeover file, and only if it is still stale when looked at again there.
 * Whoever comes second finds the first one's lock, which is not stale.
 */
function removeStaleLock(path: string, lock: string): void {
  const takeover = takeoverPath(path);
  try {
    writeFileSync(takeover, `${process.pid}\n`, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST")
      throw new StoreError(
        "io",
        `cannot lock the store ${path}: ${ioReason(error)}`,
      );
    // It exists for well under a millisecond, and is never removed by
    // another process: guessing that it was left behind is the same race.
    throw new StoreError(
      "in-use",
      `the store ${path} is being opened by another instant-mcp process: try again. If no such process is running, delete ${takeover}`,
    );
  }
  takeovers.add(takeover);
  try {
    if (isStale(lockOwner(lock), lock)) rmSync(lock, { force: true });
  } finally {
    takeovers.delete(takeover);
    rmSync(takeover, { force: true });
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
  const openHere = () =>
    new StoreError(
      "in-use",
      `the store ${path} is already open in this process`,
    );
  if (held.has(lock)) throw openHere();
  let owner: number | undefined;
  for (const attempt of [1, 2]) {
    try {
      writeFileSync(lock, `${process.pid}\n`, { flag: "wx", mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST")
        throw lockFailure(path, error);
      const found = lockOwner(lock);
      // Released since the attempt above: try once more.
      if (found === "released") continue;
      owner = found;
      // The same file under another path: a linked directory, or another
      // spelling of the name.
      if (found === process.pid && heldHere(lock)) throw openHere();
      if (!isStale(found, lock) || attempt === 2) break;
      removeStaleLock(path, lock);
      continue;
    }
    held.set(lock, fileIdentity(lock) ?? "");
    if (!exitHook) {
      exitHook = true;
      process.on("exit", () => {
        for (const path of [...held.keys(), ...takeovers])
          rmSync(path, { force: true });
      });
    }
    return () => {
      if (!held.delete(lock)) return;
      try {
        // Tried again where a file that another process is reading at that
        // moment cannot be removed (Windows).
        rmSync(lock, { force: true, maxRetries: 10, retryDelay: 5 });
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

// Failures to make the lock file that may pass by themselves.
const busy = new WeakSet<StoreError>();

/**
 * The error for a lock file that could not be made. On Windows a file that
 * another process is removing at that moment cannot be made again until it
 * is gone, and the refusal reads as "permission denied", not as "exists":
 * that one is marked, so that a writer that waits for the lock tries again.
 */
export function lockFailure(
  path: string,
  error: unknown,
  platform: NodeJS.Platform = process.platform,
): StoreError {
  const failure = new StoreError(
    "io",
    `cannot lock the store ${path}: ${ioReason(error)}`,
  );
  const code = (error as NodeJS.ErrnoException).code;
  if (platform === "win32" && (code === "EPERM" || code === "EACCES"))
    busy.add(failure);
  return failure;
}

/** How long a writer that waits takes "permission denied" for a lock being removed. */
export const LOCK_BUSY_MS = 2_000;

/** How long a change waits for another process's change to finish. */
export const LOCK_WAIT_MS = 10_000;

/**
 * Takes the lock as {@link acquireStoreLock} does, and waits while another
 * holder has it, up to `waitMs`. For a store several processes write (a
 * server and a command beside it): each holds the lock for one change, which
 * is a few milliseconds, so the wait is short. A lock that is still held
 * when the time is up is the same `in-use` error.
 */
export async function acquireStoreLockWaiting(
  path: string,
  waitMs: number = LOCK_WAIT_MS,
  acquire: (path: string) => () => void = acquireStoreLock,
): Promise<() => void> {
  const started = Date.now();
  const deadline = started + waitMs;
  // A directory that really cannot be written says so after a moment, not
  // after the whole wait.
  const busyUntil = started + Math.min(waitMs, LOCK_BUSY_MS);
  for (let pause = 2; ; pause = Math.min(pause * 2, 50)) {
    try {
      return acquire(path);
    } catch (error) {
      if (!(error instanceof StoreError)) throw error;
      const until =
        error.code === "in-use" ? deadline : busy.has(error) ? busyUntil : 0;
      if (Date.now() >= until) throw error;
    }
    // Not the same pause for two that wait: they would meet again.
    await new Promise((resolve) =>
      setTimeout(resolve, pause + Math.random() * pause),
    );
  }
}
