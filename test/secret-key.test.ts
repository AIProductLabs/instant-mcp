// `instant-mcp secret set --key` (specs/314-signed-tokens): a private key
// from a file, stored as the one line a keychain entry holds. In process,
// against a keychain in memory.
import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { run, type CliDeps } from "../src/cli/run.js";
import { readSigningKey } from "../src/executor/private-key.js";
import { KeychainError } from "../src/keychain/index.js";
import { MemoryKeychain } from "./helpers/keychain.js";

const NAME = "instant-mcp/signing";
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const large = generateKeyPairSync("rsa", { modulusLength: 3072 });
const small = generateKeyPairSync("ec", { namedCurve: "P-256" });
const pem = (key: KeyObject) =>
  key.export({ type: "pkcs8", format: "pem" }).toString();
const line = (key: KeyObject) =>
  key.export({ type: "pkcs8", format: "der" }).toString("base64");
/** From the middle of the RSA key, as every form of it has it. */
const PIECE = line(rsa.privateKey).slice(400, 440);

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "instant-mcp-secret-key-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function keyFile(text: string): string {
  const path = join(dir, "key");
  writeFileSync(path, text, { mode: 0o600 });
  return path;
}

async function cli(argv: string[], deps: CliDeps = {}) {
  let out = "";
  let err = "";
  const code = await run(
    argv,
    { stdout: (text) => (out += text), stderr: (text) => (err += text) },
    {
      env: {},
      readSecret: () => {
        throw new Error("must not ask for a value");
      },
      ...deps,
    },
  );
  return { code, out, err };
}

const store = (text: string, keychain = new MemoryKeychain()) =>
  cli(["secret", "set", NAME, "--key", keyFile(text)], { keychain });

