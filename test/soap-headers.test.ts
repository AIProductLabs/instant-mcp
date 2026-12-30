// SOAP headers of a service's own (#305, specs/305-soap-headers): fixed values
// from `api.soap.headers` and secrets from `soap-header` credentials, against
// a local service that reads the envelope with a parser of its own.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ajv } from "ajv";
import { SaxesParser } from "saxes";
import { afterEach, describe, expect, it } from "vitest";
import { run } from "../src/cli/run.js";
import {
  ConfigError,
  configJsonSchema,
  parseConfig,
} from "../src/config/index.js";
import type { ExecutionLogEntry } from "../src/executor/index.js";
import { createRuntime, loadConfig } from "../src/index.js";
import { sha256Hex } from "../src/openapi/index.js";
import { ENVELOPE_NS } from "../src/soap/envelope.js";
import { renderSnapshot } from "../src/soap/snapshot.js";
import { WSSE_NS } from "../src/soap/username-token.js";
import { startServer, type TestServer } from "./executor/helpers.js";
import { filesOf, schema, wsdl } from "./helpers/wsdl.js";

const SECRET = "to<k>en&\"1'";
const ESCAPED = "to&lt;k&gt;en&amp;&quot;1&apos;";
const NS = ENVELOPE_NS["1.1"];
const HEADER = `{${NS}}Envelope/{${NS}}Header`;

const SCHEMAS = schema(`
<xs:element name="Op" type="xs:string"/>
<xs:element name="Token" type="xs:string" nillable="true"/>
<xs:element name="Account" type="xs:int"/>
<xs:element name="Anything"><xs:complexType><xs:sequence><xs:any/></xs:sequence></xs:complexType></xs:element>
<xs:element name="Pairs"><xs:complexType><xs:sequence>
  <xs:element name="Key" type="xs:string" minOccurs="2" maxOccurs="2"/>
</xs:sequence></xs:complexType></xs:element>
<xs:element name="Groups"><xs:complexType><xs:sequence>
  <xs:element name="Group" minOccurs="0" maxOccurs="unbounded"><xs:complexType><xs:sequence>
    <xs:element name="One" type="xs:string"/>
  </xs:sequence></xs:complexType></xs:element>
  <xs:element name="Twice" minOccurs="2" maxOccurs="unbounded"><xs:complexType><xs:sequence>
    <xs:element name="One" type="xs:string"/>
  </xs:sequence></xs:complexType></xs:element>
</xs:sequence></xs:complexType></xs:element>
<xs:element name="Optional"><xs:complexType><xs:sequence>
  <xs:element name="Plain" type="xs:string" minOccurs="0"/>
  <xs:sequence minOccurs="0"><xs:element name="With" type="xs:string"/><xs:any/></xs:sequence>
  <xs:sequence minOccurs="0"><xs:element name="Deep" type="xs:string"/><xs:sequence><xs:any/></xs:sequence></xs:sequence>
  <xs:choice minOccurs="0">
    <xs:element name="Free" type="xs:string"/>
    <xs:sequence><xs:element name="Bound" type="xs:string"/><xs:any/></xs:sequence>
  </xs:choice>
  <xs:sequence minOccurs="0"><xs:element name="Beside" type="xs:string"/><xs:any minOccurs="0"/></xs:sequence>
</xs:sequence></xs:complexType></xs:element>
<xs:element name="Requester"><xs:complexType><xs:sequence>
  <xs:element name="Site" type="xs:string" fixed="US"/>
  <xs:element name="Credentials"><xs:complexType><xs:sequence>
    <xs:element name="Username" type="xs:string"/>
    <xs:element name="Password"><xs:simpleType><xs:restriction base="xs:string"><xs:maxLength value="20"/></xs:restriction></xs:simpleType></xs:element>
    <xs:element name="Role" type="xs:string" minOccurs="0" maxOccurs="unbounded"/>
  </xs:sequence><xs:attribute name="level" type="xs:int"/></xs:complexType></xs:element>
</xs:sequence></xs:complexType></xs:element>`);

