// `credentials.keychain` and the `secret` command (specs/049-os-keychain),
// in process and against a keychain in memory: the configuration, what
// `secret` stores and prints, what `validate` and `serve` check before they
// start, a tool call that sends the stored token with no variable set, and
// what `init` and `install` write. Nothing here touches a real keychain.
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigError, parseConfig } from "../src/config/index.js";
import { run, type CliDeps, type CliIo } from "../src/cli/run.js";
import { readSecret, type SecretInput } from "../src/cli/secret.js";
import {
  createRuntime,
  KeychainError as ExportedKeychainError,
  systemKeychain,
  validateConfig,
} from "../src/index.js";
import type { OperationResult } from "../src/executor/index.js";
import { KeychainError } from "../src/keychain/index.js";
import { toMcpToolResult } from "../src/transport/server.js";
import { startServer, type TestServer } from "./executor/helpers.js";
import { MemoryKeychain } from "./helpers/keychain.js";

const PETSTORE = resolve(__dirname, "openapi/fixtures/petstore.yaml");
const ENTRY = "instant-mcp/petstore";
const TOKEN = "kc-s3cret-token-9d41";

function capture(): CliIo & { out: string; err: string } {
  const io = {
    out: "",
    err: "",
    stdout: (text: string) => void (io.out += text),
    stderr: (text: string) => void (io.err += text),
  };
  return io;
}

