// The `person` credential (specs/184-upstream-client; specs/136, "Stored
// upstream tokens", FR-002, FR-003, FR-010): each person's own upstream
// token per request, renewed before it expires, one renewal at a time,
// never a renewal of a token that was renewed already, and nothing put back
// that was removed. It runs on the real store, the real upstream client and
// the real executor, against the offline test provider. Nothing here needs
// outside network access.
import { chmodSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  GRANT_ENDED_ERRORS,
  MIN_RENEWAL_INTERVAL_MS,
  PersonCredentialProvider,
  type GrantStore,
  type PersonCredentialOptions,
} from "../../src/auth-server/credential.js";
import { LEASE_MS } from "../../src/auth-server/lease.js";
import {
  PersonStore,
  type UpstreamGrant,
} from "../../src/auth-server/store.js";
import {
  UpstreamClient,
  type UpstreamProblem,
  type UpstreamTokens,
} from "../../src/auth-server/upstream.js";
import {
  ApiExecutor,
  type AppliedCredential,
  type CredentialUnavailable,
  type ExecutionLogEntry,
} from "../../src/executor/index.js";
import {
  FileSecretStore,
  generateStoreKey,
  readStoreKeys,
  StoreError,
} from "../../src/store/index.js";
import { httpSettings, operation, textOf } from "../executor/helpers.js";
import {
  startUpstreamProvider,
  type TestPerson,
  type TestUpstreamProvider,
  type UpstreamProviderOptions,
} from "../helpers/upstream-provider.js";

const posix = process.platform !== "win32";
const HOUR = 60 * 60_000;
const START = Date.UTC(2026, 11, 10);

const providers: TestUpstreamProvider[] = [];
const stores: FileSecretStore[] = [];
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(providers.splice(0).map((p) => p.close()));
  await Promise.all(stores.splice(0).map((s) => s.close()));
  for (const dir of dirs.splice(0)) {
    if (posix) chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
});

const ALICE: TestPerson = { id: 583231, claims: { login: "alice" } };
const BOB: TestPerson = { id: 1024025, claims: { login: "bob" } };

const signal = new AbortController().signal;

interface Fixture {
  readonly provider: TestUpstreamProvider;
  /** The store as the server holds it. */
  readonly people: PersonStore;
  readonly client: UpstreamClient;
  readonly credentials: PersonCredentialProvider;
  readonly path: string;
  /** The time everything here goes by. */
  now: number;
  /** A person signs in at the provider, and their tokens are stored. */
  signIn(person: TestPerson): Promise<UpstreamGrant>;
  /** One more process on the store: a command beside the server. */
  command(): Promise<PersonStore>;
  /** Refresh requests the provider received. */
  renewals(): number;
}

async function fixture(
  options: UpstreamProviderOptions = {},
): Promise<Fixture> {
  const provider = await startUpstreamProvider(options);
  providers.push(provider);
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-person-credential-"));
  dirs.push(dir);
  const path = join(dir, "store.db");
  const keys = readStoreKeys(["STORE_KEY"], { STORE_KEY: generateStoreKey() });
  const open = async () => {
    const store = await FileSecretStore.open({
      path,
      keys,
      shared: true,
      now: () => self.now,
    });
    stores.push(store);
    return new PersonStore(store, { now: () => self.now });
  };
  const self = { now: START } as { now: number };
  const people = await open();
  const client = new UpstreamClient(provider.auth(), provider.env, {
    now: () => self.now,
  });
  const credentials = new PersonCredentialProvider({
    store: people,
    upstream: client,
    now: () => self.now,
  });
  return Object.assign(self, {
    provider,
    people,
    client,
    credentials,
    path,
    async signIn(person: TestPerson) {
      provider.person = person;
      const start = await client.begin();
      if ("problem" in start) throw new Error(JSON.stringify(start));
      const done = await client.complete(
        await provider.authorize(start.url),
        start,
      );
      if ("problem" in done) throw new Error(JSON.stringify(done));
      const grant: UpstreamGrant = {
        subject: done.subject,
        ...done.tokens,
        scopes: done.tokens.scopes ?? [],
        claims: { login: String(done.claims["login"]) },
      };
      await people.putGrant(grant);
      return grant;
    },
    command: open,
    renewals: () => provider.tokenRequests("refresh_token").length,
  });
}

function tokenOf(
  credential: AppliedCredential | CredentialUnavailable,
): string {
  if ("unavailable" in credential) throw new Error(JSON.stringify(credential));
  return (credential.headers["authorization"] ?? "").replace("Bearer ", "");
}

const bearer = (token: string): AppliedCredential => ({
  headers: { authorization: `Bearer ${token}` },
});

/** A store in which the lease is always free. */
const LEASED: Pick<GrantStore, "startRenewal" | "stopRenewal"> = {
  startRenewal: (grant) =>
    Promise.resolve({ state: "taken", lease: "1", grant }),
  stopRenewal: () => Promise.resolve(),
};

const NOT_OBTAINED = { unavailable: "not-obtained" };

/**
 * Waits until a call has got as far as the test needs it: a fixed pause is
 * too short on a slow machine, and the test would then act too early.
 */
async function until(reached: () => boolean): Promise<void> {
  while (!reached()) await new Promise((resolve) => setTimeout(resolve, 5));
}

/** The store of `people`, in which no answer can be stored while `broken`. */
function failing(people: PersonStore, broken: () => boolean): GrantStore {
  const unless = <T>(run: () => Promise<T>): Promise<T> =>
    broken()
      ? Promise.reject(new StoreError("io", "cannot write SECRET"))
      : run();
  return {
    grant: (subject) => people.grant(subject),
    startRenewal: (grant, own) => people.startRenewal(grant, own),
    stopRenewal: (subject, lease) => people.stopRenewal(subject, lease),
    renewGrant: (previous, next, lease) =>
      unless(() => people.renewGrant(previous, next, lease)),
    endGrant: (previous, lease) =>
      unless(() => people.endGrant(previous, lease)),
  };
}

/** A grant as it is without one of its optional members. */
function without(
  grant: UpstreamGrant,
  key: "obtainedAt" | "refreshToken",
): UpstreamGrant {
  return Object.fromEntries(
    Object.entries(grant).filter(([name]) => name !== key),
  ) as unknown as UpstreamGrant;
}

