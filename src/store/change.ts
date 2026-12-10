import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { open, rename, rm } from "node:fs/promises";

/**
 * The file beside the store that holds its change counter: a number every
 * write raises. A process that keeps a copy of the store in memory compares
 * it before it answers from the copy, and reads the store again when it has
 * moved. That is how a server sees what a command run beside it did. See
 * specs/183-per-person-store.
 */
export function changePath(path: string): string {
  return `${path}.change`;
}

/**
 * Runs a file operation, and on Windows runs it again when the file is busy.
 * There a file that another process has open for a moment (a reader of a
 * shared store, a virus scanner) can refuse to be replaced or opened, with
 * EPERM, EACCES or EBUSY, where other systems let both go on. Elsewhere the
 * operation runs once.
 */
export async function whenNotBusy<T>(
  operation: () => Promise<T>,
  platform: NodeJS.Platform = process.platform,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (
        platform !== "win32" ||
        attempt === 8 ||
        (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY")
      )
        throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 5));
    }
  }
}

// Fifteen digits: every such number is a safe integer.
const COUNTER = /^(0|[1-9][0-9]{0,14})\n?$/;

/**
 * The counter, or undefined when there is no file or it holds no counter.
 * Undefined never equals a counter that was seen, so a reader that gets it
 * reads the store again.
 */
export async function readChangeCounter(
  path: string,
): Promise<number | undefined> {
  let handle;
  try {
    handle = await open(
      changePath(path),
      constants.O_RDONLY |
        ((constants.O_NOFOLLOW as number | undefined) ?? 0) |
        ((constants.O_NONBLOCK as number | undefined) ?? 0),
    );
  } catch {
    return undefined;
  }
  try {
    const buffer = Buffer.alloc(32);
    const { bytesRead } = await handle.read(buffer, 0, 32, 0);
    const text = buffer.toString("utf8", 0, bytesRead);
    return COUNTER.test(text) ? Number(text) : undefined;
  } catch {
    return undefined;
  } finally {
    await handle.close();
  }
}

/**
 * Replaces the counter, by rename: a reader sees the old number or the new
 * one. Called while holding the store's lock, before the store file itself
 * is replaced with the same number in it. A process that holds a copy of
 * the store therefore sees the counter move before the file does, and one
 * that reads in between finds a file that does not carry the counter's
 * number, and does not keep what it read.
 */
export async function writeChangeCounter(
  path: string,
  counter: number,
): Promise<void> {
  const target = changePath(path);
  const temporary = `${target}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(`${counter}\n`, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await whenNotBusy(() => rename(temporary, target));
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}