const dirs: string[] = [];
function tempDir(): string {
  const dir = realpathSync.native(
    mkdtempSync(join(tmpdir(), "instant-mcp-keychain-")),
  );
  dirs.push(dir);
  return dir;
}
let upstream: TestServer | undefined;
afterEach(async () => {
  await upstream?.close();
  upstream = undefined;
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

const document = (credentials: Record<string, unknown> | undefined) => ({
  version: 1,
  api: { openapi: "./openapi.yaml", baseUrl: "https://api.example.com" },
  operations: { listPets: {} },
  ...(credentials !== undefined && { credentials }),
});

function writeConfig(
  credentials = `credentials:\n  type: bearer\n  keychain: ${ENTRY}`,
  baseUrl = "https://api.example.com/v1",
  extra = "",
): string {
  const path = join(tempDir(), "instant-mcp.yaml");
  writeFileSync(
    path,
    [
      "version: 1",
      "api:",
      `  openapi: ${JSON.stringify(PETSTORE)}`,
      `  baseUrl: ${baseUrl}`,
      "operations:",
      "  listPets:",
      "  showPetById: {}",
      credentials,
      "http:",
      "  allowPrivateNetwork: true",
      extra,
      "",
    ].join("\n"),
  );
  return path;
}

async function cli(argv: string[], deps: CliDeps = {}) {
  const io = capture();
  const code = await run(argv, io, { env: {}, ...deps });
  return { code, out: io.out, err: io.err };
}

describe("credentials.keychain in a configuration", () => {
  const parse = (credentials: Record<string, unknown>) =>
    parseConfig(document(credentials), {
      source: "/tmp/instant-mcp.yaml",
      env: {},
    }).credentials;
  const issues = (credentials: Record<string, unknown>) => {
    try {
      parse(credentials);
    } catch (error) {
      if (error instanceof ConfigError) return error.issues;
      throw error;
    }
    return [];
  };

  it("names an entry in place of a variable, and needs no variable set", () => {
    expect(parse({ type: "bearer", keychain: ENTRY })).toEqual({
      type: "bearer",
      keychain: ENTRY,
    });
    expect(
      parse({ type: "header", header: "X-API-Key", keychain: "acme/key" }),
    ).toEqual({ type: "header", header: "X-API-Key", keychain: "acme/key" });
  });

  it("takes exactly one of env and keychain", () => {
    expect(issues({ type: "bearer", env: "T", keychain: ENTRY })).toEqual([
      { path: "credentials", message: "must have env or keychain, not both" },
    ]);
    expect(issues({ type: "bearer" })).toEqual([
      {
        path: "credentials.env",
        message: "is required, unless keychain is given",
      },
    ]);
    expect(issues({ type: "header", header: "X-Key" })).toEqual([
      {
        path: "credentials.env",
        message: "is required, unless keychain is given",
      },
    ]);
  });

  it.each(["github", "a/b/c", "a b/c", TOKEN, "", 7])(
    "refuses the name %j without repeating it",
    (keychain) => {
      const [issue, ...rest] = issues({ type: "bearer", keychain });
      expect(rest).toEqual([]);
      expect(issue?.path).toBe("credentials.keychain");
      expect(issue?.message).toMatch(
        /<service>\/<account>|keychain entry name/,
      );
      expect(issue?.message).not.toContain(TOKEN);
    },
  );
});

describe("instant-mcp secret", () => {
  const typed = (value: string | undefined) => () => Promise.resolve(value);

  it("stores a value it is given on standard input, and never prints it", async () => {
    const keychain = new MemoryKeychain();
    const prompts: string[] = [];
    const result = await cli(["secret", "set", ENTRY], {
      keychain,
      readSecret: (prompt) => {
        prompts.push(prompt);
        return Promise.resolve(TOKEN);
      },
    });
    expect(result).toEqual({
      code: 0,
      err: "",
      out:
        `Stored ${ENTRY} in the test keychain.\n` +
        "To send it to the API, name it in the configuration in place of env:\n\n" +
        `  credentials:\n    type: bearer\n    keychain: ${ENTRY}\n`,
    });
    expect(keychain.entries.get(ENTRY)).toBe(TOKEN);
    expect(prompts).toEqual([
      `Value for ${ENTRY} (what you type is not shown): `,
    ]);

    const again = await cli(["secret", "set", ENTRY], {
      keychain,
      readSecret: typed("another-value-2222"),
    });
    expect(again.out).toContain(`Replaced ${ENTRY} in the test keychain.`);
    expect(keychain.entries.get(ENTRY)).toBe("another-value-2222");
  });

  it.each([
    [undefined, "cancelled; nothing was stored"],
    ["", "the value is empty; nothing was stored"],
    [
      "two\nlines-of-a-secret",
      "the value has a character other than printable ASCII",
    ],
    [` ${TOKEN}`, "the value begins or ends with a space"],
  ])("stores nothing for the value %j", async (value, message) => {
    const keychain = new MemoryKeychain();
    const result = await cli(["secret", "set", ENTRY], {
      keychain,
      readSecret: typed(value),
    });
    expect(result.code).toBe(1);
    expect(result.out).toBe("");
    expect(result.err).toContain(`instant-mcp secret set: ${message}`);
    expect(result.err).not.toContain("lines-of-a-secret");
    expect(result.err).not.toContain(TOKEN);
    expect(keychain.entries.size).toBe(0);
  });

  it("does not ask for a value when the keychain cannot be used", async () => {
    const keychain = new MemoryKeychain();
    keychain.failure = new KeychainError(
      "unavailable",
      "the test keychain cannot be used: no session",
    );
    for (const argv of [
      ["secret", "set", ENTRY],
      ["secret", "delete", ENTRY],
      ["secret", "list"],
    ]) {
      const result = await cli(argv, {
        keychain,
        readSecret: () => {
          throw new Error("must not ask");
        },
      });
      expect(result.code).toBe(1);
      expect(result.out).toBe("");
      expect(result.err).toBe(
        `instant-mcp ${argv.slice(0, 2).join(" ")}: the test keychain cannot be used: no session. ` +
          "Where there is no keychain (a container, CI, a server without a desktop session), keep the secret in an environment variable and name it with credentials.env\n",
      );
    }
  });

  it("says so when the keychain returns something else than it was given", async () => {
    const keychain = new MemoryKeychain();
    keychain.set = () => Promise.resolve();
    const result = await cli(["secret", "set", ENTRY], {
      keychain,
      readSecret: typed(TOKEN),
    });
    expect(result.code).toBe(1);
    expect(result.err).toContain("did not return the value that was stored");
    expect(result.err).not.toContain(TOKEN);
  });

  it("lists names only, and deletes", async () => {
    const keychain = new MemoryKeychain({ [ENTRY]: TOKEN, "acme/key": "v-1" });
    const list = await cli(["secret", "list"], { keychain });
    expect(list).toEqual({ code: 0, err: "", out: `acme/key\n${ENTRY}\n` });

    const removed = await cli(["secret", "delete", ENTRY], { keychain });
    expect(removed.out).toBe(`Deleted ${ENTRY} from the test keychain.\n`);
    expect(keychain.entries.has(ENTRY)).toBe(false);
    const absent = await cli(["secret", "delete", ENTRY], { keychain });
    expect(absent).toEqual({
      code: 0,
      err: "",
      out: `the test keychain has no entry named ${ENTRY}; nothing was changed.\n`,
    });
    keychain.entries.clear();
    expect((await cli(["secret", "list"], { keychain })).out).toBe(
      "No secret stored by instant-mcp in the test keychain.\n",
    );
  });

  it.each([
    [["secret"], "<action> is required: one of set, delete, list"],
    [["secret", "get", ENTRY], "unknown action 'get'"],
    [["secret", "set"], "<name> is required, as <service>/<account>"],
    [["secret", "delete"], "<name> is required"],
    [["secret", "list", ENTRY], "secret list takes no <name>"],
    [["secret", "set", ENTRY, "extra"], "unexpected argument 'extra'"],
    [["secret", "set", ENTRY, "--config", "x"], "--config is not valid here"],
  ])("rejects %j", async (argv, message) => {
    const result = await cli(argv, { keychain: new MemoryKeychain() });
    expect(result.code).toBe(2);
    expect(result.err).toContain(message);
  });

  it("does not repeat a token given where the name goes", async () => {
    const keychain = new MemoryKeychain();
    const result = await cli(["secret", "set", TOKEN], { keychain });
    expect(result.code).toBe(2);
    expect(result.err).toContain("<name> must be <service>/<account>");
    expect(result.err).not.toContain(TOKEN);
    expect(keychain.entries.size).toBe(0);
  });

  it("is in the help", async () => {
    expect((await cli(["--help"])).out).toContain("  secret ");
    const help = await cli(["secret", "--help"]);
    expect(help.code).toBe(0);
    expect(help.out).toContain("instant-mcp secret set <service>/<account>");
  });
});

describe("reading the value for secret set", () => {
  /** A terminal: it records raw mode, and what is typed arrives as data. */
  function terminal() {
    const stream = new PassThrough() as PassThrough & {
      isTTY: boolean;
      raw: boolean[];
      setRawMode(mode: boolean): void;
    };
    stream.isTTY = true;
    stream.raw = [];
    stream.setRawMode = (mode) => void stream.raw.push(mode);
    return stream;
  }
  const ask = (input: SecretInput) => {
    let shown = "";
    const value = readSecret(input, (text) => void (shown += text), "Value: ");
    return { value, shown: () => shown };
  };

  it("reads a pipe whole, less the line break that ends it", async () => {
    for (const [text, value] of [
      [`${TOKEN}\n`, TOKEN],
      [`${TOKEN}\r\n`, TOKEN],
      [TOKEN, TOKEN],
      [`${TOKEN}\n\n`, `${TOKEN}\n`],
      ["", ""],
    ]) {
      const pipe = new PassThrough();
      const { value: read, shown } = ask(pipe);
      pipe.end(text);
      expect(await read).toBe(value);
      // No prompt: nobody is there to read it.
      expect(shown()).toBe("");
    }
  });

  it("reads a line from a terminal without showing it", async () => {
    const tty = terminal();
    const { value, shown } = ask(tty);
    // Typed in pieces, with a mistake taken back, then Enter.
    tty.write("kc-s3");
    tty.write("crex\u007ft-token");
    tty.write("-9d41\rignored");
    expect(await value).toBe(TOKEN);
    expect(shown()).toBe("Value: \n");
    expect(tty.raw).toEqual([true, false]);
  });

  it("clears the line on Ctrl-U and takes a pasted line", async () => {
    const tty = terminal();
    const { value } = ask(tty);
    tty.write(`wrong\u0015${TOKEN}\n`);
    expect(await value).toBe(TOKEN);
  });

  it.each([
    ["Ctrl-C", "half\u0003"],
    ["Ctrl-D on an empty line", "\u0004"],
  ])("gives up on %s", async (_name, keys) => {
    const tty = terminal();
    const { value } = ask(tty);
    tty.write(keys);
    expect(await value).toBeUndefined();
    expect(tty.raw).toEqual([true, false]);
  });

  it("gives up when the terminal closes", async () => {
    const tty = terminal();
    const { value } = ask(tty);
    tty.end();
    expect(await value).toBeUndefined();
  });
});

describe("validate and serve with credentials.keychain", () => {
  it("validate passes when the entry is there, with no variable set", async () => {
    const keychain = new MemoryKeychain({ [ENTRY]: TOKEN });
    const result = await cli(["validate", "--config", writeConfig()], {
      keychain,
    });
    expect(result.code).toBe(0);
    expect(result.out + result.err).not.toContain(TOKEN);
  });

  it("does not start without the entry, and says how to store it", async () => {
    const config = writeConfig();
    for (const command of ["validate", "serve"]) {
      const result = await cli([command, "--config", config], {
        keychain: new MemoryKeychain(),
        transport: () => {
          throw new Error("must not start");
        },
      });
      expect(result.code).toBe(1);
      expect(result.err).toBe(
        `instant-mcp ${command}: Invalid configuration in ${config}:\n` +
          `  - credentials.keychain: the test keychain has no entry named ${ENTRY}. Store the secret with: instant-mcp secret set ${ENTRY}\n`,
      );
    }
  });

  it("does not start without a keychain, and names the alternative", async () => {
    const keychain = new MemoryKeychain({ [ENTRY]: TOKEN });
    keychain.failure = new KeychainError(
      "unavailable",
      "the Secret Service keyring cannot be used: the secret-tool command was not found",
    );
    const config = writeConfig();
    const result = await cli(["serve", "--config", config], {
      keychain,
      transport: () => {
        throw new Error("must not start");
      },
    });
    expect(result.code).toBe(1);
    expect(result.err).toContain(
      "credentials.keychain: the Secret Service keyring cannot be used: the secret-tool command was not found. " +
        "Where there is no keychain (a container, CI, a server without a desktop session), keep the secret in an environment variable and name it with credentials.env",
    );
    const json = await cli(["validate", "--config", config, "--json"], {
      keychain,
    });
    expect(json.code).toBe(1);
    expect(JSON.parse(json.out)).toMatchObject({
      ok: false,
      errors: [{ path: "credentials.keychain" }],
    });
  });

  it("does not touch a keychain for a configuration that names a variable", async () => {
    const keychain = new MemoryKeychain();
    keychain.failure = new KeychainError("failed", "must not be used");
    const result = await cli(
      [
        "validate",
        "--config",
        writeConfig("credentials:\n  type: bearer\n  env: PET_TOKEN"),
      ],
      { keychain, env: { PET_TOKEN: TOKEN } },
    );
    expect(result.code).toBe(0);
    expect(keychain.reads).toBe(0);
  });

  it("sends the stored token upstream with no variable set, and redacts it", async () => {
    upstream = await startServer((req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ echoed: req.headers.authorization }));
    });
    const config = writeConfig(
      undefined,
      `${upstream.origin}/v1`,
      "server:\n  transport: http\n  port: 0",
    );
    const keychain = new MemoryKeychain({ [ENTRY]: TOKEN });
    const io = capture();
    const stop = new AbortController();
    const exit = run(["serve", "--config", config], io, {
      env: {},
      keychain,
      signal: stop.signal,
    });
    const listening = /over http at (\S+)\n/;
    await expect
      .poll(() => listening.test(io.err), { timeout: 5_000 })
      .toBe(true);
    const response = await fetch(listening.exec(io.err)?.[1] ?? "", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "showPetById", arguments: { petId: "1" } },
      }),
    });
    const body = await response.text();
    stop.abort();
    expect(await exit).toBe(0);

    expect(upstream.requests.map((r) => r.headers.authorization)).toEqual([
      `Bearer ${TOKEN}`,
    ]);
    expect(body).toContain("[REDACTED]");
    expect(body + io.err + io.out).not.toContain(TOKEN);
    expect(readFileSync(config, "utf8")).not.toContain(TOKEN);
  });
});