describe("each person's own token", () => {
  it("is given for the subject of the request, and to nobody else", async () => {
    const f = await fixture();
    const alice = await f.signIn(ALICE);
    const bob = await f.signIn(BOB);
    const resolve = (subject?: string) =>
      f.credentials.resolve({
        ...(subject !== undefined && { subject }),
        signal,
      });
    expect(await resolve("583231")).toEqual(bearer(alice.accessToken));
    expect(await resolve("1024025")).toEqual(bearer(bob.accessToken));
    // Nobody signed in under this id; and stdio or a shared token has no person.
    expect(await resolve("999")).toEqual(NOT_OBTAINED);
    expect(await resolve()).toEqual(NOT_OBTAINED);
    expect(await f.credentials.invalidate({ subject: "999", signal })).toBe(
      false,
    );
    expect(await f.credentials.invalidate({ signal })).toBe(false);
    expect(f.renewals()).toBe(0);
  });

  it("is read from the store at each call, so a person removed by a command has none at the next", async () => {
    const f = await fixture();
    const alice = await f.signIn(ALICE);
    expect(
      tokenOf(await f.credentials.resolve({ subject: "583231", signal })),
    ).toBe(alice.accessToken);
    await (await f.command()).removePerson("583231");
    expect(await f.credentials.resolve({ subject: "583231", signal })).toEqual(
      NOT_OBTAINED,
    );
    // And the tokens of a new sign-in are the ones sent.
    const again = await f.signIn(ALICE);
    expect(
      tokenOf(await f.credentials.resolve({ subject: "583231", signal })),
    ).toBe(again.accessToken);
  });

  it("gives no credential, and says nothing of why, when the store cannot be read", async () => {
    const f = await fixture();
    const broken = new PersonCredentialProvider({
      store: {
        grant: () =>
          Promise.reject(new StoreError("damaged", "the file says SECRET")),
        ...LEASED,
        renewGrant: () => Promise.resolve("stored"),
        endGrant: () => Promise.resolve("ended"),
      },
      upstream: f.client,
    });
    expect(await broken.resolve({ subject: "583231", signal })).toEqual(
      NOT_OBTAINED,
    );
    expect(await broken.invalidate({ subject: "583231", signal })).toBe(false);
  });
});

describe("renewal before expiry", () => {
  it("replaces a token a minute before it expires, and stores what the provider gave", async () => {
    const f = await fixture();
    const first = await f.signIn(ALICE);
    expect(first.expiresAt).toBe(START + HOUR);

    f.now = START + HOUR - 60_001;
    expect(
      tokenOf(await f.credentials.resolve({ subject: "583231", signal })),
    ).toBe(first.accessToken);
    expect(f.renewals()).toBe(0);

    f.now = START + HOUR - 60_000;
    const second = tokenOf(
      await f.credentials.resolve({ subject: "583231", signal }),
    );
    expect(second).not.toBe(first.accessToken);
    expect(f.renewals()).toBe(1);
    expect(f.provider.accepts(second)).toBe(true);
    // The provider ended the old tokens; the store has the new ones.
    expect(f.provider.accepts(first.accessToken)).toBe(false);
    const kept = await f.people.grant("583231");
    expect(kept).toMatchObject({
      subject: "583231",
      accessToken: second,
      obtainedAt: f.now,
      expiresAt: f.now + HOUR,
      scopes: ["read"],
      claims: { login: "alice" },
    });
    expect(kept?.refreshToken).not.toBe(first.refreshToken);

    // Not again until the new one is about to expire.
    f.now += 1_000;
    expect(
      tokenOf(await f.credentials.resolve({ subject: "583231", signal })),
    ).toBe(second);
    expect(f.renewals()).toBe(1);
  });

  it("keeps the refresh token of a provider that does not rotate", async () => {
    const f = await fixture({ rotate: false });
    const first = await f.signIn(ALICE);
    for (let round = 1; round <= 2; round++) {
      f.now += HOUR;
      const token = tokenOf(
        await f.credentials.resolve({ subject: "583231", signal }),
      );
      expect(token).not.toBe(first.accessToken);
      expect(f.renewals()).toBe(round);
      expect((await f.people.grant("583231"))?.refreshToken).toBe(
        first.refreshToken,
      );
    }
  });

  it("replaces a record that does not say when it was obtained a minute before it expires", async () => {
    const f = await fixture();
    const first = without(await f.signIn(ALICE), "obtainedAt");
    await f.people.putGrant(first);
    f.now = START + HOUR - 60_001;
    await f.credentials.resolve({ subject: "583231", signal });
    expect(f.renewals()).toBe(0);
    f.now = START + HOUR - 60_000;
    await f.credentials.resolve({ subject: "583231", signal });
    expect(f.renewals()).toBe(1);
  });

  it("replaces a short-lived token a tenth of its life before it expires", async () => {
    const f = await fixture({ expiresIn: 100 });
    await f.signIn(ALICE);
    f.now = START + 89_999;
    await f.credentials.resolve({ subject: "583231", signal });
    expect(f.renewals()).toBe(0);
    f.now = START + 90_000;
    await f.credentials.resolve({ subject: "583231", signal });
    expect(f.renewals()).toBe(1);
  });

  it("runs one renewal for one person, whatever arrives meanwhile (FR-010)", async () => {
    const f = await fixture();
    const alice = await f.signIn(ALICE);
    const bob = await f.signIn(BOB);
    f.now = START + HOUR;
    const release = f.provider.hold();
    const calls = [
      ...Array.from({ length: 5 }, () =>
        f.credentials.resolve({ subject: "583231", signal }),
      ),
      f.credentials.resolve({ subject: "1024025", signal }),
    ];
    // A call of hers that was refused meanwhile waits for the same renewal.
    const refused = f.credentials.invalidate({
      subject: "583231",
      refused: bearer(alice.accessToken),
      signal,
    });
    // Her renewal and his have reached the provider, which holds its answers.
    await until(() => f.renewals() === 2);
    release();
    const answers = (await Promise.all(calls)).map(tokenOf);
    expect(await refused).toBe(true);

    // One renewal for her, one for him.
    expect(f.renewals()).toBe(2);
    expect(new Set(answers.slice(0, 5)).size).toBe(1);
    expect(answers[0]).not.toBe(alice.accessToken);
    expect(answers[5]).not.toBe(bob.accessToken);
    expect(answers[5]).not.toBe(answers[0]);
    // With a provider that ends the old token with each new one, a second
    // renewal would have ended the token the first callers were given.
    expect(f.provider.accepts(answers[0] ?? "")).toBe(true);
    expect(f.provider.accepts(answers[5] ?? "")).toBe(true);
  });

  it("sends the token in hand until it expires when the provider cannot be asked, and asks no more than every few seconds", async () => {
    const f = await fixture();
    const first = await f.signIn(ALICE);
    f.now = START + HOUR - 30_000;
    f.provider.failNext("temporarily_unavailable", 503);
    const resolve = async () =>
      f.credentials.resolve({ subject: "583231", signal });
    expect(tokenOf(await resolve())).toBe(first.accessToken);
    expect(f.renewals()).toBe(1);
    // Nothing was deleted on a failure that says nothing about her.
    expect(await f.people.grant("583231")).toEqual(first);

    f.now += MIN_RENEWAL_INTERVAL_MS - 1;
    expect(tokenOf(await resolve())).toBe(first.accessToken);
    expect(f.renewals()).toBe(1);

    f.now += 1;
    const second = tokenOf(await resolve());
    expect(second).not.toBe(first.accessToken);
    expect(f.renewals()).toBe(2);
  });

  it.each<
    [string, (f: Fixture) => void | Promise<void>, CredentialUnavailable]
  >([
    [
      "answers with an error",
      (f) => f.provider.failNext("server_error", 500),
      {
        unavailable: "token-endpoint",
        problem: { kind: "status", status: 500 },
      },
    ],
    [
      "answers with an error and HTTP 200",
      (f) => f.provider.failNext("server_error", 200),
      { unavailable: "token-endpoint", problem: { kind: "invalid-response" } },
    ],
    [
      "answers 502 with nothing",
      (f) => f.provider.failNext("", 502),
      {
        unavailable: "token-endpoint",
        problem: { kind: "status", status: 502 },
      },
    ],
    [
      "answers 200 with no token",
      (f) => f.provider.failNext("", 200),
      { unavailable: "token-endpoint", problem: { kind: "invalid-response" } },
    ],
    [
      "cannot be reached",
      (f) => f.provider.close(),
      {
        unavailable: "token-endpoint",
        problem: { kind: "unreachable", code: "network" },
      },
    ],
  ])(
    "gives no credential once the token has expired and the provider %s, and keeps the person's tokens",
    async (_, fail, expected) => {
      const f = await fixture();
      const first = await f.signIn(ALICE);
      f.now = START + HOUR;
      await fail(f);
      expect(
        await f.credentials.resolve({ subject: "583231", signal }),
      ).toEqual(expected);
      // An expired token is not sent, and nothing was deleted.
      expect(await f.people.grant("583231")).toEqual(first);
    },
  );

  it("names the variable when the client secret is gone, and keeps the person's tokens", async () => {
    const f = await fixture();
    const first = await f.signIn(ALICE);
    const credentials = new PersonCredentialProvider({
      store: f.people,
      upstream: new UpstreamClient(f.provider.auth(), {}, { now: () => f.now }),
      now: () => f.now,
    });
    f.now = START + HOUR;
    expect(await credentials.resolve({ subject: "583231", signal })).toEqual({
      unavailable: "env-unset",
      env: "UPSTREAM_CLIENT_SECRET",
    });
    expect(await f.people.grant("583231")).toEqual(first);
  });

  it("stores a token that had expired when it arrived, and does not send it", async () => {
    const f = await fixture();
    const first = await f.signIn(ALICE);
    f.now = START + HOUR;
    const slow: PersonCredentialOptions["upstream"] = {
      canRevoke: false,
      secrets: () => [],
      revoke: () => Promise.resolve(true),
      refresh: () =>
        Promise.resolve({
          accessToken: "arrived-too-late",
          refreshToken: "the-next-refresh-token",
          obtainedAt: f.now - 10_000,
          expiresAt: f.now - 1,
        }),
    };
    const credentials = new PersonCredentialProvider({
      store: f.people,
      upstream: slow,
      now: () => f.now,
    });
    expect(await credentials.resolve({ subject: "583231", signal })).toEqual({
      unavailable: "token-endpoint",
      problem: { kind: "expired" },
    });
    // The refresh token that came with it is the only one that still works.
    expect((await f.people.grant("583231"))?.refreshToken).toBe(
      "the-next-refresh-token",
    );
    expect(first.refreshToken).not.toBe("the-next-refresh-token");
  });

  it("sends a token that nothing renews for as long as it lives, and then ends the grant", async () => {
    const f = await fixture();
    const first = without(await f.signIn(ALICE), "refreshToken");
    await f.people.putGrant(first);
    const made = await f.people.startSignIn({
      subject: "583231",
      clientId: "https://client.example/metadata.json",
      refreshToken: "instant-mcp-refresh-token",
      endsAt: START + 30 * 24 * HOUR,
    });
    f.now = START + HOUR - 1;
    expect(
      tokenOf(await f.credentials.resolve({ subject: "583231", signal })),
    ).toBe(first.accessToken);
    // The API's word alone ends nothing.
    expect(
      await f.credentials.invalidate({
        subject: "583231",
        refused: bearer(first.accessToken),
        signal,
      }),
    ).toBe(false);
    expect(await f.people.grant("583231")).toEqual(first);

    f.now = START + HOUR;
    expect(await f.credentials.resolve({ subject: "583231", signal })).toEqual(
      NOT_OBTAINED,
    );
    // Her client's next request is refused, and sends her to sign in.
    expect(await f.people.grant("583231")).toBeUndefined();
    expect(await f.people.signIn("583231", made?.id ?? "")).toBeUndefined();
    expect(f.renewals()).toBe(0);
  });
});

