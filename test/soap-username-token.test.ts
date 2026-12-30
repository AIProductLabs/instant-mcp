// `credentials.type: wss-username` (#304, specs/304-soap-username-token): the
// WS-Security username token of a SOAP request, against a local service that
// reads and checks it with code of its own.
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ajv } from "ajv";
import { SaxesParser } from "saxes";
import { afterEach, describe, expect, it, vi } from "vitest";
import { run, type CliDeps } from "../src/cli/run.js";
import {
  ConfigError,
  configJsonSchema,
  credentialEnvNames,
  parseConfig,
  type CredentialsRef,
} from "../src/config/index.js";
import {
  credentialProviderFor,
  KEYCHAIN_REREAD_MS,
  type ExecutionLogEntry,
} from "../src/executor/index.js";
import { createRuntime, loadConfig, loadSoapOperations } from "../src/index.js";
import { sha256Hex } from "../src/openapi/index.js";
import type { SoapOperation, SoapVersion } from "../src/openapi/types.js";
import { ENVELOPE_NS } from "../src/soap/envelope.js";
import {
  SoapExecutor,
  type SoapExecutorOptions,
} from "../src/soap/executor.js";
import { soapOperation } from "../src/soap/source.js";
import { renderSnapshot } from "../src/soap/snapshot.js";
import { passwordDigest } from "../src/soap/username-token.js";
import { readWsdl } from "../src/soap/wsdl.js";
import {
  httpSettings,
  startServer,
  type TestServer,
} from "./executor/helpers.js";
import { MemoryKeychain } from "./helpers/keychain.js";
import { filesOf, schema, wsdl, type WsdlParts } from "./helpers/wsdl.js";

const WSS = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss";
const WSSE = `${WSS}-wssecurity-secext-1.0.xsd`;
const WSU = `${WSS}-wssecurity-utility-1.0.xsd`;
const USER = 'svc<user>&"1';
const PASSWORD = "pä<ss>&\"wo'rd";
const ESCAPED = "pä&lt;ss&gt;&amp;&quot;wo&apos;rd";
const ENV = { WSS_USER: USER, WSS_PASS: PASSWORD };
const SCHEMAS = schema('<xs:element name="Op" type="xs:string"/>');

const servers: TestServer[] = [];
const dirs: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(servers.splice(0).map((server) => server.close()));
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

const ref = (
  passwordType: "text" | "digest",
  more: Record<string, unknown> = {},
) =>
  ({
    type: "wss-username",
    passwordType,
    usernameEnv: "WSS_USER",
    env: "WSS_PASS",
    ...more,
  }) as CredentialsRef;

interface Leaf {
  readonly text: string;
  readonly attributes: Readonly<Record<string, string>>;
}
interface Token {
  /** The path of each element, by `{namespace}name`. */
  readonly leaves: ReadonlyMap<string, Leaf>;
}

/** Every element of an envelope that has text, by its path. */
function read(text: string): Token {
  const leaves = new Map<string, Leaf>();
  const path: string[] = [];
  const parser = new SaxesParser({ xmlns: true });
  let own = "";
  let attributes: Record<string, string> = {};
  parser.on("opentag", (tag) => {
    path.push(`{${tag.uri}}${tag.local}`);
    own = "";
    attributes = Object.fromEntries(
      Object.values(tag.attributes)
        .filter((a) => a.prefix !== "xmlns")
        .map((a) => [`{${a.uri}}${a.local}`, a.value]),
    );
    leaves.set(path.join("/"), { text: "", attributes });
  });
  parser.on("text", (part) => (own += part));
  parser.on("closetag", () => {
    const at = path.join("/");
    const known = leaves.get(at);
    if (own !== "" && known !== undefined)
      leaves.set(at, { ...known, text: own });
    own = "";
    path.pop();
  });
  parser.write(text).close();
  return { leaves };
}

const answer = (body: string, version: SoapVersion) =>
  `<e:Envelope xmlns:e="${ENVELOPE_NS[version]}"><e:Body>${body}</e:Body></e:Envelope>`;
const accepted = (text: string, version: SoapVersion) =>
  answer(`<Op xmlns="urn:t">${text}</Op>`, version);

