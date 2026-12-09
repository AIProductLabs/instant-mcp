// `instant-mcp connect`: the steps it prints for each client, for a
// configuration and for a URL. Nothing here reads a real client's files.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { publicUrl } from "../src/cli/connect.js";
import { run, type CliDeps, type CliIo } from "../src/cli/run.js";
import { readVersion } from "../src/cli/version.js";
import {
  CLIENT_IDS,
  CONNECT_CLIENT_IDS,
  CONNECT_CLIENTS,
} from "../src/clients/index.js";
import { quoteArg } from "../src/clients/shared.js";

const ROOT = resolve(__dirname, "..");
const PETSTORE = resolve(__dirname, "openapi/fixtures/petstore.yaml");
const SECRET = "s3cret-server-token-value-0123456789abcdef";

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
const HTTP = `${PLAIN}server:
  transport: http
  port: 8123
`;
const BEARER = `${HTTP}  auth:
    type: bearer
    env: [SERVER_TOKEN, SERVER_TOKEN_NEXT]
`;
const OAUTH = `${HTTP}  host: 0.0.0.0
  auth:
    type: oauth
    issuer: https://idp.example.com/
    audience: https://mcp.example.com/mcp
`;

function setup(
  config = PLAIN,
  options: { platform?: NodeJS.Platform; env?: Record<string, string> } = {},
) {
  const root = mkdtempSync(join(tmpdir(), "instant-mcp-connect-"));
  dirs.push(root);
  const path = join(root, "instant-mcp.yaml");
  writeFileSync(path, config);
  const deps: CliDeps = {
    platform: options.platform ?? "linux",
    home: join(root, "home"),
    env: { PATH: "", ...options.env },
    cwd: root,
  };
  return { root, path, deps };
}

async function connect(args: string[], deps: CliDeps) {
  const io = capture();
  const code = await run(["connect", ...args], io, deps);
  return { code, out: io.out, err: io.err };
}

/** The block printed under the step whose text contains `after`. */
function copied(out: string, after: string): string {
  const lines = out.split("\n");
  const start = lines.findIndex((line) => line.includes(after));
  expect(start, `no step with "${after}" in:\n${out}`).toBeGreaterThanOrEqual(
    0,
  );
  const block: string[] = [];
  for (const line of lines.slice(start + 2)) {
    if (!line.startsWith("    ")) break;
    block.push(line.slice(4));
  }
  return block.join("\n");
}