describe("after the API refused a token", () => {
  it("renews nothing when the refused token was renewed already", async () => {
    const f = await fixture();
    const first = await f.signIn(ALICE);
    f.now = START + HOUR;
    const second = tokenOf(
      await f.credentials.resolve({ subject: "583231", signal }),
    );
    expect(f.renewals()).toBe(1);
    // A call that was on its way with the old token comes back with 401.
    f.now += 60_000;
    expect(
      await f.credentials.invalidate({
        subject: "583231",
        refused: bearer(first.accessToken),
        signal,
      }),
    ).toBe(true);
    expect(f.renewals()).toBe(1);
    // The token the other calls were given still works.
    expect(f.provider.accepts(second)).toBe(true);
    expect(
      tokenOf(await f.credentials.resolve({ subject: "583231", signal })),
    ).toBe(second);
  });

  it("renews a token that states no expiry, once for the calls refused together", async () => {
    const f = await fixture({ expiresIn: null });
    const first = await f.signIn(ALICE);
    expect(first.expiresAt).toBeUndefined();
    // Whatever the time, it is sent until the API refuses it.
    f.now = START + 1000 * HOUR;
    expect(
      tokenOf(await f.credentials.resolve({ subject: "583231", signal })),
    ).toBe(first.accessToken);
    expect(f.renewals()).toBe(0);

    f.provider.expire(first.accessToken);
    const refused = {
      subject: "583231",
      refused: bearer(first.accessToken),
      signal,
    };
    expect(
      await Promise.all([
        f.credentials.invalidate(refused),
        f.credentials.invalidate(refused),
        f.credentials.invalidate(refused),
      ]),
    ).toEqual([true, true, true]);
    expect(f.renewals()).toBe(1);
    const second = tokenOf(
      await f.credentials.resolve({ subject: "583231", signal }),
    );
    expect(f.provider.accepts(second)).toBe(true);
    // A call refused with the old token after that renews nothing.
    expect(await f.credentials.invalidate(refused)).toBe(true);
    expect(f.renewals()).toBe(1);
  });

  it("does not renew a token obtained moments ago: an API that refuses it refuses every token", async () => {
    const f = await fixture({ expiresIn: null });
    const first = await f.signIn(ALICE);
    f.now = START + MIN_RENEWAL_INTERVAL_MS - 1;
    expect(
      await f.credentials.invalidate({
        subject: "583231",
        refused: bearer(first.accessToken),
        signal,
      }),
    ).toBe(false);
    // A caller that does not say which token was refused gets the guess
    // that a token this new is the replacement.
    expect(await f.credentials.invalidate({ subject: "583231", signal })).toBe(
      true,
    );
    expect(f.renewals()).toBe(0);

    f.now = START + MIN_RENEWAL_INTERVAL_MS;
    expect(await f.credentials.invalidate({ subject: "583231", signal })).toBe(
      true,
    );
    expect(f.renewals()).toBe(1);
  });

  it("answers false when the renewal fails, and asks no more than every few seconds", async () => {
    const f = await fixture({ expiresIn: null });
    const first = await f.signIn(ALICE);
    f.now = START + HOUR;
    const refused = {
      subject: "583231",
      refused: bearer(first.accessToken),
      signal,
    };
    f.provider.failNext("server_error", 500);
    expect(await f.credentials.invalidate(refused)).toBe(false);
    expect(await f.credentials.invalidate(refused)).toBe(false);
    expect(f.renewals()).toBe(1);
    f.now += MIN_RENEWAL_INTERVAL_MS;
    expect(await f.credentials.invalidate(refused)).toBe(true);
    expect(f.renewals()).toBe(2);
  });
});