const PARTS = [
  "Token",
  "Account",
  "Requester",
  "Anything",
  "Pairs",
  "Groups",
  "Optional",
];
const operation = (name: string, headers: readonly string[]) =>
  `<wsdl:operation name="${name}"><soap:operation soapAction=""/><wsdl:input>${headers
    .map((h) => `<soap:header message="t:H" part="${h}" use="literal"/>`)
    .join(
      "",
    )}<soap:body use="literal"/></wsdl:input><wsdl:output><soap:body use="literal"/></wsdl:output></wsdl:operation>`;
const SERVICE = wsdl({
  schemas: SCHEMAS,
  messages: `<wsdl:message name="H">${PARTS.map((p) => `<wsdl:part name="${p}" element="t:${p}"/>`).join("")}<wsdl:part name="Security" element="w:Security" xmlns:w="${WSSE_NS}"/></wsdl:message>`,
  portType: ["Op", "Bare"]
    .map(
      (name) =>
        `<wsdl:operation name="${name}"><wsdl:input message="t:In"/><wsdl:output message="t:In"/></wsdl:operation>`,
    )
    .join(""),
  bound: operation("Op", [...PARTS, "Security"]) + operation("Bare", []),
});

const servers: TestServer[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

/** The text of every element and attribute, by its path. */
function read(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const path: string[] = [];
  let own = "";
  const parser = new SaxesParser({ xmlns: true });
  parser.on("opentag", (tag) => {
    path.push(`{${tag.uri}}${tag.local}`);
    own = "";
    for (const a of Object.values(tag.attributes))
      if (a.prefix !== "xmlns") out[`${path.join("/")}/@${a.local}`] = a.value;
  });
  parser.on("text", (part) => (own += part));
  parser.on("closetag", (tag) => {
    if (own !== "" || tag.isSelfClosing) out[path.join("/")] = own;
    own = "";
    path.pop();
  });
  parser.write(text).close();
  return out;
}

/** The headers of a request, without the envelope around them. */
const headersOf = (body: string) =>
  Object.fromEntries(
    Object.entries(read(body))
      .filter(([path]) => path.startsWith(`${HEADER}/`))
      .map(([path, value]) => [
        path.slice(HEADER.length + 1).replaceAll("{urn:t}", ""),
        value,
      ]),
  );

const answer = (body: string) =>
  `<e:Envelope xmlns:e="${NS}"><e:Body>${body}</e:Body></e:Envelope>`;

async function service(
  respond: (body: string) => { status?: number; body: string } = () => ({
    body: answer('<Op xmlns="urn:t">fine</Op>'),
  }),
): Promise<TestServer> {
  const server = await startServer((request, response) => {
    const { status = 200, body } = respond(request.body);
    response.writeHead(status, { "content-type": "text/xml" });
    response.end(body);
  });
  servers.push(server);
  return server;
}

interface Given {
  readonly headers?: Record<string, string>;
  readonly credentials?: unknown;
  readonly operations?: Record<string, unknown>;
  readonly source?: string;
}

function written(url: string, given: Given, document = SERVICE): string {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-soap-headers-"));
  dirs.push(dir);
  const snapshot = renderSnapshot(filesOf(document));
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
          sha256: sha256Hex(snapshot),
          ...(given.source !== undefined && { source: given.source }),
          ...(given.headers !== undefined && { headers: given.headers }),
        },
      },
      operations: given.operations ?? { Op: { access: "read" } },
      ...(given.credentials !== undefined && {
        credentials: given.credentials,
      }),
      http: { allowPrivateNetwork: true },
    }),
  );
  return config;
}

