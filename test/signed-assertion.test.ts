// Signed tokens at a token endpoint, outside the executor
// (specs/314-signed-tokens): what the configuration accepts, validate, a call
// through serve for both ways, and the commands that cannot carry them.
import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { run, type CliDeps } from "../src/cli/run.js";
import {
  ConfigError,
  credentialEnvNames,
  parseConfig,
} from "../src/config/index.js";
import type { TransportAdapter } from "../src/transport/index.js";
import { startServer } from "./executor/helpers.js";
import { MemoryKeychain } from "./helpers/keychain.js";
import {
  jwtBearerServer,
  privateKeyJwtServer,
  type TokenEndpoint,
} from "./helpers/token-endpoints.js";

const PETSTORE = resolve(__dirname, "openapi/fixtures/petstore.yaml");
const good = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = (key: KeyObject) =>
  key.export({ type: "pkcs8", format: "pem" }) as string;
const KEY = pem(good.privateKey);
const PIECE = (KEY.split("\n")[3] ?? "").slice(0, 24);
const ENV = { ID: "client-1", KEY };

const dirs: string[] = [];
const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
  await Promise.all(open.splice(0).map((s) => s.close()));
});
function opened<T extends { close(): Promise<void> }>(server: T): T {
  open.push(server);
  return server;
}

type Section = Record<string, unknown>;
const client = (jwt: Section | undefined, more: Section = {}): Section => ({
  type: "oauth2-client-credentials",
  tokenUrl: "https://auth.example.com/token",
  clientIdEnv: "ID",
  ...(jwt !== undefined && { jwt }),
  ...more,
});
const grant = (jwt: Section, more: Section = {}): Section => ({
  type: "oauth2-jwt-bearer",
  tokenUrl: "https://auth.example.com/token",
  jwt,
  ...more,
});
function document(credentials: Section, more: Section = {}) {
  return {
    version: 1,
    api: { openapi: PETSTORE, baseUrl: "https://api.example.com" },
    operations: { showPetById: null },
    credentials,
    ...more,
  };
}
const parse = (credentials: Section, env: Record<string, string> = ENV) =>
  parseConfig(document(credentials), { source: "/etc/mcp/config.yaml", env })
    .credentials;
function issues(credentials: Section, env?: Record<string, string>) {
  try {
    parse(credentials, env);
  } catch (error) {
    if (error instanceof ConfigError)
      return error.issues.map((i) => `${i.path}: ${i.message}`);
    throw error;
  }
  throw new Error("expected ConfigError");
}