/** What the token of a request says, or why the service refuses it. */
function check(
  body: string,
  version: SoapVersion,
  used: Set<string>,
): { form: string; digest?: string } | { refused: string } {
  const { leaves } = read(body);
  const ns = ENVELOPE_NS[version];
  const security = `{${ns}}Envelope/{${ns}}Header/{${WSSE}}Security`;
  if (leaves.get(security)?.attributes[`{${ns}}mustUnderstand`] !== "1")
    return { refused: "no security header" };
  const token = `${security}/{${WSSE}}UsernameToken`;
  const password = leaves.get(`${token}/{${WSSE}}Password`);
  const form = password?.attributes["{}Type"]?.split("#")[1] ?? "";
  if (leaves.get(`${token}/{${WSSE}}Username`)?.text !== USER)
    return { refused: "unknown user" };
  if (form === "PasswordText")
    return password?.text === PASSWORD ? { form } : { refused: "password" };
  const nonce = leaves.get(`${token}/{${WSSE}}Nonce`);
  const created = leaves.get(`${token}/{${WSU}}Created`)?.text ?? "";
  if (
    nonce?.attributes["{}EncodingType"] !==
    `${WSS}-soap-message-security-1.0#Base64Binary`
  )
    return { refused: "encoding" };
  if (used.has(nonce.text)) return { refused: "replayed" };
  used.add(nonce.text);
  if (Math.abs(Date.now() - Date.parse(created)) > 60_000)
    return { refused: "stale" };
  const expected = createHash("sha1")
    .update(
      Buffer.concat([
        Buffer.from(nonce.text, "base64"),
        Buffer.from(created + PASSWORD, "utf8"),
      ]),
    )
    .digest("base64");
  return password?.text === expected
    ? { form, digest: expected }
    : { refused: "password" };
}

/** A service that answers with the form it accepted, or a fault. */
async function service(
  version: SoapVersion = "1.1",
  first?: { status: number; location?: string },
): Promise<TestServer> {
  const used = new Set<string>();
  let count = 0;
  const server = await startServer((request, response) => {
    const result = check(request.body, version, used);
    const type =
      version === "1.1" ? "text/xml" : "application/soap+xml; charset=utf-8";
    if (count++ === 0 && first !== undefined) {
      response.writeHead(first.status, {
        ...(first.location !== undefined && { location: first.location }),
      });
      response.end();
      return;
    }
    if ("refused" in result) {
      response.writeHead(500, { "content-type": type });
      response.end(
        answer(
          version === "1.1"
            ? `<e:Fault><faultcode xmlns:w="${WSSE}">w:FailedAuthentication</faultcode><faultstring>${result.refused}</faultstring></e:Fault>`
            : `<e:Fault><e:Code><e:Value>e:Sender</e:Value></e:Code><e:Reason><e:Text xml:lang="en">${result.refused}</e:Text></e:Reason></e:Fault>`,
          version,
        ),
      );
      return;
    }
    response.writeHead(200, { "content-type": type });
    response.end(accepted(result.form, version));
  });
  servers.push(server);
  return server;
}

function op(
  version: SoapVersion = "1.1",
  access: "read" | "write" = "read",
): SoapOperation {
  const [found] = readWsdl(filesOf(wsdl({ schemas: SCHEMAS }))).operations;
  if (found === undefined) throw new Error("no operation");
  return soapOperation(found, version, access);
}

function setup(
  origin: string,
  credentials: CredentialsRef,
  env: Record<string, string> = ENV,
  more: Partial<SoapExecutorOptions> = {},
) {
  const log: ExecutionLogEntry[] = [];
  const executor = new SoapExecutor({
    url: `${origin}/svc`,
    http: httpSettings({ allowPrivateNetwork: true }),
    credentialProvider: credentialProviderFor(credentials, env),
    logger: { log: (entry) => log.push(entry) },
    ...more,
  });
  return { executor, log };
}
const ARGS = { value: "x" };

