import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { CommandResult } from "../src/cli/install.js";
import { run, type CliDeps, type CliIo } from "../src/cli/run.js";
import { readVersion } from "../src/cli/version.js";
import {
  cmdSpecialCharacter,
  parseClientDocument,
  quoteArg,
  serverNameFromTitle,
  withEntry,
} from "../src/install/index.js";

const PETSTORE = resolve(__dirname, "openapi/fixtures/petstore.yaml");
const SECRET = "s3cret-token-value-0123456789";
const NOW = new Date("2026-12-06T10:20:30.456Z");
const STAMP = "20261206T102030Z";

function capture(): CliIo & { out: string; err: string } {
  const io = {
    out: "",
    err: "",
    stdout: (text: string) => {
      io.out += text;
    },
    stderr: (text: string) => {
      io.err += text;
    },
  };
  return io;
}

const dirs: string[] = [];
function tempDir(): string {
  // The path as `install` prints it: it resolves links in a client's file,
  // which on Windows also writes a short name (RUNNER~1) out in full.
  const dir = realpathSync.native(
    mkdtempSync(join(tmpdir(), "instant-mcp-install-")),
  );
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

const PLAIN = `
version: 1
api:
  openapi: ${JSON.stringify(PETSTORE)}
  baseUrl: https://api.example.com/v1
operations:
  listPets:
`;
const WITH_TOKEN = `${PLAIN}credentials:
  type: bearer
  env: PETSTORE_TOKEN
`;

/**
 * A made-up user: a home directory, an empty PATH and a configuration, all
 * in temporary directories. Nothing here can reach a real client's files.
 */
function setup(
  options: {
    platform?: NodeJS.Platform;
    config?: string;
    env?: Record<string, string>;
  } = {},
) {
  const root = tempDir();
  const home = join(root, "home");
  const bin = join(root, "bin");
  mkdirSync(home);
  mkdirSync(bin);
  const config = join(root, "instant-mcp.yaml");
  writeFileSync(config, options.config ?? PLAIN);
  const platform = options.platform ?? "linux";
  const calls: { file: string; args: readonly string[] }[] = [];
  const results: CommandResult[] = [];
  const deps: CliDeps = {
    platform,
    home,
    env: {
      PATH: bin,
      ...(platform === "win32" && {
        APPDATA: join(home, "AppData", "Roaming"),
      }),
      ...options.env,
    },
    cwd: root,
    now: () => NOW,
    exec: (file, args) => {
      calls.push({ file, args });
      return Promise.resolve(
        results.shift() ?? { code: 0, stdout: "", stderr: "" },
      );
    },
  };
  const claudeDesktop = {
    darwin: join(home, "Library", "Application Support", "Claude"),
    win32: join(home, "AppData", "Roaming", "Claude"),
    linux: join(home, ".config", "Claude"),
  }[platform as "darwin" | "win32" | "linux"];
  return {
    root,
    home,
    bin,
    config,
    deps,
    calls,
    results,
    desktopFile: join(claudeDesktop, "claude_desktop_config.json"),
    async cli(...argv: string[]) {
      const io = capture();
      const code = await run(argv, io, deps);
      return { code, out: io.out, err: io.err };
    },
  };
}

function writeClientFile(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

// Parsed JSON that a test reads a few levels into; a wrong shape fails the
// assertion that reads it.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ClientJson = Record<string, any>;

function json(path: string): ClientJson {
  return JSON.parse(readFileSync(path, "utf8")) as ClientJson;
}

const EXISTING = {
  globalShortcut: "Ctrl+Space",
  mcpServers: {
    other: { command: "node", args: ["/srv/other.js"], env: { KEY: "abc" } },
    constructor: { command: "x", args: [] },
  },
  preferences: { nested: [1, 2.5, null, { a: "b" }] },
};

function serveArgs(config: string): string[] {
  return ["-y", `instant-mcp@${readVersion()}`, "serve", "--config", config];
}

describe("install claude-desktop", () => {
  for (const platform of ["darwin", "linux", "win32"] as const) {
    it(`adds the entry to the right file on ${platform}, keeps the rest, and makes a backup`, async () => {
      const t = setup({ platform });
      const before = JSON.stringify(EXISTING, null, 2) + "\n";
      writeClientFile(t.desktopFile, before);

      const result = await t.cli(
        "install",
        "claude-desktop",
        "--config",
        "instant-mcp.yaml",
        "--name",
        "weather",
      );
      expect(result.err).toBe("");
      expect(result.code).toBe(0);

      const after = json(t.desktopFile);
      expect(after["mcpServers"]["weather"]).toEqual(
        platform === "win32"
          ? { command: "cmd", args: ["/c", "npx", ...serveArgs(t.config)] }
          : { command: "npx", args: serveArgs(t.config) },
      );
      // Every other entry is unchanged after re-serialization, in order.
      delete after["mcpServers"]["weather"];
      expect(JSON.stringify(after)).toBe(JSON.stringify(EXISTING));

      const backup = `${t.desktopFile}.${STAMP}.bak`;
      expect(readFileSync(backup, "utf8")).toBe(before);
      expect(result.out).toContain(t.desktopFile);
      expect(result.out).toContain(backup);
      expect(result.out).toContain("Quit Claude Desktop");
    });
  }

  it("uses XDG_CONFIG_HOME on Linux", async () => {
    const t = setup();
    const xdg = join(t.root, "xdg");
    const deps = { ...t.deps, env: { ...t.deps.env, XDG_CONFIG_HOME: xdg } };
    const io = capture();
    expect(
      await run(
        ["install", "claude-desktop", "--config", t.config, "--name", "a"],
        io,
        deps,
      ),
    ).toBe(0);
    expect(
      json(join(xdg, "Claude", "claude_desktop_config.json"))["mcpServers"],
    ).toHaveProperty("a");
  });

  it("creates the file, readable by its owner only, when there is none", async () => {
    const t = setup();
    const result = await t.cli(
      "install",
      "claude-desktop",
      "--config",
      t.config,
      "--name",
      "weather",
    );
    expect(result.code).toBe(0);
    expect(Object.keys(json(t.desktopFile))).toEqual(["mcpServers"]);
    expect(readdirSync(dirname(t.desktopFile))).toEqual([
      "claude_desktop_config.json",
    ]);
    expect(result.out).not.toContain("Backup");
    expect(result.out).toContain("did not exist and was created");
    if (process.platform !== "win32")
      expect(statSync(t.desktopFile).mode & 0o777).toBe(0o600);
  });

  it("treats an empty file as an empty configuration", async () => {
    const t = setup();
    writeClientFile(t.desktopFile, "");
    expect(
      (await t.cli("install", "claude-desktop", "--config", t.config)).code,
    ).toBe(0);
    expect(Object.keys(json(t.desktopFile)["mcpServers"])).toHaveLength(1);
  });

  it("names the server after the API's title by default", async () => {
    const t = setup();
    const result = await t.cli(
      "install",
      "claude-desktop",
      "--config",
      t.config,
    );
    expect(result.code).toBe(0);
    expect(Object.keys(json(t.desktopFile)["mcpServers"])).toEqual([
      "petstore",
    ]);
  });

  it("fails the second time without --force and changes nothing", async () => {
    const t = setup();
    const args = [
      "install",
      "claude-desktop",
      "--config",
      t.config,
      "--name",
      "weather",
    ];
    expect((await t.cli(...args)).code).toBe(0);
    const first = readFileSync(t.desktopFile, "utf8");
    const files = readdirSync(dirname(t.desktopFile));

    const second = await t.cli(...args);
    expect(second.code).toBe(1);
    expect(second.err).toContain('already has a server named "weather"');
    expect(second.err).toContain(t.desktopFile);
    expect(second.err).toContain("--force");
    expect(readFileSync(t.desktopFile, "utf8")).toBe(first);
    expect(readdirSync(dirname(t.desktopFile))).toEqual(files);
  });

  it("replaces the entry with --force, in place, after a backup", async () => {
    const t = setup();
    writeClientFile(
      t.desktopFile,
      JSON.stringify({
        mcpServers: { weather: { command: "old" }, other: { command: "b" } },
      }),
    );
    const result = await t.cli(
      "install",
      "claude-desktop",
      "--config",
      t.config,
      "--name",
      "weather",
      "--force",
    );
    expect(result.code).toBe(0);
    const servers = json(t.desktopFile)["mcpServers"];
    expect(Object.keys(servers)).toEqual(["weather", "other"]);
    expect(servers["weather"]["command"]).toBe("npx");
    expect(servers["other"]).toEqual({ command: "b" });
    expect(existsSync(`${t.desktopFile}.${STAMP}.bak`)).toBe(true);
  });

  it("never writes over an earlier backup", async () => {
    const t = setup();
    writeClientFile(t.desktopFile, "{}");
    writeFileSync(`${t.desktopFile}.${STAMP}.bak`, "earlier");
    const result = await t.cli(
      "install",
      "claude-desktop",
      "--config",
      t.config,
    );
    expect(result.code).toBe(0);
    expect(readFileSync(`${t.desktopFile}.${STAMP}.bak`, "utf8")).toBe(
      "earlier",
    );
    expect(readFileSync(`${t.desktopFile}.${STAMP}-1.bak`, "utf8")).toBe("{}");
  });

  it("leaves a file that is not valid JSON untouched and names it", async () => {
    const t = setup();
    const broken = `{ "mcpServers": { "a": {} }, // ${SECRET}\n`;
    writeClientFile(t.desktopFile, broken);
    const result = await t.cli(
      "install",
      "claude-desktop",
      "--config",
      t.config,
    );
    expect(result.code).toBe(1);
    expect(result.err).toContain(t.desktopFile);
    expect(result.err).toContain("is not valid JSON");
    expect(result.err).not.toContain(SECRET);
    expect(readFileSync(t.desktopFile, "utf8")).toBe(broken);
    expect(readdirSync(dirname(t.desktopFile))).toHaveLength(1);
  });

  it.each([
    ["[]", "does not contain a JSON object"],
    ['{"mcpServers": []}', 'has a "mcpServers" field that is not an object'],
  ])("leaves %s untouched", async (text, message) => {
    const t = setup();
    writeClientFile(t.desktopFile, text);
    const result = await t.cli(
      "install",
      "claude-desktop",
      "--config",
      t.config,
    );
    expect(result.code).toBe(1);
    expect(result.err).toContain(message);
    expect(readFileSync(t.desktopFile, "utf8")).toBe(text);
    expect(readdirSync(dirname(t.desktopFile))).toHaveLength(1);
  });

  it("writes nothing with --dry-run", async () => {
    const t = setup();
    const before = JSON.stringify(EXISTING);
    writeClientFile(t.desktopFile, before);
    const result = await t.cli(
      "install",
      "claude-desktop",
      "--config",
      t.config,
      "--name",
      "weather",
      "--dry-run",
    );
    expect(result.code).toBe(0);
    expect(result.out).toContain("nothing was written");
    expect(result.out).toContain(t.desktopFile);
    expect(result.out).toContain('"weather"');
    expect(result.out).toContain(`instant-mcp@${readVersion()}`);
    expect(readFileSync(t.desktopFile, "utf8")).toBe(before);
    expect(readdirSync(dirname(t.desktopFile))).toHaveLength(1);
  });

  it("creates no directory with --dry-run", async () => {
    const t = setup();
    expect(
      (
        await t.cli(
          "install",
          "claude-desktop",
          "--config",
          t.config,
          "--dry-run",
        )
      ).code,
    ).toBe(0);
    expect(readdirSync(t.home)).toEqual([]);
  });

  it("keeps the file's indentation and writes through a symbolic link", async () => {
    const t = setup();
    const real = join(t.root, "dotfiles", "claude.json");
    writeClientFile(real, JSON.stringify({ a: 1 }, null, 4));
    mkdirSync(dirname(t.desktopFile), { recursive: true });
    symlinkSync(real, t.desktopFile);
    const result = await t.cli(
      "install",
      "claude-desktop",
      "--config",
      t.config,
    );
    expect(result.code).toBe(0);
    expect(readFileSync(real, "utf8")).toMatch(/^\{\n {4}"a": 1,\n {4}"mcp/);
    expect(readFileSync(real, "utf8").endsWith("}")).toBe(true);
    expect(readFileSync(t.desktopFile, "utf8")).toBe(
      readFileSync(real, "utf8"),
    );
    expect(existsSync(`${real}.${STAMP}.bak`)).toBe(true);
  });

  it("stops before touching the client when the configuration is invalid", async () => {
    const t = setup({ config: "version: 1\n" });
    writeClientFile(t.desktopFile, "{}");
    const result = await t.cli(
      "install",
      "claude-desktop",
      "--config",
      t.config,
    );
    expect(result.code).toBe(1);
    expect(result.err).toContain("instant-mcp install:");
    expect(readFileSync(t.desktopFile, "utf8")).toBe("{}");
  });

  it("adds --transport stdio when the configuration serves over http", async () => {
    const t = setup({ config: `${PLAIN}server:\n  transport: http\n` });
    expect(
      (
        await t.cli(
          "install",
          "claude-desktop",
          "--config",
          t.config,
          "--name",
          "a",
        )
      ).code,
    ).toBe(0);
    expect(json(t.desktopFile)["mcpServers"]["a"]["args"]).toEqual([
      ...serveArgs(t.config),
      "--transport",
      "stdio",
    ]);
  });
});

describe("install on Windows: characters cmd does not pass on", () => {
  function setupAt(platform: NodeJS.Platform, dir: string) {
    const t = setup({ platform });
    mkdirSync(join(t.root, dir));
    const config = join(t.root, dir, "instant-mcp.yaml");
    writeFileSync(config, PLAIN);
    return { t, config };
  }

  it.each(
    ["a&b", "a|b", "a>b", "a^b", "%PATH%", "a!b", "a b&calc"].filter(
      // Windows does not allow these in a file name, so no configuration can
      // be at such a path there. The rule itself is checked below.
      (dir) => process.platform !== "win32" || !/[|<>]/.test(dir),
    ),
  )("refuses a configuration path with %s and writes nothing", async (dir) => {
    const { t, config } = setupAt("win32", dir);
    writeClientFile(t.desktopFile, "{}");
    for (const client of ["claude-desktop", "cursor", "vscode"]) {
      const result = await t.cli("install", client, "--config", config);
      expect(result.code).toBe(1);
      expect(result.err).toContain("Windows command interpreter");
      expect(result.err).toContain(config);
      expect(result.err).toContain("nothing was changed");
      expect(result.out).toBe("");
    }
    expect(readFileSync(t.desktopFile, "utf8")).toBe("{}");
    expect(readdirSync(dirname(t.desktopFile))).toHaveLength(1);
    expect(existsSync(join(t.home, ".cursor"))).toBe(false);
  });

  it("neither runs nor prints a claude command for such a path", async () => {
    const { t, config } = setupAt("win32", "a&b");
    writeFileSync(join(t.bin, "claude.exe"), "");
    for (const extra of [[], ["--dry-run"]]) {
      const result = await t.cli(
        "install",
        "claude-code",
        "--config",
        config,
        ...extra,
      );
      expect(result.code).toBe(1);
      expect(result.out).toBe("");
    }
    expect(t.calls).toEqual([]);
  });

  it("accepts spaces and parentheses, which cmd passes on", async () => {
    const { t, config } = setupAt("win32", "Program Files (x86)");
    const result = await t.cli(
      "install",
      "claude-desktop",
      "--config",
      config,
      "--name",
      "a",
    );
    expect(result.code).toBe(0);
    expect(json(t.desktopFile)["mcpServers"]["a"]["args"]).toEqual([
      "/c",
      "npx",
      ...serveArgs(config),
    ]);
  });

  it("accepts the same path where the entry does not run through cmd", async () => {
    const { t, config } = setupAt("linux", "a&b %x% !");
    const result = await t.cli(
      "install",
      "claude-desktop",
      "--config",
      config,
      "--name",
      "a",
    );
    expect(result.code).toBe(0);
    expect(json(t.desktopFile)["mcpServers"]["a"]).toEqual({
      command: "npx",
      args: serveArgs(config),
    });
  });

  it("names the character", () => {
    expect(cmdSpecialCharacter("C:\\work\\a&b\\config.yaml")).toBe("&");
    // Every character cmd changes, without a file at such a path.
    for (const character of ["&", "|", "<", ">", "^", "%", "!", '"'])
      expect(cmdSpecialCharacter(`C:\\work\\a${character}b`)).toBe(character);
    expect(cmdSpecialCharacter("C:\\Users\\me (x)\\config.yaml")).toBe(
      undefined,
    );
  });
});

describe("install: credentials", () => {
  it("writes an empty placeholder, not the value, and says what to fill in", async () => {
    const t = setup({ config: WITH_TOKEN, env: { PETSTORE_TOKEN: SECRET } });
    const result = await t.cli(
      "install",
      "claude-desktop",
      "--config",
      t.config,
      "--name",
      "pets",
    );
    expect(result.code).toBe(0);
    expect(readFileSync(t.desktopFile, "utf8")).not.toContain(SECRET);
    expect(json(t.desktopFile)["mcpServers"]["pets"]["env"]).toEqual({
      PETSTORE_TOKEN: "",
    });
    expect(result.out).toContain("PETSTORE_TOKEN");
    expect(result.out).toContain("--copy-env");
    expect(result.out + result.err).not.toContain(SECRET);
  });

  it("does not need the variable to be set", async () => {
    const t = setup({ config: WITH_TOKEN });
    expect(
      (await t.cli("install", "cursor", "--config", t.config, "--name", "pets"))
        .code,
    ).toBe(0);
  });

  it("copies the value only with --copy-env, and never prints it", async () => {
    const t = setup({ config: WITH_TOKEN, env: { PETSTORE_TOKEN: SECRET } });
    const dry = await t.cli(
      "install",
      "claude-desktop",
      "--config",
      t.config,
      "--name",
      "pets",
      "--copy-env",
      "--dry-run",
    );
    expect(dry.out).toContain("<value of PETSTORE_TOKEN>");
    expect(dry.out).not.toContain(SECRET);
    expect(existsSync(t.desktopFile)).toBe(false);

    const result = await t.cli(
      "install",
      "claude-desktop",
      "--config",
      t.config,
      "--name",
      "pets",
      "--copy-env",
    );
    expect(result.code).toBe(0);
    expect(json(t.desktopFile)["mcpServers"]["pets"]["env"]).toEqual({
      PETSTORE_TOKEN: SECRET,
    });
    expect(result.out).toContain("plain text");
    expect(result.out + result.err).not.toContain(SECRET);
  });

  it("fails with --copy-env when the variable is not set", async () => {
    const t = setup({ config: WITH_TOKEN });
    const result = await t.cli(
      "install",
      "claude-desktop",
      "--config",
      t.config,
      "--copy-env",
    );
    expect(result.code).toBe(1);
    expect(result.err).toContain("PETSTORE_TOKEN is not set");
    expect(existsSync(t.desktopFile)).toBe(false);
  });
});

describe("install cursor and vscode", () => {
  it("writes ~/.cursor/mcp.json", async () => {
    const t = setup({ platform: "darwin" });
    expect(
      (await t.cli("install", "cursor", "--config", t.config, "--name", "a"))
        .code,
    ).toBe(0);
    expect(json(join(t.home, ".cursor", "mcp.json"))).toEqual({
      mcpServers: { a: { command: "npx", args: serveArgs(t.config) } },
    });
  });

  it.each([
    ["darwin", ["Library", "Application Support", "Code", "User"]],
    ["linux", [".config", "Code", "User"]],
    ["win32", ["AppData", "Roaming", "Code", "User"]],
  ] as const)("writes VS Code's user mcp.json on %s", async (platform, dir) => {
    const t = setup({ platform, config: WITH_TOKEN });
    const result = await t.cli(
      "install",
      "vscode",
      "--config",
      t.config,
      "--name",
      "a",
    );
    expect(result.code).toBe(0);
    const entry = json(join(t.home, ...dir, "mcp.json"))["servers"]["a"];
    expect(entry["type"]).toBe("stdio");
    expect(entry["command"]).toBe(platform === "win32" ? "cmd" : "npx");
    expect(entry["env"]).toEqual({ PETSTORE_TOKEN: "" });
    expect(result.out).toContain("No restart is needed");
  });
});

/**
 * The platform to give `install` when it has to find `claude` on PATH. The
 * directory is one of this machine's, and on Windows its path has the ":"
 * that separates the entries of a POSIX PATH, so there the tests that run
 * `claude` are for Windows, with `claude.exe`.
 */
const HOST: NodeJS.Platform = process.platform === "win32" ? "win32" : "linux";

/** Puts a `claude` that `install` can start in the directory on PATH. */
function withClaude(t: ReturnType<typeof setup>): string {
  // Named as `install` finds it on Windows: with an extension from PATHEXT.
  const path = join(t.bin, HOST === "win32" ? "claude.EXE" : "claude");
  writeFileSync(path, "#!/bin/sh\nexit 1\n");
  chmodSync(path, 0o755);
  return path;
}

/** The command a client starts the server with on {@link HOST}. */
function launch(config: string): string[] {
  return HOST === "win32"
    ? ["cmd", "/c", "npx", ...serveArgs(config)]
    : ["npx", ...serveArgs(config)];
}

describe("install claude-code", () => {
  it("runs 'claude mcp add' when claude is on PATH", async () => {
    const t = setup({ platform: HOST });
    const claude = withClaude(t);
    const result = await t.cli(
      "install",
      "claude-code",
      "--config",
      t.config,
      "--name",
      "weather",
    );
    expect(result.code).toBe(0);
    expect(t.calls).toEqual([
      {
        file: claude,
        args: ["mcp", "add", "weather", "--", ...launch(t.config)],
      },
    ]);
    expect(result.out).toContain(
      `claude mcp add weather -- ${launch(t.config).slice(0, -4).join(" ")}`,
    );
  });

  it("prints the command when claude is not found", async () => {
    const t = setup();
    const result = await t.cli(
      "install",
      "claude-code",
      "--config",
      t.config,
      "--name",
      "weather",
    );
    expect(result.code).toBe(0);
    expect(t.calls).toEqual([]);
    expect(result.out).toContain("not found on PATH");
    expect(result.out).toContain(
      `claude mcp add weather -- npx -y instant-mcp@${readVersion()} serve --config ${quoteArg(t.config, "linux")}`,
    );
  });

  it("prints and does not run with --dry-run", async () => {
    const t = setup();
    withClaude(t);
    const result = await t.cli(
      "install",
      "claude-code",
      "--config",
      t.config,
      "--dry-run",
    );
    expect(result.code).toBe(0);
    expect(t.calls).toEqual([]);
    expect(result.out).toContain("claude mcp add petstore --");
  });

  it("does not run with an unfilled credential; prints what to fill in", async () => {
    const t = setup({ config: WITH_TOKEN, env: { PETSTORE_TOKEN: SECRET } });
    withClaude(t);
    const result = await t.cli(
      "install",
      "claude-code",
      "--config",
      t.config,
      "--name",
      "pets",
    );
    expect(result.code).toBe(0);
    expect(t.calls).toEqual([]);
    expect(result.out).toContain(
      "claude mcp add pets -e 'PETSTORE_TOKEN=<value of PETSTORE_TOKEN>' -- npx",
    );
    expect(result.out).not.toContain(SECRET);
  });

  it("passes the value with --copy-env and keeps it out of the output", async () => {
    const t = setup({
      platform: HOST,
      config: WITH_TOKEN,
      env: { PETSTORE_TOKEN: SECRET },
    });
    withClaude(t);
    t.results.push({ code: 1, stdout: "", stderr: `bad env ${SECRET}` });
    const failed = await t.cli(
      "install",
      "claude-code",
      "--config",
      t.config,
      "--name",
      "pets",
      "--copy-env",
    );
    expect(failed.code).toBe(1);
    expect(failed.err).toContain("exit code 1");
    expect(t.calls[0]?.args.slice(0, 5)).toEqual([
      "mcp",
      "add",
      "pets",
      "-e",
      `PETSTORE_TOKEN=${SECRET}`,
    ]);
    expect(failed.out + failed.err).not.toContain(SECRET);

    const ok = await t.cli(
      "install",
      "claude-code",
      "--config",
      t.config,
      "--name",
      "pets",
      "--copy-env",
    );
    expect(ok.code).toBe(0);
    expect(ok.out + ok.err).not.toContain(SECRET);
  });

  it("removes the old entry first with --force", async () => {
    const t = setup({ platform: HOST });
    withClaude(t);
    const result = await t.cli(
      "install",
      "claude-code",
      "--config",
      t.config,
      "--name",
      "weather",
      "--force",
    );
    expect(result.code).toBe(0);
    expect(t.calls.map((call) => call.args.slice(0, 3))).toEqual([
      ["mcp", "remove", "weather"],
      ["mcp", "add", "weather"],
    ]);
  });

  it("prints the command for a Windows script it cannot start", async () => {
    const t = setup({ platform: "win32" });
    writeFileSync(join(t.bin, "claude.CMD"), "");
    const deps = {
      ...t.deps,
      env: { ...t.deps.env, PATH: `${join(t.root, "none")};${t.bin}` },
    };
    const io = capture();
    expect(
      await run(
        ["install", "claude-code", "--config", t.config, "--name", "a"],
        io,
        deps,
      ),
    ).toBe(0);
    expect(t.calls).toEqual([]);
    expect(io.out).toContain("claude mcp add a -- cmd /c npx -y");
  });
});

describe("uninstall", () => {
  it("removes only the entry, after a backup", async () => {
    const t = setup();
    const before = JSON.stringify(EXISTING, null, 2);
    writeClientFile(t.desktopFile, before);
    const result = await t.cli(
      "uninstall",
      "claude-desktop",
      "--name",
      "other",
    );
    expect(result.code).toBe(0);
    const expected = structuredClone(EXISTING) as ClientJson;
    delete expected["mcpServers"]["other"];
    expect(readFileSync(t.desktopFile, "utf8")).toBe(
      JSON.stringify(expected, null, 2),
    );
    expect(readFileSync(`${t.desktopFile}.${STAMP}.bak`, "utf8")).toBe(before);
    expect(result.out).toContain("Backup");
  });

  it("fails when the entry or the file is not there, and changes nothing", async () => {
    const t = setup();
    const missing = await t.cli("uninstall", "cursor", "--name", "nope");
    expect(missing.code).toBe(1);
    expect(missing.err).toContain('has no server named "nope"');
    expect(readdirSync(t.home)).toEqual([]);

    writeClientFile(t.desktopFile, "{}");
    // An inherited name is not an entry.
    const inherited = await t.cli(
      "uninstall",
      "claude-desktop",
      "--name",
      "toString",
    );
    expect(inherited.code).toBe(1);
    expect(readdirSync(dirname(t.desktopFile))).toHaveLength(1);
  });

  it("writes nothing with --dry-run", async () => {
    const t = setup();
    const before = JSON.stringify(EXISTING);
    writeClientFile(t.desktopFile, before);
    const result = await t.cli(
      "uninstall",
      "claude-desktop",
      "--name",
      "other",
      "--dry-run",
    );
    expect(result.code).toBe(0);
    expect(readFileSync(t.desktopFile, "utf8")).toBe(before);
    expect(readdirSync(dirname(t.desktopFile))).toHaveLength(1);
  });

  it("leaves a file that is not valid JSON untouched", async () => {
    const t = setup();
    writeClientFile(t.desktopFile, "{");
    const result = await t.cli("uninstall", "claude-desktop", "--name", "a");
    expect(result.code).toBe(1);
    expect(result.err).toContain(t.desktopFile);
    expect(readFileSync(t.desktopFile, "utf8")).toBe("{");
  });

  it("runs 'claude mcp remove' for claude-code, or prints it", async () => {
    const t = setup({ platform: HOST });
    const printed = await t.cli("uninstall", "claude-code", "--name", "a");
    expect(printed.code).toBe(0);
    expect(printed.out).toContain("claude mcp remove a");
    expect(t.calls).toEqual([]);

    const claude = withClaude(t);
    expect((await t.cli("uninstall", "claude-code", "--name", "a")).code).toBe(
      0,
    );
    expect(t.calls).toEqual([{ file: claude, args: ["mcp", "remove", "a"] }]);
  });
});

describe("install --list and usage", () => {
  it("lists the clients and whether each was found", async () => {
    const t = setup();
    writeClientFile(t.desktopFile, "{}");
    mkdirSync(join(t.home, ".cursor"));
    const result = await t.cli("install", "--list");
    expect(result.code).toBe(0);
    const lines = result.out.split("\n");
    expect(lines[0]).toMatch(/^claude-desktop\s+detected$/);
    expect(lines[1]).toContain(t.desktopFile);
    expect(lines[2]).toMatch(/^claude-code\s+not detected$/);
    expect(lines[4]).toMatch(
      /^cursor\s+detected \(no configuration file yet\)$/,
    );
    expect(lines[6]).toMatch(/^vscode\s+not detected$/);
  });

  it.each([
    [["install"], "<client> is required"],
    [["install", "emacs", "--config", "x"], "unknown client 'emacs'"],
    [["install", "cursor"], "--config is required"],
    [["install", "cursor", "--config", "x", "--name", "a b"], "--name must be"],
    [["install", "cursor", "--config", "x", "--name", "__proto__"], "--name"],
    [["install", "cursor", "--list"], "--list takes no other"],
    [["install", "cursor", "extra", "--config", "x"], "unexpected argument"],
    [["uninstall", "cursor"], "--name is required"],
    [["uninstall", "cursor", "--name", "a", "--force"], "--force is not valid"],
    [["uninstall", "--name", "a"], "<client> is required"],
  ])("rejects %j", async (argv, message) => {
    const t = setup();
    const result = await t.cli(...argv);
    expect(result.code).toBe(2);
    expect(result.err).toContain(message);
    expect(readdirSync(t.home)).toEqual([]);
  });

  it("prints help", async () => {
    const t = setup();
    expect((await t.cli("install", "--help")).out).toContain("--copy-env");
    expect((await t.cli("uninstall", "--help")).out).toContain("--name");
    expect((await t.cli("--help")).out).toContain("install");
  });
});

describe("install helpers", () => {
  it("derives a plain name from an API title", () => {
    expect(serverNameFromTitle("Pet Store API v2")).toBe("pet-store-api-v2");
    expect(serverNameFromTitle('  "; rm -rf / #  ')).toBe("rm-rf");
    expect(serverNameFromTitle("天気")).toBe("instant-mcp");
    expect(serverNameFromTitle("__proto__")).toBe("proto");
    expect(serverNameFromTitle("a".repeat(100))).toHaveLength(40);
  });

  it("adds an entry named like an Object member as an own field", () => {
    const text = withEntry(
      parseClientDocument("{}"),
      "mcpServers",
      "constructor",
      {
        command: "npx",
      },
    );
    expect(JSON.parse(text)).toEqual({
      mcpServers: { constructor: { command: "npx" } },
    });
  });

  it("keeps a __proto__ field of the file as data", () => {
    const text = withEntry(
      parseClientDocument('{"__proto__": {"a": 1}, "mcpServers": {}}'),
      "mcpServers",
      "x",
      {},
    );
    expect(text).toContain('"__proto__":');
    expect(text).toContain('"a": 1');
  });

  it("quotes an argument for display", () => {
    expect(quoteArg("/a/b-c.yaml", "linux")).toBe("/a/b-c.yaml");
    expect(quoteArg("/a b/it's", "linux")).toBe("'/a b/it'\\''s'");
    expect(quoteArg("C:\\a b\\c.yaml", "win32")).toBe('"C:\\a b\\c.yaml"');
    expect(quoteArg('a\\"b', "win32")).toBe('"a\\""b"');
  });
});
