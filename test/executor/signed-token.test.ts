// `credentials.type: signed-jwt` (specs/314-signed-tokens): what the token
// says, that an API which checks it accepts it, when it is signed again, and
// that neither it nor the key is in a result or a log line.
import { generateKeyPairSync, type KeyObject } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeJwt, decodeProtectedHeader, jwtVerify } from "jose";
import { afterEach, describe, expect, it } from "vitest";
import type { SignedTokenRef } from "../../src/config/index.js";
import {
  ApiExecutor,
  credentialProviderFor,
  readKeyFile,
  SignedJwtProvider,
  type ExecutionLogEntry,
} from "../../src/executor/index.js";
import { MemoryKeychain } from "../helpers/keychain.js";
import {
  httpSettings,
  operation,
  startServer,
  textOf,
  type TestServer,
} from "./helpers.js";

const first = generateKeyPairSync("rsa", { modulusLength: 2048 });
const second = generateKeyPairSync("ec", { namedCurve: "P-256" });
const pem = (key: KeyObject) =>
  key.export({ type: "pkcs8", format: "pem" }) as string;
const posix = process.platform !== "win32";
const signal = new AbortController().signal;

const servers: TestServer[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});
async function server(...args: Parameters<typeof startServer>) {
  const s = await startServer(...args);
  servers.push(s);
  return s;
}
function keyFile(text: string, mode = 0o600): string {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-jwt-"));
  dirs.push(dir);
  const path = join(dir, "key.pem");
  writeFileSync(path, text);
  chmodSync(path, mode);
  return path;
}

const ENV = { KEY: pem(first.privateKey) };
const jwt = (more: Partial<SignedTokenRef> = {}): SignedTokenRef => ({
  key: { env: "KEY" },
  issuer: "issuer-1",
  audience: "the-api",
  claims: {},
  lifetimeSeconds: 300,
  type: "JWT",
  ...more,
});

function clock(at = Date.now()) {
  return { now: () => at, advance: (ms: number) => (at += ms) };
}
async function tokenOf(provider: SignedJwtProvider): Promise<string> {
  const answer = await provider.resolve();
  if ("unavailable" in answer) throw new Error(JSON.stringify(answer));
  return (answer.headers["authorization"] ?? "").replace("Bearer ", "");
}

describe("the token", () => {
  it("has the configured claims and header, and no jti or nbf", async () => {
    const time = clock(1_800_000_000_500);
    const provider = new SignedJwtProvider(
      jwt({
        key: { env: "KEY", id: "k1", certificateSha256: "thumb" },
        subject: "user",
        claims: { scope: ["GET /v1/apps"], bid: "com.example", n: 1, b: true },
      }),
      ENV,
      undefined,
      time.now,
    );
    const token = await tokenOf(provider);
    expect(decodeProtectedHeader(token)).toEqual({
      alg: "RS256",
      typ: "JWT",
      kid: "k1",
      "x5t#S256": "thumb",
    });
    expect(decodeJwt(token)).toEqual({
      iss: "issuer-1",
      sub: "user",
      aud: "the-api",
      scope: ["GET /v1/apps"],
      bid: "com.example",
      n: 1,
      b: true,
      iat: 1_800_000_000 - 30,
      exp: 1_800_000_000 + 270,
    });
  });

  it("leaves out what is not configured", async () => {
    const token = await tokenOf(
      new SignedJwtProvider(
        {
          key: { env: "KEY" },
          subject: "user",
          claims: {},
          lifetimeSeconds: 300,
          type: "JWT",
        },
        ENV,
      ),
    );
    expect(Object.keys(decodeJwt(token)).sort()).toEqual(["exp", "iat", "sub"]);
    expect(decodeProtectedHeader(token)).not.toHaveProperty("kid");
  });

  it("uses the id in the key's text unless another is given", async () => {
    const env = {
      KEY: JSON.stringify({
        private_key: pem(first.privateKey),
        private_key_id: "from-file",
      }),
    };
    const kid = async (id?: string) =>
      decodeProtectedHeader(
        await tokenOf(
          new SignedJwtProvider(
            jwt({ key: { env: "KEY", ...(id !== undefined && { id }) } }),
            env,
          ),
        ),
      ).kid;
    expect(await kid()).toBe("from-file");
    expect(await kid("given")).toBe("given");
  });
});

