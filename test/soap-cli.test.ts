// A SOAP service as the upstream, through the configuration, the commands
// and the library (#302, #303).
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { run, type CliDeps } from "../src/cli/run.js";
import { parseConfig } from "../src/config/index.js";
import {
  buildCatalog,
  createRuntime,
  loadConfig,
  loadDescribedOperations,
  loadSoapOperations,
  OpenApiLoadError,
} from "../src/index.js";
import { sha256Hex } from "../src/openapi/index.js";
import { startServer } from "./executor/helpers.js";
import { CAN_DENY_ACCESS } from "./helpers/permissions.js";
import { startWsdlServer, type WsdlServer } from "./helpers/wsdl.js";

const FIXTURES = join(import.meta.dirname, "fixtures", "soap");
const fixture = (name: string) => readFileSync(join(FIXTURES, name), "utf8");
const HR = join(FIXTURES, "hr.wsdl");
const URL_HR = "https://hr.example.com/services/Employees/";

const dirs: string[] = [];
const servers: WsdlServer[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-soap-cli-"));
  dirs.push(dir);
  return dir;
}
async function hrServer(): Promise<WsdlServer> {
  const server = await startWsdlServer({
    "/hr?wsdl": { body: fixture("hr.wsdl") },
    "/xsd/messages.xsd": { body: fixture("xsd/messages.xsd") },
    "/xsd/types.xsd": { body: fixture("xsd/types.xsd") },
    "/xsd/common.xsd": { body: fixture("xsd/common.xsd") },
  });
  servers.push(server);
  return server;
}

/** The configuration of a file, which must be valid. */
async function configured(path: string, env: Record<string, string> = {}) {
  const read = await loadConfig(path, { env });
  if (!read.ok) throw new Error(JSON.stringify(read.issues));
  return read.config;
}