describe("a username token at a service", () => {
  const forms = [
    ["text", "1.1", "PasswordText"],
    ["text", "1.2", "PasswordText"],
    ["digest", "1.1", "PasswordDigest"],
    ["digest", "1.2", "PasswordDigest"],
  ] as const;

  it.each(forms)("%s is accepted with SOAP %s", async (type, version, form) => {
    const server = await service(version);
    const { executor } = setup(server.origin, ref(type));
    const result = await executor.execute(op(version), ARGS);
    expect(result, result.body).toMatchObject({ ok: true });
    expect(JSON.parse(result.body)).toEqual({ value: form });
    // Nowhere but in the envelope, and the digest form never has the password.
    const [request] = server.requests;
    expect(request?.headers.authorization).toBeUndefined();
    expect(request?.body.includes(ESCAPED)).toBe(type === "text");
    expect(request?.body).not.toContain(PASSWORD);
  });

  it.each(forms)(
    "%s with a wrong password is a fault, with SOAP %s",
    async (type, version) => {
      const server = await service(version);
      const { executor, log } = setup(server.origin, ref(type), {
        ...ENV,
        WSS_PASS: "wrong-304",
      });
      const result = await executor.execute(op(version), ARGS);
      expect(result).toMatchObject({ ok: false, errorCode: "soap-fault" });
      expect(result.body).toContain("Reason: password");
      expect(result.body + JSON.stringify(log)).not.toContain("wrong-304");
      expect(server.requests).toHaveLength(1);
    },
  );

  it.each([
    ["text", "WSS_USER"],
    ["text", "WSS_PASS"],
    ["digest", "WSS_USER"],
    ["digest", "WSS_PASS"],
  ] as const)(
    "%s without the variable %s sends nothing",
    async (type, name) => {
      const server = await service();
      const { executor } = setup(server.origin, ref(type), {
        ...ENV,
        [name]: "",
      });
      const result = await executor.execute(op(), ARGS);
      expect(result.errorCode).toBe("credential-unavailable");
      expect(result.body).toContain(`environment variable ${name} is unset`);
      expect(server.requests).toEqual([]);
    },
  );

  it("sends nothing for a value the envelope cannot carry, and does not show it", async () => {
    const server = await service();
    for (const value of ["hunter2\n", "hunter2\u0000", "hunter2\ufffe"]) {
      const { executor } = setup(server.origin, ref("digest"), {
        ...ENV,
        WSS_PASS: value,
      });
      const result = await executor.execute(op(), ARGS);
      expect(result.errorCode).toBe("credential-unavailable");
      expect(result.body).toContain(
        "WSS_PASS has a character a username token cannot carry",
      );
      expect(result.body).not.toContain("hunter2");
    }
    expect(server.requests).toEqual([]);
  });
});

describe("the nonce and the time", () => {
  const nonces = (server: TestServer) =>
    server.requests.map(
      ({ body }) => /<wsse:Nonce[^>]*>([^<]+)</.exec(body)?.[1],
    );

  it("give the digest of the profile", () => {
    // Computed with Python's hashlib.
    expect(
      passwordDigest(
        Uint8Array.from({ length: 16 }, (_, i) => i),
        "2026-12-29T10:00:00.000Z",
        'pä<ss>&"word',
      ),
    ).toBe("Srt4/E1IxeNypRmvzM9HSYXdXeE=");
  });

  it("are new for each call", async () => {
    const server = await service();
    const { executor } = setup(server.origin, ref("digest"));
    for (let i = 0; i < 3; i++)
      expect((await executor.execute(op(), ARGS)).ok).toBe(true);
    expect(new Set(nonces(server)).size).toBe(3);
    expect(
      Buffer.from(nonces(server)[0] ?? "", "base64").byteLength,
    ).toBeGreaterThanOrEqual(16);
  });

  // The service refuses a nonce it has seen, also in the request it did not
  // answer.
  it("are new for a request that follows a redirect", async () => {
    const server = await service("1.1", { status: 307, location: "/new" });
    const { executor } = setup(server.origin, ref("digest"));
    const result = await executor.execute(op(), ARGS);
    expect(result.ok, result.body).toBe(true);
    expect(server.requests.map((r) => r.url)).toEqual(["/svc", "/new"]);
    expect(new Set(nonces(server)).size).toBe(2);
  });

  it("are new for a read that is sent again after a 401, and a write is not", async () => {
    for (const [access, sent] of [
      ["read", 2],
      ["write", 1],
    ] as const) {
      const server = await service("1.1", { status: 401 });
      const keychain = new MemoryKeychain({ "svc/pass": "old-304" });
      let ahead = 0;
      vi.restoreAllMocks();
      const real = Date.now;
      vi.spyOn(Date, "now").mockImplementation(() => real() + ahead);
      const provider = credentialProviderFor(
        {
          type: "wss-username",
          passwordType: "digest",
          username: USER,
          keychain: "svc/pass",
        },
        {},
        keychain,
      );
      const { executor } = setup(server.origin, ref("digest"), ENV, {
        credentialProvider: {
          resolve: (context) => provider.resolve(context),
          secrets: (context) => provider.secrets(context),
          invalidate: async (context) => {
            keychain.entries.set("svc/pass", PASSWORD);
            // Past the time in which an entry is not read again.
            ahead = KEYCHAIN_REREAD_MS + 1;
            try {
              return (await provider.invalidate?.(context)) ?? false;
            } finally {
              ahead = 0;
            }
          },
        },
      });
      const result = await executor.execute(op("1.1", access), ARGS);
      expect(result.ok, result.body).toBe(access === "read");
      expect(server.requests).toHaveLength(sent);
      expect(new Set(nonces(server)).size).toBe(sent);
    }
  });
});