describe("env, for a configuration that names a keychain entry", () => {
  it("says a host has no keychain and names the variable to set", async () => {
    // A description whose operation takes a bearer token, as the file sends.
    const dir = tempDir();
    writeFileSync(
      join(dir, "openapi.json"),
      JSON.stringify({
        openapi: "3.0.3",
        info: { title: "Pets", version: "1" },
        servers: [{ url: "https://api.example.com/v1" }],
        components: {
          securitySchemes: { token: { type: "http", scheme: "bearer" } },
        },
        security: [{ token: [] }],
        paths: {
          "/pets": {
            get: {
              operationId: "listPets",
              responses: { 200: { description: "ok" } },
            },
          },
        },
      }),
    );
    const config = join(dir, "instant-mcp.yaml");
    writeFileSync(
      config,
      [
        "version: 1",
        "api:",
        "  openapi: ./openapi.json",
        "  baseUrl: https://api.example.com/v1",
        "operations:",
        "  listPets:",
        "credentials:",
        "  type: bearer",
        `  keychain: ${ENTRY}`,
        "",
      ].join("\n"),
    );
    const result = await cli(["env", "--config", config], {
      keychain: new MemoryKeychain(),
    });
    expect(result.code).toBe(0);
    expect(result.out + result.err).toContain(
      `the file reads it from the keychain entry ${ENTRY}, and a host has no keychain`,
    );
    expect(result.out + result.err).not.toContain("undefined");
  });
});