async function cli(args: readonly string[], deps: CliDeps = {}) {
  let out = "";
  let err = "";
  const status = await run(
    args,
    { stdout: (t) => (out += t), stderr: (t) => (err += t) },
    { env: {}, ...deps },
  );
  return { status, out, err };
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = (text: string) => JSON.parse(text) as Record<string, any>;

/** `init` from the local files, or a server, with these entries listed. */
async function initialized(
  operations = "  GetEmployee: { access: read }",
  args: readonly string[] = ["--wsdl", HR],
) {
  const dir = tempDir();
  const made = await cli(["init", ...args, "--out", dir]);
  expect(made.status, made.err).toBe(0);
  const config = join(dir, "instant-mcp.yaml");
  writeFileSync(
    config,
    readFileSync(config, "utf8").replace(
      "\noperations:\n",
      `\noperations:\n${operations}\n`,
    ),
  );
  const snapshot = readdirSync(dir).find((f) => f.endsWith(".wsdl.json")) ?? "";
  return { dir, config, snapshot: join(dir, snapshot) };
}
const fromServer = async (server: WsdlServer, operations?: string) =>
  initialized(operations, [
    "--wsdl",
    `${server.origin}/hr?wsdl`,
    "--allow-private-network",
  ]);

describe("init --wsdl", () => {
  it("writes one snapshot and a configuration that lists nothing", async () => {
    const dir = tempDir();
    const made = await cli(["init", "--wsdl", HR, "--out", dir, "--json"]);
    expect(made.status, made.err).toBe(0);
    const out = json(made.out);
    expect(readdirSync(dir).sort()).toEqual([
      "hr.wsdl.json",
      "instant-mcp.yaml",
    ]);
    const snapshot = readFileSync(join(dir, "hr.wsdl.json"));
    expect(out).toMatchObject({
      soap: { name: "Employees", soapVersion: "1.1", url: URL_HR },
      snapshot: { sha256: sha256Hex(snapshot), files: 4, missing: [] },
      counts: { operations: 3, unusable: 1 },
      credential: { state: "none" },
    });
    const text = readFileSync(join(dir, "instant-mcp.yaml"), "utf8");
    expect(text).toContain(`url: "${URL_HR}"`);
    expect(text).toContain('wsdl: "./hr.wsdl.json"');
    // What reads and what writes is not guessed from a name.
    expect(text).toContain("  # GetEmployee: {} # Read one employee.");
    expect(text).toContain("  # - Attach: content: it has mixed content");
    expect(text).not.toMatch(/^\s*[^#\n]*(access|allowWrite):/m);
  });

  it("downloads from the WSDL's origin and keeps what refresh needs", async () => {
    const server = await hrServer();
    const { config } = await fromServer(server);
    const text = readFileSync(config, "utf8");
    expect(text).toContain(`source: "${server.origin}/hr?wsdl"`);
    expect(text).toContain("allowPrivateNetwork: true");
    expect(server.requests).toHaveLength(4);
  });

  it("takes --base-url exactly as written, with its slash and query", async () => {
    const dir = tempDir();
    const made = await cli([
      ...["init", "--wsdl", HR, "--out", dir],
      ...["--base-url", "https://x.example/s/?v=1", "--soap-port"],
      "EmployeesSoap12",
    ]);
    expect(made.status, made.err).toBe(0);
    const text = readFileSync(join(dir, "instant-mcp.yaml"), "utf8");
    expect(text).toContain('url: "https://x.example/s/?v=1"');
    expect(text).toContain('port: "EmployeesSoap12"');
    const loaded = parseConfig(
      {
        ...json(JSON.stringify({ version: 1 })),
        api: {
          soap: {
            url: "https://x.example/s/?v=1",
            wsdl: "a",
            sha256: "a".repeat(64),
          },
        },
        operations: { A: {} },
      },
      { source: join(dir, "c.yaml"), env: {} },
    );
    expect(loaded.api.soap?.url).toBe("https://x.example/s/?v=1");
  });

  it("asks for an address when the WSDL's cannot be used", async () => {
    const dir = tempDir();
    const wsdl = join(dir, "s.wsdl");
    writeFileSync(
      wsdl,
      fixture("hr.wsdl").replaceAll(URL_HR, "http://intranet/hr"),
    );
    const args = ["init", "--wsdl", wsdl, "--out", join(dir, "out"), "--json"];
    const refused = await cli(args);
    expect(refused.status).toBe(1);
    expect(json(refused.out)["errors"][0]).toMatchObject({
      code: "base-url-unknown",
      message: expect.stringContaining("--base-url") as string,
    });
    expect(existsSync(join(dir, "out"))).toBe(false);
    for (const bad of [
      "http://intranet/hr",
      "https://u:p@x.example/",
      "https://x.example/#a",
      "x",
    ])
      expect(
        json((await cli([...args, "--base-url", bad])).out)["errors"][0].code,
      ).toBe("invalid-url");
    expect((await cli([...args, "--allow-private-network"])).status).toBe(0);
  });

  it("writes a credential's names only", async () => {
    const { config } = await initialized(undefined, [
      ...["--wsdl", HR, "--token-env", "HR_PASSWORD"],
      ...["--username-env", "HR_USER"],
    ]);
    const found = await configured(config, {
      HR_USER: "u",
      HR_PASSWORD: "p",
    });
    expect(found.credentials).toMatchObject({
      type: "basic",
      usernameEnv: "HR_USER",
      env: "HR_PASSWORD",
    });
    const bearer = await initialized(undefined, [
      ...["--wsdl", HR, "--keychain", "hr/token"],
    ]);
    expect(readFileSync(bearer.config, "utf8")).toMatch(
      /type: bearer\n {2}keychain: "hr\/token"/,
    );
  });

  it("does not replace files without --force, and writes none with --dry-run", async () => {
    const dir = tempDir();
    const args = ["init", "--wsdl", HR, "--out", dir];
    const dry = await cli([...args, "--dry-run"]);
    expect(dry.status).toBe(0);
    expect(dry.out).toContain("Nothing was written (--dry-run)");
    expect(readdirSync(dir)).toEqual([]);
    writeFileSync(join(dir, "hr.wsdl.json"), "mine");
    expect((await cli(args)).err).toContain("already exists");
    expect(readFileSync(join(dir, "hr.wsdl.json"), "utf8")).toBe("mine");
    expect((await cli([...args, "--force"])).status).toBe(0);
    expect((await cli(args)).err).toContain("instant-mcp.yaml already exists");
  });

  it("warns of a file that was not read", async () => {
    const server = await hrServer();
    delete server.answers["/xsd/common.xsd"];
    const made = await cli([
      ...["operations", "--wsdl", `${server.origin}/hr?wsdl`],
      ...["--allow-private-network", "--json"],
    ]);
    expect(made.err).toContain('common.xsd" was not read');
    const out = json(made.out);
    expect(out["counts"]).toEqual({ operations: 3, unusable: 3 });
    expect(out["warnings"][0].code).toBe("wsdl-file-not-read");
  });
});

describe("options of --wsdl", () => {
  const cases: readonly [string[], string][] = [
    [["init", "--import-origin", "https://a.example"], "only used with --wsdl"],
    [["init", "--soap-port", "P"], "only used with --wsdl"],
    [
      ["init", "--wsdl", HR, "--mcp", "https://a.example"],
      "cannot be used together",
    ],
    [
      ["init", "--wsdl", HR, "--graphql", "https://a.example"],
      "cannot be used together",
    ],
    [["init", "--wsdl", ""], "must not be empty"],
    [["init", "--wsdl", HR, "x.yaml"], "is not used with it"],
    [
      ["init", "--wsdl", HR, "--operations", "A"],
      "--operations is not used with --wsdl",
    ],
    [["init", "--wsdl", HR, "--tag", "A"], "--tag is not used with --wsdl"],
    [["init", "--wsdl", HR, "--soap-port", ""], "must not be empty"],
    [
      ["init", "--wsdl", HR, "--import-origin", "https://a.example"],
      "only used when --wsdl is a URL",
    ],
    [
      [
        "init",
        "--wsdl",
        "https://a.example/s",
        "--import-origin",
        "https://a.example/x",
      ],
      "must be an origin",
    ],
    [
      ["operations", "--wsdl", HR, "--token-env", "A"],
      "is not used with operations --wsdl",
    ],
    [
      ["operations", "--wsdl", HR, "--base-url", "https://a.example"],
      "is not used with operations --wsdl",
    ],
  ];
  it.each(cases)("%j is refused", async (args, message) => {
    const { status, err } = await cli(args);
    expect(status).toBe(2);
    expect(err).toContain(message);
  });
});

describe("operations --wsdl", () => {
  it("lists every operation, and why one cannot be listed", async () => {
    const { status, out } = await cli(["operations", "--wsdl", HR]);
    expect(status).toBe(0);
    expect(out).toContain('"Attach": cannot be listed: content: it has mixed');
    expect(out).toMatch(/GetEmployee +\d+ {2}Read one employee\./);
    expect(out).toContain("Nothing was written.");
  });

  it("fails for what is not a WSDL 1.1", async () => {
    const dir = tempDir();
    const path = join(dir, "a.wsdl");
    writeFileSync(path, '<description xmlns="http://www.w3.org/ns/wsdl"/>');
    const { status, err } = await cli(["operations", "--wsdl", path]);
    expect(status).toBe(1);
    expect(err).toContain("WSDL 2.0");
  });
});

describe("validate and serve", () => {
  it("validate lists the tools and contacts nothing", async () => {
    const server = await hrServer();
    const { config } = await fromServer(
      server,
      "  GetEmployee: { access: read }\n  UpdateAddress: { allowWrite: true }",
    );
    const before = server.requests.length;
    const { status, out, err } = await cli(["validate", "--config", config]);
    expect(status, err).toBe(0);
    expect(server.requests).toHaveLength(before);
    expect(out).toContain("API: SOAP service Employees\n");
    expect(out).toContain("Description format: WSDL 1.1");
    expect(out).toContain(`Upstream: ${URL_HR}`);
    expect(out).toMatch(/GetEmployee +read +SOAP 1\.1/);
    expect(out).toMatch(/UpdateAddress +write +SOAP 1\.1/);
    expect(err).toContain('SOAP header "Session", which will not be sent');
    const fields = json(
      (await cli(["validate", "--config", config, "--json"])).out,
    );
    expect(fields["tools"][0]).toMatchObject({
      kind: "soap",
      soapVersion: "1.1",
      action: "urn:example:hr/GetEmployee",
    });
  });

  it("an entry that says neither is not exposed, and it says what to add", async () => {
    const { config } = await initialized(
      "  GetEmployee: { access: read }\n  UpdateAddress: {}",
    );
    const { out } = await cli(["validate", "--config", config]);
    expect(out).toContain(
      "UpdateAddress: a write unless its entry says otherwise; add access: read if it only reads, or allowWrite: true",
    );
  });

  it("a listed operation that cannot be used stops it", async () => {
    const { config } = await initialized("  Attach: { access: read }");
    const { status, err } = await cli(["validate", "--config", config]);
    expect(status).toBe(1);
    expect(err).toContain('"Attach" cannot be used');
  });

  it("a snapshot with another hash stops it", async () => {
    const { config, snapshot } = await initialized();
    writeFileSync(snapshot, `${readFileSync(snapshot, "utf8")} `);
    const { status, out } = await cli([
      "validate",
      "--config",
      config,
      "--json",
    ]);
    expect(status).toBe(1);
    expect(json(out)["errors"][0]).toMatchObject({
      code: "hash-mismatch",
      message: expect.stringContaining("api.soap.sha256") as string,
    });
  });

  it("serve --manage refuses it", async () => {
    const { config } = await initialized();
    const { status, err } = await cli([
      "serve",
      "--config",
      config,
      "--manage",
    ]);
    expect(status).toBe(1);
    expect(err).toContain(
      "a configuration with api.soap cannot be served with --manage",
    );
  });

  it("validate warns of a response path the answer cannot have, and of no other", async () => {
    const { config } = await initialized(
      '  GetEmployee: { access: read, response: { select: [name, "address[].street", address.street, nmae] } }',
    );
    const { status, err } = await cli(["validate", "--config", config]);
    expect(status, err).toBe(0);
    const lines = err.split("\n").filter((l) => l.includes("matches nothing"));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('path "address.street"');
    expect(lines[1]).toContain('path "nmae"');
    expect(lines[0]).toContain("the answer the WSDL describes");
  });
});

describe("the library", () => {
  it("reads the operations, builds the catalog, and calls the service", async () => {
    const { config } = await initialized();
    const loaded = await configured(config);
    const description = await loadSoapOperations(loaded);
    expect(description.format).toBe("WSDL 1.1");
    expect(buildCatalog(loaded, description).tools).toMatchObject([
      {
        name: "GetEmployee",
        annotations: { readOnlyHint: true },
        operation: { kind: "soap" },
      },
    ]);
    await expect(loadDescribedOperations(loaded)).rejects.toThrow(TypeError);
    const service = await startServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/xml; charset=utf-8" });
      response.end(
        `<e:Envelope xmlns:e="http://schemas.xmlsoap.org/soap/envelope/"><e:Body><GetEmployeeResponse xmlns="urn:example:hr:messages"><name>Ada</name><address><street xmlns="urn:example:hr:types">Main</street></address></GetEmployeeResponse></e:Body></e:Envelope>`,
      );
    });
    try {
      if (loaded.api.soap === undefined) throw new Error("no api.soap");
      const runtime = await createRuntime(
        {
          ...loaded,
          api: {
            ...loaded.api,
            soap: { ...loaded.api.soap, url: `${service.origin}/hr/?v=1` },
          },
          http: { ...loaded.http, allowPrivateNetwork: true },
        },
        { env: {} },
      );
      const result = await runtime.callTool("GetEmployee", { employeeId: "1" });
      expect(result).toMatchObject({ ok: true, status: 200 });
      expect(JSON.parse(result.body)).toEqual({
        name: "Ada",
        address: [{ street: "Main" }],
      });
      // The WSDL's own address is another one, and is not asked.
      expect(service.requests).toMatchObject([
        {
          method: "POST",
          url: "/hr/?v=1",
          headers: { soapaction: '"urn:example:hr/GetEmployee"' },
        },
      ]);
    } finally {
      await service.close();
    }
  });

  it("rejects a snapshot that is not one", async () => {
    const { config, snapshot } = await initialized();
    const loaded = await configured(config);
    if (loaded.api.soap === undefined) throw new Error("no api.soap");
    writeFileSync(snapshot, "{}");
    const pinned = {
      ...loaded,
      api: {
        ...loaded.api,
        soap: { ...loaded.api.soap, sha256: sha256Hex(Buffer.from("{}")) },
      },
    };
    await expect(loadSoapOperations(pinned)).rejects.toMatchObject({
      code: "invalid-document",
    });
    rmSync(snapshot);
    await expect(loadSoapOperations(loaded)).rejects.toBeInstanceOf(
      OpenApiLoadError,
    );
  });
});

describe("refresh", () => {
  const refresh = (config: string, ...more: string[]) =>
    cli(["refresh", "--config", config, "--json", ...more]);

  it("says when nothing changed", async () => {
    const server = await hrServer();
    const { config } = await fromServer(server);
    const { status, out } = await refresh(config, "--write");
    expect(status).toBe(0);
    expect(json(out)).toMatchObject({
      changed: false,
      pinChanged: false,
      written: [],
    });
  });

  it("shows what a change does to each listed operation, and writes only with --write", async () => {
    const server = await hrServer();
    const { config, snapshot } = await fromServer(
      server,
      "  GetEmployee: { access: read }",
    );
    const before = [
      readFileSync(config, "utf8"),
      readFileSync(snapshot, "utf8"),
    ];
    server.answers["/xsd/messages.xsd"] = {
      body: fixture("xsd/messages.xsd").replace(
        'type="xsd:date" minOccurs="0"',
        'type="xsd:date"',
      ),
    };
    const shown = json((await refresh(config)).out);
    expect(shown).toMatchObject({
      changed: true,
      affected: ["GetEmployee"],
      operations: [{ inputChanged: true, newRequired: ["at"], usable: true }],
      otherChanges: { added: 0, removed: 0, changed: 0 },
      written: [],
    });
    expect([
      readFileSync(config, "utf8"),
      readFileSync(snapshot, "utf8"),
    ]).toEqual(before);

    const text = await cli(["refresh", "--config", config, "--write"]);
    expect(text.status, text.err).toBe(0);
    expect(text.out).toContain("GetEmployee: its input changed");
    expect(text.out).toContain("now required: at");
    const hash = sha256Hex(readFileSync(snapshot));
    expect(hash).toBe(shown["sha256"]["new"]);
    // Only the pin changed in the configuration.
    expect(readFileSync(config, "utf8")).toBe(
      before[0]?.replace(/sha256: .*/, `sha256: ${hash}`),
    );
    expect((await cli(["validate", "--config", config])).status).toBe(0);
  });

  it("says what changed beside the input and the answer", async () => {
    const server = await hrServer();
    const { config } = await fromServer(
      server,
      "  GetEmployee: { access: read }",
    );
    const path = Object.keys(server.answers).find((p) => /wsdl/i.test(p)) ?? "";
    const wsdl = String(server.answers[path]?.body);
    const other = wsdl
      .replace(
        /(address\s+location=")[^"]*"/g,
        '$1https://moved.example.com/hr"',
      )
      .replace(
        /(<(?:\w+:)?binding [^>]*type=[^>]*>)/g,
        '$1<wsaw:UsingAddressing xmlns:wsaw="http://www.w3.org/2006/05/addressing/wsdl"/>',
      );
    expect(other).not.toBe(wsdl);
    server.answers[path] = { body: other };
    expect(json((await refresh(config)).out)).toMatchObject({
      changed: true,
      operations: [],
      addressChange: { new: "https://moved.example.com/hr" },
      policiesChange: { old: [], new: ["WS-Addressing"] },
      newSubstitutes: [],
    });
    const { out } = await cli(["refresh", "--config", config]);
    expect(out).toContain("The address in the WSDL changed: ");
    expect(out).toContain("Calls still go to ");
    expect(out).toContain("not supported: nothing -> WS-Addressing");
    expect(out).toContain("Listed operations affected: none");
  });

  it("repairs a snapshot that is gone or changed", async () => {
    const server = await hrServer();
    const { config, snapshot } = await fromServer(server);
    writeFileSync(snapshot, "broken");
    const { err, out } = await refresh(config, "--write");
    expect(err).toContain("the local snapshot does not load");
    expect(json(out)).toMatchObject({ compared: false, otherChanges: null });
    rmSync(snapshot);
    expect((await refresh(config, "--write")).err).toContain("cannot be read");
    expect((await cli(["validate", "--config", config])).status).toBe(0);
  });

  it("writes nothing when the WSDL cannot be used", async () => {
    const server = await hrServer();
    const { config, snapshot } = await fromServer(server);
    const before = readFileSync(snapshot, "utf8");
    server.answers["/hr?wsdl"] = { body: "<html/>" };
    const { status, out } = await refresh(config, "--write");
    expect(status).toBe(1);
    expect(json(out)["errors"][0].code).toBe("invalid-document");
    server.answers["/hr?wsdl"] = { status: 500 };
    expect((await refresh(config, "--write")).status).toBe(1);
    expect(readFileSync(snapshot, "utf8")).toBe(before);
  });

  it("sets the pin alone when only that differs, and names an operation that is gone", async () => {
    const server = await hrServer();
    const { config } = await fromServer(
      server,
      "  GetEmployee: { access: read }\n  Old: { access: read }",
    );
    writeFileSync(
      config,
      readFileSync(config, "utf8").replace(
        /sha256: .*/,
        `sha256: ${"a".repeat(64)}`,
      ),
    );
    const shown = await cli(["refresh", "--config", config]);
    expect(shown.out).toContain("which is not the hash of this snapshot");
    expect(shown.out).toContain("Old: cannot be used: it is gone");
    expect(shown.out).toContain("--write to save the hash.");
    const { out } = await refresh(config, "--write");
    expect(json(out)).toMatchObject({
      changed: false,
      pinChanged: true,
      written: [config],
    });
  });

  it.runIf(CAN_DENY_ACCESS)(
    "changes neither file when one cannot be written",
    async () => {
      const server = await hrServer();
      const { config, snapshot } = await fromServer(server);
      // The configuration in a directory of its own, which takes no file.
      const locked = tempDir();
      const moved = join(locked, "c.yaml");
      writeFileSync(
        moved,
        readFileSync(config, "utf8").replace(
          /wsdl: .*/,
          `wsdl: ${JSON.stringify(snapshot)}`,
        ),
      );
      const before = readFileSync(snapshot, "utf8");
      server.answers["/xsd/common.xsd"] = {
        body: `${fixture("xsd/common.xsd")}<!-- new -->`,
      };
      chmodSync(locked, 0o555);
      try {
        const { status, err } = await refresh(moved, "--write");
        expect(status).toBe(1);
        expect(err).toContain("nothing was changed");
      } finally {
        chmodSync(locked, 0o755);
      }
      expect(readFileSync(snapshot, "utf8")).toBe(before);
      expect(readdirSync(join(snapshot, ".."))).toHaveLength(2);
    },
  );

  it("has nothing to download for a local WSDL", async () => {
    const { config } = await initialized();
    const { status, out } = await refresh(config);
    expect(status).toBe(1);
    expect(json(out)["errors"][0]).toMatchObject({ code: "no-source-url" });
  });
});

describe("the configuration", () => {
  const SHA = "a".repeat(64);
  const parse = (
    soap: Record<string, unknown>,
    more: Record<string, unknown> = {},
    api: Record<string, unknown> = {},
    env: Record<string, string> = { T: "t" },
  ) => {
    try {
      return {
        config: parseConfig(
          {
            version: 1,
            api: {
              soap: {
                url: "https://a.example/s",
                wsdl: "./a.json",
                sha256: SHA,
                ...soap,
              },
              ...api,
            },
            operations: { Op: { access: "read" } },
            ...more,
          },
          { source: "/etc/c.yaml", env },
        ),
      };
    } catch (error) {
      return { issues: (error as Error).message };
    }
  };

  it("is read, with paths from its folder and origins as origins", () => {
    expect(
      parse({ importOrigins: ["https://B.example:443/"], port: "P" }).config
        ?.api.soap,
    ).toEqual({
      url: "https://a.example/s",
      wsdl: "/etc/a.json",
      sha256: SHA,
      port: "P",
      importOrigins: ["https://b.example"],
    });
  });

  it.each([
    [{ url: "http://a.example/s" }, "must use https"],
    [{ url: "https://u:p@a.example/s" }, "must not contain credentials"],
    [{ url: "https://a.example/s#x" }, "fragment"],
    [{ url: "ftp://a.example/s" }, "must use https"],
    [{ sha256: undefined }, "sha256"],
    [{ importOrigins: ["https://a.example/path"] }, "must be an origin"],
    [{ importOrigins: ["https://a.example?x"] }, "must be an origin"],
    [{ importOrigins: ["*"] }, "must be an origin"],
    [{ extra: 1 }, "extra"],
  ])("refuses %j", (soap, message) => {
    expect(parse(soap).issues).toContain(message);
  });

  it("takes plain http only with allowPrivateNetwork", () => {
    expect(
      parse(
        { url: "http://127.0.0.1/s" },
        { http: { allowPrivateNetwork: true } },
      ).issues,
    ).toBeUndefined();
  });

  it.each([
    [{}, { baseUrl: "https://a.example" }, "api.baseUrl"],
    [{}, { openapi: "./o.yaml" }, "api.openapi"],
    [{}, { headers: { A: "b" } }, "api.headers"],
    [
      { credentials: { type: "query", parameter: "k", env: "T" } },
      {},
      "api.soap",
    ],
    [
      { credentials: { type: "cookie", cookie: "k", env: "T" } },
      {},
      "api.soap",
    ],
    [{ credentials: { type: "person" } }, {}, "credentials.type"],
    [
      { operations: { Op: { response: { xmlToJson: true } } } },
      {},
      "always given as JSON",
    ],
    [
      { operations: { Op: { response: { files: ["image/*"] } } } },
      {},
      "only the files of an HTTP API",
    ],
    [
      { operations: { Op: { response: { headers: ["Link"] } } } },
      {},
      "only the headers of an HTTP API",
    ],
    [
      { operations: { Op: { response: { stream: {} } } } },
      {},
      "only an HTTP API's answer is read as a stream",
    ],
    [
      { operations: { Op: { request: { method: "GET", path: "/a" } } } },
      {},
      "request",
    ],
  ])("refuses %j with %j beside it", (more, api, message) => {
    expect(parse({}, more, api).issues).toContain(message);
  });

  it("refuses INSTANT_MCP_BASE_URL, which would move the calls", () => {
    expect(
      parse({}, {}, {}, { INSTANT_MCP_BASE_URL: "https://evil.example" })
        .issues,
    ).toContain("api.soap.url");
  });
});
