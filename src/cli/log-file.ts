import {
  appendFileSync,
  closeSync,
  openSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";

/** Size at which the log file is rotated when `--log-max-bytes` is not given. */
export const DEFAULT_LOG_MAX_BYTES = 10 * 1024 * 1024;
export const MIN_LOG_MAX_BYTES = 1024;
export const MAX_LOG_MAX_BYTES = 1024 * 1024 * 1024;

/** The log file cannot be written. The message has no path and no content. */
export class LogFileError extends Error {
  override readonly name = "LogFileError";
}

function reason(error: unknown): string {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT"
    ? "its directory does not exist"
    : code === "EACCES" || code === "EPERM"
      ? "permission denied"
      : code === "EISDIR"
        ? "the path is a directory"
        : code === "ENOSPC"
          ? "no space left on the device"
          : `cannot write the file (${code ?? "unknown error"})`;
}

/** The file a full log is moved to. One is kept; the one before it is replaced. */
export function rotatedPath(path: string): string {
  return `${path}.1`;
}

/** The file that exists while one process is rotating the log. */
export function lockPath(path: string): string {
  return `${path}.lock`;
}

/**
 * How old a lock must be before it is taken to be left by a process that
 * was killed while rotating. Rotating takes well under a millisecond.
 */
export const STALE_LOCK_MS = 30_000;

function sizeOf(path: string): number {
  try {
    return statSync(path).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
}

function isFull(path: string, maxBytes: number, lineBytes: number): boolean {
  const size = sizeOf(path);
  return size > 0 && size + lineBytes > maxBytes;
}

/** Creates the lock file. False when another process holds it. */
function acquire(lock: string): boolean {
  for (const attempt of [1, 2]) {
    try {
      closeSync(openSync(lock, "wx", 0o600));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    if (attempt === 2) break;
    let age: number;
    try {
      age = Date.now() - statSync(lock).mtimeMs;
    } catch (error) {
      // Released since the attempt above: try once more.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    if (age < STALE_LOCK_MS) break;
    rmSync(lock, { force: true });
  }
  return false;
}

/**
 * Moves the log to `<path>.1` if a line of `lineBytes` would take it past
 * `maxBytes`. Servers sharing the file do this one at a time, and each reads
 * the size again once it is its turn: a server that saw a full file just
 * before another one rotated it finds the new, short file and leaves it
 * alone, where it would otherwise move that over the full one and lose it.
 *
 * When another server is rotating right now, this one does not wait: its
 * line goes to whichever file the path names, and nothing is lost.
 */
export function rotateIfFull(
  path: string,
  maxBytes: number,
  lineBytes: number,
): void {
  const lock = lockPath(path);
  if (!acquire(lock)) return;
  try {
    if (isFull(path, maxBytes, lineBytes)) renameSync(path, rotatedPath(path));
  } finally {
    rmSync(lock, { force: true });
  }
}

/**
 * Appends log lines to a file and rotates it by size: a line that would take
 * the file past `maxBytes` moves the file to `<path>.1` first, replacing the
 * previous one, so the two together stay near twice `maxBytes`.
 *
 * Writes are synchronous: a line is a few hundred bytes, and a line that was
 * logged is in the file even when the process is killed right after. The
 * size is read from the file on every write and rotation is serialized with
 * a lock file (see {@link rotateIfFull}), so several servers started from
 * one client entry can share a file. With several writers the file can pass
 * `maxBytes` by the lines written while one of them was rotating.
 */
export class RotatingLogFile {
  readonly #path: string;
  readonly #maxBytes: number;
  readonly #onError: (reason: string) => void;
  #failed = false;

  /**
   * Throws {@link LogFileError} when the file cannot be created or appended
   * to. `onError` is told once if a later write fails; the server goes on.
   */
  constructor(
    path: string,
    maxBytes: number,
    onError: (reason: string) => void,
  ) {
    this.#path = path;
    this.#maxBytes = maxBytes;
    this.#onError = onError;
    try {
      // The paths in a log can contain identifiers: readable by the owner only.
      appendFileSync(path, "", { mode: 0o600 });
      // Windows opens a directory and appends no bytes to it without an
      // error; the first line would then fail, after the server had started.
      if (statSync(path).isDirectory())
        throw Object.assign(new Error("a directory"), { code: "EISDIR" });
    } catch (error) {
      throw new LogFileError(reason(error));
    }
  }

  write(line: string): void {
    try {
      const bytes = Buffer.byteLength(line);
      // Checked without the lock first: nearly every write finds room.
      if (isFull(this.#path, this.#maxBytes, bytes))
        rotateIfFull(this.#path, this.#maxBytes, bytes);
      appendFileSync(this.#path, line, { mode: 0o600 });
    } catch (error) {
      if (this.#failed) return;
      this.#failed = true;
      this.#onError(reason(error));
    }
  }
}