describe("what is never shown", () => {
  const references = (text: string) =>
    [...text].map((c) => `&#${c.codePointAt(0)};`).join("");

  it.each(["text", "digest"] as const)(
    "the password, a secret username and what the token has, with %s",
    async (type) => {
      const wrap: readonly ((text: string) => [number, string])[] = [
        (text) => [200, accepted(text, "1.1")],
        (text) => [
          200,
          answer(
            `<e:Fault><faultcode>e:Client</faultcode><faultstring>${text}</faultstring><detail><d>${text}</d></detail></e:Fault>`,
            "1.1",
          ),
        ],
        (text) => [500, `<p>${text}</p>`],
      ];
      for (const make of wrap) {
        let sent = "";
        const server = await startServer((request, response) => {
          sent = /<wsse:Password[^>]*>([^<]+)</.exec(request.body)?.[1] ?? "";
          const user = /<wsse:Username>([^<]+)</.exec(request.body)?.[1] ?? "";
          const [status, body] = make(
            [
              `[${sent}]`,
              `[${sent.replaceAll("&", "&amp;")}]`,
              `[${references(type === "text" ? PASSWORD : sent)}]`,
              `[${ESCAPED}]`,
              `[${user}]`,
            ].join(""),
          );
          response.writeHead(status, {
            "content-type": "text/xml; charset=utf-8",
          });
          response.end(body);
        });
        servers.push(server);
        const { executor, log } = setup(server.origin, ref(type));
        const { body } = await executor.execute(op(), ARGS);
        expect(sent).not.toBe("");
        const shown = body + JSON.stringify(log);
        expect(shown).toContain("[[REDACTED]]".repeat(5));
        for (const secret of [sent, PASSWORD, ESCAPED, USER, "wo'rd"])
          expect(shown).not.toContain(secret);
      }
    },
  );

  it("also when a redirect carries it in its path", async () => {
    const server = await startServer((request, response) => {
      const digest = /<wsse:Password[^>]*>([^<]+)</.exec(request.body)?.[1];
      response.writeHead(request.url === "/svc" ? 307 : 404, {
        ...(request.url === "/svc" && {
          location: `/${encodeURIComponent(digest ?? "")}`,
        }),
      });
      response.end();
    });
    servers.push(server);
    const { executor, log } = setup(server.origin, ref("digest"));
    await executor.execute(op(), ARGS);
    expect(server.requests).toHaveLength(2);
    expect(log[0]?.path).toContain("[REDACTED]");
  });

  it("but a username written in the file is no secret", async () => {
    const server = await startServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/xml" });
      response.end(accepted("hello agent-7", "1.1"));
    });
    servers.push(server);
    const { executor } = setup(
      server.origin,
      ref("digest", { usernameEnv: undefined, username: "agent-7" }),
    );
    const { body } = await executor.execute(op(), ARGS);
    expect(body).toContain("agent-7");
  });
});