describe("connect: a local configuration over stdio", () => {
  it("prints the claude mcp add command for claude-code", async () => {
    const { path, deps } = setup();
    const { code, out, err } = await connect(
      ["--config", "instant-mcp.yaml", "--client", "claude-code"],
      deps,
    );
    expect(err).toBe("");
    expect(code).toBe(0);
    expect(copied(out, "Run:")).toBe(
      // Quoted for the shell of `deps.platform`. A path of this machine has
      // "\\" in it on Windows, which that shell would not keep unquoted.
      `claude mcp add petstore -- npx -y instant-mcp@${readVersion()} serve --config ${quoteArg(path, "linux")}`,
    );
    expect(out).toContain("Start a new Claude Code session");
    // One client was asked for.
    expect(out).not.toContain("Cursor");
  });

  it("prints every client, and says which cannot start a process", async () => {
    const { deps } = setup();
    const { code, out } = await connect(["--config", "instant-mcp.yaml"], deps);
    expect(code).toBe(0);
    for (const id of CONNECT_CLIENT_IDS)
      expect(out).toContain(`${CONNECT_CLIENTS[id].label} (${id})`);
    expect(out).toContain(
      "ChatGPT cannot start a server on your machine: it connects to a URL.",
    );
    expect(out).toContain("Claude on the web cannot start a server");
  });

  it("prints the entry install would write, for each client with a file", async () => {
    const { deps } = setup();
    for (const id of CLIENT_IDS) {
      const client = CONNECT_CLIENTS[id];
      if (client.kind !== "file") continue;
      const shown = await connect(
        ["--config", "instant-mcp.yaml", "--client", id, "--name", "pets"],
        deps,
      );
      const io = capture();
      await run(
        [
          "install",
          id,
          "--config",
          "instant-mcp.yaml",
          "--name",
          "pets",
        ].concat("--dry-run"),
        io,
        deps,
      );
      const entry = copied(shown.out, `Add this under "${client.serversKey}"`);
      expect(JSON.parse(entry)).toHaveProperty("pets");
      expect(io.out).toContain(entry);
      expect(io.out).toContain(
        client.path({ platform: "linux", home: deps.home ?? "", env: {} }),
      );
      expect(shown.out).toContain(`npx instant-mcp install ${id} --config`);
    }
  });

  it("prints install links that carry the same entry", async () => {
    const { path, deps } = setup();
    const entry = {
      command: "npx",
      args: ["-y", `instant-mcp@${readVersion()}`, "serve", "--config", path],
    };
    const cursor = await connect(
      ["--config", path, "--client", "cursor", "--name", "pets"],
      deps,
    );
    const link = new URL(copied(cursor.out, "asks Cursor to add"));
    expect(link.protocol).toBe("cursor:");
    expect(link.searchParams.get("name")).toBe("pets");
    expect(
      JSON.parse(
        Buffer.from(link.searchParams.get("config") ?? "", "base64").toString(),
      ),
    ).toEqual(entry);

    const vscode = await connect(
      ["--config", path, "--client", "vscode", "--name", "pets"],
      deps,
    );
    const text = copied(vscode.out, "asks VS Code to add");
    expect(text.startsWith("vscode:mcp/install?")).toBe(true);
    expect(
      JSON.parse(decodeURIComponent(text.slice("vscode:mcp/install?".length))),
    ).toEqual({ name: "pets", type: "stdio", ...entry });
  });

  it("names the credential variable and never its value", async () => {
    const { deps } = setup(
      `${PLAIN}credentials:\n  type: bearer\n  env: PETSTORE_TOKEN\n`,
      { env: { PETSTORE_TOKEN: SECRET } },
    );
    const { code, out } = await connect(["--config", "instant-mcp.yaml"], deps);
    expect(code).toBe(0);
    expect(out).not.toContain(SECRET);
    expect(out).toContain("-e 'PETSTORE_TOKEN=<value of PETSTORE_TOKEN>'");
    expect(out).toContain('"PETSTORE_TOKEN": ""');
  });

  it("serves over stdio a configuration that asks for http, with --transport stdio", async () => {
    const { deps } = setup(HTTP);
    const { code, out } = await connect(
      ["--config", "instant-mcp.yaml", "--transport", "stdio"].concat(
        "--client",
        "claude-code",
      ),
      deps,
    );
    expect(code).toBe(0);
    expect(copied(out, "Run:")).toMatch(/ --transport stdio$/);
  });
});

