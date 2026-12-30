// `instant-mcp auth login`, `status` and `logout`
// (specs/316-account-refresh-token, User Stories 1, 2, 3 and 5): the whole
// sign-in against the offline provider, with a stand-in for the browser, and
// what a server on the same store does next.
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountStore } from "../src/auth-server/account-store.js";
import { openLoopback } from "../src/auth-server/loopback.js";
import {
  accountAuthCommand,
  type AccountAuthLimits,
} from "../src/cli/account-auth.js";
import { run, type CliDeps, type CliIo } from "../src/cli/run.js";
import {
  parseConfig,
  type AccountCredentialsRef,
} from "../src/config/index.js";
import {
  FileSecretStore,
  generateStoreKey,
  readStoreKeys,
  StoreError,
} from "../src/store/index.js";
import type { TransportAdapter } from "../src/transport/index.js";
import {
  startUpstreamProvider,
  type UpstreamProviderOptions,
} from "./helpers/upstream-provider.js";

const PETSTORE = resolve(__dirname, "openapi/fixtures/petstore.yaml");
const NO_SIGN_IN =
  'there is no sign-in at Example, or it has ended. Run \\"instant-mcp auth login\\" for this configuration';
const canDenyWrites = process.platform !== "win32" && process.getuid?.() !== 0;

const closing: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

function capture() {
  const io = {
    out: "",
    err: "",
    stdout: (text: string) => void (io.out += text),
    stderr: (text: string) => void (io.err += text),
  };
  return io satisfies CliIo;
}

/** The browser of someone who is signed in at the provider and has consented. */
const browser = async (url: string) => {
  void fetch(url).then((response) => response.text());
  return Promise.resolve(true);
};

interface Setup {
  readonly provider?: UpstreamProviderOptions;
  /** More fields of `credentials.provider`. */
  readonly settings?: Readonly<Record<string, unknown>>;
  readonly revocation?: boolean;
  readonly refreshTokenEnv?: boolean;
}