describe("a refresh the provider refuses", () => {
  it.each<[string, UpstreamProviderOptions]>([
    ["invalid_grant", {}],
    ["GitHub's bad_refresh_token, sent with HTTP 200", { errorsWith200: true }],
  ])(
    "deletes the person's tokens and ends their sign-ins (%s)",
    async (_, options) => {
      const f = await fixture(options);
      const alice = await f.signIn(ALICE);
      const bob = await f.signIn(BOB);
      const signIn = await f.people.startSignIn({
        subject: "583231",
        clientId: "https://client.example/metadata.json",
        refreshToken: "instant-mcp-refresh-token",
        endsAt: START + 30 * 24 * HOUR,
      });
      expect(signIn).toBeDefined();
      // She revoked the grant at the provider.
      f.provider.endGrant(ALICE.id);
      f.now = START + HOUR;

      expect(
        await f.credentials.resolve({ subject: "583231", signal }),
      ).toEqual(NOT_OBTAINED);
      expect(await f.people.grant("583231")).toBeUndefined();
      // Her client's next refresh is refused, which sends her to sign in.
      expect(await f.people.signIn("583231", signIn?.id ?? "")).toBeUndefined();
      expect(
        await f.people.rotateRefreshToken({
          subject: "583231",
          id: signIn?.id ?? "",
          presented: "instant-mcp-refresh-token",
          next: "another",
          endsAt: f.now + HOUR,
        }),
      ).toBe("unknown");
      expect(f.credentials.secrets({ subject: "583231" })).not.toContain(
        alice.accessToken,
      );
      // Nobody else is touched.
      expect(
        tokenOf(await f.credentials.resolve({ subject: "1024025", signal })),
      ).not.toBe(bob.accessToken);
      expect(await f.people.grant("1024025")).toBeDefined();
    },
  );

  it("deletes nothing for an error that is not about the person", async () => {
    expect([...GRANT_ENDED_ERRORS]).toEqual([
      "invalid_grant",
      "bad_refresh_token",
    ]);
    const f = await fixture();
    const first = await f.signIn(ALICE);
    f.now = START + HOUR;
    // The operator's client secret is wrong: every refresh is refused.
    f.provider.failNext("invalid_client", 401);
    expect(await f.credentials.resolve({ subject: "583231", signal })).toEqual({
      unavailable: "token-endpoint",
      problem: { kind: "status", status: 401 },
    });
    expect(await f.people.grant("583231")).toEqual(first);
  });

  it("leaves the tokens of a person who signed in again while it was on its way", async () => {
    const f = await fixture();
    const first = await f.signIn(ALICE);
    f.now = START + HOUR;
    let answer: ((value: UpstreamProblem) => void) | undefined;
    const credentials = new PersonCredentialProvider({
      store: f.people,
      upstream: {
        canRevoke: true,
        secrets: () => [],
        revoke: () => Promise.reject(new Error("nothing to revoke")),
        refresh: () =>
          new Promise<UpstreamProblem>((resolve) => {
            answer = resolve;
          }),
      },
      now: () => f.now,
    });
    const call = credentials.resolve({ subject: "583231", signal });
    await until(() => answer !== undefined);
    const again = await f.signIn(ALICE);
    answer?.({ step: "token", problem: "refused", error: "invalid_grant" });
    expect(tokenOf(await call)).toBe(again.accessToken);
    expect(await f.people.grant("583231")).toEqual(again);
    expect(again.accessToken).not.toBe(first.accessToken);
  });
});