describe("connect: a server over http", () => {
  it("uses the address the configuration listens on, and says only this machine reaches it", async () => {
    const { deps } = setup(HTTP);
    const { code, out } = await connect(
      ["--config", "instant-mcp.yaml", "--client", "claude-code"],
      deps,
    );
    expect(code).toBe(0);
    expect(copied(out, "Run:")).toBe(
      "claude mcp add --transport http petstore http://127.0.0.1:8123/mcp",
    );
    expect(out).toContain("This is the address on this machine.");
    expect(out).toContain("Authentication: none.");
  });

  it("follows PORT, and refuses a port chosen at startup", async () => {
    const { deps } = setup(HTTP, { env: { PORT: "9001" } });
    const { out } = await connect(
      ["--config", "instant-mcp.yaml", "--client", "claude-code"],
      deps,
    );
    expect(out).toContain("http://127.0.0.1:9001/mcp");

    const zero = setup(HTTP.replace("8123", "0"));
    const failed = await connect(["--config", "instant-mcp.yaml"], zero.deps);
    expect(failed.code).toBe(1);
    expect(failed.err).toContain("the port is 0");
    expect(failed.out).toBe("");
  });

  it("reads a bearer token from the shell, and never prints one", async () => {
    const { deps } = setup(BEARER, {
      env: { SERVER_TOKEN: SECRET, SERVER_TOKEN_NEXT: `${SECRET}-next` },
    });
    const { code, out } = await connect(
      ["--config", "instant-mcp.yaml", "--url", "https://mcp.example.com/mcp"],
      deps,
    );
    expect(code).toBe(0);
    expect(out).not.toContain(SECRET);
    expect(out).toContain(
      '"petstore" over http at https://mcp.example.com/mcp (from --url)',
    );
    expect(out).toContain(
      "The server reads the tokens it accepts from SERVER_TOKEN, SERVER_TOKEN_NEXT.",
    );
    expect(copied(out, "With the token in SERVER_TOKEN in this shell")).toBe(
      'claude mcp add --transport http petstore https://mcp.example.com/mcp --header "Authorization: Bearer $SERVER_TOKEN"',
    );
    const cursor = JSON.parse(copied(out, 'under "mcpServers"')) as unknown;
    expect(cursor).toEqual({
      petstore: {
        url: "https://mcp.example.com/mcp",
        headers: { Authorization: "Bearer ${env:SERVER_TOKEN}" },
      },
    });
    const vscode = JSON.parse(copied(out, "Add the input and the server")) as {
      inputs: { id: string }[];
      servers: Record<string, unknown>;
    };
    // The input is this server's own: another server's token is not reused.
    expect(vscode.inputs.map((input) => input.id)).toEqual(["petstore-token"]);
    expect(vscode.servers["petstore"]).toEqual({
      type: "http",
      url: "https://mcp.example.com/mcp",
      headers: { Authorization: "Bearer ${input:petstore-token}" },
    });
    // The hosted clients have no field for a token.
    expect(out).toContain("ChatGPT has no field for a bearer token");
    expect(out).toContain("Claude Desktop has no field for a bearer token");
  });

  it("prints a placeholder for the token on Windows", async () => {
    const { deps } = setup(BEARER, { platform: "win32" });
    const { out } = await connect(
      ["--config", "instant-mcp.yaml", "--client", "claude-code"],
      deps,
    );
    expect(copied(out, "in place of <token>")).toBe(
      'claude mcp add --transport http petstore http://127.0.0.1:8123/mcp --header "Authorization: Bearer <token>"',
    );
  });

  it("uses the public address of an OAuth configuration, and names the identity provider", async () => {
    const { deps } = setup(OAUTH);
    const { code, out } = await connect(["--config", "instant-mcp.yaml"], deps);
    expect(code).toBe(0);
    expect(out).toContain(
      "over http at https://mcp.example.com/mcp (from server.auth.resource)",
    );
    expect(out).toContain("The identity provider is https://idp.example.com/.");
    expect(copied(out, "Run:")).toBe(
      "claude mcp add --transport http petstore https://mcp.example.com/mcp",
    );
    expect(out).toContain("run /mcp, choose petstore, and sign in");
    expect(copied(out, "At claude.ai, open Settings")).toBe(
      "https://mcp.example.com/mcp",
    );
    expect(out).toContain("For Authentication choose OAuth");
    expect(out).not.toContain("Not possible");
  });

  it("takes the public address from INSTANT_MCP_PUBLIC_URL, and --url wins over it", async () => {
    const { deps } = setup(HTTP, {
      env: { INSTANT_MCP_PUBLIC_URL: "https://public.example.com" },
    });
    const fromEnv = await connect(["--config", "instant-mcp.yaml"], deps);
    expect(fromEnv.out).toContain(
      "over http at https://public.example.com/mcp (from INSTANT_MCP_PUBLIC_URL)",
    );
    const fromFlag = await connect(
      ["--config", "instant-mcp.yaml", "--url", "https://other.example.com/x"],
      deps,
    );
    expect(fromFlag.out).toContain("https://other.example.com/x (from --url)");
    expect(fromFlag.out).not.toContain("public.example.com");
  });

  it("works from a URL alone, with --auth saying what the server requires", async () => {
    const { deps } = setup();
    const plain = await connect(["--url", "https://mcp.example.com"], deps);
    expect(plain.code).toBe(0);
    expect(plain.out).toContain(
      '"instant-mcp" over http at https://mcp.example.com/mcp',
    );
    expect(plain.out).toContain("say so with --auth bearer or --auth oauth");

    const bearer = await connect(
      ["--url", "https://mcp.example.com/mcp", "--auth", "bearer"].concat(
        "--client",
        "claude-code",
        "--name",
        "weather",
      ),
      deps,
    );
    expect(copied(bearer.out, "INSTANT_MCP_SERVER_TOKEN in this shell")).toBe(
      'claude mcp add --transport http weather https://mcp.example.com/mcp --header "Authorization: Bearer $INSTANT_MCP_SERVER_TOKEN"',
    );
  });

  it("fails for a hosted client that cannot reach or authenticate to the server", async () => {
    const { deps } = setup(HTTP);
    const local = await connect(
      ["--config", "instant-mcp.yaml", "--client", "chatgpt"],
      deps,
    );
    expect(local.code).toBe(1);
    expect(local.out).toBe("");
    expect(local.err).toContain("needs an https URL on the public internet");

    const bearer = await connect(
      ["--url", "https://mcp.example.com/mcp", "--auth", "bearer"].concat(
        "--client",
        "claude-web",
      ),
      deps,
    );
    expect(bearer.code).toBe(1);
    expect(bearer.err).toContain("has no field for a bearer token");
  });

  it("gives each server its own VS Code token input", async () => {
    const { deps } = setup();
    const ids = [];
    for (const name of ["weather", "billing"]) {
      const { out } = await connect(
        ["--url", "https://mcp.example.com/mcp", "--auth", "bearer"].concat(
          "--client",
          "vscode",
          "--name",
          name,
        ),
        deps,
      );
      const document = JSON.parse(copied(out, "Add the input")) as {
        inputs: { id: string }[];
        servers: Record<string, { headers: { Authorization: string } }>;
      };
      const id = document.inputs[0]?.id ?? "";
      expect(document.servers[name]?.headers.Authorization).toBe(
        `Bearer \${input:${id}}`,
      );
      ids.push(id);
    }
    expect(ids).toEqual(["weather-token", "billing-token"]);
  });

  it.each([
    "https://192.168.1.10/mcp",
    "https://10.0.0.1/mcp",
    "https://172.16.4.2/mcp",
    "https://169.254.169.254/mcp",
    "https://100.64.0.1/mcp",
    "https://[fd00::1]/mcp",
    "https://[fe80::1]/mcp",
    "https://[::ffff:10.0.0.1]/mcp",
    "https://127.0.0.1/mcp",
    "https://[::1]/mcp",
    "https://localhost/mcp",
    "http://mcp.example.com/mcp",
  ])("refuses %s for every hosted client", async (url) => {
    const { deps } = setup();
    for (const client of ["chatgpt", "claude-web", "claude-desktop"]) {
      const { code, out, err } = await connect(
        ["--url", url, "--auth", "oauth", "--client", client],
        deps,
      );
      expect(code).toBe(1);
      expect(out).toBe("");
      expect(err).toContain("needs an https URL on the public internet");
    }
  });

  it.each(["https://8.8.8.8/mcp", "https://[2606:4700::1111]/mcp"])(
    "accepts the public address %s for a hosted client",
    async (url) => {
      const { deps } = setup();
      const { code } = await connect(
        ["--url", url, "--auth", "oauth", "--client", "chatgpt"],
        deps,
      );
      expect(code).toBe(0);
    },
  );

  it("says a loopback --url is this machine's, as it does for the configuration's address", async () => {
    const { deps } = setup(HTTP);
    const { out } = await connect(
      ["--config", "instant-mcp.yaml", "--url", "http://127.0.0.1:9100/mcp"],
      deps,
    );
    expect(out).toContain("http://127.0.0.1:9100/mcp (from --url)");
    expect(out).toContain("This is the address on this machine.");
  });

  it("quotes a URL the shell would read", async () => {
    const { deps } = setup();
    const { out } = await connect(
      ["--url", "https://mcp.example.com/mcp?a=1&b=$(id)"].concat(
        "--client",
        "claude-code",
      ),
      deps,
    );
    expect(copied(out, "Run:")).toBe(
      "claude mcp add --transport http instant-mcp 'https://mcp.example.com/mcp?a=1&b=$(id)'",
    );
  });
});

