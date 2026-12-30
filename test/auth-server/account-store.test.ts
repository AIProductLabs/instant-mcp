// One account's sign-in (specs/316-account-refresh-token): which token is
// used, every row of "What an answer does to the store", the ended marks,
// and the same renewal as per-person sign-in, on the real store and against
// the offline provider.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ACCOUNT_KINDS,
  ACCOUNT_SUBJECT,
  AccountStore,
  type AccountGrant,
} from "../../src/auth-server/account-store.js";
import {
  PersonCredentialProvider,
  type GrantStore,
} from "../../src/auth-server/credential.js";
import { LEASE_MS } from "../../src/auth-server/lease.js";
import type { UpstreamGrant } from "../../src/auth-server/store.js";
import {
  UpstreamClient,
  type UpstreamTokens,
} from "../../src/auth-server/upstream.js";
import {
  FileSecretStore,
  generateStoreKey,
  readStoreKeys,
  StoreError,
} from "../../src/store/index.js";
import {
  startUpstreamProvider,
  type TestUpstreamProvider,
  type UpstreamProviderOptions,
} from "../helpers/upstream-provider.js";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const START = Date.UTC(2026, 11, 10);
const signal = new AbortController().signal;
const NOT_OBTAINED = { unavailable: "not-obtained" };

const dirs: string[] = [];
const stores: FileSecretStore[] = [];
const providers: TestUpstreamProvider[] = [];