describe("instant-mcp secret set --key", () => {
  it("stores the key as one line, says which key it is, and never prints it", async () => {
    const keychain = new MemoryKeychain();
    const { code, out, err } = await store(pem(rsa.privateKey), keychain);
    expect({ code, err }).toEqual({ code: 0, err: "" });
    const read = readSigningKey(pem(rsa.privateKey));
    const fingerprint = read.ok ? read.value.fingerprint : "";
    expect(out).toBe(
      `Stored ${NAME} in the test keychain: RSA, 2048 bits, public key SHA256:${fingerprint}\n` +
        "To sign with it, name it in the configuration in place of file:\n\n" +
        `  jwt:\n    key:\n      keychain: ${NAME}\n\n` +
        `${join(dir, "key")} was not changed and still holds the key.\n`,
    );
    expect(out).not.toContain(PIECE);
    expect(keychain.entries.get(NAME)).toBe(line(rsa.privateKey));
    expect(readFileSync(join(dir, "key"), "utf8")).toBe(pem(rsa.privateKey));
    expect((await store(pem(small.privateKey), keychain)).out).toContain(
      `Replaced ${NAME} in the test keychain: P-256`,
    );
  });

  it("gives a stored key to a configuration that names the entry", async () => {
    const keychain = new MemoryKeychain();
    await store(pem(rsa.privateKey), keychain);
    const config = join(dir, "instant-mcp.json");
    writeFileSync(
      join(dir, "openapi.json"),
      JSON.stringify({
        openapi: "3.0.3",
        info: { title: "A", version: "1" },
        paths: { "/a": { get: { operationId: "a", responses: {} } } },
      }),
    );
    writeFileSync(
      config,
      JSON.stringify({
        version: 1,
        api: { openapi: "./openapi.json", baseUrl: "https://api.example.com" },
        operations: { a: {} },
        credentials: {
          type: "signed-jwt",
          jwt: { key: { keychain: NAME }, issuer: "a" },
        },
      }),
    );
    const result = await cli(["validate", "--config", config], { keychain });
    expect(result.code).toBe(0);
    expect(result.out).toContain(
      "Signing key: RSA, 2048 bits, signs with RS256",
    );
  });

  it("names the id of a Google key file, and takes nothing else from it", async () => {
    const keychain = new MemoryKeychain();
    const { out } = await store(
      JSON.stringify({
        private_key: pem(rsa.privateKey),
        private_key_id: "ab12",
        client_email: "a@example.com",
        token_uri: "https://elsewhere.example/token",
      }),
      keychain,
    );
    expect(out).toContain(`      keychain: ${NAME}\n      id: "ab12"\n`);
    expect(out).not.toContain("elsewhere");
    expect(keychain.entries.get(NAME)).toBe(line(rsa.privateKey));
  });

  it("names the id and the algorithm of a JWK, which the line does not say", async () => {
    const jwk = {
      ...rsa.privateKey.export({ format: "jwk" }),
      alg: "PS256",
      kid: "k\u009b1",
    };
    const { code, out } = await store(JSON.stringify(jwk));
    expect(code).toBe(0);
    expect(out).toContain('      id: "k\\u009b1"\n      algorithm: PS256\n');
    const usual = await store(JSON.stringify({ ...jwk, alg: "RS256" }));
    expect(usual.out).not.toContain("algorithm:");
  });

  it.each([
    [
      "a key that is too long",
      () => pem(large.privateKey),
      /holds a key \(RSA, 3072 bits\) that is too long for a keychain entry: 23\d\d characters, and 2048 fit\. Keep it in the file and name that with credentials\.jwt\.key\.file; nothing was stored/,
    ],
    [
      "a public key",
      () => rsa.publicKey.export({ type: "spki", format: "pem" }).toString(),
      /holds a public key; the private key is needed; nothing was stored/,
    ],
    [
      "a key that is cut off",
      () => pem(rsa.privateKey).slice(0, 900),
      /holds a private key that is cut off; nothing was stored/,
    ],
    ["another secret", () => "s3cret-value", /holds no private key/],
  ])("stores nothing for %s", async (_, text, message) => {
    const keychain = new MemoryKeychain();
    const { code, out, err } = await store(text(), keychain);
    expect({ code, out }).toEqual({ code: 1, out: "" });
    expect(err).toMatch(message);
    expect(err).not.toContain(PIECE);
    expect(err).not.toContain("s3cret-value");
    expect(keychain.entries.size).toBe(0);
  });

  it("stores nothing for a file that is not there", async () => {
    const keychain = new MemoryKeychain();
    const file = join(dir, "missing");
    const { code, err } = await cli(["secret", "set", NAME, "--key", file], {
      keychain,
    });
    expect(code).toBe(1);
    expect(err).toBe(
      `instant-mcp secret set: ${file} is not there; nothing was stored\n`,
    );
  });

  it("names the file as the other place where there is no keychain", async () => {
    const keychain = new MemoryKeychain();
    keychain.failure = new KeychainError("unavailable", "no session");
    const { code, err } = await store(pem(small.privateKey), keychain);
    expect(code).toBe(1);
    expect(err).toContain("credentials.jwt.key.file");
    expect(err).not.toContain("credentials.env");
  });

  it("points to --key when a PEM is given as a value", async () => {
    const { code, err } = await cli(["secret", "set", NAME], {
      keychain: new MemoryKeychain(),
      readSecret: () => Promise.resolve(pem(small.privateKey)),
    });
    expect(code).toBe(1);
    expect(err).toContain("name its file with --key");
    expect(err).not.toContain(line(small.privateKey).slice(20, 60));
  });

  it.each([
    [["secret", "list", "--key", "k"], "--key is only used with secret set"],
    [["secret", "delete", NAME, "--key", "k"], "--key is only used with"],
    [["secret", "set", NAME, "--key", ""], "--key must name a file"],
    [["secret", "set", "--key", "k"], "<name> is required"],
    [["validate", "--key", "k"], "option --key is not valid here"],
  ])("refuses %j", async (argv, message) => {
    const { code, err } = await cli(argv, { keychain: new MemoryKeychain() });
    expect(code).toBe(2);
    expect(err).toContain(message);
  });
});