async function start(
  origin: string,
  given: Given,
  env: Record<string, string> = {},
) {
  const loaded = await loadConfig(written(`${origin}/svc`, given), { env });
  if (!loaded.ok) throw new Error(JSON.stringify(loaded.issues));
  const log: ExecutionLogEntry[] = [];
  const runtime = await createRuntime(loaded.config, {
    env,
    logger: { log: (entry) => log.push(entry) },
  });
  return { runtime, log };
}

const secret = (element: string, env = "TOKEN") => ({
  type: "soap-header",
  element,
  env,
});
const ARGS = { value: "x" };

describe("the headers a service is sent", () => {
  it("has a fixed value, typed as the WSDL says", async () => {
    const server = await service();
    const { runtime } = await start(server.origin, {
      headers: { Account: "0042" },
    });
    expect(await runtime.callTool("Op", ARGS)).toMatchObject({ ok: true });
    expect(headersOf(server.requests[0]?.body ?? "")).toEqual({
      Account: "42",
    });
  });

  it("has a secret, in the envelope only", async () => {
    const server = await service();
    const { runtime } = await start(
      server.origin,
      { credentials: secret("Token") },
      { TOKEN: SECRET },
    );
    expect(await runtime.callTool("Op", ARGS)).toMatchObject({ ok: true });
    const [request] = server.requests;
    expect(headersOf(request?.body ?? "")).toEqual({ Token: SECRET });
    expect(JSON.stringify(request?.headers)).not.toContain("to<k>");
  });

  it("has both together, also inside one header, beside an HTTP credential", async () => {
    const server = await service();
    const { runtime } = await start(
      server.origin,
      {
        headers: {
          Account: "7",
          "Requester/Credentials/Username": "me & co",
          "Requester/Credentials/Role": "reader",
          "Requester/Credentials/level": "3",
        },
        credentials: [
          { type: "bearer", env: "HTTP" },
          secret("Token"),
          secret("Requester/Credentials/Password", "PASS"),
        ],
      },
      { TOKEN: SECRET, PASS: "pw", HTTP: "abc" },
    );
    expect(await runtime.callTool("Op", ARGS)).toMatchObject({ ok: true });
    const [request] = server.requests;
    expect(request?.headers.authorization).toBe("Bearer abc");
    expect(headersOf(request?.body ?? "")).toEqual({
      Token: SECRET,
      Account: "7",
      "Requester/Site": "US",
      "Requester/Credentials/@level": "3",
      "Requester/Credentials/Username": "me & co",
      "Requester/Credentials/Password": "pw",
      "Requester/Credentials/Role": "reader",
    });
  });

  it("has the parts of optional groups that need nothing without a safe form", async () => {
    const server = await service();
    const { runtime } = await start(server.origin, {
      headers: {
        "Optional/Plain": "a",
        "Optional/Free": "b",
        "Optional/Beside": "c",
      },
    });
    expect(await runtime.callTool("Op", ARGS)).toMatchObject({ ok: true });
    expect(headersOf(server.requests[0]?.body ?? "")).toEqual({
      "Optional/Plain": "a",
      "Optional/Free": "b",
      "Optional/Beside": "c",
    });
  });

  it("goes beside a username token", async () => {
    const server = await service();
    const { runtime } = await start(
      server.origin,
      {
        headers: { Account: "7" },
        credentials: {
          type: "wss-username",
          passwordType: "digest",
          username: "me",
          env: "PASS",
        },
      },
      { PASS: "pw" },
    );
    await runtime.callTool("Op", ARGS);
    const names = Object.keys(headersOf(server.requests[0]?.body ?? ""));
    expect(names).toContain("Account");
    expect(names.some((n) => n.endsWith("}Password"))).toBe(true);
  });

  it("is left out for an operation that does not ask for it", async () => {
    const server = await service();
    const { runtime } = await start(
      server.origin,
      {
        headers: { Account: "7" },
        credentials: secret("Token"),
        operations: { Op: { access: "read" }, Bare: { access: "read" } },
      },
      { TOKEN: SECRET },
    );
    await runtime.callTool("Bare", ARGS);
    expect(server.requests[0]?.body).not.toContain("Header");
    expect(server.requests[0]?.body).not.toContain(ESCAPED);
  });
});