/** An API that checks the token as an independent server would. */
const checking = (key: KeyObject, audience = "the-api") =>
  server((req, res) => {
    const token = (req.headers.authorization ?? "").replace("Bearer ", "");
    void jwtVerify(token, key, { audience, issuer: "issuer-1" }).then(
      () => res.writeHead(200).end("accepted"),
      () => res.writeHead(401).end("refused"),
    );
  });

function executorFor(baseUrl: string, provider: SignedJwtProvider) {
  const logs: ExecutionLogEntry[] = [];
  const executor = new ApiExecutor({
    baseUrl,
    http: httpSettings({ maxResponseBytes: 100_000 }),
    logger: { log: (entry) => logs.push(entry) },
    credentialProvider: provider,
  });
  return { executor, logs };
}
const read = operation({ operationId: "listItems" });
const write = operation({ operationId: "createItem", method: "POST" });

describe("calling an API with it", () => {
  it("is accepted, and the same token is used again", async () => {
    const api = await checking(first.publicKey);
    const { executor } = executorFor(
      api.origin,
      new SignedJwtProvider(jwt(), ENV),
    );
    const results = await Promise.all([
      executor.execute(read, {}),
      executor.execute(read, {}),
    ]);
    results.push(await executor.execute(read, {}));
    expect(results.map((r) => r.ok)).toEqual([true, true, true]);
    expect(new Set(api.requests.map((r) => r.headers.authorization)).size).toBe(
      1,
    );
  });

  it.each([
    ["a wrong key", second.publicKey, "the-api"],
    ["a wrong audience", first.publicKey, "another-api"],
  ])("is refused by the API with %s", async (_, key, audience) => {
    const api = await checking(key, audience);
    const { executor } = executorFor(
      api.origin,
      new SignedJwtProvider(jwt(), ENV),
    );
    expect((await executor.execute(read, {})).ok).toBe(false);
    // Signed moments ago: a new one would be refused too.
    expect(api.requests).toHaveLength(1);
  });

  it("sends a read again with a new token after a 401, and a write never", async () => {
    const time = clock();
    const api = await server((_req, res) => res.writeHead(401).end());
    const provider = new SignedJwtProvider(jwt(), ENV, undefined, time.now);
    const { executor } = executorFor(api.origin, provider);
    await tokenOf(provider);
    time.advance(6_000);
    await executor.execute(read, {});
    expect(api.requests).toHaveLength(2);
    expect(api.requests[0]?.headers.authorization).not.toBe(
      api.requests[1]?.headers.authorization,
    );
    time.advance(6_000);
    await executor.execute(write, {});
    expect(api.requests).toHaveLength(3);
  });

  it("does not go to another origin", async () => {
    const other = await server((_req, res) => res.writeHead(200).end());
    const api = await server((_req, res) =>
      res.writeHead(307, { location: `${other.origin}/items` }).end(),
    );
    const { executor } = executorFor(
      api.origin,
      new SignedJwtProvider(jwt(), ENV),
    );
    expect(textOf(await executor.execute(read, {}))).toContain(
      "redirected outside",
    );
    expect(other.requests).toHaveLength(0);
  });

  it("shows neither the token nor the key when the API repeats them", async () => {
    const { d = "" } = first.privateKey.export({ format: "jwk" });
    const api = await server((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({ sent: req.headers.authorization, key: ENV.KEY, d }),
      );
    });
    const provider = new SignedJwtProvider(jwt(), ENV);
    const { executor, logs } = executorFor(api.origin, provider);
    const text = textOf(await executor.execute(read, {}));
    const token = await tokenOf(provider);
    for (const secret of [token, d, ENV.KEY.split("\n")[1] ?? "?"]) {
      expect(text).not.toContain(secret);
      expect(JSON.stringify(logs)).not.toContain(secret);
    }
    expect(text).toContain("[REDACTED]");
  });
});