describe("init --keychain", () => {
  const init = (...args: string[]) => {
    const out = tempDir();
    return cli(
      [
        "init",
        PETSTORE,
        "--out",
        out,
        "--base-url",
        "https://api.example.com/v1",
        ...args,
      ],
      { platform: "linux" },
    ).then((result) => ({
      ...result,
      text: () => readFileSync(join(out, "instant-mcp.yaml"), "utf8"),
      out: result.out,
      dir: out,
    }));
  };

  it("writes the entry's name where the variable's would be", async () => {
    const result = await init("--keychain", ENTRY);
    expect(result.code).toBe(0);
    const text = result.text();
    expect(text).toMatch(/^ {2}keychain: "?instant-mcp\/petstore"?$/m);
    expect(text).toContain(
      `# credential. Store it with: instant-mcp secret set ${ENTRY}`,
    );
    expect(text).not.toMatch(/^\s*env:/m);
    expect(result.out).toContain(`from the keychain entry ${ENTRY}`);
    expect(result.out).toContain(
      `Store the credential before running validate or serve: instant-mcp secret set ${ENTRY}`,
    );
    // The client entry it prints has no token to fill in.
    expect(result.out).not.toContain('"env"');
    expect(result.out).not.toContain("<your token>");

    // The file it wrote loads, and serves once the entry is stored.
    const config = join(result.dir, "instant-mcp.yaml");
    const validated = await cli(["validate", "--config", config], {
      keychain: new MemoryKeychain({ [ENTRY]: TOKEN }),
    });
    expect(validated.code).toBe(0);
  });

  it("says in --json which entry the configuration names", async () => {
    const result = await init("--keychain", ENTRY, "--json");
    const output = JSON.parse(result.out) as {
      credential: Record<string, unknown>;
    };
    expect(output.credential).toMatchObject({
      state: "written",
      keychain: ENTRY,
    });
    expect(output.credential).not.toHaveProperty("env");
  });

  it("offers the keychain when the token would come from a variable", async () => {
    const result = await init("--token-env", "PET_TOKEN");
    expect(result.out).toContain(
      "Or keep it in the operating system's keychain, so that no file holds it: run init again with --keychain <service>/<account>",
    );
    const elsewhere = await cli(
      [
        "init",
        PETSTORE,
        "--out",
        tempDir(),
        "--base-url",
        "https://api.example.com/v1",
        "--token-env",
        "PET_TOKEN",
      ],
      { platform: "freebsd" },
    );
    expect(elsewhere.code).toBe(0);
    expect(elsewhere.out).not.toContain("--keychain");
  });

  it.each([
    [["--keychain", TOKEN], "--keychain must be the name of a keychain entry"],
    [
      ["--keychain", ENTRY, "--token-env", "T"],
      "--keychain and --token-env cannot be used together",
    ],
  ])("rejects %j", async (args, message) => {
    const result = await init(...args);
    expect(result.code).toBe(2);
    expect(result.err).toContain(message);
    expect(result.err).not.toContain(TOKEN);
  });

  it("is an option of init only", async () => {
    const result = await cli(["serve", "--api", PETSTORE, "--keychain", ENTRY]);
    expect(result.code).toBe(2);
    expect(result.err).toContain("--keychain is not valid here");
  });
});