describe("the configuration", () => {
  const matches = new Ajv({ strict: true }).compile(configJsonSchema());
  const soap = (url = "https://soap.example.com/s") => ({
    soap: { url, wsdl: "./s.wsdl.json", sha256: "a".repeat(64) },
  });
  const document = (
    credentials: Record<string, unknown>,
    api: Record<string, unknown> = soap(),
    more: Record<string, unknown> = {},
  ) => ({
    version: 1,
    api,
    operations: { Op: { access: "read" } },
    credentials: { type: "wss-username", ...credentials },
    ...more,
  });
  const issues = (
    doc: Record<string, unknown>,
    env: Record<string, string> = { U: "u", P: "p" },
  ) => {
    try {
      parseConfig(doc, { source: "/etc/x.yaml", env });
    } catch (error) {
      if (error instanceof ConfigError) return error.issues;
      throw error;
    }
    return [];
  };

  it.each([
    [{ passwordType: "text", username: "me:1", env: "P" }, ["P"]],
    [{ passwordType: "digest", usernameEnv: "U", env: "P" }, ["U", "P"]],
    [
      {
        passwordType: "digest",
        usernameKeychain: "svc/user",
        keychain: "svc/pass",
      },
      [],
    ],
  ])("accepts %j", (fields, names) => {
    const doc = document(fields);
    const { credentials } = parseConfig(doc, {
      source: "/etc/x.yaml",
      env: { U: "u", P: "p" },
    });
    expect(credentials).toEqual(doc.credentials);
    expect(credentials && credentialEnvNames(credentials)).toEqual(names);
    expect(matches(doc)).toBe(true);
  });

  it.each([
    [{ username: "me", env: "P" }, "credentials.passwordType"],
    [
      { passwordType: "sha256", username: "me", env: "P" },
      "credentials.passwordType",
    ],
    [{ passwordType: "text", env: "P" }, "credentials.username"],
    [{ passwordType: "text", username: "", env: "P" }, "credentials.username"],
    [{ passwordType: "text", username: "me" }, "credentials.env"],
    [
      { passwordType: "text", username: "me", env: "P", keychain: "a/b" },
      "credentials",
    ],
    [
      { passwordType: "text", username: "me", usernameEnv: "U", env: "P" },
      "credentials",
    ],
  ])("rejects %j, as the JSON Schema does", (fields, path) => {
    const doc = document(fields);
    expect(issues(doc).map((i) => i.path)).toEqual([path]);
    expect(matches(doc)).toBe(false);
  });

  it("names a missing or malformed value without printing it", () => {
    const doc = document({
      passwordType: "digest",
      usernameEnv: "U",
      env: "P",
    });
    expect(issues(doc, {})).toEqual([
      {
        path: "credentials.usernameEnv",
        message: "environment variable U is not set",
      },
      {
        path: "credentials.env",
        message: "environment variable P is not set",
      },
    ]);
    const malformed = issues(doc, { U: "me\ufffe", P: "hunter2\n" });
    expect(malformed.map((i) => i.message)).toEqual([
      "environment variable U must not contain a character that XML cannot carry",
      "environment variable P must not contain a line break or other control character",
    ]);
    expect(
      issues(
        document({ passwordType: "digest", username: "me\n", env: "P" }),
      ).map((i) => i.path),
    ).toEqual(["credentials.username"]);
  });

  it("takes text only with https, also on a private network", () => {
    const http = { http: { allowPrivateNetwork: true } };
    const plain = soap("http://127.0.0.1/s");
    const pair = { username: "me", env: "P" };
    expect(
      issues(document({ passwordType: "text", ...pair }, plain, http)),
    ).toMatchObject([{ path: "credentials.passwordType" }]);
    expect(
      issues(document({ passwordType: "digest", ...pair }, plain, http)),
    ).toEqual([]);
  });

  it("is refused without api.soap, and in a list", () => {
    const token = { passwordType: "digest", username: "me", env: "P" };
    for (const api of [
      { openapi: "./a.json", baseUrl: "https://a.example" },
      {
        graphql: {
          url: "https://a.example/graphql",
          schema: "./s.graphql",
          sha256: "a".repeat(64),
          documents: "./d.graphql",
        },
      },
      {
        mcp: {
          url: "https://a.example/mcp",
          tools: "./t.json",
          sha256: "a".repeat(64),
        },
      },
    ])
      expect(
        issues(document(token, api)).map((i) => `${i.path}: ${i.message}`),
      ).toContainEqual(
        expect.stringContaining("credentials.type: wss-username is only used"),
      );
    const list = {
      ...document(token),
      credentials: [
        { type: "bearer", env: "U" },
        { type: "wss-username", ...token },
      ],
    };
    expect(JSON.stringify(issues(list))).toContain("in a list of credentials");
  });
});