describe("the agent", () => {
  it("does not see the headers, and no argument changes them", async () => {
    const server = await service();
    const { runtime } = await start(
      server.origin,
      { headers: { Account: "7" }, credentials: secret("Token") },
      { TOKEN: SECRET },
    );
    const tools = JSON.stringify(runtime.tools);
    expect(tools).not.toContain("Token");
    expect(tools).not.toContain("Account");
    for (const more of [{ Token: "mine" }, { Account: 1 }])
      expect(await runtime.callTool("Op", { ...ARGS, ...more })).toMatchObject({
        ok: false,
      });
    expect(server.requests).toHaveLength(0);
    await runtime.callTool("Op", {
      value: "</t:Op></soap:Body><soap:Header><Token>mine</Token>",
    });
    expect(headersOf(server.requests[0]?.body ?? "")).toEqual({
      Token: SECRET,
      Account: "7",
    });
  });

  it.each([
    ["the answer", 200, answer(`<Op xmlns="urn:t">got ${ESCAPED}</Op>`)],
    [
      "a fault",
      500,
      answer(
        `<e:Fault><faultcode>x</faultcode><faultstring>bad ${ESCAPED}</faultstring><detail><t>&lt;Token>${ESCAPED.replaceAll("&", "&amp;")}</t></detail></e:Fault>`,
      ),
    ],
    ["an error page", 403, `<p>&lt;Token&gt;${ESCAPED}</p> ${SECRET}`],
  ])("does not see a secret that %s repeats", async (_what, status, body) => {
    const server = await service(() => ({ status, body }));
    const { runtime, log } = await start(
      server.origin,
      { credentials: secret("Token") },
      { TOKEN: SECRET },
    );
    const result = await runtime.callTool("Op", ARGS);
    expect(result.body).toContain("[REDACTED]");
    for (const shown of [result.body, JSON.stringify(log)])
      for (const form of ["to<k>", "to&lt;k", "to&amp;lt;k"])
        expect(shown).not.toContain(form);
  });

  it("is told that a value cannot be sent, and not the value", async () => {
    const server = await service();
    for (const [element, env, value] of [
      ["Account", "TOKEN", "not-a-number"],
      ["Token", "TOKEN", "bad\nvalue"],
    ] as const) {
      const environment: Record<string, string> = { TOKEN: "1" };
      const { runtime } = await start(
        server.origin,
        { credentials: secret(element, env) },
        environment,
      );
      environment["TOKEN"] = value;
      const result = await runtime.callTool("Op", ARGS);
      expect(result).toMatchObject({
        ok: false,
        errorCode: "credential-unavailable",
      });
      expect(result.body).toContain("cannot be sent");
      expect(result.body).not.toContain(value);
    }
    expect(server.requests).toHaveLength(0);
  });
});