afterEach(async () => {
  await Promise.all(providers.splice(0).map((p) => p.close()));
  await Promise.all(stores.splice(0).map((s) => s.close()));
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

const PROVIDER = {
  tokenEndpoint: "https://auth.example.com/token",
  clientId: "client-1",
};

/** A store file, and as many processes on it as a test needs. */
function file() {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-account-"));
  dirs.push(dir);
  const path = join(dir, "store.db");
  const keys = readStoreKeys(["STORE_KEY"], { STORE_KEY: generateStoreKey() });
  const self = {
    now: START,
    path,
    raw: () =>
      FileSecretStore.open({
        path,
        keys,
        shared: true,
        unusedMs: 90 * DAY,
        now: () => self.now,
      }).then((store) => {
        stores.push(store);
        return store;
      }),
    open: async (given?: string, provider = PROVIDER as object) =>
      new AccountStore(await self.raw(), {
        provider: { ...PROVIDER, ...provider },
        givenToken: () => given,
        now: () => self.now,
      }),
  };
  return self;
}

let serial = 0;
function tokens(
  now = START,
): UpstreamTokens & { readonly refreshToken: string } {
  serial += 1;
  return {
    accessToken: `access-${serial}`,
    refreshToken: `refresh-${serial}`,
    obtainedAt: now,
    expiresAt: now + HOUR,
  };
}

function renewed(now = START): UpstreamGrant {
  return { subject: ACCOUNT_SUBJECT, ...tokens(now), scopes: [], claims: {} };
}

async function had(store: AccountStore): Promise<AccountGrant> {
  const grant = await store.grant();
  if (grant === undefined) throw new Error("nothing to use");
  return grant;
}

/** What the store would send next: a refresh token, or nothing. */
async function next(store: AccountStore): Promise<string | undefined> {
  return (await store.grant())?.refreshToken;
}

describe("which token is used", () => {
  it("is the given one until something came of it, and then the stored one", async () => {
    const f = file();
    const store = await f.open("given-1");
    const before = await had(store);
    expect(before).toMatchObject({
      refreshToken: "given-1",
      sendsGiven: true,
      expiresAt: 0,
    });
    const first = renewed();
    expect(await store.renewGrant(before, first)).toBe("stored");
    // Also after a restart, and where the variable is not named any more.
    for (const again of [await f.open("given-1"), await f.open()])
      expect(await had(again)).toMatchObject({
        accessToken: first.accessToken,
        refreshToken: first.refreshToken,
        sendsGiven: false,
      });
    // Another given token is the operator's new one.
    expect(await next(await f.open("given-2"))).toBe("given-2");
    const kept = readFileSync(f.path, "utf8");
    expect(kept).not.toMatch(/given-1|access-|refresh-|client-1/);
  });

  it("is none without a sign-in and a given token", async () => {
    const f = file();
    expect(await (await f.open()).grant()).toBeUndefined();
    expect(await (await f.open("")).grant()).toBeUndefined();
  });

  it("is never one of another provider or client (FR-002)", async () => {
    const f = file();
    const signedIn = tokens();
    await (await f.open()).putSignIn(signedIn, "account-7");
    for (const other of [
      { tokenEndpoint: "https://evil.example.com/token" },
      { issuer: "https://auth.example.com" },
      { clientId: "client-2" },
    ])
      expect(await (await f.open(undefined, other)).grant()).toBeUndefined();
    expect(await next(await f.open())).toBe(signedIn.refreshToken);
  });
});

describe("what an answer does to the store", () => {
  // Each row: what happened between the start and the answer. `given`: the
  // renewal sends the operator's token, and not that of the sign-in.
  type Change = (other: AccountStore, before: AccountGrant) => Promise<unknown>;
  const nothing: Change = () => Promise.resolve();
  const refusedElsewhere: Change = (other, before) => other.endGrant(before);
  const rows: [
    string,
    { given: boolean; signedIn: boolean; change: Change },
    [string, string],
  ][] = [
    [
      "another sign-in, a new one",
      { given: false, signedIn: true, change: (o) => o.putSignIn(tokens()) },
      ["superseded", "superseded"],
    ],
    [
      "another sign-in, renewed by another process",
      {
        given: false,
        signedIn: true,
        change: (o, before) => o.renewGrant(before, renewed()),
      },
      ["superseded", "superseded"],
    ],
    [
      "another sign-in, after a logout",
      {
        given: true,
        signedIn: false,
        change: async (o) => {
          await o.logout("given-1");
          await o.putSignIn(tokens());
        },
      },
      ["superseded", "superseded"],
    ],
    [
      "another sign-in, where there was none",
      { given: true, signedIn: false, change: (o) => o.putSignIn(tokens()) },
      ["superseded", "superseded"],
    ],
    [
      "a logout of the given token",
      { given: true, signedIn: false, change: (o) => o.logout("given-1") },
      ["removed", "removed"],
    ],
    [
      "a refusal of the very token, given",
      { given: true, signedIn: false, change: refusedElsewhere },
      ["stored", "removed"],
    ],
    [
      "a refusal of the very token, given, beside a sign-in",
      { given: true, signedIn: true, change: refusedElsewhere },
      ["stored", "removed"],
    ],
    [
      "a refusal of the very token, of a sign-in",
      { given: false, signedIn: true, change: refusedElsewhere },
      ["stored", "removed"],
    ],
    [
      "a refusal, and a logout after it",
      {
        given: false,
        signedIn: true,
        change: async (o, before) => {
          await o.endGrant(before);
          await o.logout();
        },
      },
      ["removed", "removed"],
    ],
    [
      "the same sign-in",
      { given: false, signedIn: true, change: nothing },
      ["stored", "ended"],
    ],
    [
      "none, as before",
      { given: true, signedIn: false, change: nothing },
      ["stored", "ended"],
    ],
    [
      "the same sign-in, and a given token was sent",
      { given: true, signedIn: true, change: nothing },
      ["stored", "ended"],
    ],
    [
      "no sign-in any more",
      { given: false, signedIn: true, change: (o) => o.logout() },
      ["removed", "removed"],
    ],
  ];

  it.each(rows)("%s", async (_, { given, signedIn, change }, expected) => {
    for (const [i, arrived] of [true, false].entries()) {
      const f = file();
      const plain = await f.open();
      const old = tokens();
      if (signedIn) await plain.putSignIn(old);
      const store = await f.open(given ? "given-1" : undefined);
      const before = await had(store);
      expect(before.sendsGiven).toBe(given);
      await change(plain, before);
      const meanwhile = await plain.grant();
      const fresh = renewed();
      expect(
        arrived
          ? await store.renewGrant(before, fresh)
          : await store.endGrant(before),
      ).toBe(expected[i]);
      const now = await plain.grant();
      if (expected[i] === "stored") {
        expect(now?.accessToken).toBe(fresh.accessToken);
        // The token in the variable is not sent: something came of it.
        expect(await next(store)).toBe(fresh.refreshToken);
      } else if (expected[i] === "ended") {
        // A sign-in stays when it was not its token that was refused.
        expect(now?.refreshToken).toBe(
          given && signedIn ? old.refreshToken : undefined,
        );
        expect(await store.grant()).toBeUndefined();
      } else {
        expect(now).toEqual(meanwhile);
      }
      // The refused or replaced given token is never the next one sent.
      if (given) expect(await next(store)).not.toBe("given-1");
    }
  });

  it("does not put back a sign-in from a given token that was refused, and logged out after it", async () => {
    const f = file();
    const store = await f.open("given-1");
    await store.renewGrant(await had(store), renewed());
    const before = await had(store);
    const command = await f.open();
    expect(await command.endGrant(before)).toBe("ended");
    // Nothing is stored, and the command does not know the given token.
    expect(await command.logout()).toEqual({});
    expect(await store.renewGrant(before, renewed())).toBe("removed");
    expect(await store.grant()).toBeUndefined();
  });

  it("uses the sign-in that a given token lost to, and not that token again", async () => {
    const f = file();
    const store = await f.open("given-1");
    const before = await had(store);
    const fresh = tokens();
    await (await f.open()).putSignIn(fresh);
    expect(await store.endGrant(before)).toBe("superseded");
    expect(await next(store)).toBe(fresh.refreshToken);
    expect(await next(await f.open("given-1"))).toBe(fresh.refreshToken);
  });

  it("does not let a server with the old variable replace a later sign-in", async () => {
    const f = file();
    const server = await f.open("given-1");
    await server.renewGrant(await had(server), renewed());
    const fresh = tokens();
    await (await f.open()).putSignIn(fresh);
    expect(await next(server)).toBe(fresh.refreshToken);
  });
});

describe("ended marks", () => {
  it("hold however much time passes, and however many others ended (FR-007)", async () => {
    const f = file();
    await (await f.open()).logout("given-0");
    for (let i = 1; i <= 101; i++) await (await f.open()).logout(`given-${i}`);
    f.now += 1000 * DAY;
    const raw = await f.raw();
    await raw.sweep();
    expect(await (await f.open("given-0")).grant()).toBeUndefined();
    expect(await raw.list({ kind: ACCOUNT_KINDS.ended })).toHaveLength(102);
    // Only a person deletes them.
    await raw.deleteOwner("");
    expect(await next(await f.open("given-0"))).toBe("given-0");
  });

  it("count again when the client is changed and set back", async () => {
    const f = file();
    await (await f.open()).logout("given-0");
    const other = { clientId: "client-2" };
    const changed = await f.open("given-0", other);
    expect(await next(changed)).toBe("given-0");
    await changed.renewGrant(await had(changed), renewed());
    expect(await (await f.open("given-0")).grant()).toBeUndefined();
  });

  it("stay beside a later token that works", async () => {
    const f = file();
    const one = await f.open("given-1");
    await one.endGrant(await had(one));
    const two = await f.open("given-2");
    await two.renewGrant(await had(two), renewed());
    expect(await one.grant()).toBeUndefined();
    expect(await two.grant()).toBeDefined();
  });

  it("logout returns what to revoke, and ends the token the sign-in started from", async () => {
    const f = file();
    const store = await f.open("given-1");
    const first = renewed();
    await store.renewGrant(await had(store), first);
    expect(await (await f.open()).logout()).toEqual({
      refreshToken: first.refreshToken,
    });
    expect(await store.grant()).toBeUndefined();
    expect(await store.logout("given-2")).toEqual({ given: "given-2" });
  });
});

it("says so when a record is not one it reads", async () => {
  const signIn = { kind: ACCOUNT_KINDS.signIn, owner: "", name: "1" };
  const bound = {
    v: 1,
    provider: PROVIDER.tokenEndpoint,
    clientId: "client-1",
  };
  const good = { ...bound, ...renewed() };
  for (const value of [
    "not json",
    "null",
    JSON.stringify({ ...good, v: 2 }),
    JSON.stringify(bound),
    JSON.stringify({ ...good, refreshToken: undefined }),
    JSON.stringify({ ...good, given: 5 }),
    JSON.stringify({ ...good, account: 5 }),
  ]) {
    const f = file();
    await (await f.raw()).put(signIn, value);
    await expect((await f.open()).grant()).rejects.toThrow(/not one this/);
  }
  const f = file();
  await (await f.open()).logout("given-1");
  const raw = await f.raw();
  const [mark] = await raw.list({ kind: ACCOUNT_KINDS.ended });
  if (mark === undefined) throw new Error("no mark");
  await raw.put(mark, JSON.stringify({ v: 1, by: "nobody" }));
  await expect((await f.open("given-1")).grant()).rejects.toThrow(StoreError);
});

describe("what auth status reads", () => {
  it("names the account and the beginning, which a renewal does not change", async () => {
    const f = file();
    const store = await f.open();
    expect(await store.status()).toEqual({ next: "nothing" });
    await store.putSignIn({ ...tokens(), scopes: ["read"] }, "account-7");
    const first = {
      account: "account-7",
      since: START,
      scopes: ["read"],
      expiresAt: START + HOUR,
    };
    expect(await store.status()).toEqual({ signIn: first, next: "stored" });
    f.now += DAY;
    await store.renewGrant(await had(store), renewed(f.now));
    expect((await store.status()).signIn).toMatchObject({
      account: "account-7",
      since: START,
      expiresAt: START + DAY + HOUR,
    });
  });

  it("begins again with a given token, for an account that is not known", async () => {
    const f = file();
    await (await f.open()).putSignIn(tokens(), "account-7");
    f.now += DAY;
    const store = await f.open("given-1");
    expect(await store.status()).toMatchObject({
      signIn: { account: "account-7" },
      next: "given",
    });
    await store.renewGrant(await had(store), renewed(f.now));
    const { signIn, next } = await store.status();
    expect(next).toBe("stored");
    expect(signIn?.since).toBe(START + DAY);
    expect(signIn).not.toHaveProperty("account");
  });

  it("says why a given token is not used", async () => {
    const f = file();
    const refused = await f.open("given-1");
    await refused.endGrant(await had(refused));
    expect(await refused.status()).toEqual({ next: "refused" });
    const ended = await f.open("given-2");
    await ended.logout("given-2");
    expect(await ended.status()).toEqual({ next: "logout" });
  });

  it("reads a sign-in that was stored without the time it began", async () => {
    const f = file();
    const store = await f.open();
    const signedIn = tokens();
    await store.putSignIn(signedIn);
    const raw = await f.raw();
    const record = (await raw.list()).find(
      (r) => r.kind === ACCOUNT_KINDS.signIn,
    );
    if (record === undefined) throw new Error("no record");
    const { since, ...old } = JSON.parse(
      (await raw.get(record)) ?? "",
    ) as Record<string, unknown>;
    expect(since).toBe(START);
    await raw.put(record, JSON.stringify(old));
    const again = await f.open();
    expect(await next(again)).toBe(signedIn.refreshToken);
    expect((await again.status()).signIn).not.toHaveProperty("since");
  });

  it("shows that the store can be written, and leaves nothing", async () => {
    const f = file();
    const store = await f.open();
    await store.checkWritable();
    expect(await (await f.raw()).list()).toEqual([]);
  });
});

describe("the lease of a renewal", () => {
  const LEASE = { kind: ACCOUNT_KINDS.lease, owner: "", name: "1" };

  it("is free again after it was given back, and only its holder gives it back", async () => {
    const f = file();
    const store = await f.open("given-1");
    const before = await had(store);
    const start = await store.startRenewal(before);
    if (start.state !== "taken") throw new Error(start.state);
    await store.stopRenewal(ACCOUNT_SUBJECT, "another");
    expect(await store.startRenewal(before)).toEqual({ state: "busy" });
    await store.stopRenewal(ACCOUNT_SUBJECT, start.lease);
    expect(await store.startRenewal(before)).toMatchObject({ state: "taken" });
  });

  it("is taken over, not taken, when its record cannot be understood", async () => {
    for (const value of ["not json", "{}", '{"id":"1"}']) {
      const f = file();
      const store = await f.open("given-1");
      await (await f.raw()).put(LEASE, value);
      expect(await store.startRenewal(await had(store))).toMatchObject({
        state: "taken-over",
      });
    }
  });

  it("is not needed for tokens that are not stored any more", async () => {
    const f = file();
    const store = await f.open("given-1");
    const before = await had(store);
    const start = await store.startRenewal(before);
    if (start.state !== "taken") throw new Error(start.state);
    await (await f.open()).logout("given-1");
    expect(await store.startRenewal(before, start.lease)).toEqual({
      state: "changed",
    });
    expect(await (await f.raw()).list({ kind: ACCOUNT_KINDS.lease })).toEqual(
      [],
    );
  });

  it("is not confirmed for a given token when a person signed in during the wait", async () => {
    for (const signedIn of [false, true])
      for (const renewedSince of [false, true]) {
        const f = file();
        const command = await f.open();
        if (signedIn) await command.putSignIn(tokens());
        const store = await f.open("given-1");
        const before = await had(store);
        await (await f.open("given-1")).startRenewal(before);
        f.now += LEASE_MS;
        const start = await store.startRenewal(before);
        if (start.state !== "taken-over") throw new Error(start.state);
        await command.putSignIn(tokens());
        if (renewedSince)
          await command.renewGrant(await had(command), renewed());
        const signIn = await had(command);
        expect(await store.startRenewal(before, start.lease)).toEqual({
          state: "changed",
        });
        // The given token is not sent later either, also after a restart.
        expect(await next(store)).toBe(signIn.refreshToken);
        expect(await next(await f.open("given-1"))).toBe(signIn.refreshToken);
        expect(
          await (await f.raw()).list({ kind: ACCOUNT_KINDS.lease }),
        ).toEqual([]);
      }
  });

  it("is confirmed for a new given token when the old sign-in was only renewed during the wait", async () => {
    for (const from of ["a person", "given-0"]) {
      const f = file();
      const old = await f.open(from === "given-0" ? from : undefined);
      if (from === "given-0") await old.renewGrant(await had(old), renewed());
      else await old.putSignIn(tokens());
      const store = await f.open("given-1");
      const before = await had(store);
      await old.renewGrant(await had(old), renewed());
      const start = await store.startRenewal(before);
      if (start.state !== "taken") throw new Error(start.state);
      const fresh = renewed();
      expect(await store.renewGrant(start.grant, fresh, start.lease)).toBe(
        "stored",
      );
      expect(await next(store)).toBe(fresh.refreshToken);
    }
  });
});

describe("the renewal of #184, for one account", () => {
  async function live(options: UpstreamProviderOptions = {}) {
    const provider = await startUpstreamProvider(options);
    providers.push(provider);
    const f = file();
    const client = new UpstreamClient(provider.auth(), provider.env, {
      now: () => f.now,
    });
    /** Someone signs in elsewhere, and hands the operator the refresh token. */
    const obtain = async () => {
      const start = await client.begin();
      if ("problem" in start) throw new Error(JSON.stringify(start));
      const got = await client.exchange(
        await provider.authorize(start.url),
        start,
      );
      if ("problem" in got || got.refreshToken === undefined)
        throw new Error("no refresh token");
      return { ...got, refreshToken: got.refreshToken };
    };
    const server = async (
      given?: string,
      broken: () => boolean = () => false,
      /** Runs after a lease was taken over, before the wait. */
      takenOver: () => Promise<void> = () => Promise.resolve(),
    ) => {
      const store = await f.open(given, provider.auth().provider);
      const kept: GrantStore = {
        grant: () => store.grant(),
        startRenewal: async (g, own) => {
          const start = await store.startRenewal(g, own);
          if (start.state === "taken-over") await takenOver();
          return start;
        },
        stopRenewal: (s, lease) => store.stopRenewal(s, lease),
        renewGrant: (p, n, lease) =>
          broken()
            ? Promise.reject(new StoreError("io", "no"))
            : store.renewGrant(p as AccountGrant, n, lease),
        endGrant: (p, lease) =>
          broken()
            ? Promise.reject(new StoreError("io", "no"))
            : store.endGrant(p as AccountGrant, lease),
      };
      const credentials = new PersonCredentialProvider({
        store: kept,
        upstream: client,
        account: ACCOUNT_SUBJECT,
        now: () => f.now,
        takeoverWaitMs: 1,
      });
      return {
        store,
        credentials,
        call: async (subject?: string) => {
          const answer = await credentials.resolve({
            ...(subject !== undefined && { subject }),
            signal,
          });
          return "headers" in answer
            ? (answer.headers["authorization"] ?? "").slice("Bearer ".length)
            : answer;
        },
      };
    };
    return {
      f,
      provider,
      obtain,
      server,
      renewals: () => provider.tokenRequests("refresh_token").length,
    };
  }

  it("serves every caller as the account, over renewals and a restart (User Story 1 and 4)", async () => {
    const l = await live();
    const { refreshToken } = await l.obtain();
    const first = await l.server(refreshToken);
    const one = await first.call("alice");
    expect(typeof one === "string" && l.provider.accepts(one)).toBe(true);
    expect(await first.call("bob")).toBe(one);
    expect(await first.call()).toBe(one);
    expect(l.renewals()).toBe(1);
    expect(first.credentials.secrets({ subject: "bob" })).toContain(one);

    const restarted = await l.server(refreshToken);
    expect(await restarted.call()).toBe(one);
    expect(l.renewals()).toBe(1);
    for (let round = 2; round <= 3; round++) {
      l.f.now += HOUR;
      const token = await restarted.call();
      expect(typeof token === "string" && l.provider.accepts(token)).toBe(true);
      expect(l.renewals()).toBe(round);
    }
  });

  it("sends a refused given token once, also over a restart, and a new one after it (User Story 3)", async () => {
    const l = await live();
    const server = await l.server("not-a-token");
    expect(await server.call()).toEqual(NOT_OBTAINED);
    expect(await server.call()).toEqual(NOT_OBTAINED);
    expect(await (await l.server("not-a-token")).call()).toEqual(NOT_OBTAINED);
    expect(l.renewals()).toBe(1);
    const good = await l.obtain();
    expect(typeof (await (await l.server(good.refreshToken)).call())).toBe(
      "string",
    );
  });

  it("renews a sign-in a person made, with an issuer and the real clock", async () => {
    const provider = await startUpstreamProvider({ oidc: true });
    providers.push(provider);
    const f = file();
    f.now = Date.now();
    const client = new UpstreamClient(provider.auth(), provider.env);
    const start = await client.begin();
    if ("problem" in start) throw new Error(JSON.stringify(start));
    const done = await client.complete(
      await provider.authorize(start.url),
      start,
    );
    if ("problem" in done) throw new Error(JSON.stringify(done));
    const { refreshToken = "", ...got } = done.tokens;
    const store = new AccountStore(await f.raw(), {
      provider: provider.auth().provider,
    });
    // It ends in half a minute, so the first call renews it.
    await store.putSignIn(
      {
        ...got,
        refreshToken,
        obtainedAt: Date.now() - HOUR,
        expiresAt: Date.now() + 30_000,
      },
      done.subject,
    );
    const credentials = new PersonCredentialProvider({
      store,
      upstream: client,
      account: ACCOUNT_SUBJECT,
    });
    const answer = await credentials.resolve({ signal });
    const now = await had(store);
    expect(answer).toEqual({
      headers: { authorization: `Bearer ${now.accessToken}` },
    });
    expect(now.accessToken).not.toBe(got.accessToken);
    expect(provider.accepts(now.accessToken)).toBe(true);
    // The account's id is kept over the renewal.
    const value = await (
      await f.raw()
    ).get({ kind: ACCOUNT_KINDS.signIn, owner: "", name: "1" });
    expect(JSON.parse(value ?? "")).toMatchObject({ account: done.subject });
  });

  it("keeps a given token when the failure is not about it", async () => {
    const l = await live();
    const { refreshToken } = await l.obtain();
    const server = await l.server(refreshToken);
    l.provider.failNext("invalid_client", 401);
    expect(await server.call()).toMatchObject({
      unavailable: "token-endpoint",
    });
    l.f.now += 5_000;
    // Not after 30 seconds: the lease was given back.
    expect(typeof (await (await l.server(refreshToken)).call())).toBe("string");
  });

  it("renews once after the API refused the token", async () => {
    const l = await live();
    const { refreshToken } = await l.obtain();
    const server = await l.server(refreshToken);
    const one = (await server.call()) as string;
    l.f.now += 60_000;
    const refused = { headers: { authorization: `Bearer ${one}` } };
    expect(await server.credentials.invalidate({ refused, signal })).toBe(true);
    expect(await server.call()).not.toBe(one);
    expect(l.renewals()).toBe(2);
  });

  it("puts back a sign-in that another process saw refused, when newer tokens waited", async () => {
    const l = await live();
    const { refreshToken } = await l.obtain();
    let broken = true;
    const first = await l.server(refreshToken, () => broken);
    const token = await first.call();
    expect(typeof token).toBe("string");
    l.f.now += LEASE_MS;
    // Its wait is too short here, so it sends the replaced token.
    const second = await l.server(refreshToken);
    expect(await second.call()).toEqual(NOT_OBTAINED);
    broken = false;
    expect(await first.call()).toBe(token);
    expect(await second.call()).toBe(token);
  });

  it("uses a new sign-in at once, though tokens of the given token wait to be stored", async () => {
    for (const refused of [false, true]) {
      const l = await live();
      const { refreshToken } = await l.obtain();
      let broken = true;
      const server = await l.server(
        refused ? "not-a-token" : refreshToken,
        () => broken,
      );
      expect(typeof (await server.call())).toBe(refused ? "object" : "string");
      const command = await l.server();
      const fresh = await l.obtain();
      await command.store.putSignIn(fresh);
      // While this server still cannot store: not the old account's token.
      expect(await server.call()).toEqual(NOT_OBTAINED);
      broken = false;
      expect(await server.call()).toBe(fresh.accessToken);
      expect(await command.call()).toBe(fresh.accessToken);
      expect(l.provider.revoked).toHaveLength(0);
      expect(l.renewals()).toBe(1);
    }
  });

  it("uses a sign-in stored while it waited to take over the lease, and never sends the given token", async () => {
    const l = await live();
    const { refreshToken } = await l.obtain();
    const fresh = await l.obtain();
    const command = await l.server();
    let during = () => Promise.resolve();
    const server = await l.server(refreshToken, undefined, () => during());
    // A process that died left its lease.
    await server.store.startRenewal(await had(server.store));
    l.f.now += LEASE_MS;
    during = () => {
      during = () => Promise.resolve();
      return command.store.putSignIn(fresh);
    };
    expect(await server.call()).toBe(fresh.accessToken);
    expect(await command.call()).toBe(fresh.accessToken);
    expect(l.renewals()).toBe(0);
  });

  it("drops waiting tokens at a logout and revokes them, and only drops them after a new sign-in", async () => {
    for (const again of [false, true]) {
      const l = await live();
      const { refreshToken } = await l.obtain();
      let broken = true;
      const server = await l.server(refreshToken, () => broken);
      await server.call();
      const command = await l.server();
      await command.store.logout(refreshToken);
      const fresh = again ? await l.obtain() : undefined;
      if (fresh !== undefined) await command.store.putSignIn(fresh);
      broken = false;
      expect(await server.call()).toEqual(NOT_OBTAINED);
      expect(l.provider.revoked).toHaveLength(again ? 0 : 1);
      expect(await command.call()).toEqual(fresh?.accessToken ?? NOT_OBTAINED);
    }
  });
});