describe("configuration: a signed token for a token endpoint", () => {
  const key = { env: "KEY" };
  it("is accepted in place of a client secret", () => {
    const ref = parse(client({ key, audience: "https://auth.example.com" }));
    expect(ref).toEqual({
      type: "oauth2-client-credentials",
      tokenUrl: "https://auth.example.com/token",
      clientIdEnv: "ID",
      scopes: [],
      jwt: {
        key,
        audience: "https://auth.example.com",
        claims: {},
        lifetimeSeconds: 300,
        type: "JWT",
      },
    });
    expect(ref && credentialEnvNames(ref)).toEqual(["ID", "KEY"]);
  });

  it("is accepted for the JWT bearer grant, with a key file beside the configuration", () => {
    const ref = parse(
      grant({ key: { file: "g.json" }, issuer: "a", audience: "b" }),
      {},
    );
    expect(ref).toMatchObject({
      type: "oauth2-jwt-bearer",
      scopes: [],
      jwt: { key: { file: resolve("/etc/mcp/g.json") }, issuer: "a" },
    });
    expect(ref && credentialEnvNames(ref)).toEqual([]);
  });

  it.each([
    [
      "neither a secret nor a signed token",
      client(undefined),
      ["credentials.clientSecretEnv: is required, unless jwt is given"],
    ],
    [
      "both",
      client({ key, audience: "b" }, { clientSecretEnv: "KEY" }),
      [
        "credentials.jwt: must not be given with clientSecretEnv: the client proves who it is with one of them",
      ],
    ],
    [
      "no audience",
      client({ key }),
      [
        "credentials.jwt.audience: is required: usually the authorization server's issuer identifier, or the address of its token endpoint, as the provider's documentation says",
      ],
    ],
    [
      "an issuer and a subject that are not the client id",
      client({ key, audience: "b", issuer: "x", subject: "y" }),
      [
        expect.stringMatching(/^credentials\.jwt\.issuer: must not be set/),
        expect.stringMatching(/^credentials\.jwt\.subject: must not be set/),
      ],
    ],
    [
      "a grant without audience and issuer",
      grant({ key }),
      [
        expect.stringMatching(/^credentials\.jwt\.audience: is required/),
        expect.stringMatching(/^credentials\.jwt\.issuer: is required/),
      ],
    ],
    [
      "a grant with a client secret",
      grant({ key, issuer: "a", audience: "b" }, { clientSecretEnv: "S" }),
      [expect.stringContaining("clientSecretEnv")],
    ],
    [
      "plain http",
      grant(
        { key, issuer: "a", audience: "b" },
        { tokenUrl: "http://auth.example.com/token" },
      ),
      [expect.stringContaining("credentials.tokenUrl: must use https")],
    ],
    [
      "none as the algorithm",
      client({ key: { env: "KEY", algorithm: "none" }, audience: "b" }),
      [expect.stringContaining("never with a shared secret or not at all")],
    ],
  ])("is refused with %s", (_, credentials, expected) => {
    expect(issues(credentials)).toEqual(expected);
  });

  it("names each variable that is unset or holds no key", () => {
    const section = client({ key, audience: "b" });
    expect(issues(section, {})).toEqual([
      "credentials.clientIdEnv: environment variable ID is not set",
      "credentials.jwt.key.env: environment variable KEY is not set",
    ]);
    expect(issues(section, { ID: "x", KEY: "a-shared-secret" })).toEqual([
      expect.stringContaining("KEY holds no private key"),
    ]);
  });
});

async function cli(argv: string[], deps: CliDeps = { env: ENV }) {
  let out = "";
  let err = "";
  const code = await run(
    argv,
    { stdout: (t) => void (out += t), stderr: (t) => void (err += t) },
    deps,
  );
  expect(out + err).not.toContain(PIECE);
  expect(out + err).not.toContain("eyJ");
  return { code, out, err };
}

const WAYS = [
  {
    name: "private_key_jwt",
    refused: "answered 401 (invalid_client); check the audience",
    start: () => privateKeyJwtServer("client-1", good.publicKey),
    credentials: (endpoint: TokenEndpoint, jwt: Section) =>
      client(
        { key: { env: "KEY" }, audience: endpoint.issuer, ...jwt },
        { tokenUrl: endpoint.url },
      ),
  },
  {
    name: "oauth2-jwt-bearer",
    refused: "answered 400 (invalid_grant); check the audience",
    start: () => jwtBearerServer("service-1", good.publicKey),
    credentials: (endpoint: TokenEndpoint, jwt: Section) =>
      grant(
        {
          key: { env: "KEY" },
          issuer: "service-1",
          audience: endpoint.url,
          ...jwt,
        },
        { tokenUrl: endpoint.url },
      ),
  },
];

function written(credentials: Section, baseUrl = "https://api.example.com") {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-assertion-cli-"));
  dirs.push(dir);
  const path = join(dir, "config.json");
  writeFileSync(
    path,
    JSON.stringify(
      document(credentials, {
        api: { openapi: PETSTORE, baseUrl },
        http: { allowPrivateNetwork: true },
      }),
    ),
  );
  return path;
}

