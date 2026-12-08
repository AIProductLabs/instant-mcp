import { appendFileSync, renameSync, statSync } from "node:fs";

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

/**
 * Appends log lines to a file and rotates it by size: a line that would take
 * the file past `maxBytes` moves the file to `<path>.1` first, replacing the
 * previous one, so the two together stay near twice `maxBytes`.
 *
 * Writes are synchronous: a line is a few hundred bytes, and a line that was
 * logged is in the file even when the process is killed right after. The
 * size is read from the file on every write, so several servers started
 * from one client entry can share a file.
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
    } catch (error) {
      throw new LogFileError(reason(error));
    }
  }

  write(line: string): void {
    try {
      const size = this.#size();
      if (size > 0 && size + Buffer.byteLength(line) > this.#maxBytes)
        renameSync(this.#path, rotatedPath(this.#path));
      appendFileSync(this.#path, line, { mode: 0o600 });
    } catch (error) {
      if (this.#failed) return;
      this.#failed = true;
      this.#onError(reason(error));
    }
  }

  #size(): number {
    try {
      return statSync(this.#path).size;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
      throw error;
    }
  }
}
