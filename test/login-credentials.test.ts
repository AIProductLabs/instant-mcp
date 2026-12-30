// `credentials.type: login` outside the executor (specs/315-login-call): what
// the configuration refuses, what validate says and checks, that the login is
// no tool, and calls through `serve` for a token and for a cookie.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Ajv } from "ajv";
import { afterEach, describe, expect, it } from "vitest";
import { run, type CliIo } from "../src/cli/run.js";
import {
  ConfigError,
  configJsonSchema,
  credentialCookies,
  credentialEnvNames,
  credentialParameters,
  parseConfig,
} from "../src/config/index.js";
import { isLogin } from "../src/described/login.js";
import {
  StdioTransportAdapter,
  type TransportAdapter,
} from "../src/transport/index.js";
import { startServer, type TestServer } from "./executor/helpers.js";

const PETSTORE = resolve(__dirname, "openapi/fixtures/petstore.yaml");
const PASSWORD = "cli-login-password-315-QQQQ";
const ENV = { PETS_USER: "pets-agent", PETS_PASSWORD: PASSWORD };

const dirs: string[] = [];
const servers: TestServer[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

type Json = Record<string, unknown>;

const LOGIN = {
  type: "login",
  request: {
    path: "/login",
    body: { json: { user: "{user}", password: "{password}" } },
  },
  secrets: { user: { env: "PETS_USER" }, password: { env: "PETS_PASSWORD" } },
  tokens: [{ from: { json: "token" } }],
};
const COOKIE = {
  ...LOGIN,
  request: {
    path: "/login",
    body: { form: { user: "{user}", password: "{password}" } },
  },
  tokens: [{ from: { cookie: "SID" } }],
};

function document(credentials: unknown, more: Json = {}): Json {
  return {
    version: 1,
    api: { openapi: PETSTORE, baseUrl: "https://api.example.com/v1" },
    operations: { listPets: null, showPetById: null },
    credentials,
    ...more,
  };
}

function issues(credentials: unknown, more: Json = {}, env: Json = ENV) {
  try {
    parseConfig(document(credentials, more), {
      source: "/etc/x.yaml",
      env: env as Record<string, string>,
    });
  } catch (error) {
    if (error instanceof ConfigError)
      return error.issues.map(({ path, message }) => `${path}: ${message}`);
    throw error;
  }
  return [];
}

const request = (more: Json) => ({
  ...LOGIN,
  request: { ...LOGIN.request, ...more },
});

describe("the configuration of a login", () => {
  const schema = new Ajv({ strict: false, validateFormats: false }).compile(
    configJsonSchema(),
  );

  it("is accepted by the loader and by the JSON Schema", () => {
    for (const credentials of [
      LOGIN,
      COOKIE,
      {
        ...LOGIN,
        request: {
          url: "https://accounts.example.com/login",
          method: "PUT",
          query: { app: "agent" },
          headers: { Authorization: "{user}" },
          body: { json: { password: "{password}" } },
        },
        tokens: [
          { from: { json: "a" }, to: { header: "X-A", scheme: "Token" } },
          { from: { header: "X-CSRF" }, to: { cookie: "csrf" } },
          { from: { cookie: "SID" } },
          { from: { json: "b.c" }, to: { query: "sid" } },
        ],
        lifetimeSeconds: 600,
        expiresIn: "life",
        refusedStatus: [401, 403],
        logout: {
          method: "DELETE",
          path: "/login",
          query: { all: "no" },
          headers: { "X-Reason": "stop" },
          body: { form: { reason: "{{stop}}" } },
        },
      },
      { ...LOGIN, logout: { path: "/logout" } },
    ]) {
      expect(issues(credentials)).toEqual([]);
      expect(schema(document(credentials))).toBe(true);
    }
  });

  it("names its variables, cookies and parameters", () => {
    const { credentials } = parseConfig(
      document({
        ...COOKIE,
        tokens: [
          ...COOKIE.tokens,
          { from: { json: "sid" }, to: { query: "_sid" } },
        ],
      }),
      { source: "/etc/x.yaml", env: ENV },
    );
    expect(credentials && credentialEnvNames(credentials)).toEqual([
      "PETS_USER",
      "PETS_PASSWORD",
    ]);
    expect(credentialCookies(credentials)).toEqual(["SID"]);
    expect(credentialParameters(credentials)).toEqual(["_sid"]);
  });

  it.each<[string, unknown, string]>([
    [
      "a secret in the path",
      request({ path: "/login/{password}" }),
      "credentials.request.path: must not have a value in braces",
    ],
    [
      "a secret in the query",
      request({ query: { p: "{password}" } }),
      "credentials.request.query.p: must be fixed text",
    ],
    [
      "a password in the query of the address",
      {
        ...LOGIN,
        request: {
          url: "https://a.example/login?Password=hunter2-315",
          body: LOGIN.request.body,
        },
      },
      "credentials.request.url: must not have a secret in the query parameter Password",
    ],
    [
      "a password in the query",
      request({ query: { password: "hunter2-315" } }),
      "credentials.request.query.password: must not be a secret",
    ],
    [
      "a password in the body",
      request({ body: { json: { user: "{user}", Password: "hunter2-315" } } }),
      "credentials.request.body.json.Password: must not be written in this file",
    ],
    [
      "a password in a form",
      request({ body: { form: { user: "{user}", pwd: "hunter2-315" } } }),
      "credentials.request.body.form.pwd: must not be written in this file",
    ],
    [
      "a password in basic",
      request({ basic: { username: "a", password: "hunter2-315" } }),
      "credentials.request.basic.password: must not be written in this file",
    ],
    [
      "an undeclared name",
      request({ body: { json: ["{user}", "{password}", "{otp}"] } }),
      "the value {otp} is not declared under secrets",
    ],
    [
      "an unused name",
      request({ body: { json: { password: "{password}" } } }),
      'credentials.secrets.user: is not used: write "{user}"',
    ],
    [
      "a body with GET",
      request({ method: "GET" }),
      "credentials.request.body: is not sent with GET",
    ],
    [
      "path and url",
      request({ url: "https://a.example/login" }),
      "must have only one of path, url",
    ],
    [
      "plain http",
      {
        ...LOGIN,
        request: { url: "http://a.example/login", body: LOGIN.request.body },
      },
      "credentials.request.url: must use https",
    ],
    [
      "no secret",
      { ...LOGIN, secrets: {} },
      "credentials.secrets: must have at least one entry",
    ],
    [
      "no token",
      { ...LOGIN, tokens: [] },
      "credentials.tokens: must have at least one entry",
    ],
    [
      "two tokens in one place",
      {
        ...LOGIN,
        tokens: [
          { from: { json: "a" } },
          { from: { json: "b" }, to: { header: "authorization" } },
        ],
      },
      "credentials.tokens[1]: is sent in",
    ],
    [
      "a list in a path",
      { ...LOGIN, tokens: [{ from: { json: "a[].b" } }] },
      "must name one value, so it cannot have []",
    ],
    [
      "a status that says something else",
      { ...LOGIN, refusedStatus: [500] },
      "must be one of 401, 403, 419, 440",
    ],
    [
      "a logout on another host",
      { ...LOGIN, logout: { url: "https://b.example/logout" } },
      "credentials.logout",
    ],
    [
      "a list of credentials",
      [LOGIN, { type: "bearer", env: "PETS_USER" }],
      "credentials",
    ],
  ])("refuses %s, without repeating a value", (_name, credentials, text) => {
    const found = issues(credentials).join("\n");
    expect(found).toContain(text);
    expect(found).not.toContain("hunter2-315");
  });

  it.each<[string, Json, string]>([
    [
      "a secret inside other text",
      { headers: { "X-Key": "key {user}" } },
      'credentials.request.headers["X-Key"]: ',
    ],
    [
      "a broken character in the query",
      { query: { app: "\ud800" } },
      "credentials.request.query.app: is not valid Unicode text",
    ],
    [
      "a password in a header",
      { headers: { Pass: "hunter2-315" } },
      "credentials.request.headers.Pass: must not be",
    ],
    [
      "a header value that is not ASCII",
      { headers: { "X-Kind": "h\u00e9 hunter2-315" } },
      'credentials.request.headers["X-Kind"]: must be printable ASCII',
    ],
    [
      "a ':' in the username of basic",
      { basic: { username: "a:hunter2-315", password: "{password}" } },
      "credentials.request.basic.username: must not contain ':'",
    ],
    [
      "basic beside an Authorization header",
      {
        headers: { Authorization: "{user}" },
        basic: { username: "{user}", password: "{password}" },
      },
      "credentials.request.basic: is not used with an Authorization header",
    ],
  ])("refuses %s in the login", (_name, more, text) => {
    const found = issues(request(more)).join("\n");
    expect(found).toContain(text);
    expect(found).not.toContain("hunter2-315");
  });

  it.each<[string, Json, string]>([
    ["a secret in the path", { path: "/out/{user}" }, "path: must not have a"],
    [
      "a path that is no address",
      { path: "/out", query: { a: "\ud800" } },
      "query.a: is not valid Unicode text",
    ],
    [
      "a secret in the query",
      { path: "/out", query: { u: "{user}" } },
      "query.u: must be fixed text",
    ],
    [
      "a password in the query",
      { path: "/out", query: { password: "hunter2-315" } },
      "query.password: must not be a secret",
    ],
    [
      "a secret in a header",
      { path: "/out", headers: { "X-User": "{user}" } },
      'headers["X-User"]: must be fixed text',
    ],
    [
      "a header value that is not ASCII",
      { path: "/out", headers: { "X-Kind": "h\u00e9 hunter2-315" } },
      'headers["X-Kind"]: must be printable ASCII',
    ],
    [
      "Authorization",
      { path: "/out", headers: { Authorization: "hunter2-315" } },
      "headers.Authorization: must not be set here",
    ],
    [
      "the header of a token",
      { path: "/out", headers: { "x-sid": "hunter2-315" } },
      'headers["x-sid"]: is where a token is sent',
    ],
    [
      "the query parameter of a token",
      { path: "/out", query: { _sid: "hunter2-315" } },
      "query._sid: is where a token is sent",
    ],
    [
      "a secret in the body",
      { path: "/out", body: { json: { user: ["{user}"] } } },
      "body.json.user[0]: must be fixed text",
    ],
    [
      "a password in the body",
      { path: "/out", body: { form: { pwd: "hunter2-315" } } },
      "body.form.pwd: must not be a secret",
    ],
    [
      "a body with GET",
      { path: "/out", method: "GET", body: { json: {} } },
      "body: is not sent with GET",
    ],
    ["another method", { path: "/out", method: "PATCH" }, "method: must be"],
  ])("refuses %s in the logout", (_name, logout, text) => {
    const found = issues({
      ...LOGIN,
      tokens: [
        { from: { json: "a" }, to: { header: "X-Sid" } },
        { from: { json: "a" }, to: { query: "_sid" } },
      ],
      logout,
    }).join("\n");
    expect(found).toContain(`credentials.logout.${text}`);
    expect(found).not.toContain("hunter2-315");
  });

  it("refuses a variable that is not set, or that its place cannot carry", () => {
    expect(issues(LOGIN, {}, { PETS_USER: "a" }).join()).toContain(
      "credentials.secrets.password.env",
    );
    const found = issues(
      request({ headers: { "X-Key": "{password}" }, body: { json: "{user}" } }),
      {},
      { ...ENV, PETS_PASSWORD: "hunter2-315\nX-Other: 1" },
    ).join();
    expect(found).toContain("credentials.secrets.password.env");
    expect(found).not.toContain("hunter2-315");
  });

  it("refuses the header of a token among api.headers", () => {
    expect(
      issues(
        {
          ...LOGIN,
          tokens: [{ from: { json: "a" }, to: { header: "X-Sid" } }],
        },
        {
          api: {
            openapi: PETSTORE,
            baseUrl: "https://api.example.com",
            headers: { "x-sid": "1" },
          },
        },
      ).join(),
    ).toContain(
      "must not be the header named by credentials.tokens[0].to.header",
    );
  });
});

/** An API with a login, whose sessions the test ends. */
async function api() {
  const state = {
    logins: 0,
    logouts: 0,
    logoutStatus: 204,
    writes: 0,
    live: "",
    password: PASSWORD,
  };
  const s = await startServer((req, res) => {
    const json = (status: number, body: unknown, headers = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    };
    if (req.url === "/login") {
      state.logins += 1;
      const isJson = req.headers["content-type"]?.includes("json") === true;
      const password = isJson
        ? (JSON.parse(req.body) as Json)["password"]
        : new URLSearchParams(req.body).get("password");
      const n = state.logins;
      setTimeout(() => {
        if (password !== state.password)
          return json(401, { error: `wrong password ${String(password)}` });
        state.live = `cli-login-token-${n}`;
        return json(
          200,
          { token: state.live },
          { "set-cookie": `SID=${state.live}; HttpOnly` },
        );
      }, 15);
      return;
    }
    const sent =
      req.headers.authorization === `Bearer ${state.live}` ||
      req.headers.cookie === `SID=${state.live}`;
    if (req.url === "/logout") {
      if (sent) state.logouts += 1;
      state.live = "";
      res.writeHead(state.logoutStatus).end();
      return;
    }
    if (req.method === "POST") state.writes += 1;
    json(state.live !== "" && sent ? 200 : 401, { echo: req.headers });
  });
  servers.push(s);
  return Object.assign(state, { origin: s.origin });
}

function config(origin: string, credentials: unknown, more: Json = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-login-"));
  dirs.push(dir);
  const path = join(dir, "config.yaml");
  // JSON is YAML.
  writeFileSync(
    path,
    JSON.stringify(
      document(credentials, {
        api: { openapi: PETSTORE, baseUrl: origin },
        operations: {
          listPets: null,
          showPetById: null,
          createPet: { allowWrite: true },
        },
        http: { allowPrivateNetwork: true },
        ...more,
      }),
    ),
  );
  return path;
}

async function cli(
  argv: string[],
  transport?: TransportAdapter,
  signal?: AbortSignal,
) {
  const io = { out: "", err: "" };
  const sink: CliIo = {
    stdout: (text) => void (io.out += text),
    stderr: (text) => void (io.err += text),
  };
  const code = await run(argv, sink, {
    env: ENV,
    ...(transport !== undefined && { transport: () => transport }),
    ...(signal !== undefined && { signal }),
  });
  return { code, ...io };
}

/** Runs `serve` and gives the test a function that calls a tool. */
async function serving(
  path: string,
  use: (
    call: (name?: string, args?: Json) => Promise<string>,
    client: Client,
  ) => Promise<void>,
) {
  const texts: string[] = [];
  const result = await cli(["serve", "--config", path], {
    serve: async (mcp) => {
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "test", version: "0" });
      await mcp.connect(serverSide);
      await client.connect(clientSide);
      await use(async (name = "showPetById", args = { petId: "1" }) => {
        const answer = await client.callTool({ name, arguments: args });
        const text = JSON.stringify(answer);
        texts.push(text);
        return text;
      }, client);
      await client.close();
    },
    close: () => Promise.resolve(),
  });
  expect(result.code).toBe(0);
  expect(texts.join("") + result.out + result.err).not.toMatch(
    /cli-login-token|cli-login-password/,
  );
}

