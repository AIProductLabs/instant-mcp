// `credentials.type: signed-jwt` outside the executor
// (specs/314-signed-tokens): what the configuration accepts, what validate
// and serve say of the key, a call through serve, and the commands that
// cannot carry it.
import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { jwtVerify } from "jose";
import { afterEach, describe, expect, it } from "vitest";
import { run, type CliDeps } from "../src/cli/run.js";
import {
  ConfigError,
  credentialEnvNames,
  parseConfig,
} from "../src/config/index.js";
import type { TransportAdapter } from "../src/transport/index.js";
import { startServer, type TestServer } from "./executor/helpers.js";
import { MemoryKeychain } from "./helpers/keychain.js";

const PETSTORE = resolve(__dirname, "openapi/fixtures/petstore.yaml");
const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const small = generateKeyPairSync("ec", { namedCurve: "P-256" });
const pem = (key: KeyObject) =>
  key.export({ type: "pkcs8", format: "pem" }) as string;
const KEY = pem(pair.privateKey);
/** A piece of the key that no output may have. */
const PIECE = (KEY.split("\n")[3] ?? "").slice(0, 24);
const posix = process.platform !== "win32";

const dirs: string[] = [];
const servers: TestServer[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

function document(jwt: Record<string, unknown>, more = {}) {
  return {
    version: 1,
    api: { openapi: PETSTORE, baseUrl: "https://api.example.com" },
    operations: { showPetById: null },
    credentials: { type: "signed-jwt", jwt },
    ...more,
  };
}

function parse(jwt: Record<string, unknown>, env = { KEY }) {
  return parseConfig(document(jwt), { source: "/etc/mcp/config.yaml", env });
}
function issues(jwt: Record<string, unknown>, env = { KEY }) {
  try {
    parse(jwt, env);
  } catch (error) {
    if (error instanceof ConfigError)
      return error.issues.map((i) => `${i.path}: ${i.message}`);
    throw error;
  }
  throw new Error("expected ConfigError");
}

describe("configuration: credentials of type signed-jwt", () => {
  it("is accepted, with defaults", () => {
    const config = parse({ key: { env: "KEY" }, issuer: "a" });
    expect(config.credentials).toEqual({
      type: "signed-jwt",
      jwt: {
        key: { env: "KEY" },
        issuer: "a",
        claims: {},
        lifetimeSeconds: 300,
        type: "JWT",
      },
    });
    expect(
      config.credentials && credentialEnvNames(config.credentials),
    ).toEqual(["KEY"]);
  });

  it("finds a key file beside the configuration, and names no variable", () => {
    const { credentials } = parse({ key: { file: "./k.p8" }, subject: "user" });
    expect(credentials).toMatchObject({
      jwt: { key: { file: resolve("/etc/mcp/k.p8") } },
    });
    expect(credentials && credentialEnvNames(credentials)).toEqual([]);
  });

  it("takes a thumbprint as openssl prints it", () => {
    const hex = "ab".repeat(32);
    const expected = Buffer.from(hex, "hex").toString("base64url");
    for (const certificateSha256 of [
      hex,
      (hex.toUpperCase().match(/../g) ?? []).join(":"),
      expected,
    ])
      expect(
        parse({ key: { env: "KEY", certificateSha256 }, issuer: "a" })
          .credentials,
      ).toMatchObject({ jwt: { key: { certificateSha256: expected } } });
  });

  it.each([
    ["no key", { issuer: "a" }, "credentials.jwt.key: is required"],
    [
      "no place",
      { key: {}, issuer: "a" },
      "credentials.jwt.key: must have file, env or keychain",
    ],
    [
      "two places",
      { key: { env: "KEY", file: "k" }, issuer: "a" },
      "credentials.jwt.key: must have one of file, env and keychain, not file and env",
    ],
    [
      "neither issuer nor subject",
      { key: { env: "KEY" } },
      "credentials.jwt.issuer: is required, unless subject is given",
    ],
    [
      "a reserved claim",
      { key: { env: "KEY" }, issuer: "a", claims: { exp: 1 } },
      "credentials.jwt.claims.exp: must not be set here",
    ],
    [
      "a claim that is a mapping",
      { key: { env: "KEY" }, issuer: "a", claims: { x: {} } },
      "credentials.jwt.claims.x: must be a text, a number",
    ],
    [
      "a claim named __proto__",
      {
        key: { env: "KEY" },
        issuer: "a",
        claims: JSON.parse('{"__proto__":"x"}') as object,
      },
      "is not a valid name",
    ],
    [
      "a life that is too long",
      { key: { env: "KEY" }, issuer: "a", lifetimeSeconds: 3601 },
      "credentials.jwt.lifetimeSeconds: must be at most 3600",
    ],
  ])("is refused with %s", (_, jwt, expected) => {
    expect(issues(jwt).join("\n")).toContain(expected);
  });

  it.each(["none", "HS256", "HS512"])("is refused with %s", (algorithm) => {
    expect(
      issues({ key: { env: "KEY", algorithm }, issuer: "a" }).join("\n"),
    ).toContain("never with a shared secret or not at all");
  });

  it("is refused with a key written in it, which is not repeated", () => {
    for (const key of [KEY, { file: KEY }, { env: KEY }, { value: KEY }])
      expect(issues({ key, issuer: "a" }).join("\n")).not.toContain(PIECE);
  });

  it("checks the variable when it loads", () => {
    const jwt = { key: { env: "KEY", algorithm: "ES256" }, issuer: "a" };
    expect(issues(jwt)).toEqual([
      expect.stringContaining(
        "credentials.jwt.key.env: environment variable KEY holds a key (RSA, 2048 bits) that cannot sign with ES256",
      ),
    ]);
    expect(issues(jwt, { KEY: "" })).toEqual([
      "credentials.jwt.key.env: environment variable KEY is not set",
    ]);
  });
});

function setup(
  key: Record<string, unknown>,
  {
    baseUrl = "https://api.example.com",
    text = KEY,
    mode = 0o600,
  }: { baseUrl?: string; text?: string; mode?: number } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-signed-"));
  dirs.push(dir);
  writeFileSync(join(dir, "key.pem"), text);
  chmodSync(join(dir, "key.pem"), mode);
  const path = join(dir, "config.json");
  writeFileSync(
    path,
    JSON.stringify(
      document(
        { key, issuer: "issuer-1", audience: "pets" },
        {
          api: { openapi: PETSTORE, baseUrl },
          http: { allowPrivateNetwork: true },
        },
      ),
    ),
  );
  return { path, keyPath: join(dir, "key.pem") };
}

async function cli(argv: string[], deps: CliDeps = { env: {} }) {
  let out = "";
  let err = "";
  const code = await run(
    argv,
    { stdout: (t) => void (out += t), stderr: (t) => void (err += t) },
    deps,
  );
  expect(out + err).not.toContain(PIECE);
  return { code, out, err };
}

describe("validate with signed-jwt", () => {
  it("names the kind of key, the algorithm and the public key's fingerprint", async () => {
    const { path } = setup({ file: "./key.pem" });
    const { code, out, err } = await cli(["validate", "--config", path]);
    expect(code).toBe(0);
    expect(out).toMatch(
      /Signing key: RSA, 2048 bits, signs with RS256, public key SHA256:[\w+/]{43}=/,
    );
    expect(err).not.toContain("other users");

    const json = await cli(["validate", "--config", path, "--json"]);
    expect(JSON.parse(json.out)).toMatchObject({
      signingKey: { kind: "RSA, 2048 bits", algorithm: "RS256" },
      warnings: [],
    });
  });

  it("signs a token with --check-credentials, and says it was not sent", async () => {
    const { path } = setup({ file: "./key.pem" });
    const { code, out } = await cli([
      "validate",
      "--config",
      path,
      "--check-credentials",
    ]);
    expect(code).toBe(0);
    expect(out).toContain("a token was signed, and not sent");
    expect(out).not.toContain("eyJ");
  });

  it("reads the key from a variable and from the keychain", async () => {
    const env = setup({ env: "KEY" });
    expect(
      (await cli(["validate", "--config", env.path], { env: { KEY } })).code,
    ).toBe(0);
    const entry = setup({ keychain: "instant-mcp/key" });
    const line = small.privateKey
      .export({ type: "pkcs8", format: "der" })
      .toString("base64");
    const keychain = new MemoryKeychain({ "instant-mcp/key": line });
    const { code, out } = await cli(["validate", "--config", entry.path], {
      env: {},
      keychain,
    });
    expect(code).toBe(0);
    expect(out).toContain("P-256, signs with ES256");
    expect(
      (
        await cli(["validate", "--config", entry.path], {
          env: {},
          keychain: new MemoryKeychain({ "instant-mcp/key": "a secret" }),
        })
      ).err,
    ).toContain(
      "credentials.jwt.key.keychain: the value of the keychain entry instant-mcp/key holds no private key",
    );
  });

  it("stops with a key that cannot be used, and names the file", async () => {
    const missing = setup({ file: "./other.pem" });
    const gone = await cli(["validate", "--config", missing.path]);
    expect(gone.code).toBe(1);
    expect(gone.err).toMatch(
      /credentials\.jwt\.key\.file: .*other\.pem is not/,
    );

    const publicKey = pair.publicKey.export({ type: "spki", format: "pem" });
    const wrong = setup({ file: "./key.pem" }, { text: publicKey as string });
    const { code, out } = await cli([
      "validate",
      "--config",
      wrong.path,
      "--json",
    ]);
    expect(code).toBe(1);
    expect(out).toContain("holds a public key; the private key is needed");

    const cut = setup({ file: "./key.pem" }, { text: KEY.slice(0, 600) });
    expect((await cli(["validate", "--config", cut.path])).err).toContain(
      "cut off",
    );
  });

  it.runIf(posix)("warns of a key file others can read", async () => {
    const { path, keyPath } = setup({ file: "./key.pem" }, { mode: 0o644 });
    const { code, out, err } = await cli([
      "validate",
      "--config",
      path,
      "--json",
    ]);
    expect(code).toBe(0);
    expect(JSON.parse(out)).toMatchObject({
      ok: true,
      warnings: [{ code: "key-file-exposed" }],
    });
    expect(err).toContain(`${keyPath} can be read or changed by other users`);
  });
});

describe("serve with signed-jwt", () => {
  it("calls an API that checks the token, and warns of an open key file", async () => {
    const api = await startServer((req, res) => {
      const token = (req.headers.authorization ?? "").replace("Bearer ", "");
      void jwtVerify(token, pair.publicKey, {
        issuer: "issuer-1",
        audience: "pets",
      }).then(
        () =>
          res
            .writeHead(200, { "content-type": "application/json" })
            .end(JSON.stringify({ token })),
        () => res.writeHead(401).end(),
      );
    });
    servers.push(api);
    const { path } = setup(
      { file: "./key.pem" },
      { baseUrl: api.origin, mode: 0o644 },
    );
    const texts: string[] = [];
    const transport: TransportAdapter = {
      serve: async (mcp) => {
        const client = new Client({ name: "test", version: "0" });
        const [a, b] = InMemoryTransport.createLinkedPair();
        await mcp.connect(b);
        await client.connect(a);
        const result = await client.callTool({
          name: "showPetById",
          arguments: { petId: "1" },
        });
        expect(result.isError).not.toBe(true);
        texts.push(JSON.stringify(result.content));
        await client.close();
      },
      close: () => Promise.resolve(),
    };
    const { code, err } = await cli(["serve", "--config", path], {
      env: {},
      transport: () => transport,
    });
    expect(code).toBe(0);
    expect(texts[0]).toContain("[REDACTED]");
    expect(texts[0]).not.toContain("eyJ");
    expect(err).not.toContain("eyJ");
    if (posix) expect(err).toContain("serve: warning: the private key file");
  });
});

describe("the other commands", () => {
  it("env refuses it, with the reason", async () => {
    const { path } = setup({ env: "KEY" });
    const { code, err } = await cli(["env", "--config", path], {
      env: { KEY },
    });
    expect(code).toBe(1);
    expect(err).toContain("no variable states what a signed token says");
  });

  it("install names the variable, and none for a file", async () => {
    const args = ["cursor", "--dry-run", "--name", "pets", "--config"];
    const home = mkdtempSync(join(tmpdir(), "instant-mcp-home-"));
    dirs.push(home);
    const deps: CliDeps = { platform: "linux", home, env: {} };
    const env = setup({ env: "KEY" });
    expect((await cli(["install", ...args, env.path], deps)).out).toContain(
      "KEY",
    );
    const file = setup({ file: "./key.pem" });
    const { code, out } = await cli(["install", ...args, file.path], deps);
    expect(code).toBe(0);
    expect(out).not.toContain("KEY");
  });

  it("a list of credentials cannot have it", () => {
    expect(() =>
      parseConfig(
        {
          ...document({}),
          credentials: [
            { type: "bearer", env: "A" },
            { type: "signed-jwt", jwt: { key: { env: "KEY" }, issuer: "a" } },
          ],
        },
        { source: "/x.yaml", env: { A: "a", KEY } },
      ),
    ).toThrow("in a list of credentials");
  });
});