describe("when a token is signed again", () => {
  it("is shortly before the end of its life", async () => {
    const time = clock();
    const provider = new SignedJwtProvider(jwt(), ENV, undefined, time.now);
    const token = await tokenOf(provider);
    // 300 seconds, dated 30 back, less a tenth.
    time.advance(238_000);
    expect(await tokenOf(provider)).toBe(token);
    time.advance(3_000);
    expect(await tokenOf(provider)).not.toBe(token);
  });

  it("uses a key that was replaced, without a restart", async () => {
    const time = clock();
    const file = keyFile(pem(first.privateKey));
    const provider = new SignedJwtProvider(
      jwt({ key: { file } }),
      {},
      undefined,
      time.now,
    );
    await tokenOf(provider);
    writeFileSync(file, pem(second.privateKey));
    time.advance(250_000);
    expect(decodeProtectedHeader(await tokenOf(provider)).alg).toBe("ES256");
  });

  it("keeps the old one while it lives when the key is gone, then says so, and recovers", async () => {
    const time = clock();
    const file = keyFile(pem(first.privateKey));
    const provider = new SignedJwtProvider(
      jwt({ key: { file } }),
      {},
      undefined,
      time.now,
    );
    const token = await tokenOf(provider);
    rmSync(file);
    time.advance(250_000);
    expect(await tokenOf(provider)).toBe(token);
    time.advance(30_000);
    expect(await provider.resolve()).toEqual({
      unavailable: "key-unusable",
      where: "the file named by credentials.jwt.key.file",
      problem: "is not there",
    });
    writeFileSync(file, pem(first.privateKey));
    expect(await tokenOf(provider)).not.toBe(token);
  });

  it("is not asked for by the refusal of a token that was replaced already", async () => {
    const time = clock();
    const provider = new SignedJwtProvider(jwt(), ENV, undefined, time.now);
    const old = await provider.resolve();
    time.advance(250_000);
    const current = await tokenOf(provider);
    if ("unavailable" in old) throw new Error("no token");
    expect(await provider.invalidate({ refused: old })).toBe(true);
    expect(await tokenOf(provider)).toBe(current);
  });
});

describe("where the key is read from", () => {
  const line = second.privateKey
    .export({ type: "pkcs8", format: "der" })
    .toString("base64");

  it("is the keychain, when it is named and given", async () => {
    const ref = {
      type: "signed-jwt",
      jwt: jwt({ key: { keychain: "instant-mcp/key" } }),
    } as const;
    const keychain = new MemoryKeychain({ "instant-mcp/key": line });
    const provider = credentialProviderFor(ref, {}, keychain);
    expect(provider).toBeInstanceOf(SignedJwtProvider);
    expect(await provider.resolve({ signal })).toHaveProperty("headers");
    expect(await credentialProviderFor(ref, {}).resolve({ signal })).toEqual({
      unavailable: "not-obtained",
    });
    expect(
      await credentialProviderFor(ref, {}, new MemoryKeychain()).resolve({
        signal,
      }),
    ).toEqual({ unavailable: "keychain-missing", keychain: "instant-mcp/key" });
  });

  it("says which variable is unset or holds no key", async () => {
    expect(await new SignedJwtProvider(jwt(), {}).resolve()).toEqual({
      unavailable: "env-unset",
      env: "KEY",
    });
    const api = await server((_req, res) => res.writeHead(200).end());
    const { executor } = executorFor(
      api.origin,
      new SignedJwtProvider(jwt(), { KEY: "shared-secret-value" }),
    );
    const text = textOf(await executor.execute(read, {}));
    expect(text).toContain("environment variable KEY holds no private key");
    expect(text).not.toContain("shared-secret-value");
    expect(api.requests).toHaveLength(0);
  });

  it("is a regular file of a sensible size", async () => {
    const file = keyFile("x".repeat(70_000));
    expect(await readKeyFile(file)).toMatchObject({ ok: false });
    expect(await readKeyFile(join(file, ".."))).toMatchObject({ ok: false });
  });

  it.runIf(posix)("reports a file that others can reach", async () => {
    const exposed = async (mode: number) => {
      const read = await readKeyFile(keyFile("k", mode));
      return read.ok ? read.exposed : "?";
    };
    expect(await exposed(0o600)).toBeUndefined();
    expect(await exposed(0o400)).toBeUndefined();
    expect(await exposed(0o440)).toBeUndefined();
    expect(await exposed(0o644)).toBe("644");
    expect(await exposed(0o444)).toBe("444");
    expect(await exposed(0o660)).toBe("660");
    // Windows has no such bits, whatever is reported there.
    expect(await readKeyFile(keyFile("k", 0o644), "win32")).toEqual({
      ok: true,
      text: "k",
    });
  });

  it.runIf(posix)("follows a link, as mounted secrets are", async () => {
    const file = keyFile("k", 0o644);
    const dir = join(file, "..", "mounted");
    mkdirSync(dir);
    const link = join(dir, "key.pem");
    symlinkSync(file, link);
    expect(await readKeyFile(link)).toEqual({
      ok: true,
      text: "k",
      exposed: "644",
    });
  });
});
