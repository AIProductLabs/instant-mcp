import { appendFileSync, mkdtempSync, chmodSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { PersonCredentialProvider } from "../../../src/auth-server/credential.js";
import { PersonStore, type UpstreamGrant } from "../../../src/auth-server/store.js";
import { UpstreamClient } from "../../../src/auth-server/upstream.js";
import { FileSecretStore, generateStoreKey, readStoreKeys } from "../../../src/store/index.js";
import { startUpstreamProvider } from "../../../test/helpers/upstream-provider.js";

const signal = new AbortController().signal;
const say = (...a: unknown[]) => appendFileSync(process.env.OUT!, a.map((x) => typeof x === "string" ? x : JSON.stringify(x)).join(" ") + "\n");
const HOUR = 3600_000;
const ME = "583231";
async function setup(rotate = true) {
  const p = await startUpstreamProvider({ rotate });
  const dir = mkdtempSync(join(tmpdir(), "proto-"));
  const path = join(dir, "s.db");
  const keys = readStoreKeys(["K"], { K: generateStoreKey() });
  const clock = { now: Date.now() };
  const open = async (wrap: (c: UpstreamClient, s: FileSecretStore) => any = (c) => c, wrapStore = (s: PersonStore): any => s) => {
    const raw = await FileSecretStore.open({ path, keys, shared: true, now: () => clock.now });
    const store = new PersonStore(raw, { now: () => clock.now });
    const client = new UpstreamClient(p.auth("http://127.0.0.1:1/"), p.env, { now: () => clock.now });
    const inner = new PersonCredentialProvider({ store: wrapStore(store), upstream: wrap(client, raw), now: () => clock.now });
    // one account: the subject is fixed, whoever calls
    return { raw, store, client, resolve: (subject?: string) => inner.resolve({ signal, ...{ subject: ME } }) , subject: 0};
  };
  return { p, path, dir, keys, clock, open };
}
async function login(s: Awaited<ReturnType<typeof setup>>) {
  // a real loopback listener and a "browser" that follows redirects
  let got!: (q: URLSearchParams) => void;
  const back = new Promise<URLSearchParams>((r) => (got = r));
  const srv = http.createServer((q, r) => { got(new URL(q.url!, "http://x").searchParams); r.end("done"); });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const port = (srv.address() as any).port;
  const client = new UpstreamClient(s.p.auth(`http://127.0.0.1:${port}`), s.p.env);
  const start: any = await client.begin();
  await fetch(start.url);
  const done: any = await client.complete(await back, start);
  srv.close();
  const grant: UpstreamGrant = { subject: done.subject, ...done.tokens, scopes: [], claims: {} };
  return { grant, redirect: client.redirectUri };
}
it("P1 login on loopback, renewal, restart", async () => {
  const s = await setup(); const { grant, redirect } = await login(s);
  const a = await s.open(); await a.store.putGrant(grant);
  s.clock.now += HOUR;
  const c1: any = await a.resolve("someone"); await a.raw.close();
  const b = await s.open(); const c2: any = await b.resolve();
  s.clock.now += HOUR; const c3: any = await b.resolve();
  say("P1", redirect, c1.headers.authorization === c2.headers.authorization, !!c3.headers, "renewals", s.p.tokenRequests("refresh_token").length);
});
it("P2 two processes renew together, rotating", async () => {
  let bad = 0; const outs: string[] = [];
  for (let i = 0; i < 10; i++) {
    const s = await setup(); const { grant } = await login(s);
    const slow = (c: UpstreamClient): any => ({ canRevoke: true, revoke: c.revoke.bind(c), secrets: () => c.secrets(), refresh: async (rt: string) => { const t = await c.refresh(rt); await new Promise((r) => setTimeout(r, "problem" in t ? 0 : 100)); return t; } });
    const a = await s.open(slow), b = await s.open(slow); await a.store.putGrant(grant);
    s.clock.now += HOUR;
    const r: any[] = await Promise.all([a.resolve(), b.resolve()]);
    const left = await a.store.grant(ME);
    if (!left || !s.p.accepts(left.accessToken)) bad++;
    outs.push(r.map((x) => (x.headers ? "token" : x.unavailable)).join("/") + (left ? " kept" : " LOST"));
  }
  say("P2 (100 ms delay)", bad, "of 10 lost the sign-in;", outs);
});
it("P3 lease in the store", async () => {
  let bad = 0, renewals = 0;
  for (let i = 0; i < 10; i++) {
    const s = await setup(); const { grant } = await login(s);
    const LEASE = { kind: "account.lease", owner: "", name: "1" };
    const mk = () => { let store!: PersonStore; let raw!: FileSecretStore;
      return s.open((c, r) => { raw = r; const id = Math.random().toString();
        return { canRevoke: true, revoke: c.revoke.bind(c), secrets: () => c.secrets(),
          refresh: async (rt: string) => {
            for (;;) {
              const g = await raw.transact((tx) => { if (tx.get(LEASE) !== undefined) return "wait"; tx.put(LEASE, id, { expiresAt: Date.now() + 1e9 }); return "go"; });
              const cur = await new PersonStore(raw, { now: () => s.clock.now }).grant(ME);
              if (cur && cur.refreshToken !== rt) { if (g === "go") await raw.delete(LEASE); return { step: "token", problem: "refused", error: "invalid_grant" }; }
              if (g === "go") { const t = await c.refresh(rt); await new Promise((r) => setTimeout(r, 100)); return t; }
              await new Promise((r) => setTimeout(r, 20));
            } } }; },
        (st) => ({ grant: st.grant.bind(st), endGrant: st.endGrant.bind(st), renewGrant: async (p: any, n: any) => { const o = await st.renewGrant(p, n); await raw.delete(LEASE); return o; } })); };
    const a = await mk(), b = await mk(); await a.store.putGrant(grant);
    s.clock.now += HOUR;
    const r: any[] = await Promise.all([a.resolve(), b.resolve()]);
    renewals += s.p.tokenRequests("refresh_token").length;
    if (!r.every((x) => x.headers && s.p.accepts(x.headers.authorization.slice(7)))) bad++;
  }
  say("P3 bad", bad, "renewals", renewals, "in 10 rounds");
});
let n = 0;
it("P4 write fails after the provider rotated", async () => {
  const s = await setup(); const { grant } = await login(s);
  const a = await s.open((c) => ({ canRevoke: false, revoke: c.revoke.bind(c), secrets: () => c.secrets(), refresh: async (rt: string) => { const t = await c.refresh(rt); if (n++ === 0) chmodSync(s.dir, 0o500); return t; } }));
  await a.store.putGrant(grant); s.clock.now += HOUR;
  const r1 = await a.resolve(); chmodSync(s.dir, 0o700); s.clock.now += 6000; const r2 = await a.resolve();
  say("P4 during", r1, "after the disk is back", r2, "kept", !!(await a.store.grant(ME)));
});
it("P5 exclusive store, second server", async () => {
  const s = await setup(); const o = { path: s.path, keys: s.keys };
  await FileSecretStore.open(o); const e: any = await FileSecretStore.open(o).catch((x) => x); say("P5", e.code);
});
it("P6 public client, no identity", async () => {
  const s = await setup();
  const c = new UpstreamClient(s.p.auth(), {}); say("P6", await c.refresh("x"));
  const auth = s.p.auth(undefined, { authorizationEndpoint: undefined } as any);
  say("P6 token endpoint only", await new UpstreamClient(auth, s.p.env).refresh("x"));
});