describe("a header that cannot be sent as configured", () => {
  it.each<[string, Given, string]>([
    [
      "is not in the WSDL",
      { headers: { Tokn: "x" } },
      'the SOAP header "Tokn" is configured, and no listed operation asks for it; they ask for "Token"',
    ],
    [
      "is asked for by no listed operation",
      { headers: { Account: "1" }, operations: { Bare: { access: "read" } } },
      "no listed operation asks for it",
    ],
    [
      "has no such part",
      { headers: { "Requester/Credentials/User": "x" } },
      '"Credentials" has no "User" that can be given; it has "Username", "Password", "Role", "level"',
    ],
    [
      "is not one value",
      { headers: { Requester: "x" } },
      '"Requester" is not one value; add a part of it to the path',
    ],
    [
      "lacks a part that must be there",
      { headers: { "Requester/Credentials/Username": "x" } },
      'the SOAP header "Requester" cannot be written: /Credentials must have Password',
    ],
    [
      "has a value of another type",
      { headers: { Account: "many" } },
      '"Account": its value is not one its type in the WSDL allows',
    ],
    [
      "has a part with no safe form",
      { headers: { "Anything/x": "x" } },
      '"Anything/x" cannot be sent',
    ],
    [
      "has a value the WSDL requires more than once",
      { headers: { "Pairs/Key": "x" } },
      '"Pairs/Key" cannot be sent: the WSDL requires "Key" at least 2 times',
    ],
    [
      "is inside a part the WSDL requires more than once",
      { headers: { "Groups/Twice/One": "x" } },
      '"Groups/Twice/One" cannot be sent: the WSDL requires "Twice" at least 2 times',
    ],
    [
      "leaves out a part the WSDL requires more than once",
      { headers: { "Groups/Group/One": "x" } },
      'the SOAP header "Groups" cannot be written: it must have Twice',
    ],
    ...["With", "Deep", "Bound"].map((name): [string, Given, string] => [
      `is in an optional group with a part with no safe form (${name})`,
      { headers: { [`Optional/${name}`]: "x" } },
      `"Optional/${name}" cannot be sent: "${name}" comes only with a part that cannot be given: `,
    ]),
    [
      "names nothing, and lists only what can be sent",
      { headers: { "Optional/Nope": "x" } },
      '; it has "Plain", "Free", "Beside"',
    ],
    [
      "is that of WS-Security",
      { headers: { Security: "x" } },
      "use credentials.type: wss-username",
    ],
  ])("%s", async (_why, given, message) => {
    await expect(start("http://127.0.0.1:9", given)).rejects.toThrow(message);
  });

  it("is refused in the configuration", () => {
    const matches = new Ajv({ strict: true }).compile(configJsonSchema());
    const issues = (soap: object, credentials?: unknown, api?: object) => {
      const doc = {
        version: 1,
        api: api ?? {
          soap: {
            url: "https://soap.example.com/s",
            wsdl: "./s.json",
            sha256: "a".repeat(64),
            ...soap,
          },
        },
        operations: { Op: {} },
        ...(credentials !== undefined && { credentials }),
      };
      try {
        parseConfig(doc, { source: "/etc/x.yaml", env: { TOKEN: "t" } });
      } catch (error) {
        if (error instanceof ConfigError)
          return {
            text: error.issues.map((i) => `${i.path}: ${i.message}`).join("\n"),
            schema: matches(doc),
          };
        throw error;
      }
      return { text: "", schema: matches(doc) };
    };
    const fine = { headers: { "A/b": "1" } };
    expect(issues(fine, secret("A/c"))).toEqual({ text: "", schema: true });
    for (const path of ["t:A", "A//b", "/A", "A b"])
      expect(issues({ headers: { [path]: "1" } })).toMatchObject({
        schema: false,
        text: expect.stringContaining("without prefixes") as string,
      });
    expect(issues({ headers: { A: "" } }).text).toContain("must not be empty");
    expect(issues({ headers: { A: 1 } }).text).toContain("must be a string");
    expect(issues({ headers: { A: "a\nb" } }).text).toContain("line break");
    expect(issues({ headers: { A: "1" } }, secret("A")).text).toContain(
      "must not be the element named by credentials.element",
    );
    expect(issues({}, [secret("A"), secret("A")]).text).toContain(
      "is sent in the SOAP header A, as credentials[0] is",
    );
    expect(
      issues({}, secret("A"), {
        openapi: "./a.json",
        baseUrl: "https://a.example",
      }).text,
    ).toContain("credentials.type: soap-header is only used with api.soap");
  });
});