describe("install, for a configuration that names a keychain entry", () => {
  function user(config: string) {
    const root = tempDir();
    const home = join(root, "home");
    mkdirSync(home);
    const deps: CliDeps = {
      platform: "linux",
      home,
      env: { PATH: join(root, "bin") },
      cwd: root,
      keychain: new MemoryKeychain(),
    };
    return {
      file: join(home, ".cursor", "mcp.json"),
      install: (...args: string[]) =>
        cli(["install", "cursor", "--config", config, ...args], deps),
    };
  }

  it("writes an entry with no env, and reads no keychain", async () => {
    const t = user(writeConfig());
    const result = await t.install("--name", "pets");
    expect(result.code).toBe(0);
    const entry = (
      JSON.parse(readFileSync(t.file, "utf8")) as {
        mcpServers: Record<string, Record<string, unknown>>;
      }
    ).mcpServers["pets"];
    expect(entry).toBeDefined();
    expect(entry).not.toHaveProperty("env");
    expect(result.out).toContain(
      `The configuration reads its credential from the keychain entry ${ENTRY}, so the entry holds no token. ` +
        `If you have not stored it yet, run: instant-mcp secret set ${ENTRY}`,
    );
  });

  it("has nothing to copy with --copy-env", async () => {
    const t = user(writeConfig());
    const result = await t.install("--copy-env");
    expect(result.code).toBe(1);
    expect(result.err).toContain("there is nothing to copy");
  });

  it("offers the keychain when the token would go into the client's file", async () => {
    const t = user(
      writeConfig("credentials:\n  type: bearer\n  env: PET_TOKEN"),
    );
    const result = await t.install("--name", "pets", "--dry-run");
    expect(result.out).toContain(
      'store it in the operating system\'s keychain with "instant-mcp secret set <service>/<account>"',
    );
  });
});