describe.each(WAYS)("$name through the commands", (way) => {
  it("is checked by validate, which asks for a token only when told to", async () => {
    const endpoint = opened(await way.start());
    const path = written(way.credentials(endpoint, {}));
    const plain = await cli(["validate", "--config", path]);
    expect(plain.code).toBe(0);
    expect(plain.out).toContain(
      "Signing key: RSA, 2048 bits, signs with RS256",
    );
    expect(endpoint.headers).toHaveLength(0);

    const args = ["validate", "--config", path, "--check-credentials"];
    const checked = await cli(args);
    expect(checked.code).toBe(0);
    expect(checked.out).toContain(
      `Credentials: the token endpoint ${endpoint.url} gave an access token`,
    );
    const json = await cli([...args, "--json"]);
    expect(JSON.parse(json.out)).toMatchObject({
      ok: true,
      signingKey: { algorithm: "RS256" },
      credentials: { checked: true, tokenUrl: endpoint.url },
    });
  });

  it("checks with a key from the keychain", async () => {
    const endpoint = opened(await way.start());
    const line = good.privateKey
      .export({ type: "pkcs8", format: "der" })
      .toString("base64");
    const { code, err } = await cli(
      [
        "validate",
        "--check-credentials",
        "--config",
        written(way.credentials(endpoint, { key: { keychain: "a/key" } })),
      ],
      {
        env: { ID: "client-1" },
        keychain: new MemoryKeychain({ "a/key": line }),
      },
    );
    expect(err).toBe("");
    expect(code).toBe(0);
  });

  it("exits 1 with the reason when the endpoint refuses the token", async () => {
    const endpoint = opened(await way.start());
    const path = written(way.credentials(endpoint, { audience: "wrong" }));
    const { code, err } = await cli([
      "validate",
      "--config",
      path,
      "--check-credentials",
    ]);
    expect(code).toBe(1);
    expect(err).toContain(way.refused);
  });

  async function serve(credentials: Section, env: Record<string, string>) {
    const api = opened(
      await startServer((req, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ sent: req.headers.authorization }));
      }),
    );
    const texts: string[] = [];
    const transport: TransportAdapter = {
      serve: async (mcp) => {
        const mcpClient = new Client({ name: "test", version: "0" });
        const [a, b] = InMemoryTransport.createLinkedPair();
        await mcp.connect(b);
        await mcpClient.connect(a);
        for (const petId of ["1", "2"])
          texts.push(
            JSON.stringify(
              await mcpClient.callTool({
                name: "showPetById",
                arguments: { petId },
              }),
            ),
          );
        await mcpClient.close();
      },
      close: () => Promise.resolve(),
    };
    const { code } = await cli(
      ["serve", "--config", written(credentials, api.origin)],
      { env, transport: () => transport },
    );
    expect(code).toBe(0);
    return { api, texts };
  }

  it("calls the API through serve with the token it was given", async () => {
    const endpoint = opened(await way.start());
    const { api, texts } = await serve(way.credentials(endpoint, {}), ENV);
    const sent = api.requests.map((r) => r.headers.authorization ?? "");
    expect(sent).toHaveLength(2);
    expect(sent[0]).toBe(sent[1]);
    const token = (sent[0] ?? "").replace("Bearer ", "");
    expect(await endpoint.issued(token)).toBe(true);
    expect(texts.join("")).toContain("[REDACTED]");
    expect(texts.join("")).not.toContain(token);
  });

  it("calls nothing through serve with a key the endpoint does not know", async () => {
    const endpoint = opened(await way.start());
    const { api, texts } = await serve(way.credentials(endpoint, {}), {
      ...ENV,
      KEY: pem(other.privateKey),
    });
    expect(api.requests).toHaveLength(0);
    expect(texts[0]).toContain(way.refused);
  });

  it("is refused by env, with the reason", async () => {
    const endpoint = opened(await way.start());
    const { code, err } = await cli([
      "env",
      "--config",
      written(way.credentials(endpoint, {})),
    ]);
    expect(code).toBe(1);
    expect(err).toContain("no variable states a token endpoint");
  });
});