describe.each([
  ["a token", LOGIN],
  ["a cookie", COOKIE],
])("serve with a login that gives %s", (_name, credentials) => {
  it("signs in once for parallel calls, and again when the session ended", async () => {
    const a = await api();
    await serving(config(a.origin, credentials), async (call, client) => {
      const { tools } = await client.listTools();
      expect(tools.map(({ name }) => name).sort()).toEqual([
        "createPet",
        "listPets",
        "showPetById",
      ]);
      expect(a.logins).toBe(0);
      const first = await Promise.all(Array.from({ length: 10 }, () => call()));
      // The API echoes what it was sent.
      for (const text of first) expect(text).toContain("[REDACTED]");
      expect(a.logins).toBe(1);

      a.live = "";
      for (const text of await Promise.all([call(), call(), call()]))
        expect(text).not.toContain('"isError":true');
      expect(a.logins).toBe(2);
    });
  });

  it("does not repeat a refused write, nor a refused login", async () => {
    const a = await api();
    await serving(config(a.origin, credentials), async (call) => {
      await call();
      a.live = "";
      const write = await call("createPet", { body: { id: 1, name: "Rex" } });
      expect(write).toContain('"isError":true');
      expect(a.writes).toBe(1);
      expect(a.logins).toBe(2);
    });

    const b = await api();
    b.password = "another";
    await serving(config(b.origin, credentials), async (call) => {
      const all = await Promise.all([call(), call(), call()]);
      for (const text of [...all, await call()])
        expect(text).toContain(
          "the API refused the login (401). It is not tried again",
        );
      expect(b.logins).toBe(1);
    });
  });

  it("logs out when the client goes, and only with logout", async () => {
    const a = await api();
    const withLogout = { ...credentials, logout: { path: "/logout" } };
    await serving(config(a.origin, withLogout), async (call) => {
      await call();
      expect(a.logouts).toBe(0);
    });
    expect([a.logins, a.logouts, a.live]).toEqual([1, 1, ""]);

    const b = await api();
    await serving(config(b.origin, credentials), async (call) => {
      await call();
    });
    expect([b.logins, b.logouts]).toEqual([1, 0]);
  });
});

