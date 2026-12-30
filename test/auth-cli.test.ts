// `instant-mcp auth list`, `remove` and `rotate-key`
// (specs/183-per-person-store). The server of per-person sign-in is not in
// this version, so "a running server" here is this process holding the
// store open as that server will: shared, reading through `PersonStore`.
// Each command is run as a separate process, the built CLI, beside it, and
// the test asserts what the open store answers at its next read. Nothing
// here needs outside network access.
import { execFile } from "node:child_process";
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
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { PersonStore, type UpstreamGrant } from "../src/auth-server/store.js";
import { run, type CliIo } from "../src/cli/run.js";
import { startServer, type TestServer } from "./executor/helpers.js";
import {
  FileSecretStore,
  generateStoreKey,
  lockPath,
  readStoreKeys,
} from "../src/store/index.js";

const ROOT = resolve(__dirname, "..");
const CLI = join(ROOT, "dist/cli/main.js");
const PETSTORE = join(ROOT, "test/openapi/fixtures/petstore.yaml");
const execute = promisify(execFile);
const posix = process.platform !== "win32";
const MINUTE = 60_000;

const dirs: string[] = [];
const stores: FileSecretStore[] = [];
const servers: TestServer[] = [];

afterEach(async () => {
  await Promise.all(stores.splice(0).map((s) => s.close()));
  await Promise.all(servers.splice(0).map((s) => s.close()));
  for (const dir of dirs.splice(0)) {
    if (posix) chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
});

interface Deployment {
  readonly config: string;
  readonly path: string;
  readonly env: Record<string, string>;
}

/** A configuration in the mode, with its store beside it and a key. */
function deployment(
  options: {
    upstream?: boolean;
    /** true: an endpoint nothing is sent to in these tests. A URL: that one. */
    revocation?: boolean | string;
  } = {},
): Deployment {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-auth-cli-"));
  dirs.push(dir);
  const config = join(dir, "instant-mcp.yaml");
  const mode = options.upstream ?? true;
  writeFileSync(
    config,
    [
      "version: 1",
      "api:",
      `  openapi: ${JSON.stringify(PETSTORE)}`,
      "  baseUrl: https://api.example.com",
      "operations:",
      "  listPets: {}",
      ...(mode
        ? [
            "credentials:",
            "  type: person",
            "server:",
            "  transport: http",
            "  auth:",
            "    type: upstream",
            "    publicUrl: https://mcp.example.com/mcp",
            "    provider:",
            "      name: Example ID",
            "      authorizationEndpoint: https://id.example.com/authorize",
            "      tokenEndpoint: https://id.example.com/token",
            "      clientId: instant-mcp",
            "      clientSecretEnv: PROVIDER_CLIENT_SECRET",
            ...(options.revocation
              ? [
                  `      revocationEndpoint: ${
                    options.revocation === true
                      ? "https://id.example.com/revoke"
                      : options.revocation
                  }`,
                ]
              : []),
            "      identity:",
            "        endpoint: https://id.example.com/me",
            "        subject: id",
            "    allow:",
            "      anyone: true",
            "    tokens:",
            "      accessTokenMinutes: 20",
            // The revocation endpoint of these tests is on loopback.
            ...(typeof options.revocation === "string"
              ? ["    allowPrivateNetwork: true"]
              : []),
          ]
        : []),
      "store:",
      "  path: ./people.db",
      "  keyEnv: STORE_KEY",
      "",
    ].join("\n"),
  );
  return {
    config,
    path: join(dir, "people.db"),
    env: { STORE_KEY: generateStoreKey() },
  };
}

/** The store as the server of the mode holds it. */
async function server(d: Deployment): Promise<PersonStore> {
  const store = await FileSecretStore.open({
    path: d.path,
    keys: readStoreKeys(["STORE_KEY"], d.env),
    shared: true,
  });
  stores.push(store);
  return new PersonStore(store);
}

/** The command as an operator runs it: another process. */
async function command(d: Deployment, ...args: string[]) {
  try {
    const { stdout, stderr } = await execute(
      process.execPath,
      [CLI, "auth", ...args, "--config", d.config],
      { env: { PATH: process.env["PATH"] ?? "", ...d.env } },
    );
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failed = error as { code: number; stdout: string; stderr: string };
    return { code: failed.code, stdout: failed.stdout, stderr: failed.stderr };
  }
}

/** The command in this process, for its messages. */
async function cli(args: string[], env: Record<string, string> = {}) {
  const io = { out: "", err: "" };
  const sink: CliIo = {
    stdout: (t) => void (io.out += t),
    stderr: (t) => void (io.err += t),
  };
  // A directory of its own, as a command's working directory.
  const cwd = mkdtempSync(join(tmpdir(), "instant-mcp-auth-cwd-"));
  dirs.push(cwd);
  const code = await run(args, sink, { env, cwd });
  return { code, ...io };
}

const ALICE: UpstreamGrant = {
  subject: "583231",
  accessToken: "ghu_alice-access-token-1",
  refreshToken: "ghr_alice-refresh-token-1",
  scopes: ["repo"],
  claims: { hd: "example.com" },
};
const BOB: UpstreamGrant = {
  subject: 'bob "the‮ builder"',
  accessToken: "ghu_bob-access-token-1",
  scopes: [],
  claims: {},
};

async function signIn(people: PersonStore, grant: UpstreamGrant) {
  await people.putGrant(grant);
  const made = await people.startSignIn({
    subject: grant.subject,
    clientId: "https://client.example/metadata.json",
    refreshToken: `refresh-of-${grant.subject}`,
    endsAt: Date.now() + 30 * 24 * 60 * MINUTE,
  });
  if (made === undefined) throw new Error("no sign-in");
  return made;
}

describe("instant-mcp auth remove, beside a running server", () => {
  it("has the person refused at their next request (D-18)", async () => {
    const d = deployment();
    const people = await server(d);
    const alice = await signIn(people, ALICE);
    const bob = await signIn(people, BOB);
    expect(await people.signIn(ALICE.subject, alice.id)).toEqual(alice);

    const result = await command(d, "remove", ALICE.subject);
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(result.stdout).toContain(`Removed "583231" from ${d.path}`);
    expect(result.stdout).toContain("1 sign-in(s) ended");
    expect(result.stdout).toContain("were not revoked at Example ID");
    expect(result.stdout).not.toContain("revocationEndpoint");
    expect(result.stdout).not.toContain(ALICE.accessToken);

    // The command has returned. The server was not told; it looks.
    expect(await people.signIn(ALICE.subject, alice.id)).toBeUndefined();
    expect(await people.grant(ALICE.subject)).toBeUndefined();
    expect(await people.signIn(BOB.subject, bob.id)).toEqual(bob);
    expect(existsSync(lockPath(d.path))).toBe(false);

    // Removing does not stop a new sign-in.
    const again = await signIn(people, ALICE);
    expect(await people.signIn(ALICE.subject, again.id)).toEqual(again);
  }, 30_000);

  it("leaves no record when a renewal was held open across it", async () => {
    const d = deployment({ revocation: true });
    const people = await server(d);
    await signIn(people, ALICE);
    // The server read the tokens and is waiting for the provider.
    const held = await people.grant(ALICE.subject);
    const result = await command(d, "remove", ALICE.subject);
    expect(result.code).toBe(0);
    // The command was not given the client secret, so it asked nothing.
    expect(result.stdout).toContain(
      "The tokens were not revoked at Example ID: the client secret is not available (environment variable PROVIDER_CLIENT_SECRET is unset or empty).",
    );
    // The provider answers. The new tokens are not written.
    expect(
      await people.renewGrant(held ?? ALICE, {
        ...ALICE,
        accessToken: "ghu_renewed",
        refreshToken: "ghr_renewed",
      }),
    ).toBe("removed");
    expect(await people.grant(ALICE.subject)).toBeUndefined();
    expect((await people.people()).people).toEqual([]);
  }, 30_000);

  it("fails for a subject that has nothing stored, and changes nothing", async () => {
    const d = deployment();
    const people = await server(d);
    await signIn(people, ALICE);
    const before = readFileSync(d.path, "utf8");
    const result = await command(d, "remove", "5832310");
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(
      'nobody with the subject "5832310" has anything in',
    );
    expect(readFileSync(d.path, "utf8")).toBe(before);
  }, 30_000);

  it("works with no server running, and on a store that does not exist yet", async () => {
    const d = deployment();
    expect((await command(d, "remove", "583231")).code).toBe(1);
    const people = await server(d);
    await signIn(people, ALICE);
    await Promise.all(stores.splice(0).map((s) => s.close()));
    expect((await command(d, "remove", ALICE.subject)).code).toBe(0);
    expect((await (await server(d)).people()).people).toEqual([]);
  }, 30_000);
});

describe("instant-mcp auth rotate-key, beside a running server", () => {
  it("has the server sign with the new key and publish the old one for one token lifetime", async () => {
    const d = deployment();
    const people = await server(d);
    const { current: old } = await people.signingKeys();

    const before = Date.now();
    const result = await command(d, "rotate-key");
    expect(result).toMatchObject({ code: 0, stderr: "" });

    const { current, published } = await people.signingKeys();
    expect(current.kid).not.toBe(old.kid);
    expect(published.map((key) => key.kid)).toEqual([old.kid, current.kid]);
    // accessTokenMinutes: 20 in the configuration.
    const withdrawAt = published[0]?.withdrawAt ?? 0;
    expect(withdrawAt).toBeGreaterThanOrEqual(before + 20 * MINUTE);
    expect(withdrawAt).toBeLessThanOrEqual(Date.now() + 20 * MINUTE);
    expect(result.stdout).toContain(`New signing key ${current.kid}`);
    expect(result.stdout).toContain(`Key ${old.kid} is published until `);
    expect(result.stdout).not.toContain(String(current.privateJwk.d));
    expect(result.stdout).not.toContain(String(old.privateJwk.d));
  }, 30_000);

  it("withdraws the old key at once with --now", async () => {
    const d = deployment();
    const people = await server(d);
    const { current: old } = await people.signingKeys();
    expect((await command(d, "rotate-key")).code).toBe(0);
    const result = await command(d, "rotate-key", "--now");
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("2 key(s) withdrawn at once");
    const { current, published } = await people.signingKeys();
    expect(published).toEqual([current]);
    expect(current.kid).not.toBe(old.kid);
    // Signed-in people stay signed in: only access tokens end.
  }, 30_000);

  it("makes the first key when there is none", async () => {
    const d = deployment();
    const result = await command(d, "rotate-key");
    expect(result.code).toBe(0);
    const { current, published } = await (await server(d)).signingKeys();
    expect(published).toEqual([current]);
    expect(result.stdout).toContain(current.kid);
  }, 30_000);
});

describe("instant-mcp auth list", () => {
  it("prints each subject exactly, and no token, while a server runs", async () => {
    const d = deployment();
    const people = await server(d);
    await signIn(people, ALICE);
    await signIn(people, BOB);
    await signIn(people, BOB);
    const before = readFileSync(d.path, "utf8");
    // A lock another process holds does not stop a reader.
    writeFileSync(lockPath(d.path), `${process.ppid}\n`);
    const result = await command(d, "list");
    rmSync(lockPath(d.path));
    expect(result).toMatchObject({ code: 0, stderr: "" });
    const lines = result.stdout.trimEnd().split("\n");
    expect(lines[0]).toBe(`Store ${d.path}: 2 person(s)`);
    expect(lines[2]).toMatch(/^SUBJECT +SIGNED IN +LAST USED +SIGN-INS$/);
    expect(lines[3]).toMatch(/^"583231" +\S+Z +\S+Z +1$/);
    // In full, and with nothing a terminal would act on.
    expect(lines[4]).toMatch(/^"bob \\"the\\u202e builder\\"" +\S+Z +\S+Z +2$/);
    for (const grant of [ALICE, BOB])
      expect(result.stdout).not.toContain(grant.accessToken);
    expect(result.stdout).not.toContain(d.env["STORE_KEY"]);
    expect(readFileSync(d.path, "utf8")).toBe(before);
  }, 30_000);

  it("says so when nobody has signed in, and makes no file", async () => {
    const d = deployment();
    const empty = await cli(["auth", "list", "--config", d.config], d.env);
    expect(empty).toMatchObject({ code: 0, err: "" });
    expect(empty.out).toContain("does not exist yet; nobody has signed in");
    expect(existsSync(d.path)).toBe(false);
  });

  it("counts the records it cannot read, and lists the others", async () => {
    const d = deployment();
    const people = await server(d);
    expect((await cli(["auth", "list", "--config", d.config], d.env)).out).toBe(
      `Store ${d.path}: 0 person(s)\n`,
    );
    await signIn(people, ALICE);
    const doc = JSON.parse(readFileSync(d.path, "utf8")) as {
      records: { kind: string; data: string }[];
    };
    for (const record of doc.records)
      if (record.kind === "auth.grant")
        record.data =
          (record.data.startsWith("A") ? "B" : "A") + record.data.slice(1);
    writeFileSync(d.path, JSON.stringify(doc));
    const listed = await cli(["auth", "list", "--config", d.config], d.env);
    expect(listed.code).toBe(0);
    expect(listed.out).toContain("0 person(s)");
    expect(listed.out).toContain("1 more record(s) of a person do not decrypt");
  });
});

// specs/184-upstream-client: `auth remove` revokes at the provider what it
// deletes here, where the provider has an RFC 7009 endpoint.
describe("instant-mcp auth remove, with a revocation endpoint", () => {
  const SECRET = "the-client-secret-of-these-tests";

  async function revocationEndpoint(status = 200) {
    const endpoint = await startServer((_req, res) => {
      res.statusCode = status;
      res.setHeader("content-type", "application/json");
      res.end(status === 200 ? "{}" : '{"error_description":"SECRET-TEXT"}');
    });
    servers.push(endpoint);
    return endpoint;
  }

  it("revokes the person's refresh token at the provider, as a command beside a running server", async () => {
    const endpoint = await revocationEndpoint();
    const d = deployment({ revocation: `${endpoint.origin}/revoke` });
    const people = await server(d);
    await signIn(people, ALICE);
    const result = await command(
      { ...d, env: { ...d.env, PROVIDER_CLIENT_SECRET: SECRET } },
      "remove",
      ALICE.subject,
    );
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(result.stdout).toContain("The tokens were revoked at Example ID.");
    expect(result.stdout).not.toContain("not revoked");
    for (const secret of [ALICE.accessToken, ALICE.refreshToken ?? "", SECRET])
      expect(result.stdout).not.toContain(secret);

    expect(endpoint.requests).toHaveLength(1);
    expect(endpoint.requests[0]).toMatchObject({
      method: "POST",
      url: "/revoke",
    });
    expect(
      Object.fromEntries(new URLSearchParams(endpoint.requests[0]?.body)),
    ).toEqual({
      token: ALICE.refreshToken,
      token_type_hint: "refresh_token",
      client_id: "instant-mcp",
      client_secret: SECRET,
    });
    expect(await people.grant(ALICE.subject)).toBeUndefined();
  }, 30_000);

  it("revokes the access token of a person who has no refresh token", async () => {
    const endpoint = await revocationEndpoint();
    const d = deployment({ revocation: `${endpoint.origin}/revoke` });
    const people = await server(d);
    await signIn(people, BOB);
    const removed = await cli(
      ["auth", "remove", BOB.subject, "--config", d.config],
      { ...d.env, PROVIDER_CLIENT_SECRET: SECRET },
    );
    expect(removed).toMatchObject({ code: 0, err: "" });
    expect(removed.out).toContain("The tokens were revoked at Example ID.");
    expect(
      Object.fromEntries(new URLSearchParams(endpoint.requests[0]?.body)),
    ).toMatchObject({
      token: BOB.accessToken,
      token_type_hint: "access_token",
    });
  });

  it("removes the person all the same when the provider does not revoke, and says so without what the provider said", async () => {
    const endpoint = await revocationEndpoint(503);
    const d = deployment({ revocation: `${endpoint.origin}/revoke` });
    const people = await server(d);
    await signIn(people, ALICE);
    const removed = await cli(
      ["auth", "remove", ALICE.subject, "--config", d.config],
      { ...d.env, PROVIDER_CLIENT_SECRET: SECRET },
    );
    expect(removed).toMatchObject({ code: 0, err: "" });
    expect(removed.out).toContain(
      "The tokens were not revoked at Example ID: Example ID's revocation endpoint answered HTTP 503. They work there until they expire, or until the grant is revoked at the provider.",
    );
    expect(removed.out).not.toContain("SECRET-TEXT");
    expect(endpoint.requests).toHaveLength(1);
    expect(await people.grant(ALICE.subject)).toBeUndefined();
  });

  it("asks the provider nothing for somebody who has nothing stored", async () => {
    const endpoint = await revocationEndpoint();
    const d = deployment({ revocation: `${endpoint.origin}/revoke` });
    await server(d);
    const removed = await cli(
      ["auth", "remove", "nobody", "--config", d.config],
      { ...d.env, PROVIDER_CLIENT_SECRET: SECRET },
    );
    expect(removed.code).toBe(1);
    expect(endpoint.requests).toHaveLength(0);
  });
});

describe("instant-mcp auth, what it prints", () => {
  it("says what remove did, and what it did not do", async () => {
    const d = deployment({ revocation: true });
    const people = await server(d);
    await signIn(people, ALICE);
    await signIn(people, ALICE);
    const removed = await cli(
      ["auth", "remove", ALICE.subject, "--config", d.config],
      d.env,
    );
    expect(removed).toMatchObject({ code: 0, err: "" });
    expect(removed.out).toBe(
      [
        `Removed "583231" from ${d.path}: their upstream tokens are deleted, and 2 sign-in(s) ended.`,
        "A running server refuses their next request.",
        "The tokens were not revoked at Example ID: the client secret is not available (environment variable PROVIDER_CLIENT_SECRET is unset or empty). They work there until they expire, or until the grant is revoked at the provider.",
        "This does not stop them signing in again: take them off server.auth.allow for that.",
        "",
      ].join("\n"),
    );
    expect(await people.grant(ALICE.subject)).toBeUndefined();
  });

  it("says which key signs and until when the old one is published", async () => {
    const d = deployment();
    const people = await server(d);
    const { current: old } = await people.signingKeys();
    const rotated = await cli(
      ["auth", "rotate-key", "--config", d.config],
      d.env,
    );
    expect(rotated).toMatchObject({ code: 0, err: "" });
    const { current } = await people.signingKeys();
    const lines = rotated.out.trimEnd().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(
      `New signing key ${current.kid} in ${d.path}. A running server signs with it from its next request.`,
    );
    expect(lines[1]).toMatch(
      new RegExp(
        `^Key ${old.kid} is published until \\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\dZ, so access tokens it signed work until they expire\\.$`,
      ),
    );
    const now = await cli(
      ["auth", "rotate-key", "--now", "--config", d.config],
      d.env,
    );
    expect(now.out).toContain(
      "2 key(s) withdrawn at once: every access token they signed is refused from the server's next request. Clients get a new one with their refresh token.",
    );
    expect((await people.signingKeys()).published).toHaveLength(1);
  });
});

describe("instant-mcp store, on a store of per-person sign-in", () => {
  it("lists hashed owners without the key, and deletes one beside a running server", async () => {
    const d = deployment();
    const people = await server(d);
    const alice = await signIn(people, ALICE);
    await signIn(people, BOB);
    const listed = await cli(["store", "list", "--config", d.config]);
    expect(listed.code).toBe(0);
    expect(listed.out).not.toContain(ALICE.subject);
    const owner = /auth\.grant +"(p-[0-9a-f]{64})"/.exec(listed.out)?.[1] ?? "";
    expect(owner).not.toBe("");
    // The key is lost, say: a person can still be taken out.
    const deleted = await cli([
      "store",
      "delete",
      "--config",
      d.config,
      "--owner",
      owner,
    ]);
    expect(deleted).toMatchObject({ code: 0, err: "" });
    const left = (await people.people()).people.map((p) => p.subject);
    expect(left).toHaveLength(1);
    const gone = left[0] === ALICE.subject ? BOB : ALICE;
    expect(await people.grant(gone.subject)).toBeUndefined();
    if (gone === ALICE)
      expect(await people.signIn(ALICE.subject, alice.id)).toBeUndefined();
  });

  it("replaces the store's key beside a server that has both keys", async () => {
    const d = deployment();
    const next = generateStoreKey();
    const store = await FileSecretStore.open({
      path: d.path,
      keys: readStoreKeys(["NEXT_KEY", "STORE_KEY"], {
        ...d.env,
        NEXT_KEY: next,
      }),
      shared: true,
    });
    stores.push(store);
    const people = new PersonStore(store);
    // Written with the first key of the two, which is the new one already.
    await signIn(await server(d), ALICE);
    const config = readFileSync(d.config, "utf8").replace(
      "keyEnv: STORE_KEY",
      "keyEnv: [NEXT_KEY, STORE_KEY]",
    );
    writeFileSync(d.config, config);
    const rotated = await cli(["store", "rotate", "--config", d.config], {
      ...d.env,
      NEXT_KEY: next,
    });
    expect(rotated).toMatchObject({ code: 0, err: "" });
    expect(await people.grant(ALICE.subject)).toEqual(ALICE);
    const alone = await FileSecretStore.open({
      path: d.path,
      keys: readStoreKeys(["NEXT_KEY"], { NEXT_KEY: next }),
      shared: true,
    });
    stores.push(alone);
    expect(await new PersonStore(alone).grant(ALICE.subject)).toEqual(ALICE);
  });
});

describe("the code of per-person sign-in", () => {
  it("is loaded by the auth command and by serve in the mode only (FR-012)", () => {
    const source = (file: string) =>
      readFileSync(join(ROOT, "src", file), "utf8");
    // `run.ts` is what every command and every server starts from. It
    // names the code of the mode in two places, each loaded when needed.
    const run = source("cli/run.ts");
    expect(run).not.toMatch(/from "\.\/auth\.js"/);
    expect(run).toContain('await import("./auth.js")');
    expect(run).toContain('await import("../auth-server/server.js")');
    expect(run.match(/auth-server/g)).toHaveLength(1);
    // The protocol library is named by one file, which loads it when the
    // server of the mode starts.
    const files = readdirSync(join(ROOT, "src"), {
      recursive: true,
      encoding: "utf8",
    })
      .filter((file) => /\.ts$/.test(file) && !file.endsWith(".d.ts"))
      .map((file) => file.replaceAll("\\", "/"));
    // Types are erased; nothing else imports it where a module is read.
    for (const file of files)
      expect(source(file), file).not.toMatch(
        /^import (?!type )[^;]*from "oidc-provider"/m,
      );
    expect(
      files.filter((file) =>
        /(?<!typeof )import\("oidc-provider"\)/.test(source(file)),
      ),
    ).toEqual(["auth-server/provider.ts"]);
    for (const file of [
      "cli/store.ts",
      "index.ts",
      "store/index.ts",
      "store/file-store.ts",
      "runtime/runtime.ts",
      "transport/http.ts",
    ])
      expect(source(file)).not.toContain("auth-server");
  });
});

describe("instant-mcp auth, what it refuses", () => {
  it("needs the store's key, and does not quote a value that is not one", async () => {
    const d = deployment();
    for (const action of [["list"], ["remove", "583231"], ["rotate-key"]]) {
      const missing = await cli(["auth", ...action, "--config", d.config]);
      expect(missing.code).toBe(1);
      expect(missing.err).toContain(
        `instant-mcp auth ${action[0]}: store.keyEnv: environment variable STORE_KEY is not set`,
      );
      const wrong = await cli(["auth", ...action, "--config", d.config], {
        STORE_KEY: "not-a-key-but-a-secret-value",
      });
      expect(wrong.code).toBe(1);
      expect(wrong.err).not.toContain("not-a-key-but-a-secret-value");
    }
    expect(existsSync(d.path)).toBe(false);
  });

  it("is for a configuration with per-person sign-in", async () => {
    const d = deployment({ upstream: false });
    const result = await cli(["auth", "list", "--config", d.config], d.env);
    expect(result.code).toBe(1);
    expect(result.err).toContain(
      "does not use per-person sign-in (server.auth.type: upstream)",
    );
    const none = await cli(["auth", "list", "--config", "/nowhere/x.yaml"]);
    expect(none.code).toBe(1);
    expect(none.err).toContain("instant-mcp auth list: ");
  });

  it("does not read another key's records as nobody", async () => {
    const d = deployment();
    await signIn(await server(d), ALICE);
    const other = { STORE_KEY: generateStoreKey() };
    const removed = await cli(
      ["auth", "remove", ALICE.subject, "--config", d.config],
      other,
    );
    expect(removed.code).toBe(1);
    expect(removed.err).toContain("a key that is not in store.keyEnv");
    const rotated = await cli(
      ["auth", "rotate-key", "--config", d.config],
      other,
    );
    expect(rotated.code).toBe(1);
    expect(rotated.err).toContain("so nothing was changed");
    expect(rotated.out).toBe("");
    expect((await (await server(d)).people()).people).toHaveLength(1);
  });

  it("checks its arguments", async () => {
    const d = deployment();
    const usage = async (args: string[], message: string) => {
      const result = await cli(["auth", ...args], d.env);
      expect(result.code).toBe(2);
      expect(result.err).toContain(`instant-mcp auth: ${message}`);
      expect(result.err).toContain("Usage: instant-mcp auth login");
    };
    await usage(
      [],
      "<action> is required: one of login, status, logout, list, remove, rotate-key",
    );
    await usage(
      ["status", "--no-browser", "--config", d.config],
      "--no-browser is only used with auth login",
    );
    await usage(["revoke"], "unknown action 'revoke'");
    await usage(["list"], "--config is required");
    await usage(["remove", "--config", d.config], "<subject> is required");
    await usage(["remove", "", "--config", d.config], "<subject> is required");
    await usage(
      ["list", "x", "--config", d.config],
      "auth list takes no <subject>",
    );
    await usage(
      ["rotate-key", "x", "--config", d.config],
      "auth rotate-key takes no <subject>",
    );
    await usage(
      ["list", "--now", "--config", d.config],
      "--now is only used with auth rotate-key",
    );
    await usage(["remove", "a", "b", "--config", d.config], "unexpected");
    await usage(["list", "--owner", "x"], "option --owner is not valid here");
    const help = await cli(["auth", "--help"]);
    expect(help).toMatchObject({ code: 0, err: "" });
    expect(help.out).toContain("rotate-key");
    expect((await cli(["--help"])).out).toContain("  auth  ");
  });
});