describe("the commands", () => {
  async function cli(args: readonly string[], env: Record<string, string>) {
    let text = "";
    const add = (t: string) => (text += t);
    const status = await run(args, { stdout: add, stderr: add }, { env });
    return { status, text };
  }
  const given: Given = {
    headers: { Account: "7" },
    credentials: secret("Token"),
  };

  it("validate warns only of the headers that are not sent", async () => {
    const config = written("https://soap.example.com/s", given);
    const { status, text } = await cli(["validate", "--config", config], {
      TOKEN: SECRET,
    });
    expect(status, text).toBe(0);
    expect(text).toContain(
      'asks for the SOAP headers "Requester", "Anything", "Pairs", "Groups", "Optional", "Security", which will not be sent',
    );
    expect(text).not.toContain("to<k>");
  });

  it("refresh names only the new headers that are not sent", async () => {
    const server = await service(() => ({ body: SERVICE }));
    const before = SERVICE.replace(/<soap:header [^>]*>/g, "").replace(
      "<wsdl:input><soap:body",
      '<wsdl:input><soap:header message="t:H" part="Account" use="literal"/><soap:body',
    );
    const config = written(
      `${server.origin}/svc`,
      { ...given, source: `${server.origin}/svc?wsdl` },
      before,
    );
    const { text } = await cli(["refresh", "--config", config], {
      TOKEN: SECRET,
    });
    expect(text).toContain("which are not sent");
    const line = text.split("\n").find((l) => l.includes("are not sent")) ?? "";
    expect(line).toContain('"Requester"');
    expect(line).not.toMatch(/"(?:Token|Account)"/);
  });

  describe("refresh, when a header that is sent changed", () => {
    async function refreshed(before: string, now: string, sent: Given = given) {
      const server = await service(() => ({ body: now }));
      const source = `${server.origin}/svc?wsdl`;
      const config = written(
        `${server.origin}/svc`,
        { ...sent, source },
        before,
      );
      const { text } = await cli(["refresh", "--config", config], {
        TOKEN: SECRET,
      });
      return text;
    }
    const requester: Given = {
      headers: {
        "Requester/Credentials/Username": "me",
      },
      credentials: secret("Requester/Credentials/Password"),
    };
    const swap = (from: string, to: string) => {
      expect(SERVICE).toContain(from);
      return SERVICE.replaceAll(from, to);
    };
    const USERNAME = '<xs:element name="Username" type="xs:string"/>';

    it("says that a new required part stops it", async () => {
      const now = swap(
        USERNAME,
        `${USERNAME}<xs:element name="Realm" type="xs:string"/>`,
      );
      const text = await refreshed(SERVICE, now, requester);
      expect(text).toContain(
        'Op: cannot be used: the SOAP header "Requester" cannot be written: /Credentials must have Realm',
      );
      // The same when there is nothing to compare with.
      const alone = await refreshed("<broken", now, requester);
      expect(alone).toContain("Op: cannot be used: the SOAP header");
      expect(alone).not.toContain("all can still be used");
    });

    it("says that a fixed value is not allowed any more", async () => {
      const now = swap(
        '<xs:element name="Account" type="xs:int"/>',
        '<xs:element name="Account" type="xs:boolean"/>',
      );
      expect(await refreshed(SERVICE, now)).toContain(
        'Op: cannot be used: "Account": its value is not one',
      );
    });

    it("names a change that stops nothing, and only of a sent header", async () => {
      const now = swap(
        USERNAME,
        `${USERNAME}<xs:element name="Realm" type="xs:string" minOccurs="0"/>`,
      );
      expect(await refreshed(SERVICE, now, requester)).toContain(
        "Op: the SOAP headers it asks for changed",
      );
      expect(await refreshed(SERVICE, now)).toContain(
        "Listed operations affected: none",
      );
    });

    it("says that no operation asks for a header any more", async () => {
      const now = swap(
        '<soap:header message="t:H" part="Account" use="literal"/>',
        "",
      );
      const problem =
        'Op: cannot be used: the SOAP header "Account" is configured, and no listed operation asks for it';
      expect(await refreshed(SERVICE, now)).toContain(problem);
      expect(await refreshed("<broken", now)).toContain(problem);
    });
  });
});