describe("the library entry", () => {
  // What an MCP client is given for the runtime's result.
  const textOf = (result: OperationResult) =>
    (toMcpToolResult(result).content as { text: string }[])[0]?.text ?? "";

  it("reads a keychain only when it is given one", async () => {
    upstream = await startServer((req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ echoed: req.headers.authorization }));
    });
    const checked = validateConfig({
      version: 1,
      api: { openapi: PETSTORE, baseUrl: `${upstream.origin}/v1` },
      operations: { showPetById: {} },
      credentials: { type: "bearer", keychain: ENTRY },
      http: { allowPrivateNetwork: true },
    });
    if (!checked.ok) throw new Error(JSON.stringify(checked.issues));

    const without = await createRuntime(checked.config);
    expect(textOf(await without.callTool("showPetById", { petId: "1" }))).toBe(
      "Error (credential-unavailable): the upstream credential could not be obtained",
    );
    expect(upstream.requests).toHaveLength(0);

    const keychain = new MemoryKeychain({ [ENTRY]: TOKEN });
    const runtime = await createRuntime(checked.config, { keychain });
    const result = await runtime.callTool("showPetById", { petId: "1" });
    expect(textOf(result)).toContain("[REDACTED]");
    expect(textOf(result)).not.toContain(TOKEN);
    expect(upstream.requests[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("exports the keychain of this system, which starts nothing when made", () => {
    const keychain = systemKeychain();
    expect(typeof keychain.get).toBe("function");
    expect(keychain.label).not.toBe("");
    expect(new ExportedKeychainError("unavailable", "x").code).toBe(
      "unavailable",
    );
    expect(ExportedKeychainError).toBe(KeychainError);
  });
});
