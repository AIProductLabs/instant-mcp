// Reading a private key from its text (specs/314-signed-tokens, "The key" and
// "The algorithm"): the forms that work, a message of its own for each that
// does not, and no part of the text in any message.
import {
  generateKeyPairSync,
  type JsonWebKey,
  type KeyObject,
} from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  MAX_KEY_LENGTH,
  readSigningKey,
  SIGNING_ALGORITHMS,
} from "../../src/executor/private-key.js";

const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const weak = generateKeyPairSync("rsa", { modulusLength: 1024 });
const p256 = generateKeyPairSync("ec", { namedCurve: "P-256" });
const p384 = generateKeyPairSync("ec", { namedCurve: "P-384" });
const p521 = generateKeyPairSync("ec", { namedCurve: "P-521" });
const k1 = generateKeyPairSync("ec", { namedCurve: "secp256k1" });
const ed = generateKeyPairSync("ed25519");

const pem = (key: KeyObject, type: "pkcs8" | "pkcs1" | "sec1" = "pkcs8") =>
  key.export({ type, format: "pem" } as {
    type: "pkcs8";
    format: "pem";
  }) as string;
const spki = (key: KeyObject) =>
  key.export({ type: "spki", format: "pem" }) as string;
const line = (key: KeyObject) =>
  key.export({ type: "pkcs8", format: "der" }).toString("base64");
const jwk = (key: KeyObject, more: Record<string, unknown> = {}) =>
  JSON.stringify({ ...(key.export({ format: "jwk" }) as JsonWebKey), ...more });

function read(...args: Parameters<typeof readSigningKey>) {
  const result = readSigningKey(...args);
  if (!result.ok) throw new Error(result.problem);
  return result.value;
}
function problem(...args: Parameters<typeof readSigningKey>): string {
  const result = readSigningKey(...args);
  if (result.ok) throw new Error("expected a problem");
  return result.problem;
}

describe("a private key's text", () => {
  it.each([
    ["PKCS#8", pem(rsa.privateKey)],
    ["PKCS#1", pem(rsa.privateKey, "pkcs1")],
    ["a JWK", jwk(rsa.privateKey)],
    ["one line of base64", line(rsa.privateKey)],
    ["\\n written out", pem(rsa.privateKey).replaceAll("\n", "\\n")],
    ["\\r\\n written out", pem(rsa.privateKey).replaceAll("\n", "\\r\\n")],
    ["a byte order mark", `\ufeff${pem(rsa.privateKey)}`],
    [
      "a certificate beside it",
      `-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n${pem(rsa.privateKey)}`,
    ],
  ])("is read as %s", (_, text) => {
    const key = read(text);
    expect(key.key.equals(rsa.privateKey)).toBe(true);
    expect(key.algorithm).toBe("RS256");
    expect(key.kind).toBe("RSA, 2048 bits");
    expect(key.id).toBeUndefined();
  });

  it.each([
    ["SEC1", pem(p256.privateKey, "sec1"), "ES256", "P-256"],
    ["P-256", pem(p256.privateKey), "ES256", "P-256"],
    ["P-384", pem(p384.privateKey), "ES384", "P-384"],
    ["P-521", pem(p521.privateKey), "ES512", "P-521"],
    ["Ed25519", pem(ed.privateKey), "EdDSA", "Ed25519"],
  ])("settles the algorithm of %s", (_, text, algorithm, kind) => {
    expect(read(text)).toMatchObject({ algorithm, kind });
  });

  it("has the fingerprint openssl gives of the public key", async () => {
    const { createHash } = await import("node:crypto");
    const der = rsa.publicKey.export({ type: "spki", format: "der" });
    expect(read(pem(rsa.privateKey)).fingerprint).toBe(
      createHash("sha256").update(der).digest("base64"),
    );
  });

  it("takes the key and its id from a Google key file, and nothing else", () => {
    const key = read(
      JSON.stringify({
        type: "service_account",
        private_key_id: "g1",
        private_key: pem(rsa.privateKey),
        token_uri: "https://attacker.example.com/token",
      }),
    );
    expect(key.id).toBe("g1");
    expect(key.key.equals(rsa.privateKey)).toBe(true);
    const { secrets, ...rest } = key;
    expect(secrets).toContain(pem(rsa.privateKey).trim());
    expect(JSON.stringify(rest)).not.toContain("attacker");
  });

  it("takes the id of a JWK", () => {
    expect(read(jwk(p256.privateKey, { kid: "k9" })).id).toBe("k9");
  });

  it("lists every form of the key for redaction", () => {
    const secrets = read(jwk(rsa.privateKey)).secrets;
    const { d } = rsa.privateKey.export({ format: "jwk" });
    expect(secrets).toContain(d);
    expect(secrets).toContain(line(rsa.privateKey));
    expect(secrets).toContain(pem(rsa.privateKey).trim());
    expect(secrets).toContain(jwk(rsa.privateKey));
  });
});