describe("serve with a logout", () => {
  it("logs out when it is told to stop by a signal alone", async () => {
    const a = await api();
    const path = config(a.origin, { ...LOGIN, logout: { path: "/logout" } });
    const stop = new AbortController();
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "0" });
    let ended = () => {};
    const over = new Promise<void>((done) => (ended = done));
    const result = await cli(
      ["serve", "--config", path],
      {
        serve: async (mcp) => {
          await mcp.connect(serverSide);
          await client.connect(clientSide);
          await client.callTool({
            name: "showPetById",
            arguments: { petId: "1" },
          });
          stop.abort();
          await over;
        },
        close: () => Promise.resolve(ended()),
      },
      stop.signal,
    );
    expect(result.code).toBe(0);
    expect([a.logins, a.logouts]).toEqual([1, 1]);
  });
});

it("serve with a logout does not start when it was already told to stop", async () => {
  const a = await api();
  const path = config(a.origin, { ...LOGIN, logout: { path: "/logout" } });
  // The adapter of the command itself, whose input never ends.
  const result = await cli(
    ["serve", "--config", path],
    new StdioTransportAdapter(new PassThrough(), new PassThrough()),
    AbortSignal.abort(),
  );
  expect(result.code).toBe(0);
  expect(a.logins).toBe(0);
});