async function deployment(setup: Setup = {}) {
  const options = setup.provider ?? {};
  const provider = await startUpstreamProvider(options);
  closing.push(() => provider.close());
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-login-"));
  closing.push(() => {
    chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  });
  const { origin, clientId } = provider;
  const secret = options.clientAuthentication !== "none";
  const write = (name: string, more: Setup) => {
    const file = join(dir, name);
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        api: { openapi: PETSTORE, baseUrl: provider.apiUrl },
        operations: { listPets: {} },
        http: { allowPrivateNetwork: true },
        credentials: {
          type: "oauth2-refresh-token",
          provider: {
            name: "Example",
            ...(options.oidc === true
              ? { issuer: origin }
              : {
                  authorizationEndpoint: `${origin}/authorize`,
                  tokenEndpoint: `${origin}/token`,
                }),
            ...(more.revocation === true && {
              revocationEndpoint: `${origin}/revoke`,
            }),
            clientId,
            ...(secret && { clientSecretEnv: "UPSTREAM_CLIENT_SECRET" }),
            scopes: ["read", "offline_access"],
            ...more.settings,
          },
          ...(more.refreshTokenEnv === true && {
            refreshTokenEnv: "EXAMPLE_REFRESH_TOKEN",
          }),
        },
        store: { path: "./store.db", keyEnv: "STORE_KEY" },
      }),
    );
    return file;
  };
  const config = write("instant-mcp.json", setup);
  const env: Record<string, string> = {
    ...(secret && provider.env),
    STORE_KEY: generateStoreKey(),
  };
  const load = () =>
    parseConfig(JSON.parse(readFileSync(config, "utf8")), {
      source: config,
      env,
      requireCredentialEnv: false,
    });
  const self = {
    provider,
    dir,
    env,
    config,
    write,
    store: join(dir, "store.db"),
    /** Nothing secret is in a text, whatever happened. */
    clean(text: string) {
      expect(text).not.toMatch(/upstream-(access|refresh|code)-/);
      expect(text).not.toContain("SECRET-DESCRIPTION");
      expect(text).not.toContain(provider.clientSecret);
      expect(text).not.toContain(env["STORE_KEY"]);
    },
    async auth(
      args: readonly string[],
      deps: CliDeps = {},
      file = config,
      io = capture(),
    ) {
      const code = await run(["auth", ...args, "--config", file], io, {
        env,
        openBrowser: browser,
        ...deps,
      });
      self.clean(io.out + io.err);
      return { code, out: io.out, err: io.err };
    },
    /** `auth login` with limits that a test can wait for. */
    async limited(limits: AccountAuthLimits, deps: CliDeps = {}) {
      const io = capture();
      const loaded = load();
      const code = await accountAuthCommand(
        { action: "login" },
        loaded,
        loaded.credentials as AccountCredentialsRef,
        io,
        { env, openBrowser: browser, ...deps },
        limits,
      );
      self.clean(io.out + io.err);
      return { code, out: io.out, err: io.err };
    },
    /** What the store holds, read as a server does. */
    async records<T>(read: (store: AccountStore) => Promise<T>): Promise<T> {
      const store = await FileSecretStore.open({
        path: self.store,
        keys: readStoreKeys(["STORE_KEY"], env),
        shared: true,
        unusedMs: 90 * 24 * 60 * 60_000,
        readOnly: true,
      });
      try {
        const loaded = load();
        return await read(
          new AccountStore(store, {
            provider: (loaded.credentials as AccountCredentialsRef).provider,
            givenToken: () => undefined,
          }),
        );
      } finally {
        await store.close();
      }
    },
    /** A running server: `use` gets a function that makes one call. */
    async serving(
      use: (call: () => Promise<string>) => Promise<void>,
      file = config,
    ) {
      let failure: unknown;
      const transport: TransportAdapter = {
        serve: async (mcp) => {
          const client = new Client({ name: "test", version: "0" });
          const [near, far] = InMemoryTransport.createLinkedPair();
          await mcp.connect(far);
          await client.connect(near);
          try {
            await use(async () =>
              JSON.stringify(
                await client.callTool({ name: "listPets", arguments: {} }),
              ),
            );
          } catch (error) {
            failure = error;
          }
          await client.close();
        },
        close: () => Promise.resolve(),
      };
      const io = capture();
      const code = await run(["serve", "--config", file], io, {
        env,
        transport: () => transport,
      });
      if (failure !== undefined) throw failure;
      expect(code, io.err).toBe(0);
      self.clean(io.out + io.err);
    },
  };
  return self;
}

type Deployment = Awaited<ReturnType<typeof deployment>>;

/** The address a login printed, once it is there. */
async function printed(io: { readonly err: string }): Promise<string> {
  let url: string | undefined;
  await expect
    .poll(() => (url = /^http\S+$/m.exec(io.err)?.[0]), { timeout: 5_000 })
    .toBeDefined();
  return url ?? "";
}

const calledAs = (id: number) => `calledAs\\":\\"${id}`;

