// One account's sign-in used by two real processes at once
// (specs/316-account-refresh-token, User Story 1, scenarios 5, 8 and 9):
// Claude Desktop and Claude Code each start a server on the same store. The
// provider refuses a refresh token it replaced, so a second request with
// the same one loses the sign-in.
import { fork, type ChildProcess } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { UpstreamClient } from "../../src/auth-server/upstream.js";
import { LEASE_MS } from "../../src/auth-server/lease.js";
import { generateStoreKey } from "../../src/store/index.js";
import { CAN_DENY_ACCESS } from "../helpers/permissions.js";
import {
  startUpstreamProvider,
  type TestUpstreamProvider,
} from "../helpers/upstream-provider.js";

const ROOT = resolve(__dirname, "../..");
const CHILD = join(ROOT, "test/helpers/account-child.mjs");
const DIST = join(ROOT, "dist");

interface Message {
  readonly answer?: unknown;
  readonly line?: string;
  readonly ready?: true;
  readonly closed?: true;
}

const children: ChildProcess[] = [];
const providers: TestUpstreamProvider[] = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  await Promise.all(providers.splice(0).map((p) => p.close()));
  for (const dir of dirs.splice(0)) {
    chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
});

async function setup() {
  const provider = await startUpstreamProvider();
  providers.push(provider);
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-processes-"));
  dirs.push(dir);
  const client = new UpstreamClient(provider.auth(), provider.env);
  const start = await client.begin();
  if ("problem" in start) throw new Error(JSON.stringify(start));
  const tokens = await client.exchange(
    await provider.authorize(start.url),
    start,
  );
  if ("problem" in tokens) throw new Error(JSON.stringify(tokens));
  const key = generateStoreKey();

  /** Starts a server. `clock`: how far its time is ahead. */
  const server = async (clock = 0) => {
    const child = fork(
      CHILD,
      [
        DIST,
        JSON.stringify({
          path: join(dir, "store.db"),
          provider: provider.auth().provider,
          secret: provider.clientSecret,
          given: tokens.refreshToken,
          clock,
          takeoverWaitMs: 1_500,
          retryMs: 100,
        }),
      ],
      { env: { ...process.env, STORE_KEY: key } },
    );
    children.push(child);
    const lines: string[] = [];
    const waiting: ((message: Message) => void)[] = [];
    child.on("message", (message: Message) => {
      if (message.line !== undefined) lines.push(message.line);
      else waiting.shift()?.(message);
    });
    const next = () =>
      new Promise<Message>((done, failed) => {
        waiting.push(done);
        child.once("exit", () => failed(new Error("the process ended")));
      });
    const ask = (what: string) => {
      const answer = next();
      child.send(what);
      return answer;
    };
    await next();
    return {
      child,
      lines,
      call: async () => (await ask("call")).answer,
      close: () => ask("close"),
    };
  };
  const renewals = () => provider.tokenRequests("refresh_token").length;
  const works = (answer: unknown) =>
    typeof answer === "string" &&
    provider.accepts(answer.replace("Bearer ", ""));
  return { provider, dir, server, renewals, works };
}

async function until(reached: () => boolean): Promise<void> {
  while (!reached()) await new Promise((done) => setTimeout(done, 10));
}

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

describe("two processes on one sign-in", { timeout: 30_000 }, () => {
  it("send one request while the provider is slow, and both calls succeed", async () => {
    const s = await setup();
    const both = await Promise.all([s.server(), s.server()]);
    const release = s.provider.hold();
    const calls = both.map((one) => one.call());
    await until(() => s.renewals() > 0);
    await pause(500);
    release();
    const [a, b] = await Promise.all(calls);
    expect(s.renewals()).toBe(1);
    expect(s.works(a)).toBe(true);
    expect(b).toBe(a);
    await Promise.all(both.map((one) => one.close()));
  });

  it("go on after the one that was renewing is killed", async () => {
    const s = await setup();
    const first = await s.server();
    // The provider is asked, and its answer never comes.
    const release = s.provider.hold();
    s.provider.failNext("temporarily_unavailable", 503);
    first.call().catch(() => undefined);
    await until(() => s.renewals() === 1);
    first.child.kill("SIGKILL");
    release();
    const second = await s.server(LEASE_MS);
    expect(s.works(await second.call())).toBe(true);
    expect(s.renewals()).toBe(2);
    await second.close();
  });

  it.skipIf(!CAN_DENY_ACCESS)(
    "use the tokens of the one that could not store them, once it can",
    async () => {
      const s = await setup();
      const first = await s.server();
      const second = await s.server(LEASE_MS);
      const release = s.provider.hold();
      const call = first.call();
      await until(() => s.renewals() === 1);
      chmodSync(s.dir, 0o500);
      release();
      const token = await call;
      expect(s.works(token)).toBe(true);
      await until(() => first.lines.length > 0);
      expect(first.lines[0]).toMatch(/would lose the sign-in/);

      // The store cannot be written: the other one sends nothing either.
      expect(await second.call()).toEqual({ unavailable: "not-obtained" });
      expect(s.renewals()).toBe(1);

      chmodSync(s.dir, 0o700);
      await until(() => first.lines.length > 1);
      expect(await (await s.server(LEASE_MS)).call()).toBe(token);
      expect(s.renewals()).toBe(1);
      await first.close();
    },
  );
});
