// Opening the person's browser for `instant-mcp auth login`
// (specs/316-account-refresh-token).
import { spawn } from "node:child_process";

/** A program that still runs after this long has taken the address. */
const STARTED_MS = 3_000;

type Env = Readonly<Record<string, string | undefined>>;

/** The system's own program for an address, or none where there is no desktop. */
function opener(
  url: string,
  platform: NodeJS.Platform,
  env: Env,
): readonly [string, ...string[]] | undefined {
  if (platform === "darwin") return ["/usr/bin/open", url];
  if (platform === "win32") {
    // Not `start`, which is a word of the shell and reads & in an address.
    const root = env["SystemRoot"] ?? env["SYSTEMROOT"] ?? "C:\\Windows";
    return [
      `${root}\\System32\\rundll32.exe`,
      "url.dll,FileProtocolHandler",
      url,
    ];
  }
  // Without a display xdg-open may start a browser for a terminal, unseen.
  return env["DISPLAY"] || env["WAYLAND_DISPLAY"]
    ? ["xdg-open", url]
    : undefined;
}

/**
 * Opens an http(s) address in the default browser: the address is one
 * argument, and no shell reads it. Resolves to whether a program took it.
 * `env` is what that program is started with.
 */
export async function openBrowser(
  url: string,
  env: Env = process.env,
  platform: NodeJS.Platform = process.platform,
  startedMs = STARTED_MS,
): Promise<boolean> {
  if (!/^https?:\/\//.test(url)) return false;
  const command = opener(url, platform, env);
  if (command === undefined) return false;
  const [file, ...args] = command;
  return new Promise((resolve) => {
    const child = spawn(file, args, {
      env: { ...env },
      stdio: "ignore",
      detached: true,
      shell: false,
    });
    const timer = setTimeout(() => resolve(true), startedMs);
    const done = (opened: boolean) => {
      clearTimeout(timer);
      resolve(opened);
    };
    child.once("error", () => done(false));
    child.once("exit", (code) => done(code === 0));
    // The browser outlives this command.
    child.unref();
  });
}
