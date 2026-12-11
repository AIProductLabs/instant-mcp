// What per-person sign-in keeps in the encrypted store
// (specs/183-per-person-store): upstream tokens per person, sign-ins with
// the digests of their refresh tokens, and the signing keys. A copy of the
// file without the key yields none of it; a record decrypts only under its
// own person; a removed person is gone at the next read, and nothing puts
// them back; a spent refresh token is known after a restart.
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPublicKey, createSign, createVerify } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import {
  MAX_SPENT_TOKENS,
  PERSON_KINDS,
  PersonStore,
  refreshTokenDigest,
  type UpstreamGrant,
} from "../../src/auth-server/store.js";
import {
  FileSecretStore,
  generateStoreKey,
  readStoreKeys,
  StoreError,
  type StoreKeys,
} from "../../src/store/index.js";

const posix = process.platform !== "win32";
const DAY = 24 * 60 * 60 * 1000;

const dirs: string[] = [];
const stores: FileSecretStore[] = [];

afterEach(async () => {
  await Promise.all(stores.splice(0).map((s) => s.close()));
  for (const dir of dirs.splice(0)) {
    if (posix) chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
});

interface Fixture {
  readonly path: string;
  readonly keys: StoreKeys;
  /** The time every store of this fixture goes by. */
  now: number;
  /** One more process on the store: a server, or a command beside it. */
  open(keys?: StoreKeys): Promise<PersonStore>;
  restart(people: PersonStore): Promise<PersonStore>;
}

function keysOf(key: string): StoreKeys {
  return readStoreKeys(["STORE_KEY"], { STORE_KEY: key });
}

function fixture(): Fixture {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-people-"));
  dirs.push(dir);
  const opened = new Map<PersonStore, FileSecretStore>();
  const self: Fixture = {
    path: join(dir, "store.db"),
    keys: keysOf(generateStoreKey()),
    now: Date.UTC(2026, 11, 10),
    async open(keys = self.keys) {
      const store = await FileSecretStore.open({
        path: self.path,
        keys,
        shared: true,
        now: () => self.now,
      });
      stores.push(store);
      const people = new PersonStore(store, { now: () => self.now });
      opened.set(people, store);
      return people;
    },
    async restart(people) {
      await opened.get(people)?.close();
      return self.open();
    },
  };
  return self;
}

const ALICE: UpstreamGrant = {
  subject: "583231",
  accessToken: "ghu_alice-access-token-1",
  refreshToken: "ghr_alice-refresh-token-1",
  expiresAt: Date.UTC(2026, 11, 10, 8),
  scopes: ["repo", "read:org"],
  claims: { hd: "example.com", email_verified: true, level: 3 },
};
const BOB: UpstreamGrant = {
  subject: "1024025",
  accessToken: "ghu_bob-access-token-1",
  scopes: [],
  claims: {},
};

interface FileRecord {
  kind: string;
  owner: string;
  name: string;
  data: string;
  nonce: string;
}

function records(path: string): FileRecord[] {
  return (JSON.parse(readFileSync(path, "utf8")) as { records: FileRecord[] })
    .records;
}

function edit(path: string, change: (records: FileRecord[]) => void): void {
  const doc = JSON.parse(readFileSync(path, "utf8")) as {
    change: number;
    records: FileRecord[];
  };
  change(doc.records);
  // As another program would: the counter moves, as any writer's does.
  doc.change = Number(readFileSync(`${path}.change`, "utf8")) + 1;
  writeFileSync(path, JSON.stringify(doc));
  writeFileSync(`${path}.change`, `${doc.change}\n`);
}

describe("a person's upstream tokens", () => {
  it("are read back for that person, and for nobody else", async () => {
    const f = fixture();
    const people = await f.open();
    expect(await people.grant(ALICE.subject)).toBeUndefined();
    await people.putGrant(ALICE);
    await people.putGrant(BOB);
    expect(await people.grant(ALICE.subject)).toEqual(ALICE);
    expect(await people.grant(BOB.subject)).toEqual(BOB);
    expect(await people.grant("nobody")).toBeUndefined();
    // After a restart, with the same key.
    const next = await f.restart(people);
    expect(await next.grant(ALICE.subject)).toEqual(ALICE);
  });

  it("leave no token, subject, claim or key in the file", async () => {
    const f = fixture();
    const people = await f.open();
    await people.putGrant(ALICE);
    const signIn = await people.startSignIn({
      subject: ALICE.subject,
      clientId: "https://client.example/metadata.json",
      refreshToken: "refresh-token-of-instant-mcp-1",
      endsAt: f.now + 30 * DAY,
    });
    const { current } = await people.signingKeys();
    const file = readFileSync(f.path, "utf8");
    const secrets = [
      ALICE.subject,
      ALICE.accessToken,
      ALICE.refreshToken ?? "",
      "example.com",
      "client.example",
      "refresh-token-of-instant-mcp-1",
      refreshTokenDigest("refresh-token-of-instant-mcp-1"),
      signIn?.id ?? "",
      String(current.privateJwk.d),
    ];
    for (const secret of secrets) {
      expect(secret).not.toBe("");
      for (const form of [
        secret,
        Buffer.from(secret).toString("base64"),
        Buffer.from(secret).toString("base64url"),
        Buffer.from(secret).toString("hex"),
      ])
        expect(file).not.toContain(form);
    }
    // What a copy does show: how many people, and how many sign-ins each.
    expect(records(f.path).map((r) => r.kind)).toEqual([
      PERSON_KINDS.grant,
      PERSON_KINDS.index,
      PERSON_KINDS.signIn,
      PERSON_KINDS.signingKey,
    ]);
  });

  it("are not read with another key", async () => {
    const f = fixture();
    await (await f.open()).putGrant(ALICE);
    const other = await f.open(keysOf(generateStoreKey()));
    await expect(other.grant(ALICE.subject)).rejects.toMatchObject({
      code: "unknown-key",
    });
    expect(await other.people()).toEqual({ people: [], unreadable: 1 });
    await expect(other.signIn(ALICE.subject, "any")).rejects.toBeInstanceOf(
      StoreError,
    );
  });

  it("do not decrypt under another person's id, or once changed (D-19)", async () => {
    const f = fixture();
    const people = await f.open();
    await people.putGrant(ALICE);
    await people.putGrant(BOB);
    const owners = records(f.path)
      .filter((r) => r.kind === PERSON_KINDS.grant)
      .map((r) => r.owner);
    expect(new Set(owners).size).toBe(2);

    // Bob's record put where Alice's is: Alice would get Bob's tokens.
    const before = readFileSync(f.path, "utf8");
    edit(f.path, (all) => {
      const grants = all.filter((r) => r.kind === PERSON_KINDS.grant);
      const [first, second] = grants as [FileRecord, FileRecord];
      [first.data, second.data] = [second.data, first.data];
      [first.nonce, second.nonce] = [second.nonce, first.nonce];
    });
    for (const grant of [ALICE, BOB])
      await expect(people.grant(grant.subject)).rejects.toMatchObject({
        code: "authentication-failed",
      });

    writeFileSync(f.path, before);
    edit(f.path, (all) => {
      const grant = all.find((r) => r.kind === PERSON_KINDS.grant);
      if (grant !== undefined)
        grant.data =
          (grant.data.startsWith("A") ? "B" : "A") + grant.data.slice(1);
    });
    const failed = await Promise.allSettled([
      people.grant(ALICE.subject),
      people.grant(BOB.subject),
    ]);
    expect(failed.filter((r) => r.status === "rejected")).toHaveLength(1);
    // The message names no subject and no token.
    const reason = failed.find((r) => r.status === "rejected");
    const message = ((reason as PromiseRejectedResult).reason as Error).message;
    for (const grant of [ALICE, BOB]) {
      expect(message).not.toContain(grant.subject);
      expect(message).not.toContain(grant.accessToken);
    }
  });

  it("are listed by subject, with no token", async () => {
    const f = fixture();
    const people = await f.open();
    expect(await people.people()).toEqual({ people: [], unreadable: 0 });
    await people.putGrant(BOB);
    f.now += 60_000;
    await people.putGrant(ALICE);
    await people.startSignIn({
      subject: ALICE.subject,
      clientId: "c",
      refreshToken: "r-1",
      endsAt: f.now + DAY,
    });
    const listed = await people.people();
    expect(listed).toEqual({
      people: [
        {
          subject: BOB.subject,
          signedInAt: f.now - 60_000,
          lastUsedAt: f.now - 60_000,
          signIns: 0,
        },
        {
          subject: ALICE.subject,
          signedInAt: f.now,
          lastUsedAt: f.now,
          signIns: 1,
        },
      ],
      unreadable: 0,
    });
    expect(JSON.stringify(listed)).not.toContain(ALICE.accessToken);

    // A record that was changed is counted, and the others are listed.
    edit(f.path, (all) => {
      const grant = all.find((r) => r.kind === PERSON_KINDS.grant);
      if (grant !== undefined)
        grant.data =
          (grant.data.startsWith("A") ? "B" : "A") + grant.data.slice(1);
    });
    const after = await people.people();
    expect(after.unreadable).toBe(1);
    expect(after.people).toHaveLength(1);
  });

  it("refuse what cannot be a person's tokens, without quoting it", async () => {
    const people = await fixture().open();
    const bad: unknown[] = [
      { ...ALICE, subject: "" },
      { ...ALICE, subject: "x".repeat(513) },
      { ...ALICE, subject: "\ud800" },
      { ...ALICE, subject: 7 },
      { ...ALICE, accessToken: "" },
      { ...ALICE, refreshToken: "" },
      { ...ALICE, expiresAt: -1 },
      { ...ALICE, obtainedAt: 1.5 },
      { ...ALICE, scopes: "repo" },
      { ...ALICE, scopes: [1] },
      { ...ALICE, claims: [] },
      { ...ALICE, claims: { a: { b: 1 } } },
      { ...ALICE, claims: { a: Number.NaN } },
    ];
    for (const grant of bad) {
      const error = await people.putGrant(grant as UpstreamGrant).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(StoreError);
      expect((error as StoreError).code).toBe("invalid-record");
      expect((error as StoreError).message).not.toContain(ALICE.accessToken);
    }
    expect(await people.people()).toEqual({ people: [], unreadable: 0 });
    await expect(people.grant("")).rejects.toMatchObject({
      code: "invalid-record",
    });
  });

  it("keep a claim named like a property of every object as a claim", async () => {
    const people = await fixture().open();
    const claims = JSON.parse(
      '{"__proto__": "x", "hd": "example.com"}',
    ) as Record<string, string>;
    await people.putGrant({ ...BOB, claims });
    const kept = await people.grant(BOB.subject);
    expect(Object.keys(kept?.claims ?? {}).sort()).toEqual(["__proto__", "hd"]);
    expect(({} as Record<string, unknown>)["hd"]).toBeUndefined();
  });
});

describe("removing a person", () => {
  it("is seen by a running server at its next read (D-18)", async () => {
    const f = fixture();
    const server = await f.open();
    await server.putGrant(ALICE);
    await server.putGrant(BOB);
    const signIn = await server.startSignIn({
      subject: ALICE.subject,
      clientId: "c",
      refreshToken: "r-1",
      endsAt: f.now + 30 * DAY,
    });
    const id = signIn?.id ?? "";
    expect(await server.signIn(ALICE.subject, id)).toEqual(signIn);

    const command = await f.open();
    expect(await command.removePerson(ALICE.subject)).toEqual({
      grant: ALICE,
      signIns: 1,
    });

    // The access token has time left; the request is refused all the same.
    expect(await server.signIn(ALICE.subject, id)).toBeUndefined();
    expect(await server.grant(ALICE.subject)).toBeUndefined();
    expect(
      await server.rotateRefreshToken({
        subject: ALICE.subject,
        id,
        presented: "r-1",
        next: "r-2",
        endsAt: f.now + 30 * DAY,
      }),
    ).toBe("unknown");
    expect(await server.grant(BOB.subject)).toEqual(BOB);
    expect(await command.removePerson(ALICE.subject)).toBeUndefined();
    expect(await command.removePerson("nobody")).toBeUndefined();
    // No trace is left in the file.
    expect(records(f.path).map((r) => r.kind)).toEqual([
      PERSON_KINDS.grant,
      PERSON_KINDS.index,
    ]);
  });

  it("is not undone by a renewal that was in flight", async () => {
    const f = fixture();
    const server = await f.open();
    await server.putGrant(ALICE);
    // The server has read the tokens and is asking the provider for new ones.
    const previous = await server.grant(ALICE.subject);
    const command = await f.open();
    await command.removePerson(ALICE.subject);
    const next = { ...ALICE, accessToken: "ghu_new", refreshToken: "ghr_new" };
    expect(await server.renewGrant(previous ?? ALICE, next)).toBe("removed");
    expect(await server.grant(ALICE.subject)).toBeUndefined();
    expect(records(f.path).map((r) => r.kind)).toEqual([PERSON_KINDS.index]);
  });

  it("does not let an old renewal replace a new sign-in's tokens", async () => {
    const f = fixture();
    const server = await f.open();
    await server.putGrant(ALICE);
    const next = { ...ALICE, accessToken: "ghu_2", refreshToken: "ghr_2" };
    expect(await server.renewGrant(ALICE, next)).toBe("stored");
    expect(await server.grant(ALICE.subject)).toEqual(next);
    // A second call that also held the first tokens: already renewed.
    expect(
      await server.renewGrant(ALICE, { ...ALICE, accessToken: "ghu_3" }),
    ).toBe("superseded");
    expect(await server.grant(ALICE.subject)).toEqual(next);
    await expect(
      server.renewGrant(next, { ...next, subject: BOB.subject }),
    ).rejects.toMatchObject({ code: "invalid-record" });
  });

  it("removes a person whose record no longer decrypts", async () => {
    const f = fixture();
    const people = await f.open();
    await people.putGrant(ALICE);
    edit(f.path, (all) => {
      const grant = all.find((r) => r.kind === PERSON_KINDS.grant);
      if (grant !== undefined)
        grant.data =
          (grant.data.startsWith("A") ? "B" : "A") + grant.data.slice(1);
    });
    expect(await people.removePerson(ALICE.subject)).toEqual({ signIns: 0 });
    expect(await people.people()).toEqual({ people: [], unreadable: 0 });
  });
});

// specs/184-upstream-client: what the `person` credential needs of the store.
describe("a grant the provider ended", () => {
  it("is deleted with the person's sign-ins, and nobody else's", async () => {
    const f = fixture();
    const people = await f.open();
    await people.putGrant(ALICE);
    await people.putGrant(BOB);
    const hers = await people.startSignIn({
      subject: ALICE.subject,
      clientId: "client",
      refreshToken: "refresh-1",
      endsAt: f.now + DAY,
    });
    const his = await people.startSignIn({
      subject: BOB.subject,
      clientId: "client",
      refreshToken: "refresh-2",
      endsAt: f.now + DAY,
    });
    expect(await people.endGrant(ALICE)).toBe("ended");
    expect(await people.grant(ALICE.subject)).toBeUndefined();
    expect(await people.signIn(ALICE.subject, hers?.id ?? "")).toBeUndefined();
    expect(await people.signIn(BOB.subject, his?.id ?? "")).toEqual(his);
    // Seen by another process at its next read.
    expect(await (await f.open()).grant(ALICE.subject)).toBeUndefined();
    expect(
      records(f.path)
        .map((r) => r.kind)
        .sort(),
    ).toEqual([PERSON_KINDS.grant, PERSON_KINDS.index, PERSON_KINDS.signIn]);
  });

  it("leaves the tokens and sign-ins of a person who signed in again meanwhile", async () => {
    const f = fixture();
    const people = await f.open();
    await people.putGrant(ALICE);
    // A new sign-in, by another process, while the provider was refusing
    // the refresh token of the old one.
    const again = { ...ALICE, accessToken: "ghu_2", refreshToken: "ghr_2" };
    await (await f.open()).putGrant(again);
    const made = await people.startSignIn({
      subject: ALICE.subject,
      clientId: "client",
      refreshToken: "refresh-1",
      endsAt: f.now + DAY,
    });
    expect(await people.endGrant(ALICE)).toBe("superseded");
    expect(await people.grant(ALICE.subject)).toEqual(again);
    expect(await people.signIn(ALICE.subject, made?.id ?? "")).toEqual(made);
    // The same access token with another refresh token is another grant.
    expect(await people.endGrant({ ...again, refreshToken: "ghr_other" })).toBe(
      "superseded",
    );
  });

  it("says so when nothing of the person is kept, in a store with people and in an empty one", async () => {
    const f = fixture();
    const people = await f.open();
    expect(await people.endGrant(ALICE)).toBe("removed");
    await people.putGrant(BOB);
    expect(await people.endGrant(ALICE)).toBe("removed");
    await expect(
      people.endGrant({ ...ALICE, subject: "" }),
    ).rejects.toMatchObject({ code: "invalid-record" });
  });
});

describe("when a token was obtained", () => {
  it("is kept with it, and a record without it is read as before", async () => {
    const f = fixture();
    const people = await f.open();
    const timed = { ...ALICE, obtainedAt: Date.UTC(2026, 11, 10) };
    await people.putGrant(timed);
    expect(await (await f.restart(people)).grant(ALICE.subject)).toEqual(timed);
    const server = await f.open();
    await server.putGrant(ALICE);
    expect(await server.grant(ALICE.subject)).toEqual(ALICE);
    expect(await server.grant(ALICE.subject)).not.toHaveProperty("obtainedAt");
  });
});

describe("a sign-in", () => {
  async function signedIn(f: Fixture) {
    const people = await f.open();
    await people.putGrant(ALICE);
    const signIn = await people.startSignIn({
      subject: ALICE.subject,
      clientId: "https://client.example/metadata.json",
      refreshToken: "r-1",
      endsAt: f.now + 30 * DAY,
    });
    if (signIn === undefined) throw new Error("no sign-in");
    const rotate = (
      on: PersonStore,
      presented: string,
      next: string,
      id = signIn.id,
    ) =>
      on.rotateRefreshToken({
        subject: ALICE.subject,
        id,
        presented,
        next,
        endsAt: f.now + 30 * DAY,
      });
    return { people, signIn, rotate };
  }

  it("is not recorded for a person with no tokens stored", async () => {
    const f = fixture();
    const people = await f.open();
    const input = {
      subject: ALICE.subject,
      clientId: "c",
      refreshToken: "r-1",
      endsAt: f.now + DAY,
    };
    expect(await people.startSignIn(input)).toBeUndefined();
    await people.putGrant(BOB);
    expect(await people.startSignIn(input)).toBeUndefined();
    for (const bad of [
      { ...input, clientId: "" },
      { ...input, refreshToken: "" },
      { ...input, endsAt: -1 },
    ])
      await expect(people.startSignIn(bad)).rejects.toMatchObject({
        code: "invalid-record",
      });
  });

  it("is known by its id and its person only", async () => {
    const f = fixture();
    const { people, signIn } = await signedIn(f);
    expect(signIn).toEqual({
      id: signIn.id,
      subject: ALICE.subject,
      clientId: "https://client.example/metadata.json",
      endsAt: f.now + 30 * DAY,
    });
    await people.putGrant(BOB);
    expect(await people.signIn(ALICE.subject, signIn.id)).toEqual(signIn);
    expect(await people.signIn(BOB.subject, signIn.id)).toBeUndefined();
    expect(await people.signIn(ALICE.subject, "other")).toBeUndefined();
    expect(await people.signIn(ALICE.subject, "")).toBeUndefined();
  });

  it("gives a new refresh token for the current one, once", async () => {
    const f = fixture();
    const { people, signIn, rotate } = await signedIn(f);
    expect(await rotate(people, "never-issued", "x")).toBe("unknown");
    expect(await rotate(people, "r-1", "r-2", "other-id")).toBe("unknown");
    expect(await rotate(people, "r-1", "r-2")).toBe("rotated");
    expect(await rotate(people, "r-2", "r-3")).toBe("rotated");
    expect(await people.signIn(ALICE.subject, signIn.id)).toEqual(signIn);
    await expect(rotate(people, "r-3", "")).rejects.toMatchObject({
      code: "invalid-record",
    });
  });

  it("lets one of two requests with the same token through", async () => {
    const f = fixture();
    const { people, signIn, rotate } = await signedIn(f);
    const other = await f.open();
    const outcomes = await Promise.all([
      rotate(people, "r-1", "r-2a"),
      rotate(other, "r-1", "r-2b"),
    ]);
    // The second finds the token spent, which ends the sign-in.
    expect(outcomes.sort()).toEqual(["replayed", "rotated"]);
    expect(await people.signIn(ALICE.subject, signIn.id)).toBeUndefined();
  });

  for (const first of ["the client", "the thief"] as const) {
    it(`ends when a spent token is used again after a restart, ${first} having used it first (D-13)`, async () => {
      const f = fixture();
      const { people, signIn, rotate } = await signedIn(f);
      // Both hold r-1. One uses it.
      expect(await rotate(people, "r-1", `r-2-of-${first}`)).toBe("rotated");
      const restarted = await f.restart(people);
      expect(await restarted.signIn(ALICE.subject, signIn.id)).toEqual(signIn);
      // The other uses it after the server came back.
      expect(await rotate(restarted, "r-1", "r-2-of-the-other")).toBe(
        "replayed",
      );
      // Whoever got the new token has nothing now: not the refresh token,
      // and not the access tokens of the sign-in.
      expect(await rotate(restarted, `r-2-of-${first}`, "r-3")).toBe("unknown");
      expect(await restarted.signIn(ALICE.subject, signIn.id)).toBeUndefined();
      // The person's upstream tokens stay: they sign in again.
      expect(await restarted.grant(ALICE.subject)).toEqual(ALICE);
    });
  }

  it("ends at its time, and a spent token is forgotten at its own", async () => {
    const f = fixture();
    const { people, signIn, rotate } = await signedIn(f);
    f.now += 10 * DAY;
    expect(await rotate(people, "r-1", "r-2")).toBe("rotated");
    // r-1 is remembered for 30 days from when it was spent.
    f.now += 29 * DAY;
    expect(await rotate(people, "r-2", "r-3")).toBe("rotated");
    f.now += 2 * DAY;
    // 31 days after r-1 was spent: unknown, and the sign-in goes on.
    expect(await rotate(people, "r-1", "x")).toBe("unknown");
    expect(await rotate(people, "r-2", "x")).toBe("replayed");

    const again = await signedIn(f);
    f.now += 30 * DAY;
    expect(
      await again.people.signIn(ALICE.subject, again.signIn.id),
    ).toBeUndefined();
    expect(await again.rotate(again.people, "r-1", "r-2")).toBe("unknown");
    expect(signIn.id).not.toBe(again.signIn.id);
  });

  it("ends when its person's tokens are gone, and when it is ended", async () => {
    const f = fixture();
    const { people, signIn, rotate } = await signedIn(f);
    expect(await people.endSignIn(ALICE.subject, "other")).toBe(false);
    expect(await people.endSignIn(ALICE.subject, "")).toBe(false);
    expect(await people.endSignIn(ALICE.subject, signIn.id)).toBe(true);
    expect(await people.signIn(ALICE.subject, signIn.id)).toBeUndefined();
    expect(await rotate(people, "r-1", "r-2")).toBe("unknown");

    // The tokens deleted by something that is not `removePerson`.
    const next = await signedIn(f);
    edit(f.path, (all) => {
      all.splice(
        all.findIndex((r) => r.kind === PERSON_KINDS.grant),
        1,
      );
    });
    expect(
      await next.people.signIn(ALICE.subject, next.signIn.id),
    ).toBeUndefined();
    expect(await next.rotate(next.people, "r-1", "r-2")).toBe("ended");
    expect(records(f.path).map((r) => r.kind)).toEqual([PERSON_KINDS.index]);
  });

  it("ends before it would forget a spent token", async () => {
    const f = fixture();
    const { people, signIn, rotate } = await signedIn(f);
    for (let i = 1; i <= MAX_SPENT_TOKENS; i += 1)
      expect(await rotate(people, `r-${i}`, `r-${i + 1}`)).toBe("rotated");
    // The first one spent is still known.
    const check = await f.open();
    expect(await check.signIn(ALICE.subject, signIn.id)).toEqual(signIn);
    expect(
      await rotate(people, `r-${MAX_SPENT_TOKENS + 1}`, "one-too-many"),
    ).toBe("ended");
    expect(await people.signIn(ALICE.subject, signIn.id)).toBeUndefined();
  }, 120_000);
});

describe("the signing key", () => {
  it("is made once, and is the same after a restart", async () => {
    const f = fixture();
    const people = await f.open();
    const { current, published } = await people.signingKeys();
    expect(published).toEqual([current]);
    expect(current.alg).toBe("ES256");
    expect(current.publicJwk.d).toBeUndefined();
    expect(current.privateJwk.d).toEqual(expect.any(String));
    // It signs, and its public half verifies.
    const signature = createSign("SHA256")
      .update("claims")
      .sign({ key: current.privateJwk, format: "jwk" });
    expect(
      createVerify("SHA256")
        .update("claims")
        .verify(
          createPublicKey({ key: current.publicJwk, format: "jwk" }),
          signature,
        ),
    ).toBe(true);

    const other = await f.open();
    expect(await other.signingKeys()).toEqual({ current, published });
    expect((await (await f.restart(people)).signingKeys()).current).toEqual(
      current,
    );
  });

  it("is replaced, and the old one is published until its tokens have expired", async () => {
    const f = fixture();
    const server = await f.open();
    const { current: old } = await server.signingKeys();
    const command = await f.open();
    const withdrawAt = f.now + 15 * 60_000;
    const rotation = await command.rotateSigningKey(withdrawAt);
    expect(rotation.withdrawn).toBe(0);
    expect(rotation.kept).toEqual([{ ...old, withdrawAt }]);
    expect(rotation.current.kid).not.toBe(old.kid);

    // The running server signs with the new key and still checks the old.
    const during = await server.signingKeys();
    expect(during.current).toEqual(rotation.current);
    expect(during.published.map((k) => k.kid)).toEqual([
      old.kid,
      rotation.current.kid,
    ]);
    // A second rotation does not give the first old key more time.
    f.now += 60_000;
    const second = await command.rotateSigningKey(f.now + 15 * 60_000);
    expect(second.kept.map((k) => k.withdrawAt)).toEqual([
      withdrawAt,
      f.now + 15 * 60_000,
    ]);

    f.now = withdrawAt;
    const after = await server.signingKeys();
    expect(after.published.map((k) => k.kid)).toEqual([
      rotation.current.kid,
      second.current.kid,
    ]);
    // Withdrawn is remembered across a restart: it is not in the store.
    const restarted = await f.restart(server);
    expect(
      (await restarted.signingKeys()).published.map((k) => k.kid),
    ).not.toContain(old.kid);
  });

  it("is withdrawn at once when asked", async () => {
    const f = fixture();
    const server = await f.open();
    const { current: old } = await server.signingKeys();
    const command = await f.open();
    await command.rotateSigningKey(f.now + 15 * 60_000);
    const now = await command.rotateSigningKey(f.now);
    expect(now.withdrawn).toBe(2);
    expect(now.kept).toEqual([]);
    expect(await server.signingKeys()).toEqual({
      current: now.current,
      published: [now.current],
    });
    expect(readFileSync(f.path, "utf8")).not.toContain(old.kid);
    await expect(command.rotateSigningKey(-1)).rejects.toMatchObject({
      code: "invalid-record",
    });
  });

  it("is made by rotating when there was none", async () => {
    const people = await fixture().open();
    const rotation = await people.rotateSigningKey(0);
    expect(rotation).toMatchObject({ kept: [], withdrawn: 0 });
    expect((await people.signingKeys()).current).toEqual(rotation.current);
  });

  it("is refused when its record is not a key", async () => {
    const f = fixture();
    const people = await f.open();
    const { current } = await people.signingKeys();
    const store = await FileSecretStore.open({
      path: f.path,
      keys: f.keys,
      shared: true,
      // The fixture's clock: by the real one, a record made to end a day
      // after the fixture's date has ended, and is not listed.
      now: () => f.now,
    });
    stores.push(store);
    const record = {
      kind: PERSON_KINDS.signingKey,
      owner: "",
      name: current.kid,
    };
    for (const value of [
      "not json",
      "[]",
      JSON.stringify({ v: 2 }),
      JSON.stringify({ v: 1, ...current, kid: "another" }),
      JSON.stringify({ v: 1, ...current, alg: "none" }),
    ]) {
      await store.put(record, value);
      const error = await people.signingKeys().then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(StoreError);
      expect((error as StoreError).code).toBe("damaged");
      expect((error as StoreError).message).not.toContain(
        String(current.privateJwk.d),
      );
    }
  });
});

describe("a record that is not what this version writes", () => {
  it("is refused, for a person and for a sign-in", async () => {
    const f = fixture();
    const people = await f.open();
    await people.putGrant(ALICE);
    const signIn = await people.startSignIn({
      subject: ALICE.subject,
      clientId: "c",
      refreshToken: "r-1",
      endsAt: f.now + DAY,
    });
    const store = await FileSecretStore.open({
      path: f.path,
      keys: f.keys,
      shared: true,
      // The fixture's clock: by the real one, a record made to end a day
      // after the fixture's date has ended, and is not listed.
      now: () => f.now,
    });
    stores.push(store);
    const all = await store.list();
    const grant = all.find((r) => r.kind === PERSON_KINDS.grant);
    const session = all.find((r) => r.kind === PERSON_KINDS.signIn);
    if (grant === undefined || session === undefined || signIn === undefined)
      throw new Error("no records");
    const good = (await store.get(session)) ?? "";
    for (const value of [
      "not json",
      JSON.stringify({ v: 2 }),
      JSON.stringify({ ...(JSON.parse(good) as object), subject: "other" }),
      JSON.stringify({ ...(JSON.parse(good) as object), spent: "AAAA" }),
    ]) {
      await store.put(session, value, { expiresAt: f.now + DAY });
      await expect(
        people.signIn(ALICE.subject, signIn.id),
      ).rejects.toMatchObject({ code: "damaged" });
    }
    for (const value of [
      "not json",
      JSON.stringify({ v: 2 }),
      JSON.stringify({ v: 1, ...ALICE, accessToken: 5 }),
      // A value of one person, written under another by someone with the key.
      JSON.stringify({ v: 1, ...BOB }),
    ]) {
      await store.put(grant, value);
      const error = await people.grant(ALICE.subject).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect((error as StoreError).code).toBe("damaged");
      expect((error as StoreError).message).not.toContain(BOB.accessToken);
    }
  });
});

describe("a sign-in found by its id (specs/185-authorization-server)", () => {
  const DAY = 86_400_000;

  async function signedIn(f: Fixture) {
    const people = await f.open();
    await people.putGrant(ALICE);
    await people.putGrant(BOB);
    const mine = await people.startSignIn({
      subject: ALICE.subject,
      clientId: "client-a",
      refreshToken: "first-token",
      endsAt: f.now + DAY,
    });
    const other = await people.startSignIn({
      subject: BOB.subject,
      clientId: "client-b",
      refreshToken: "bobs-token",
      endsAt: f.now + DAY,
    });
    if (mine === undefined || other === undefined)
      throw new Error("no sign-in");
    return { people, mine, other };
  }

  it("is found without knowing whose it is, while the person's tokens are stored", async () => {
    const f = fixture();
    const { people, mine, other } = await signedIn(f);
    expect(await people.findSignIn(mine.id)).toEqual(mine);
    expect(await people.findSignIn(other.id)).toEqual(other);
    for (const id of ["", "unknown", `${mine.id}x`])
      expect(await people.findSignIn(id)).toBeUndefined();
    expect(await people.findSignIn(7 as unknown as string)).toBeUndefined();
    // A store nothing was written to has nothing to find.
    const empty = await fixture().open();
    expect(await empty.findSignIn(mine.id)).toBeUndefined();
    expect(await empty.endSignInById(mine.id)).toBe(false);
    expect(await empty.publishedKeys()).toBeUndefined();

    // A command beside the server removes the person.
    const command = await f.open();
    await command.removePerson(ALICE.subject);
    expect(await people.findSignIn(mine.id)).toBeUndefined();
    expect(await people.refreshToken(mine.id, "first-token")).toBeUndefined();
    expect(await people.findSignIn(other.id)).toEqual(other);
  });

  it("says whether a refresh token is the current one, a spent one, or neither, and changes nothing", async () => {
    const f = fixture();
    const { people, mine } = await signedIn(f);
    expect(await people.refreshToken(mine.id, "first-token")).toEqual({
      signIn: mine,
      state: "current",
    });
    expect(await people.refreshToken(mine.id, "bobs-token")).toBeUndefined();
    expect(await people.refreshToken(mine.id, "")).toBeUndefined();
    expect(
      await people.refreshToken(mine.id, 7 as unknown as string),
    ).toBeUndefined();
    expect(await people.refreshToken("unknown", "first-token")).toBeUndefined();

    expect(
      await people.rotateRefreshToken({
        subject: ALICE.subject,
        id: mine.id,
        presented: "first-token",
        next: "second-token",
        endsAt: f.now + 2 * DAY,
      }),
    ).toBe("rotated");
    const spent = await people.refreshToken(mine.id, "first-token");
    expect(spent?.state).toBe("spent");
    expect(spent?.signIn.endsAt).toBe(f.now + 2 * DAY);
    expect((await people.refreshToken(mine.id, "second-token"))?.state).toBe(
      "current",
    );
    // Asking is not using: the sign-in still stands.
    expect(await people.findSignIn(mine.id)).toBeDefined();
    // And after a restart.
    const again = await f.restart(people);
    expect((await again.refreshToken(mine.id, "first-token"))?.state).toBe(
      "spent",
    );
  });

  it("is ended by its id, once", async () => {
    const f = fixture();
    const { people, mine, other } = await signedIn(f);
    expect(await people.endSignInById(mine.id)).toBe(true);
    expect(await people.endSignInById(mine.id)).toBe(false);
    expect(await people.endSignInById("")).toBe(false);
    expect(await people.findSignIn(mine.id)).toBeUndefined();
    expect(await people.signIn(ALICE.subject, mine.id)).toBeUndefined();
    expect(await people.findSignIn(other.id)).toEqual(other);
    // The person's tokens are not a sign-in's to end.
    expect(await people.grant(ALICE.subject)).toEqual(ALICE);
  });

  it("is refused when its record was moved under another person", async () => {
    const f = fixture();
    const { people, mine, other } = await signedIn(f);
    // Bob's record takes the owner of Alice's, and the other way around.
    edit(f.path, (all) => {
      const signIns = all.filter((r) => r.kind === "auth.sign-in");
      const [a, b] = signIns;
      if (a === undefined || b === undefined) throw new Error("two sign-ins");
      [a.owner, b.owner] = [b.owner, a.owner];
    });
    for (const id of [mine.id, other.id])
      await expect(people.findSignIn(id)).rejects.toThrow(StoreError);
  });
});

describe("the keys as they are published now", () => {
  it("are read without making one, and follow a rotation by a command", async () => {
    const f = fixture();
    const server = await f.open();
    expect(await server.publishedKeys()).toBeUndefined();
    const made = await server.signingKeys();
    expect(await server.publishedKeys()).toEqual(made);

    const command = await f.open();
    const rotated = await command.rotateSigningKey(f.now + 60_000);
    const seen = await server.publishedKeys();
    expect(seen?.current.kid).toBe(rotated.current.kid);
    expect(seen?.published.map((key) => key.kid).sort()).toEqual(
      [made.current.kid, rotated.current.kid].sort(),
    );
    await command.rotateSigningKey(f.now);
    expect(
      (await server.publishedKeys())?.published.map((key) => key.kid),
    ).not.toContain(made.current.kid);
  });
});