describe("connect: arguments", () => {
  it.each([
    [[], "--config or --url is required"],
    [
      ["--url", "https://x.example", "--client", "grok"],
      "unknown client 'grok'",
    ],
    [
      ["--url", "https://x.example", "--auth", "basic"],
      "--auth must be one of",
    ],
    [["--url", "https://x.example", "--name", "a b"], "--name must be"],
    [
      ["--url", "https://x.example", "--dry-run"],
      "--dry-run is not valid here",
    ],
  ])("rejects %j", async (args, message) => {
    const { deps } = setup();
    const { code, err } = await connect(args, deps);
    expect(code).toBe(2);
    expect(err).toContain(message);
  });

  it.each([
    [["--url", "ftp://x.example/mcp"], "--url must be an http(s) URL"],
    [
      ["--url", "https://user:pw@x.example/mcp"],
      "--url must be an http(s) URL",
    ],
    [
      ["--config", "instant-mcp.yaml", "--auth", "oauth"],
      "--auth is not used with --config",
    ],
    [
      ["--url", "https://x.example/mcp", "--transport", "stdio"],
      "--transport stdio needs a configuration",
    ],
    [
      ["--config", "instant-mcp.yaml", "--transport", "stdio"].concat(
        "--url",
        "https://x.example/mcp",
      ),
      "not used with --transport stdio",
    ],
    [["--config", "missing.yaml"], "missing.yaml"],
  ])("fails for %j", async (args, message) => {
    const { deps } = setup(HTTP);
    const { code, out, err } = await connect(args, deps);
    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toContain(message);
  });

  it("normalizes the URL a person gives", () => {
    expect(publicUrl("https://mcp.example.com")).toBe(
      "https://mcp.example.com/mcp",
    );
    expect(publicUrl(" https://mcp.example.com/api/mcp ")).toBe(
      "https://mcp.example.com/api/mcp",
    );
    expect(publicUrl("https://mcp.example.com/mcp#x")).toBeUndefined();
    expect(publicUrl("mcp.example.com")).toBeUndefined();
  });
});