describe("a configuration that is run", () => {
  /** A configuration and its snapshot, on disk. */
  function written(
    url: string,
    parts: Partial<WsdlParts> = {},
    source?: string,
  ): string {
    const dir = mkdtempSync(join(tmpdir(), "instant-mcp-wss-"));
    dirs.push(dir);
    const snapshot = renderSnapshot(
      filesOf(wsdl({ schemas: SCHEMAS, ...parts })),
    );
    writeFileSync(join(dir, "s.wsdl.json"), snapshot);
    const config = join(dir, "instant-mcp.json");
    writeFileSync(
      config,
      JSON.stringify({
        version: 1,
        api: {
          soap: {
            url,
            wsdl: "./s.wsdl.json",
            ...(source !== undefined && { source: `${source}/svc?wsdl` }),
            sha256: sha256Hex(snapshot),
          },
        },
        operations: { Op: { access: "read" } },
        credentials: ref("digest"),
        http: { allowPrivateNetwork: true },
      }),
    );
    return config;
  }
  async function cli(args: readonly string[], deps: CliDeps) {
    let out = "";
    let err = "";
    const status = await run(
      args,
      { stdout: (t) => (out += t), stderr: (t) => (err += t) },
      deps,
    );
    return { status, out, err };
  }

  it("calls the service with the digest", async () => {
    const server = await service();
    const loaded = await loadConfig(written(`${server.origin}/svc`), {
      env: ENV,
    });
    if (!loaded.ok) throw new Error(JSON.stringify(loaded.issues));
    const runtime = await createRuntime(loaded.config, { env: ENV });
    const result = await runtime.callTool("Op", ARGS);
    expect(result, result.body).toMatchObject({ ok: true });
    expect(JSON.parse(result.body)).toEqual({ value: "PasswordDigest" });
  });

  const header = (ns: string) => ({
    extra: `<wsdl:message name="H"><wsdl:part name="h" element="w:Security" xmlns:w="${ns}"/></wsdl:message>`,
    bound:
      '<wsdl:operation name="Op"><soap:operation soapAction=""/><wsdl:input><soap:header message="t:H" part="h" use="literal"/><soap:body use="literal"/></wsdl:input><wsdl:output><soap:body use="literal"/></wsdl:output></wsdl:operation>',
  });

  it("does not warn of the header it sends, and does of another of its name", async () => {
    for (const [ns, warned] of [
      [WSSE, false],
      ["urn:other", true],
    ] as const) {
      const config = written("https://soap.example.com/s", header(ns));
      const result = await cli(
        ["validate", "--config", config, "--check-credentials"],
        { env: ENV },
      );
      expect(result.status, result.err).toBe(0);
      expect(result.out).toContain("the username and the password are there");
      expect((result.out + result.err).includes("will not be sent")).toBe(
        warned,
      );
      const loaded = await loadConfig(config, { env: ENV });
      if (!loaded.ok) throw new Error(JSON.stringify(loaded.issues));
      const { warnings } = await loadSoapOperations(loaded.config);
      expect(warnings.some((w) => w.code === "soap-header-not-sent")).toBe(
        warned,
      );
    }
  });

  it("refresh names a new header as not sent only when it is not", async () => {
    for (const [ns, named] of [
      [WSSE, false],
      ["urn:other", true],
    ] as const) {
      const server = await startServer((_request, response) => {
        response.end(wsdl({ schemas: SCHEMAS, ...header(ns) }));
      });
      servers.push(server);
      const config = written(`${server.origin}/svc`, {}, server.origin);
      const { out, err } = await cli(["refresh", "--config", config], {
        env: ENV,
      });
      expect(out, err).toContain("the SOAP headers it asks for changed");
      expect(out.includes("which are not sent")).toBe(named);
    }
  });
});