describe("validate with a login", () => {
  it("makes no login by itself, and one with --check-credentials", async () => {
    for (const credentials of [LOGIN, COOKIE]) {
      const a = await api();
      const path = config(a.origin, credentials);
      expect((await cli(["validate", "--config", path])).code).toBe(0);
      expect(a.logins).toBe(0);
      const args = ["validate", "--config", path, "--check-credentials"];
      const { code, out, err } = await cli(args);
      expect(code).toBe(0);
      expect(out).toContain("Credentials: the login gave every token.");
      expect(a.logins).toBe(1);
      const json = await cli([...args, "--json"]);
      expect(JSON.parse(json.out)).toMatchObject({
        ok: true,
        credentials: { type: "login", checked: true },
      });
      expect(out + err + json.out + json.err).not.toMatch(/cli-login-/);
    }
  });

  it("logs out after --check-credentials, and says what was answered", async () => {
    const a = await api();
    const path = config(a.origin, { ...LOGIN, logout: { path: "/logout" } });
    const args = ["validate", "--config", path, "--check-credentials"];
    const { code, out } = await cli(args);
    expect(code).toBe(0);
    expect(out).toContain("and the logout answered 204\n");
    expect([a.logins, a.logouts]).toEqual([1, 1]);

    a.logoutStatus = 404;
    expect((await cli(args)).out).toContain(
      "and the logout answered 404, so the session may not have ended",
    );
    const json = await cli([...args, "--json"]);
    expect(JSON.parse(json.out)).toMatchObject({
      ok: true,
      credentials: { type: "login", checked: true, logoutStatus: 404 },
    });
  });

  it("exits 1 when the login is refused", async () => {
    const a = await api();
    a.password = "another";
    const { code, out, err } = await cli([
      "validate",
      "--config",
      config(a.origin, LOGIN),
      "--check-credentials",
    ]);
    expect(code).toBe(1);
    expect(err).toContain(
      "the API refused the login (401). It is not tried again, because that can lock the account. Check PETS_USER and PETS_PASSWORD",
    );
    expect(out + err).not.toMatch(/cli-login-|wrong password/);
  });

  it("warns of a token in the URL, and of one account for every caller", async () => {
    const path = config(
      "https://api.example.com",
      { ...LOGIN, tokens: [{ from: { json: "a" }, to: { query: "sid" } }] },
      {
        server: {
          transport: "http",
          auth: {
            type: "oauth",
            issuer: "https://id.example.com",
            audience: "https://mcp.example.com/mcp",
            allow: { subjects: ["a"] },
          },
        },
      },
    );
    const { out, err } = await cli(["validate", "--config", path, "--json"]);
    const codes = (
      JSON.parse(out) as { warnings: { code: string }[] }
    ).warnings.map(({ code }) => code);
    expect(codes, err).toEqual(
      expect.arrayContaining(["credential-in-url", "shared-account"]),
    );
  });

  it("refuses an operation that is the login", async () => {
    const { code, err } = await cli([
      "validate",
      "--config",
      config("https://api.example.com", {
        ...LOGIN,
        request: { ...LOGIN.request, path: "/pets/" },
      }),
    ]);
    expect(code).toBe(1);
    expect(err).toContain(
      '"createPet" is the login that credentials.request makes, which is not a tool',
    );
  });

  it("refuses an operation that is the logout", async () => {
    const { code, err } = await cli([
      "validate",
      "--config",
      config("https://api.example.com", {
        ...LOGIN,
        logout: { path: "/pets" },
      }),
    ]);
    expect(code).toBe(1);
    expect(err).toContain(
      '"createPet" is the logout that credentials.logout makes, which is not a tool',
    );
  });

  it("tells the login by its fixed query, for an API with one path", async () => {
    const validate = (cmd: string) =>
      cli([
        "validate",
        "--config",
        config(
          "https://api.example.com",
          {
            ...LOGIN,
            request: {
              ...LOGIN.request,
              path: "/api",
              query: { cmd: "login" },
            },
          },
          {
            api: { baseUrl: "https://api.example.com" },
            operations: {
              call: {
                allowWrite: true,
                description: "One call of the API.",
                request: {
                  method: "POST",
                  path: "/api",
                  query: { cmd, page: "{page}" },
                  inputs: { page: { type: "integer" } },
                },
              },
            },
          },
        ),
      ]);
    const other = await validate("list");
    expect(other.code, other.err).toBe(0);
    const login = await validate("login");
    expect(login.code).toBe(1);
    expect(login.err).toContain(
      '"call" is the login that credentials.request makes',
    );
  });

  it("is not served with --manage", async () => {
    const { code, err } = await cli([
      "serve",
      "--manage",
      "--config",
      config("https://api.example.com", LOGIN),
    ]);
    expect(code).toBe(1);
    expect(err).toContain("cannot be served with --manage");
  });
});

describe("the address of a login", () => {
  const address = (url: string) => ({
    method: "POST" as const,
    url: new URL(url),
  });
  const at = (login: string, url: string) =>
    isLogin(address(login), "POST", new URL(url));

  it("is the same however a server lets it be written", () => {
    for (const url of [
      "https://a.example/api/login/",
      "https://a.example/api//login",
      "https://a.example/api/%6Cogin?x=1",
    ])
      expect(at("https://a.example/api/login", url)).toBe(true);
    expect(at("https://a.example/a%zz", "https://a.example/a%zz/")).toBe(true);
  });

  it("is not another path, host, method or fixed query", () => {
    const login = "https://a.example/login?cmd=in";
    expect(at(login, "https://a.example/login?cmd=in")).toBe(true);
    expect(at(login, "https://a.example/login?cmd=out")).toBe(false);
    expect(at(login, "https://a.example/logins?cmd=in")).toBe(false);
    expect(at(login, "https://b.example/login?cmd=in")).toBe(false);
    expect(isLogin(address(login), "GET", new URL(login))).toBe(false);
  });
});