describe("serve over http points to connect", () => {
  /** Start `serve`, wait for the connect line, stop, and return stderr. */
  async function served(
    config: string,
    args: string[] = [],
    env: Record<string, string> = {},
  ) {
    const made = setup(config, { env });
    const io = capture();
    const stop = new AbortController();
    const exit = run(["serve", "--config", "instant-mcp.yaml", ...args], io, {
      ...made.deps,
      signal: stop.signal,
    });
    await expect
      .poll(() => io.err.includes("run: instant-mcp connect"), {
        timeout: 5_000,
      })
      .toBe(true);
    stop.abort();
    expect(await exit).toBe(0);
    // The arguments as the shell of `deps.platform` would pass them on:
    // quoteArg puts a Windows path of this machine in single quotes.
    const suggested = (
      /run: instant-mcp connect (.*)\n/.exec(io.err)?.[1]?.split(" ") ?? []
    ).map((arg) => arg.replace(/^'(.*)'$/, "$1"));
    return { ...made, err: io.err, suggested };
  }

  it("suggests a command with the address it listens on, which connect accepts", async () => {
    // Port 0: the configuration does not say where the server is.
    const { path, deps, err, suggested } = await served(
      HTTP.replace("8123", "0"),
    );
    const url = /over http at (\S+)\n/.exec(err)?.[1] ?? "";
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:[1-9]\d*\/mcp$/);
    expect(suggested).toEqual(["--config", path, "--url", url]);
    const { code, out } = await connect(
      [...suggested, "--client", "claude-code"],
      deps,
    );
    expect(code).toBe(0);
    expect(copied(out, "Run:")).toBe(
      `claude mcp add --transport http petstore ${url}`,
    );
  });

  it("describes the running server when the command line changes the configuration", async () => {
    // A stdio configuration served over http, on every interface.
    const { deps, err, suggested } = await served(
      `${PLAIN}server:\n  auth:\n    type: bearer\n    env: SERVER_TOKEN\n`,
      ["--transport", "http", "--host", "0.0.0.0", "--port", "0"],
      { SERVER_TOKEN: SECRET },
    );
    const port = /over http at http:\/\/0\.0\.0\.0:(\d+)\/mcp\n/.exec(err)?.[1];
    expect(port).toBeDefined();
    expect(suggested.slice(2)).toEqual([
      "--url",
      `http://127.0.0.1:${port}/mcp`,
    ]);
    const { out } = await connect(
      [...suggested, "--client", "claude-code"],
      deps,
    );
    // Over http, with the configured authentication, and no token printed.
    expect(out).toContain("Authentication: a bearer token.");
    expect(out).toContain('--header "Authorization: Bearer $SERVER_TOKEN"');
    expect(out).not.toContain(SECRET);
  });

  it("suggests the public address when one is set", async () => {
    const { path, err } = await served(HTTP.replace("8123", "0"), [], {
      INSTANT_MCP_PUBLIC_URL: "https://public.example.com/mcp",
    });
    expect(err).toContain(
      "instant-mcp serve: clients reach it at https://public.example.com/mcp (INSTANT_MCP_PUBLIC_URL)\n",
    );
    expect(err).toContain(
      `instant-mcp serve: for the steps to add it to a client, run: instant-mcp connect --config ${quoteArg(path, "linux")} --url https://public.example.com/mcp\n`,
    );
  });
});