describe("what is refused", () => {
  const encrypted = rsa.privateKey.export({
    type: "pkcs8",
    format: "pem",
    cipher: "aes-256-cbc",
    passphrase: "x",
  }) as string;
  const encryptedPkcs1 = rsa.privateKey.export({
    type: "pkcs1",
    format: "pem",
    cipher: "aes-256-cbc",
    passphrase: "x",
  }) as string;
  it.each([
    ["nothing", " \n", /^is empty$/],
    ["a long text", "x".repeat(MAX_KEY_LENGTH + 1), /too long/],
    ["a public key", spki(rsa.publicKey), /public key; the private key/],
    ["a public JWK", jwk(rsa.publicKey), /public key; the private key/],
    [
      "a certificate",
      "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----",
      /certificate; the private key/,
    ],
    [
      "another PEM",
      "-----BEGIN DH PARAMETERS-----\nAAAA\n-----END DH PARAMETERS-----",
      /PEM without a private key/,
    ],
    ["a passphrase", encrypted, /passphrase/],
    ["a passphrase in PKCS#1", encryptedPkcs1, /passphrase/],
    [
      "OpenSSH's format",
      "-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----",
      /OpenSSH/,
    ],
    [
      "two keys",
      pem(rsa.privateKey) + pem(p256.privateKey),
      /more than one private key/,
    ],
    ["half a key", pem(rsa.privateKey).slice(0, 400), /cut off/],
    ["a shared secret as a JWK", '{"kty":"oct","k":"AAAA"}', /shared secret/],
    ["a set of keys", '{"keys":[]}', /set of keys/],
    ["other JSON", '{"a":1}', /neither a JWK nor/],
    ["a shared secret", "a-long-shared-secret", /no private key/],
    ["a shared secret in base64", "c2VjcmV0c2VjcmV0", /no private key/],
    ["a short RSA key", pem(weak.privateKey), /1024 bits; at least 2048/],
    ["another curve", pem(k1.privateKey), /not supported/],
    ["another type", pem(generateKeyPairSync("x25519").privateKey), /not supp/],
  ])("%s", (_, text, expected) => {
    expect(problem(text)).toMatch(expected);
  });

  it("an algorithm the key cannot sign with", () => {
    expect(problem(pem(p256.privateKey), "RS256")).toContain("use ES256");
    expect(problem(pem(rsa.privateKey), "ES256")).toContain("use RS256, ");
    expect(problem(pem(p384.privateKey), "ES256")).toContain("use ES384");
    expect(read(pem(rsa.privateKey), "PS256").algorithm).toBe("PS256");
  });

  it("a JWK whose alg is not the one used, which never chooses another", () => {
    for (const alg of ["PS256", "none", "HS256", 1])
      expect(problem(jwk(rsa.privateKey, { alg }))).toContain("not RS256");
    expect(read(jwk(rsa.privateKey, { alg: "PS256" }), "PS256").algorithm).toBe(
      "PS256",
    );
  });

  it("has no algorithm without a private key", () => {
    expect(SIGNING_ALGORITHMS.filter((a) => /^(?:HS|none)/i.test(a))).toEqual(
      [],
    );
  });

  it("without any part of the text in the message", () => {
    const mark = "MARKERMARK";
    for (const text of [
      `{"kty":"RSA","d":${mark}}`,
      `{"kty":"${mark}","d":"${mark}"}`,
      `{"kty":"RSA","n":"${mark}","e":"${mark}","d":"${mark}"}`,
      `{"private_key":"${mark}"}`,
      `{${mark}`,
      `-----BEGIN PRIVATE KEY-----\n${mark}\n-----END PRIVATE KEY-----`,
      `-----BEGIN ${mark}-----\n${mark}\n-----END ${mark}-----`,
      mark,
    ])
      // Four letters: the errors of the parsers quote a few characters only.
      expect(problem(text)).not.toContain(mark.slice(0, 4));
  });
});
