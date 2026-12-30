// Throwaway prototype for specs/315-login-call. Needs `npx tsc -p tsconfig.build.json`,
// and Pi-hole and qBittorrent on loopback: PIHOLE, PIHOLE_PASS, QB, QB_PASS.
import http from "node:http";
import { ApiExecutor, NodeHttpClient } from "../../../dist/executor/index.js";

const settings = {
  timeoutMs: 5000,
  maxResponseBytes: 65536,
  allowPrivateNetwork: true,
};
const client = new NodeHttpClient({ allowPrivateNetwork: true });
const get = (path, method = "GET") => ({
  operationId: "op",
  method,
  pathTemplate: path,
  isWrite: method !== "GET",
  parameters: [],
  security: [],
  warnings: [],
});

/** The login provider, as small as it can be: one login at a time, renewed when refused. */
class Login {
  logins = 0;
  constructor(login, read) {
    Object.assign(this, { login, read });
  }
  async resolve() {
    if (this.held) return this.held;
    this.pending ??= (async () => {
      this.logins++;
      const res = await client.send({
        ...settings,
        method: "POST",
        ...this.login,
      });
      this.status = res.status;
      this.held = res.status < 300 ? this.read(res) : undefined;
      this.pending = undefined;
    })();
    await this.pending;
    return this.held ?? { unavailable: "not-obtained" };
  }
  async invalidate({ refused }) {
    if (this.held === refused) this.held = undefined;
    return "headers" in (await this.resolve());
  }
  secrets() {
    return Object.values({ ...this.held?.headers, ...this.held?.cookies });
  }
}
const json = { "content-type": "application/json" };
const form = { "content-type": "application/x-www-form-urlencoded" };
const enc = (text) => new TextEncoder().encode(text);
const executor = (baseUrl, credentialProvider, httpClient = client) =>
  new ApiExecutor({ baseUrl, http: settings, credentialProvider, httpClient });
const show = (what, ...rest) => console.log(what.padEnd(58), ...rest);
const run = async (ex, op, n = 1) =>
  (await Promise.all(Array.from({ length: n }, () => ex.execute(op, {})))).map(
    (r) => r.status ?? r.errorCode,
  );

// P1: what NodeHttpClient makes of two cookies
{
  const server = http
    .createServer((_q, s) => {
      s.setHeader("set-cookie", [
        "a=1; Expires=Wed, 30 Dec 2026 11:58:41 GMT; Path=/",
        "sid=s3; Path=/",
      ]);
      s.end();
    })
    .listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const res = await client.send({
    ...settings,
    method: "GET",
    headers: {},
    url: new URL(`http://127.0.0.1:${server.address().port}/`),
  });
  show(
    "P1 two Set-Cookie headers arrive as",
    JSON.stringify(res.headers["set-cookie"]),
  );
  server.close();
}

const { PIHOLE, PIHOLE_PASS, QB, QB_PASS } = process.env;
const pihole = (pass) =>
  new Login(
    {
      url: new URL(`${PIHOLE}/api/auth`),
      headers: json,
      body: enc(JSON.stringify({ password: pass })),
    },
    (r) => ({
      headers: {
        "x-ftl-sid": JSON.parse(new TextDecoder().decode(r.body)).session.sid,
      },
    }),
  );
const qb = (pass) =>
  new Login(
    {
      url: new URL(`${QB}/api/v2/auth/login`),
      headers: form,
      body: enc(
        new URLSearchParams({ username: "admin", password: pass }).toString(),
      ),
    },
    (r) => {
      const m = /(QBT_SID_\d+|SID)=([^;]*)/.exec(r.headers["set-cookie"] ?? "");
      return { headers: {}, cookies: { [m[1]]: m[2] } };
    },
  );

// P2: Pi-hole, a token in JSON sent in a header
{
  const p = pihole(PIHOLE_PASS),
    ex = executor(PIHOLE, p),
    op = get("/api/dns/blocking");
  show(
    "P2 Pi-hole, 10 calls at once",
    await run(ex, op, 10),
    "logins:",
    p.logins,
  );
  await client.send({
    ...settings,
    method: "DELETE",
    url: new URL(`${PIHOLE}/api/auth`),
    headers: p.held.headers,
  });
  show(
    "P2 session ended, 10 calls at once",
    await run(ex, op, 10),
    "logins:",
    p.logins,
  );
  await client.send({
    ...settings,
    method: "DELETE",
    url: new URL(`${PIHOLE}/api/auth`),
    headers: p.held.headers,
  });
  show(
    "P2 session ended, a write",
    await run(ex, get("/api/action/flush/logs", "POST")),
    "logins:",
    p.logins,
  );
  show("P2 the next read", await run(ex, op), "logins:", p.logins);
}
// P3: qBittorrent, a cookie; a missing session is a 403
{
  const p = qb(QB_PASS),
    ex = executor(QB, p),
    op = get("/api/v2/app/version");
  show(
    "P3 qBittorrent, 10 calls at once",
    await run(ex, op, 10),
    "logins:",
    p.logins,
    "login status:",
    p.status,
  );
  const end = () =>
    client.send({
      ...settings,
      method: "POST",
      url: new URL(`${QB}/api/v2/auth/logout`),
      headers: {
        cookie: Object.entries(p.held.cookies)
          .map((c) => c.join("="))
          .join("; "),
      },
    });
  await end();
  show(
    "P3 session ended, executor as it is today",
    await run(ex, op),
    "logins:",
    p.logins,
  );
  // The same with a 403 told to the executor as a 401
  const as401 = {
    send: async (r) => {
      const s = await client.send(r);
      return s.status === 403 ? { ...s, status: 401 } : s;
    },
  };
  show(
    "P3 the same, with 403 read as 'not signed in'",
    await run(executor(QB, p, as401), op),
    "logins:",
    p.logins,
  );
}
// P4: a wrong password with the pause of #41, five seconds between requests
{
  const p = qb("wrong"),
    t = Date.now();
  while (p.status !== 403 && Date.now() - t < 50000) {
    await p.resolve();
    if (p.status !== 403) await new Promise((r) => setTimeout(r, 5000));
  }
  show(
    "P4 wrong password every 5 s: banned after",
    `${Math.round((Date.now() - t) / 1000)} s`,
    "logins:",
    p.logins,
  );
  const good = qb(QB_PASS);
  await good.resolve();
  show("P4 then the right password", good.status);
}