describe("auth login (User Story 2)", () => {
  it.each<[string, Setup]>([
    ["endpoints and a secret", {}],
    [
      "a client without a secret",
      { provider: { clientAuthentication: "none" } },
    ],
    ["an issuer", { provider: { oidc: true, sendIss: true } }],
  ])(
    "signs in, and a server that was running uses it from its next call: %s",
    async (_, setup) => {
      const d = await deployment(setup);
      await d.serving(async (call) => {
        const before = await call();
        expect(before).toContain('"isError":true');
        expect(before).toContain(NO_SIGN_IN);
        const result = await d.auth(["login"]);
        expect(result.code, result.err).toBe(0);
        expect(result.out).toContain("Signed in at Example. ");
        expect(result.out).toContain('Scopes: "read", "offline_access"');
        expect(await call()).toContain(calledAs(583231));
      });
      expect(readFileSync(d.store, "utf8")).not.toContain("upstream-");
      // The probe left nothing.
      expect(readFileSync(d.store, "utf8")).not.toContain("probe");
    },
  );

  it("sends PKCE, a state, the scopes and the configured parameters", async () => {
    const d = await deployment({
      settings: { authorizationParams: { access_type: "offline" } },
    });
    let address = "";
    const openBrowser = (url: string) => {
      address = url;
      return browser(url);
    };
    expect((await d.auth(["login"], { openBrowser })).code).toBe(0);
    const query = Object.fromEntries(new URL(address).searchParams);
    expect(query).toMatchObject({
      response_type: "code",
      code_challenge_method: "S256",
      scope: "read offline_access",
      access_type: "offline",
    });
    expect(query["state"]?.length).toBeGreaterThan(20);
    expect(query["redirect_uri"]).toMatch(
      /^http:\/\/127\.0\.0\.1:\d+\/oauth\/callback$/,
    );
    // Nothing listens there any more.
    await expect(fetch(query["redirect_uri"] ?? "")).rejects.toThrow();
  });

  it("completes after requests that are not the answer", async () => {
    const d = await deployment();
    const statuses: number[] = [];
    const openBrowser = (url: string) => {
      void (async () => {
        const back = new URL(url).searchParams.get("redirect_uri") ?? "";
        for (const bad of [
          `${back}?state=wrong&code=x`,
          `${back}?error=access_denied`,
          back.replace("callback", "other"),
        ])
          statuses.push((await fetch(bad)).status);
        await browser(url);
      })();
      return Promise.resolve(true);
    };
    expect((await d.auth(["login"], { openBrowser })).code).toBe(0);
    expect(statuses).toEqual([400, 400, 404]);
  });

  it("gives the browser none of the secrets, and listens at redirectUri", async () => {
    const { redirectUri, close } = await openLoopback();
    await close();
    const address = redirectUri.replace("127.0.0.1", "localhost");
    const d = await deployment({ settings: { redirectUri: address } });
    d.env["HOME"] = "/home/someone";
    let seen: Readonly<Record<string, string | undefined>> = {};
    let asked = "";
    const result = await d.auth(["login"], {
      openBrowser: (url, env) => {
        seen = env;
        asked = new URL(url).searchParams.get("redirect_uri") ?? "";
        return browser(url);
      },
    });
    expect(result.code, result.err).toBe(0);
    expect(seen).toEqual({ HOME: "/home/someone" });
    expect(asked).toBe(address);
  });

  it("says that another program has the port of redirectUri", async () => {
    const other = await openLoopback();
    closing.push(() => other.close());
    const d = await deployment({
      settings: { redirectUri: other.redirectUri },
    });
    const result = await d.auth(["login"]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("credentials.provider.redirectUri");
  });

  it("stores nothing without a refresh token, and names the usual reasons", async () => {
    const d = await deployment({ provider: { refreshToken: false } });
    const result = await d.auth(["login"]);
    expect(result).toMatchObject({ code: 1, out: "" });
    expect(result.err).toContain("gave no refresh token");
    expect(result.err).toContain("offline_access");
    expect(result.err).toContain("access_type: offline");
    expect((await d.records((r) => r.status())).signIn).toBeUndefined();
  });

  it("replaces the sign-in, and does not revoke the old one", async () => {
    const d = await deployment({ revocation: true });
    await d.auth(["login"]);
    const old = await d.records((r) => r.grant());
    d.provider.person = { id: 42 };
    expect((await d.auth(["login"])).code).toBe(0);
    await d.serving(async (call) => {
      expect(await call()).toContain(calledAs(42));
    });
    expect(d.provider.revoked).toEqual([]);
    expect(d.provider.accepts(old?.accessToken ?? "")).toBe(true);
  });

  it("reports a refusal of the provider, and keeps the sign-in there was", async () => {
    const d = await deployment();
    await d.auth(["login"]);
    d.provider.failNext("invalid_client", 401);
    const refused = await d.auth(["login"]);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("Nothing was stored");
    // The person said no: the answer has the state, and no code.
    const denied = await d.auth(["login"], {
      openBrowser: (url) => {
        const query = new URL(url).searchParams;
        void fetch(
          `${query.get("redirect_uri")}?state=${query.get("state")}&error=access_denied`,
        );
        return Promise.resolve(true);
      },
    });
    expect(denied.code).toBe(1);
    expect(denied.err).toContain("(access_denied)");
    await d.serving(async (call) => {
      expect(await call()).toContain(calledAs(583231));
    });
  });

  it("names its own settings in the message of a failure", async () => {
    const d = await deployment({
      settings: { identity: { idToken: true, subject: "missing" } },
      provider: { oidc: true },
    });
    const result = await d.auth(["login"]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("credentials.provider.identity.subject");
    expect(result.err).not.toContain("server.auth");
  });

  it("stops waiting, after the limit and when it is told to", async () => {
    const d = await deployment();
    const idle = { openBrowser: () => Promise.resolve(true) };
    const late = await d.limited({ signInMs: 50 }, idle);
    expect(late.code).toBe(1);
    expect(late.err).toContain("nobody signed in within five minutes");
    const stop = new AbortController();
    const stopped = d.limited({}, { ...idle, signal: stop.signal });
    setTimeout(() => stop.abort(), 50);
    expect((await stopped).err).toContain("stopped before anyone signed in");
  });

  it("does not open a browser when the secret is not set, or refreshTokenEnv is named", async () => {
    const d = await deployment();
    let opened = 0;
    const deps = {
      openBrowser: () => {
        opened += 1;
        return Promise.resolve(true);
      },
    };
    const given = d.write("given.json", { refreshTokenEnv: true });
    const refused = await d.auth(["login"], deps, given);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("EXAMPLE_REFRESH_TOKEN");
    delete d.env["UPSTREAM_CLIENT_SECRET"];
    const unset = await d.auth(["login"], deps);
    expect(unset.code).toBe(1);
    expect(unset.err).toContain("UPSTREAM_CLIENT_SECRET is not set");
    expect(opened).toBe(0);
    expect(existsSync(d.store)).toBe(false);
  });
});

describe("auth login where the browser is elsewhere", () => {
  /** Signs in at the printed address, and gives what the browser ended at. */
  async function endedAt(d: Deployment, url: string): Promise<string> {
    const back = new URL(url).searchParams.get("redirect_uri") ?? "";
    return `${back}?${String(await d.provider.authorize(url))}`;
  }

  it("takes the pasted address, with the same checks", async () => {
    const d = await deployment();
    const io = capture();
    const stdin = new PassThrough();
    let opened = false;
    const done = d.auth(
      ["login", "--no-browser"],
      {
        stdin,
        openBrowser: () => {
          opened = true;
          return Promise.resolve(true);
        },
      },
      d.config,
      io,
    );
    const address = await endedAt(d, await printed(io));
    stdin.write("\n");
    stdin.write("https://example.com/?code=PASTED-CODE\n");
    await expect.poll(() => io.err).toContain("That is not the address");
    const wrong = new URL(address);
    wrong.searchParams.set("state", "wrong");
    stdin.write(`${wrong.href}\n`);
    await expect.poll(() => io.err).toContain("from another sign-in");
    stdin.write(`${address}\n`);
    const result = await done;
    expect(result.code, result.err).toBe(0);
    expect(opened).toBe(false);
    expect(result.err).not.toContain("PASTED-CODE");
    await d.serving(async (call) => {
      expect(await call()).toContain(calledAs(583231));
    });
  });

  it("prints the address when no browser starts, and goes on when the input ends", async () => {
    const d = await deployment();
    const io = capture();
    const stdin = new PassThrough();
    stdin.end();
    const done = d.auth(
      ["login"],
      { stdin, openBrowser: () => Promise.resolve(false) },
      d.config,
      io,
    );
    const url = await printed(io);
    expect(io.err).toContain("No browser could be started here.");
    await browser(url);
    expect((await done).code).toBe(0);
  });
});

it("auth login opens no browser when the store opens but takes no record", async () => {
  const d = await deployment();
  // As on a full disk: opening writes nothing, and the first record fails.
  const transact = vi
    .spyOn(FileSecretStore.prototype, "transact")
    .mockRejectedValue(new StoreError("io", "no space left on the device"));
  closing.push(() => transact.mockRestore());
  let opened = false;
  const result = await d.auth(["login"], {
    openBrowser: () => {
      opened = true;
      return Promise.resolve(true);
    },
    signal: AbortSignal.timeout(2_000),
  });
  expect(result).toMatchObject({ code: 1, out: "" });
  expect(result.err).toContain("no space left on the device");
  expect(opened).toBe(false);
});

describe.skipIf(!canDenyWrites)(
  "auth login and a store it cannot write",
  () => {
    it("fails before a browser opens", async () => {
      const d = await deployment();
      await d.auth(["login"]);
      chmodSync(d.dir, 0o500);
      let opened = false;
      const result = await d.auth(["login"], {
        openBrowser: () => {
          opened = true;
          return Promise.resolve(true);
        },
      });
      expect(result.code).toBe(1);
      expect(opened).toBe(false);
    });

    const denying = (d: Deployment, then: () => void) => ({
      openBrowser: async (url: string) => {
        chmodSync(d.dir, 0o500);
        then();
        return browser(url);
      },
    });

    it("tries again until it can", async () => {
      const d = await deployment();
      const result = await d.limited(
        { storeRetryMs: 50, storeWaitMs: 20_000 },
        denying(d, () => setTimeout(() => chmodSync(d.dir, 0o700), 400)),
      );
      expect(result.code, result.err).toBe(0);
      expect(result.err).toContain("Trying again for 20 seconds");
      expect((await d.records((r) => r.status())).next).toBe("stored");
    });

    it("says in the end that the sign-in is lost", async () => {
      const d = await deployment();
      const result = await d.limited(
        { storeRetryMs: 20, storeWaitMs: 60 },
        denying(d, () => undefined),
      );
      expect(result.code).toBe(1);
      expect(result.err).toContain("could not be stored and is lost");
    });
  },
);

describe("auth status", () => {
  it("says who signed in, since when and with what, and asks nothing", async () => {
    const d = await deployment({
      settings: {},
      provider: { oidc: true },
    });
    const file = d.write("who.json", {
      settings: { identity: { idToken: true, subject: "sub" } },
    });
    const none = await d.auth(["status"], {}, file);
    expect(none.code).toBe(0);
    expect(none.out).toContain("No sign-in at Example");
    expect(none.out).toContain("instant-mcp auth login");
    expect(existsSync(d.store)).toBe(false);

    const login = await d.auth(["login"], {}, file);
    expect(login.out).toContain('Signed in at Example as account "583231"');
    const requests = d.provider.server.requests.length;
    const bytes = readFileSync(d.store);
    const status = await d.auth(["status"], {}, file);
    expect(status.code).toBe(0);
    expect(status.out).toContain('Account: "583231"');
    expect(status.out).toMatch(/Since: \d{4}-\d\d-\d\dT/);
    expect(status.out).toContain('Scopes: "read", "offline_access"');
    expect(status.out).toMatch(/Access token: expires at \d{4}-/);
    expect(d.provider.server.requests.length).toBe(requests);
    expect(readFileSync(d.store)).toEqual(bytes);
  });

  it("keeps the account and the time of the sign-in through a renewal", async () => {
    const d = await deployment({
      provider: { expiresIn: 1 },
      settings: {},
    });
    await d.auth(["login"]);
    const before = await d.records((r) => r.status());
    await new Promise((r) => setTimeout(r, 1_100));
    const expired = await d.auth(["status"]);
    expect(expired.out).toContain("Access token: expired at");
    await d.serving(async (call) => {
      await call();
    });
    expect(d.provider.tokenRequests("refresh_token").length).toBeGreaterThan(0);
    const after = await d.records((r) => r.status());
    expect(after.signIn?.since).toBe(before.signIn?.since);
    expect(after.signIn?.expiresAt).not.toBe(before.signIn?.expiresAt);
  });

  it("says what a given token does", async () => {
    const d = await deployment({ refreshTokenEnv: true, revocation: true });
    const unset = await d.auth(["status"]);
    expect(unset.out).toContain("EXAMPLE_REFRESH_TOKEN is not set here");
    d.env["EXAMPLE_REFRESH_TOKEN"] = "upstream-refresh-given";
    expect((await d.auth(["status"])).out).toContain(
      "The token in EXAMPLE_REFRESH_TOKEN was not used yet",
    );
    await d.serving(async (call) => {
      expect(await call()).toContain("has ended");
    });
    expect((await d.auth(["status"])).out).toContain(
      "Example no longer accepts the token in EXAMPLE_REFRESH_TOKEN",
    );
    d.env["EXAMPLE_REFRESH_TOKEN"] = "upstream-refresh-other";
    await d.auth(["logout"]);
    expect((await d.auth(["status"])).out).toContain(
      "auth logout ended the token in EXAMPLE_REFRESH_TOKEN",
    );
  });
});

describe("auth logout", () => {
  it("revokes, deletes, and a running server stops at its next call", async () => {
    const d = await deployment({ revocation: true });
    await d.auth(["login"]);
    const grant = await d.records((r) => r.grant());
    await d.serving(async (call) => {
      expect(await call()).toContain(calledAs(583231));
      const result = await d.auth(["logout"]);
      expect(result.code).toBe(0);
      expect(result.out).toContain("is deleted from");
      expect(result.out).toContain("The access was revoked at Example.");
      expect(await call()).toContain(NO_SIGN_IN);
    });
    expect(d.provider.revoked).toEqual([grant?.refreshToken]);
    const again = await d.auth(["logout"]);
    expect(again.code).toBe(0);
    expect(again.out).toContain("There was no sign-in at Example");
  });

  it("deletes also when nothing is revoked, and says what is left to do", async () => {
    const d = await deployment();
    await d.auth(["login"]);
    const without = await d.auth(["logout"]);
    expect(without.code).toBe(0);
    expect(without.out).toContain("revocationEndpoint is not set");
    expect(without.out).toContain("end it in your account at Example");

    const file = d.write("revoke.json", { revocation: true });
    await d.auth(["login"], {}, file);
    delete d.env["UPSTREAM_CLIENT_SECRET"];
    const failed = await d.auth(["logout"], {}, file);
    expect(failed.code).toBe(0);
    expect(failed.out).toContain("The access was not revoked at Example");
    expect(failed.out).toContain("UPSTREAM_CLIENT_SECRET");
    expect(d.provider.revoked).toEqual([]);
    expect((await d.records((r) => r.status())).signIn).toBeUndefined();
  });

  it("ends the given token too, so that a restart does not begin again", async () => {
    const d = await deployment({ refreshTokenEnv: true, revocation: true });
    // The token was got elsewhere.
    const signIn = d.write("login.json", {});
    await d.auth(["login"], {}, signIn);
    const given =
      (await d.records((r) => r.grant()))?.refreshToken ?? "no token";
    await d.auth(["logout"], {}, signIn);
    d.env["EXAMPLE_REFRESH_TOKEN"] = given;
    await d.serving(async (call) => {
      expect(await call()).toContain(calledAs(583231));
    });
    const result = await d.auth(["logout"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("Remove the variable where it is set");
    // The one in use, and the one it began with.
    expect(d.provider.revoked).toHaveLength(2);
    expect(d.provider.revoked).toContain(given);
    const renewals = d.provider.tokenRequests("refresh_token").length;
    await d.serving(async (call) => {
      expect(await call()).toContain("has ended");
    });
    expect(d.provider.tokenRequests("refresh_token")).toHaveLength(renewals);
  });

  it("ends a given token that was never used", async () => {
    const d = await deployment({ refreshTokenEnv: true, revocation: true });
    d.env["EXAMPLE_REFRESH_TOKEN"] = "upstream-refresh-unused";
    expect((await d.auth(["logout"])).code).toBe(0);
    expect(d.provider.revoked).toEqual(["upstream-refresh-unused"]);
    await d.serving(async (call) => {
      expect(await call()).toContain("has ended");
    });
    expect(d.provider.tokenRequests("refresh_token")).toEqual([]);
  });

  it("asks for the variable when it cannot know the given token", async () => {
    const d = await deployment({ refreshTokenEnv: true, revocation: true });
    const signIn = d.write("login.json", {});
    await d.auth(["login"], {}, signIn);
    const bytes = readFileSync(d.store);
    const result = await d.auth(["logout"]);
    expect(result).toMatchObject({ code: 1, out: "" });
    expect(result.err).toContain(
      "environment variable EXAMPLE_REFRESH_TOKEN is not set here",
    );
    expect(result.err).toContain("Nothing was changed");
    expect(readFileSync(d.store)).toEqual(bytes);
    expect(d.provider.revoked).toEqual([]);
  });

  it("deletes the sign-in of another client, and says it was not revoked", async () => {
    const d = await deployment({ revocation: true });
    await d.auth(["login"]);
    const other = d.write("other.json", {
      revocation: true,
      settings: { clientId: "another-client" },
    });
    const result = await d.auth(["logout"], {}, other);
    expect(result.code).toBe(0);
    expect(result.out).toContain("for another provider or client is deleted");
    expect(result.out).not.toContain("There was no sign-in");
    expect(d.provider.revoked).toEqual([]);
    expect((await d.records((r) => r.status())).signIn).toBeUndefined();
  });

  it.skipIf(!canDenyWrites)(
    "changes nothing, and revokes nothing, when it cannot write",
    async () => {
      const d = await deployment({ revocation: true });
      await d.auth(["login"]);
      const bytes = readFileSync(d.store);
      chmodSync(d.dir, 0o500);
      expect((await d.auth(["logout"])).code).toBe(1);
      expect(d.provider.revoked).toEqual([]);
      expect(readFileSync(d.store)).toEqual(bytes);
    },
  );
});

describe("the commands and other configurations", () => {
  it("each says which kind of configuration it is for", async () => {
    const d = await deployment();
    const plain = join(d.dir, "plain.json");
    writeFileSync(
      plain,
      JSON.stringify({
        version: 1,
        api: { openapi: PETSTORE, baseUrl: d.provider.apiUrl },
        operations: { listPets: {} },
        store: { path: "./store.db", keyEnv: "STORE_KEY" },
      }),
    );
    for (const action of ["login", "status", "logout"]) {
      const result = await d.auth([action], {}, plain);
      expect(result.code).toBe(1);
      expect(result.err).toContain(
        "does not use one account's sign-in (credentials.type: oauth2-refresh-token)",
      );
    }
    const list = await d.auth(["list"]);
    expect(list.code).toBe(1);
    expect(list.err).toContain("use auth login, status or logout");
  });

  it("refuse a store with records under a key they do not have", async () => {
    const d = await deployment();
    await d.auth(["login"]);
    const bytes = readFileSync(d.store);
    d.env["STORE_KEY"] = generateStoreKey();
    for (const action of ["login", "status", "logout"]) {
      const result = await d.auth([action]);
      expect(result.code).toBe(1);
      expect(result.err).toContain("not in store.keyEnv");
    }
    expect(readFileSync(d.store)).toEqual(bytes);
  });

  it("validate warns while there is no sign-in, and only then", async () => {
    const d = await deployment();
    const validate = async () => {
      const io = capture();
      const code = await run(["validate", "--config", d.config, "--json"], io, {
        env: d.env,
      });
      expect(code, io.err).toBe(0);
      return { ...(JSON.parse(io.out) as { warnings: unknown[] }), io };
    };
    const codes = async () =>
      (await validate()).warnings.map((w) => (w as { code: string }).code);
    expect(await codes()).toContain("no-sign-in");
    expect(existsSync(d.store)).toBe(false);
    await d.auth(["login"]);
    expect(await codes()).not.toContain("no-sign-in");
    // Without the key it cannot be told, so nothing is said.
    delete d.env["STORE_KEY"];
    expect(await codes()).not.toContain("no-sign-in");
  });
});