describe("a renewal that was on its way while the store changed", () => {
  it("stores nothing for a person removed meanwhile, and revokes what it was given (D-18)", async () => {
    const f = await fixture();
    await f.signIn(ALICE);
    f.now = START + HOUR;
    const release = f.provider.hold();
    const call = f.credentials.resolve({ subject: "583231", signal });
    await until(() => f.renewals() === 1);
    // `instant-mcp auth remove`, in another process.
    expect(await (await f.command()).removePerson("583231")).toBeDefined();
    release();

    expect(await call).toEqual(NOT_OBTAINED);
    expect(f.renewals()).toBe(1);
    expect(await f.people.grant("583231")).toBeUndefined();
    expect((await f.people.people()).people).toEqual([]);
    // The tokens the provider had just issued are ended there too.
    const issued = JSON.parse(JSON.stringify(f.provider.revoked)) as string[];
    expect(issued).toHaveLength(1);
    expect(issued[0]).toMatch(/^upstream-refresh-/);
    expect(await f.credentials.resolve({ subject: "583231", signal })).toEqual(
      NOT_OBTAINED,
    );
    // Not one token of hers is in the file.
    expect(readFileSync(f.path, "utf8")).not.toContain("upstream-");
  });

  it("revokes the access token when the provider gave no new refresh token, and nothing without a revocation endpoint", async () => {
    for (const canRevoke of [true, false]) {
      const f = await fixture();
      await f.signIn(ALICE);
      f.now = START + HOUR;
      const revoked: string[] = [];
      let answer: ((value: UpstreamTokens) => void) | undefined;
      const credentials = new PersonCredentialProvider({
        store: f.people,
        upstream: {
          canRevoke,
          secrets: () => [],
          revoke: (token, hint) => {
            revoked.push(`${hint}:${token}`);
            return Promise.resolve(true);
          },
          refresh: () =>
            new Promise<UpstreamTokens>((resolve) => {
              answer = resolve;
            }),
        },
        now: () => f.now,
      });
      const call = credentials.resolve({ subject: "583231", signal });
      await until(() => answer !== undefined);
      await f.people.removePerson("583231");
      answer?.({ accessToken: "new-access-token", obtainedAt: f.now });
      expect(await call).toEqual(NOT_OBTAINED);
      expect(revoked).toEqual(
        canRevoke ? ["access_token:new-access-token"] : [],
      );
      expect(await f.people.grant("583231")).toBeUndefined();
    }
  });

  it("sends the tokens of a new sign-in that was stored meanwhile, and does not replace them", async () => {
    const f = await fixture();
    await f.signIn(ALICE);
    f.now = START + HOUR;
    let answer: ((value: UpstreamTokens) => void) | undefined;
    const credentials = new PersonCredentialProvider({
      store: f.people,
      upstream: {
        canRevoke: true,
        secrets: () => [],
        // Revoking one token ends the whole grant at some providers, and
        // with it the tokens of the new sign-in.
        revoke: () => Promise.reject(new Error("must not revoke")),
        refresh: () =>
          new Promise<UpstreamTokens>((resolve) => {
            answer = resolve;
          }),
      },
      now: () => f.now,
    });
    const call = credentials.resolve({ subject: "583231", signal });
    await until(() => answer !== undefined);
    const again = await f.signIn(ALICE);
    answer?.({
      accessToken: "renewed-too-late",
      refreshToken: "renewed-refresh",
      obtainedAt: f.now,
      expiresAt: f.now + HOUR,
    });
    expect(tokenOf(await call)).toBe(again.accessToken);
    expect(await f.people.grant("583231")).toEqual(again);
  });

  it("does not send the token of a person removed while a renewal that then failed was on its way", async () => {
    const f = await fixture();
    const first = await f.signIn(ALICE);
    // Due for renewal, and good for half a minute more.
    f.now = START + HOUR - 30_000;
    const release = f.provider.hold();
    const call = f.credentials.resolve({ subject: "583231", signal });
    await until(() => f.renewals() === 1);
    expect(await (await f.command()).removePerson("583231")).toBeDefined();
    f.provider.failNext("temporarily_unavailable", 503);
    release();
    // The token is not expired, and it is no longer hers to send.
    expect(await call).toEqual(NOT_OBTAINED);
    expect(f.credentials.secrets({ subject: "583231" })).not.toContain(
      first.accessToken,
    );
    expect(await f.people.grant("583231")).toBeUndefined();
  });

  it("sends the token of a new sign-in stored while a renewal that then failed was on its way", async () => {
    const f = await fixture();
    const first = await f.signIn(ALICE);
    f.now = START + HOUR - 30_000;
    let answer: ((value: UpstreamProblem) => void) | undefined;
    const credentials = new PersonCredentialProvider({
      store: f.people,
      upstream: {
        canRevoke: false,
        secrets: () => [],
        revoke: () => Promise.resolve(true),
        refresh: () =>
          new Promise<UpstreamProblem>((resolve) => {
            answer = resolve;
          }),
      },
      now: () => f.now,
    });
    const call = credentials.resolve({ subject: "583231", signal });
    await until(() => answer !== undefined);
    const again = await f.signIn(ALICE);
    answer?.({ step: "token", problem: "status", status: 503 });
    expect(tokenOf(await call)).toBe(again.accessToken);
    expect(again.accessToken).not.toBe(first.accessToken);
  });

  it("gives no credential when the tokens stored meanwhile are gone again", async () => {
    const f = await fixture();
    const first = await f.signIn(ALICE);
    f.now = START + HOUR;
    let reads = 0;
    const credentials = new PersonCredentialProvider({
      store: {
        // There at the call; gone when the renewal looks for what replaced them.
        grant: () => Promise.resolve(reads++ === 0 ? first : undefined),
        ...LEASED,
        renewGrant: () => Promise.resolve("superseded"),
        endGrant: () => Promise.resolve("superseded"),
      },
      upstream: f.client,
      now: () => f.now,
    });
    expect(await credentials.resolve({ subject: "583231", signal })).toEqual(
      NOT_OBTAINED,
    );
  });

  it("gives no credential when the provider's endpoints cannot be read", async () => {
    const f = await fixture({ oidc: true });
    const first = await f.signIn(ALICE);
    // A server that has just started, and a provider that is down.
    const credentials = new PersonCredentialProvider({
      store: f.people,
      upstream: new UpstreamClient(f.provider.auth(), f.provider.env, {
        now: () => f.now,
      }),
      now: () => f.now,
    });
    await f.provider.close();
    f.now = START + HOUR - 1;
    // Still good: it is sent.
    expect(
      tokenOf(await credentials.resolve({ subject: "583231", signal })),
    ).toBe(first.accessToken);
    f.now = START + HOUR;
    expect(await credentials.resolve({ subject: "583231", signal })).toEqual(
      NOT_OBTAINED,
    );
    expect(await f.people.grant("583231")).toEqual(first);
  });

  it("uses the new tokens when they cannot be stored, says so once, and stores them when it can (#316)", async () => {
    const f = await fixture();
    const first = await f.signIn(ALICE);
    f.now = START + HOUR;
    let broken = true;
    const lines: string[] = [];
    const credentials = new PersonCredentialProvider({
      store: failing(f.people, () => broken),
      upstream: f.client,
      now: () => f.now,
      retryMs: 20,
      notify: (line) => lines.push(line),
    });
    const second = tokenOf(
      await credentials.resolve({ subject: "583231", signal }),
    );
    expect(f.provider.accepts(second)).toBe(true);
    expect(await f.people.grant("583231")).toEqual(first);
    // Again from memory: the provider is not asked with the ended token.
    f.now += 1_000;
    expect(
      tokenOf(await credentials.resolve({ subject: "583231", signal })),
    ).toBe(second);
    expect(f.renewals()).toBe(1);
    expect(lines).toEqual([
      expect.stringMatching(/could not be stored.*would lose the sign-in/),
    ]);
    expect(lines.join()).not.toMatch(/upstream-|583231|SECRET/);

    // Nobody calls. It is stored all the same.
    broken = false;
    await until(() => lines.length === 2);
    expect((await f.people.grant("583231"))?.accessToken).toBe(second);
    await credentials.close();
    expect(lines).toHaveLength(2);
  });

  it("sends the new token to a call that read the store just before it could not be written", async () => {
    const f = await fixture();
    const first = await f.signIn(ALICE);
    f.now = START + HOUR;
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    let reads = 0;
    const store = failing(f.people, () => true);
    const credentials = new PersonCredentialProvider({
      store: {
        ...store,
        grant: async (subject) => {
          const second = ++reads === 2;
          const grant = await store.grant(subject);
          // The second call has read the old token, and goes no further yet.
          if (second) await released;
          return grant;
        },
      },
      upstream: f.client,
      now: () => f.now,
    });
    const resolve = () => credentials.resolve({ subject: "583231", signal });
    const one = resolve();
    const two = resolve();
    const second = tokenOf(await one);
    release();
    expect(tokenOf(await two)).toBe(second);
    expect(second).not.toBe(first.accessToken);
    expect(f.renewals()).toBe(1);
  });

  it("sends the newest token when a waiting answer gives way to a sign-in that is renewed meanwhile", async () => {
    const f = await fixture();
    await f.signIn(ALICE);
    f.now = START + HOUR;
    let broken = true;
    let arrived = () => {};
    let release = () => {};
    const reading = new Promise<void>((resolve) => (arrived = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    let gated = -1;
    const store = failing(f.people, () => broken);
    const credentials = new PersonCredentialProvider({
      store: {
        ...store,
        grant: async (subject) => {
          const gate = gated-- === 0;
          const grant = await store.grant(subject);
          if (gate) {
            arrived();
            await released;
          }
          return grant;
        },
      },
      upstream: f.client,
      now: () => f.now,
    });
    const resolve = () => credentials.resolve({ subject: "583231", signal });
    await resolve();
    const again = await f.signIn(ALICE);
    f.now += MIN_RENEWAL_INTERVAL_MS;
    // The waiting answer can be decided on now: it is dropped. The read
    // after that has the token of the new sign-in, and is held up.
    broken = false;
    gated = 1;
    const call = resolve();
    await reading;
    broken = true;
    expect(
      await credentials.invalidate({
        subject: "583231",
        refused: bearer(again.accessToken),
        signal,
      }),
    ).toBe(true);
    release();
    const sent = tokenOf(await call);
    expect(sent).not.toBe(again.accessToken);
    expect(f.provider.accepts(sent)).toBe(true);
    expect(tokenOf(await resolve())).toBe(sent);
  });

  it("starts no renewal once it is stopping, and waits for the one that runs", async () => {
    const f = await fixture();
    await f.signIn(ALICE);
    const bob = await f.signIn(BOB);
    f.now = START + HOUR - 30_000;
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    const store = failing(f.people, () => false);
    const credentials = new PersonCredentialProvider({
      store: {
        ...store,
        grant: async (subject) => {
          const grant = await store.grant(subject);
          if (subject === "1024025") await released;
          return grant;
        },
      },
      upstream: f.client,
      now: () => f.now,
    });
    const answer = f.provider.hold();
    const hers = credentials.resolve({ subject: "583231", signal });
    const his = credentials.resolve({ subject: "1024025", signal });
    await until(() => f.renewals() === 1);
    let closed = false;
    const closing = credentials.close().then(() => (closed = true));
    // His call goes on only now, and his token is due too.
    release();
    expect(tokenOf(await his)).toBe(bob.accessToken);
    expect(closed).toBe(false);
    answer();
    await closing;
    expect(f.renewals()).toBe(1);
    expect((await f.people.grant("583231"))?.accessToken).toBe(
      tokenOf(await hers),
    );
    expect(await f.people.grant("1024025")).toEqual(bob);
  });

  it("keeps trying to store an answer while others keep failing to be stored", async () => {
    const attempts = new Map<string, number>();
    const credentials = new PersonCredentialProvider({
      store: {
        ...LEASED,
        grant: (subject) =>
          Promise.resolve({
            subject,
            accessToken: `access-${subject}`,
            refreshToken: `refresh-${subject}`,
            expiresAt: START,
            scopes: [],
            claims: {},
          }),
        renewGrant: ({ subject }) => {
          attempts.set(subject, (attempts.get(subject) ?? 0) + 1);
          return Promise.reject(new StoreError("io", "no"));
        },
        endGrant: () => Promise.resolve("ended"),
      },
      upstream: {
        canRevoke: false,
        secrets: () => [],
        refresh: (token) =>
          Promise.resolve({ accessToken: `new-${token}`, obtainedAt: START }),
        revoke: () => Promise.resolve(true),
      },
      now: () => START,
      retryMs: 100,
    });
    // Every answer comes well before the next attempt is due.
    for (let person = 1; person <= 15; person += 1) {
      await credentials.resolve({ subject: String(person), signal });
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(attempts.get("1")).toBeGreaterThan(1);
    await credentials.close();
  });

  it("stores an answer while a revocation for someone else takes long", async () => {
    const f = await fixture();
    await f.signIn(ALICE);
    await f.signIn(BOB);
    f.now = START + HOUR;
    const broken = new Set(["583231", "1024025"]);
    let asked = false;
    let revoked = () => {};
    const store = failing(f.people, () => false);
    const credentials = new PersonCredentialProvider({
      store: {
        ...store,
        renewGrant: (previous, next, lease) =>
          broken.has(previous.subject)
            ? Promise.reject(new StoreError("io", "no"))
            : store.renewGrant(previous, next, lease),
      },
      upstream: {
        canRevoke: true,
        secrets: () => [],
        refresh: (token) => f.client.refresh(token),
        revoke: () => {
          asked = true;
          return new Promise((resolve) => (revoked = () => resolve(true)));
        },
      },
      now: () => f.now,
      retryMs: 10,
    });
    await credentials.resolve({ subject: "583231", signal });
    const his = tokenOf(
      await credentials.resolve({ subject: "1024025", signal }),
    );
    await f.people.removePerson("583231");
    broken.delete("583231");
    await until(() => asked);
    broken.delete("1024025");
    while ((await f.people.grant("1024025"))?.accessToken !== his)
      await new Promise((resolve) => setTimeout(resolve, 5));
    revoked();
    await credentials.close();
  });

  it("waits for a revocation that is on its way when it stops", async () => {
    const f = await fixture();
    await f.signIn(ALICE);
    f.now = START + HOUR;
    let broken = true;
    let asked = false;
    let revoked = () => {};
    const credentials = new PersonCredentialProvider({
      store: failing(f.people, () => broken),
      upstream: {
        canRevoke: true,
        secrets: () => [],
        refresh: (token) => f.client.refresh(token),
        revoke: () => {
          asked = true;
          return new Promise((resolve) => (revoked = () => resolve(true)));
        },
      },
      now: () => f.now,
      retryMs: 10,
    });
    await credentials.resolve({ subject: "583231", signal });
    await f.people.removePerson("583231");
    broken = false;
    await until(() => asked);
    let closed = false;
    const closing = credentials.close().then(() => (closed = true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(closed).toBe(false);
    revoked();
    await closing;
  });

  it("starts no renewal while an answer waits to be stored, and tries once more when it stops", async () => {
    const f = await fixture();
    await f.signIn(ALICE);
    f.now = START + HOUR;
    let broken = true;
    const lines: string[] = [];
    const credentials = new PersonCredentialProvider({
      store: failing(f.people, () => broken),
      upstream: f.client,
      now: () => f.now,
      notify: (line) => lines.push(line),
    });
    const resolve = () => credentials.resolve({ subject: "583231", signal });
    const second = tokenOf(await resolve());
    // Due again, and still good.
    f.now += HOUR - 30_000;
    expect(tokenOf(await resolve())).toBe(second);
    f.now += 30_000;
    expect(await resolve()).toEqual(NOT_OBTAINED);
    expect(f.renewals()).toBe(1);

    await credentials.close();
    expect(lines.at(-1)).toMatch(/1 answer.*could not be stored before/);
    broken = false;
    await credentials.close();
    expect((await f.people.grant("583231"))?.accessToken).toBe(second);
  });

  it("drops and revokes waiting tokens of a person removed, and only drops them after a new sign-in", async () => {
    for (const again of [false, true]) {
      const f = await fixture();
      await f.signIn(ALICE);
      f.now = START + HOUR;
      let broken = true;
      const credentials = new PersonCredentialProvider({
        store: failing(f.people, () => broken),
        upstream: f.client,
        now: () => f.now,
      });
      const resolve = () => credentials.resolve({ subject: "583231", signal });
      await resolve();
      await f.people.removePerson("583231");
      const fresh = again ? await f.signIn(ALICE) : undefined;
      broken = false;
      const answer = await resolve();
      if (fresh === undefined) expect(answer).toEqual(NOT_OBTAINED);
      else expect(tokenOf(answer)).toBe(fresh.accessToken);
      expect(f.provider.revoked).toHaveLength(again ? 0 : 1);
      await credentials.close();
    }
  });

  it("does not send a refused token again when the refusal cannot be stored", async () => {
    const f = await fixture();
    await f.signIn(ALICE);
    f.provider.endGrant(ALICE.id);
    f.now = START + HOUR;
    let broken = true;
    const credentials = new PersonCredentialProvider({
      store: failing(f.people, () => broken),
      upstream: f.client,
      now: () => f.now,
    });
    const resolve = () => credentials.resolve({ subject: "583231", signal });
    expect(await resolve()).toEqual(NOT_OBTAINED);
    f.now += HOUR;
    expect(await resolve()).toEqual(NOT_OBTAINED);
    expect(f.renewals()).toBe(1);
    broken = false;
    await credentials.close();
    expect(await f.people.grant("583231")).toBeUndefined();
  });
});

describe("one renewal at a time across processes (#316)", () => {
  /** Another process: a store and a provider of its own. */
  async function other(f: Fixture, takeoverWaitMs = 30) {
    return new PersonCredentialProvider({
      store: await f.command(),
      upstream: new UpstreamClient(f.provider.auth(), f.provider.env, {
        now: () => f.now,
      }),
      now: () => f.now,
      takeoverWaitMs,
    });
  }

  it("sends one request for two processes, and both use its answer", async () => {
    const f = await fixture();
    await f.signIn(ALICE);
    f.now = START + HOUR;
    const second = await other(f);
    const release = f.provider.hold();
    const calls = [f.credentials, second].map((c) =>
      c.resolve({ subject: "583231", signal }),
    );
    await until(() => f.renewals() === 1);
    // Long enough for the other to look at the lease.
    await new Promise((resolve) => setTimeout(resolve, 300));
    release();
    const [a, b] = (await Promise.all(calls)).map(tokenOf);
    expect(a).toBe(b);
    expect(f.renewals()).toBe(1);
    expect(f.provider.accepts(a ?? "")).toBe(true);
  });

  it("sends nothing when the store cannot be written, and the token in hand while it is good", async () => {
    const f = await fixture();
    const first = await f.signIn(ALICE);
    f.now = START + HOUR - 30_000;
    const credentials = new PersonCredentialProvider({
      store: {
        grant: (s) => f.people.grant(s),
        startRenewal: () => Promise.reject(new StoreError("io", "no")),
        stopRenewal: () => Promise.reject(new StoreError("io", "no")),
        renewGrant: () => Promise.reject(new StoreError("io", "no")),
        endGrant: () => Promise.reject(new StoreError("io", "no")),
      },
      upstream: f.client,
      now: () => f.now,
    });
    expect(
      tokenOf(await credentials.resolve({ subject: "583231", signal })),
    ).toBe(first.accessToken);
    expect(f.renewals()).toBe(0);
  });

  it("takes over a lease after 30 seconds, waits, and uses tokens stored in that time", async () => {
    for (const stored of [true, false]) {
      const f = await fixture();
      const first = await f.signIn(ALICE);
      f.now = START + HOUR;
      const gone = await f.command();
      const start = await gone.startRenewal(first);
      if (start.state !== "taken") throw new Error(start.state);
      expect(await f.people.startRenewal(first)).toEqual({ state: "busy" });
      f.now += LEASE_MS;
      const second = await other(f, 400);
      const call = second.resolve({ subject: "583231", signal });
      // It has the lease now, and sends nothing yet.
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(f.renewals()).toBe(0);
      const next = {
        ...first,
        accessToken: "kept-in-memory",
        refreshToken: "kept-refresh",
        obtainedAt: f.now,
        expiresAt: f.now + HOUR,
      };
      if (stored)
        expect(await gone.renewGrant(start.grant, next, start.lease)).toBe(
          "stored",
        );
      const token = tokenOf(await call);
      expect(token === next.accessToken).toBe(stored);
      expect(f.renewals()).toBe(stored ? 0 : 1);
      // No lease is left behind.
      const now = await f.people.grant("583231");
      expect(await f.people.startRenewal(now ?? first)).toMatchObject({
        state: "taken",
      });
    }
  });

  it("gives the lease back when the provider cannot be asked", async () => {
    const f = await fixture();
    const first = await f.signIn(ALICE);
    f.now = START + HOUR;
    f.provider.failNext("server_error", 500);
    await f.credentials.resolve({ subject: "583231", signal });
    expect(await f.people.startRenewal(first)).toMatchObject({
      state: "taken",
    });
    const throwing = new PersonCredentialProvider({
      store: f.people,
      upstream: {
        canRevoke: false,
        secrets: () => [],
        revoke: () => Promise.resolve(true),
        refresh: () => Promise.reject(new Error("unexpected")),
      },
      now: () => f.now + LEASE_MS,
      takeoverWaitMs: 1,
    });
    f.now += LEASE_MS;
    expect(await throwing.resolve({ subject: "583231", signal })).toEqual(
      NOT_OBTAINED,
    );
    expect(await f.people.startRenewal(first)).toMatchObject({
      state: "taken",
    });
  });

  it("confirms a lease of its own that it could not give back", async () => {
    const f = await fixture();
    await f.signIn(ALICE);
    f.now = START + HOUR;
    let stuck = true;
    const credentials = new PersonCredentialProvider({
      store: {
        ...failing(f.people, () => false),
        stopRenewal: (s, lease) =>
          stuck
            ? Promise.reject(new StoreError("io", "no"))
            : f.people.stopRenewal(s, lease),
      },
      upstream: f.client,
      now: () => f.now,
    });
    f.provider.failNext("server_error", 500);
    await credentials.resolve({ subject: "583231", signal });
    stuck = false;
    f.now += MIN_RENEWAL_INTERVAL_MS;
    // Not after 30 seconds: the lease is its own.
    tokenOf(await credentials.resolve({ subject: "583231", signal }));
    expect(f.renewals()).toBe(2);
  });

  it("gives up on a lease that is never free, and sends nothing", async () => {
    const f = await fixture();
    const first = await f.signIn(ALICE);
    f.now = START + HOUR;
    await (await f.command()).startRenewal(first);
    const credentials = new PersonCredentialProvider({
      store: f.people,
      upstream: f.client,
      now: () => f.now,
      leaseWaitMs: 200,
    });
    expect(await credentials.resolve({ subject: "583231", signal })).toEqual(
      NOT_OBTAINED,
    );
    expect(f.renewals()).toBe(0);
    expect(await f.people.grant("583231")).toEqual(first);
  });

  it("stops waiting for a lease when the server stops, and leaves the wait to whoever is next", async () => {
    const f = await fixture();
    const first = await f.signIn(ALICE);
    f.now = START + HOUR;
    await (await f.command()).startRenewal(first);
    const waiting = f.credentials.resolve({ subject: "583231", signal });
    await new Promise((resolve) => setTimeout(resolve, 50));
    await f.credentials.close();
    expect(await waiting).toEqual(NOT_OBTAINED);

    f.now += LEASE_MS;
    const second = await other(f, 60_000);
    const taking = second.resolve({ subject: "583231", signal });
    await new Promise((resolve) => setTimeout(resolve, 150));
    await second.close();
    expect(await taking).toEqual(NOT_OBTAINED);
    // The first process may still hold newer tokens: nobody renews at once.
    expect(await f.people.startRenewal(first)).toEqual({ state: "busy" });
    f.now += LEASE_MS;
    expect(await f.people.startRenewal(first)).toMatchObject({
      state: "taken-over",
    });
    expect(f.renewals()).toBe(0);
  });

  it("waits again when the store failed after the wait of a take-over", async () => {
    const f = await fixture();
    const first = await f.signIn(ALICE);
    f.now = START + HOUR;
    await (await f.command()).startRenewal(first);
    f.now += LEASE_MS;
    let calls = 0;
    const store = failing(f.people, () => false);
    const credentials = new PersonCredentialProvider({
      store: {
        ...store,
        startRenewal: (grant, own) =>
          ++calls === 2
            ? Promise.reject(new StoreError("io", "no"))
            : store.startRenewal(grant, own),
      },
      upstream: f.client,
      now: () => f.now,
      takeoverWaitMs: 1,
      leaseWaitMs: 100,
    });
    const resolve = () => credentials.resolve({ subject: "583231", signal });
    expect(await resolve()).toEqual(NOT_OBTAINED);
    f.now += MIN_RENEWAL_INTERVAL_MS;
    expect(await resolve()).toEqual(NOT_OBTAINED);
    expect(f.renewals()).toBe(0);
    f.now += LEASE_MS;
    tokenOf(await resolve());
    expect(f.renewals()).toBe(1);
  });
});

describe("what is redacted", () => {
  it("lists the person's tokens, the ones they replaced, and the client secret", async () => {
    const f = await fixture();
    const first = await f.signIn(ALICE);
    await f.signIn(BOB);
    expect(f.credentials.secrets({ subject: "583231" })).toEqual([
      f.provider.clientSecret,
    ]);
    await f.credentials.resolve({ subject: "583231", signal });
    expect(f.credentials.secrets({ subject: "583231" })).toEqual([
      first.accessToken,
      first.refreshToken,
      f.provider.clientSecret,
    ]);
    f.now = START + HOUR;
    const second = tokenOf(
      await f.credentials.resolve({ subject: "583231", signal }),
    );
    const renewed = await f.people.grant("583231");
    expect(renewed?.refreshToken).not.toBe(first.refreshToken);
    expect(f.credentials.secrets({ subject: "583231" })).toEqual([
      second,
      renewed?.refreshToken,
      first.accessToken,
      first.refreshToken,
      f.provider.clientSecret,
    ]);
    // Nothing of hers for him, or for nobody.
    expect(f.credentials.secrets({ subject: "1024025" })).toEqual([
      f.provider.clientSecret,
    ]);
    expect(f.credentials.secrets({})).toEqual([f.provider.clientSecret]);
  });

  it("remembers the tokens of a bounded number of people", async () => {
    const f = await fixture();
    const grants = new Map<string, UpstreamGrant>();
    const credentials = new PersonCredentialProvider({
      store: {
        grant: (subject) => Promise.resolve(grants.get(subject)),
        ...LEASED,
        renewGrant: () => Promise.resolve("stored"),
        endGrant: () => Promise.resolve("ended"),
      },
      upstream: f.client,
    });
    for (let i = 0; i <= 2_000; i++) {
      const subject = `person-${i}`;
      grants.set(subject, {
        subject,
        accessToken: `token-${i}`,
        scopes: [],
        claims: {},
      });
      await credentials.resolve({ subject, signal });
    }
    // The first is forgotten; the executor redacts what it sent all the same.
    expect(credentials.secrets({ subject: "person-0" })).not.toContain(
      "token-0",
    );
    expect(credentials.secrets({ subject: "person-2000" })).toContain(
      "token-2000",
    );
  });
});

describe("calls through the executor", () => {
  const read = operation({ operationId: "listItems" });
  const write = operation({
    operationId: "createItem",
    method: "POST",
    requestBody: {
      required: true,
      contentType: "application/json",
      schema: {},
    },
  });

  function executor(f: Fixture) {
    const logs: ExecutionLogEntry[] = [];
    return {
      logs,
      api: new ApiExecutor({
        baseUrl: f.provider.apiUrl,
        http: httpSettings(),
        credentialProvider: f.credentials,
        logger: { log: (entry) => logs.push(entry) },
      }),
    };
  }

  it("reach the API as each person, and show no token (User Story 1)", async () => {
    const f = await fixture();
    const alice = await f.signIn(ALICE);
    const bob = await f.signIn(BOB);
    const { api, logs } = executor(f);

    const asAlice = await api.execute(read, {}, { subject: "583231" });
    const asBob = await api.execute(read, {}, { subject: "1024025" });
    expect(asAlice.ok && asBob.ok).toBe(true);
    expect(textOf(asAlice)).toContain('"calledAs":"583231"');
    expect(textOf(asBob)).toContain('"calledAs":"1024025"');
    expect(
      f.provider.apiRequests().map((r) => r.headers.authorization),
    ).toEqual([`Bearer ${alice.accessToken}`, `Bearer ${bob.accessToken}`]);
    // The API echoed the header it was sent.
    for (const shown of [
      textOf(asAlice),
      textOf(asBob),
      JSON.stringify(logs),
    ]) {
      expect(shown).not.toContain("upstream-access-");
      expect(shown).not.toContain("upstream-refresh-");
      expect(shown).not.toContain(f.provider.clientSecret);
    }
    expect(textOf(asAlice)).toContain('"echo":"[REDACTED]"');
    // The API was sent a token and nothing else of the person's.
    for (const request of f.provider.apiRequests())
      expect(JSON.stringify(request)).not.toContain("upstream-refresh-");
  });

  it("answer a read and a write whose token has expired, each with one request (scenario 2)", async () => {
    for (const op of [read, write]) {
      const f = await fixture();
      const first = await f.signIn(ALICE);
      const { api } = executor(f);
      f.now = START + HOUR + 1;
      f.provider.expire(first.accessToken);

      const result = await api.execute(
        op,
        op === write ? { body: { name: "x" } } : {},
        { subject: "583231" },
      );
      expect(result.ok).toBe(true);
      expect(textOf(result)).toContain('"calledAs":"583231"');
      // Renewed before the request was sent: the API saw no expired token,
      // so the write was not refused, and it was sent once.
      expect(f.provider.apiRequests()).toHaveLength(1);
      expect(f.renewals()).toBe(1);
      expect(f.provider.apiRequests()[0]?.headers.authorization).not.toBe(
        `Bearer ${first.accessToken}`,
      );
    }
  });

  it("send a read once more after a 401, and a write not, for a token that states no expiry", async () => {
    const f = await fixture({ expiresIn: null });
    const first = await f.signIn(ALICE);
    const { api } = executor(f);
    f.now = START + HOUR;
    f.provider.expire(first.accessToken);

    const written = await api.execute(
      write,
      { body: { name: "x" } },
      { subject: "583231" },
    );
    expect(written.ok).toBe(false);
    expect(f.provider.apiRequests()).toHaveLength(1);
    // The refused write still renewed the token, for whatever comes next.
    expect(f.renewals()).toBe(1);

    f.now += HOUR;
    const second = (await f.people.grant("583231"))?.accessToken ?? "";
    f.provider.expire(second);
    const got = await api.execute(read, {}, { subject: "583231" });
    expect(got.ok).toBe(true);
    expect(textOf(got)).toContain('"calledAs":"583231"');
    expect(f.provider.apiRequests()).toHaveLength(3);
    expect(f.renewals()).toBe(2);
    expect(textOf(got)).not.toContain("upstream-access-");
  });

  it("send nothing for a person whose grant the provider ended, and say only that there is no credential (scenario 3)", async () => {
    const f = await fixture();
    await f.signIn(ALICE);
    const { api, logs } = executor(f);
    f.provider.endGrant(ALICE.id);
    f.now = START + HOUR;
    const result = await api.execute(read, {}, { subject: "583231" });
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe("credential-unavailable");
    expect(textOf(result)).toContain(
      "the upstream credential could not be obtained",
    );
    expect(textOf(result)).not.toContain("SECRET-DESCRIPTION");
    expect(JSON.stringify(logs)).not.toContain("SECRET-DESCRIPTION");
    expect(f.provider.apiRequests()).toHaveLength(0);
    expect(await f.people.grant("583231")).toBeUndefined();
  });

  it("send nothing without a credential for a caller who is nobody", async () => {
    const f = await fixture();
    await f.signIn(ALICE);
    const { api } = executor(f);
    for (const options of [{}, { subject: "999" }]) {
      const result = await api.execute(read, {}, options);
      expect(result.errorCode).toBe("credential-unavailable");
    }
    expect(f.provider.apiRequests()).toHaveLength(0);
  });
});