describe("docs/clients.md", () => {
  const doc = readFileSync(join(ROOT, "docs/clients.md"), "utf8");
  const rows = doc
    .split("\n")
    .filter((line) => line.startsWith("| ") && !line.startsWith("| ---"))
    .map((line) =>
      line
        .slice(1, -1)
        .split("|")
        .map((cell) => cell.trim()),
    );

  it("has a row for every client connect knows", () => {
    for (const id of CONNECT_CLIENT_IDS) {
      const row = rows.find((cells) => cells[0]?.includes(`\`${id}\``));
      expect(row, `no row for ${id}`).toBeDefined();
      expect(row?.[0]).toContain(CONNECT_CLIENTS[id].label);
    }
  });

  it("marks every cell of the matrix verified with a date, unverified, or not supported", () => {
    const matrix = rows.filter((cells) =>
      CONNECT_CLIENT_IDS.some((id) => cells[0]?.includes(`\`${id}\``)),
    );
    const cell =
      /^(Verified \d{4}-\d{2}-\d{2}\b.*|Stale \d{4}-\d{2}-\d{2}\b.*|Unverified\b.*|Not supported\b.*)$/;
    for (const cells of matrix.filter((row) => row.length === 5)) {
      for (const text of cells.slice(1)) expect(text).toMatch(cell);
    }
    expect(matrix.filter((row) => row.length === 5)).toHaveLength(
      CONNECT_CLIENT_IDS.length,
    );
  });
});
