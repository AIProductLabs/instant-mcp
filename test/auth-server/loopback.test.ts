// Where `auth login` receives the answer (specs/316-account-refresh-token,
// "`auth login`" and FR-009): one path, one host, one state, on loopback.
import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import {
  LoopbackError,
  openLoopback,
  type Loopback,
} from "../../src/auth-server/loopback.js";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((l) => l.close()));
});

async function listener(redirectUri?: string): Promise<Loopback> {
  const loopback = await openLoopback(redirectUri);
  open.push(loopback);
  return loopback;
}

/** A request as it is written, with a `Host` of its own. */
function send(
  address: string,
  options: { method?: string; host?: string; path?: string } = {},
): Promise<{ status: number; text: string; headers: unknown }> {
  const url = new URL(address);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: url.hostname.replace(/^\[|\]$/g, ""),
        port: url.port,
        path: options.path ?? `${url.pathname}${url.search}`,
        method: options.method ?? "GET",
        headers: { host: options.host ?? url.host },
      },
      (res) => {
        let text = "";
        res.on("data", (chunk) => (text += String(chunk)));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, text, headers: res.headers }),
        );
      },
    );
    req.on("error", reject);
    req.end();
  });
}

/** Whether a promise has settled by now. */
async function settled(promise: Promise<unknown>): Promise<boolean> {
  const no = Symbol();
  await new Promise((r) => setTimeout(r, 20));
  return (await Promise.race([promise, Promise.resolve(no)])) !== no;
}

/** A port nothing listens on now. */
async function freePort(): Promise<number> {
  const { redirectUri, close } = await openLoopback();
  await close();
  return Number(new URL(redirectUri).port);
}

describe("the listener of auth login", () => {
  it("refuses everything but the answer, and goes on waiting", async () => {
    const loopback = await listener();
    const { redirectUri } = loopback;
    expect(redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/oauth\/callback$/);
    const answer = loopback.answer("right");
    const good = `${redirectUri}?state=right&code=c0de`;
    const { origin, port } = new URL(redirectUri);
    const refused = [
      await send(`${redirectUri}?state=wrong&code=c0de`),
      await send(`${redirectUri}?code=c0de`),
      await send(`${redirectUri}?state=wrong&error=access_denied`),
      await send(`${origin}/other?state=right&code=c0de`),
      await send(`${origin}/`),
      await send(good, { method: "POST" }),
      await send(good, { method: "HEAD" }),
      await send(good, { host: "evil.example.com" }),
      await send(good, { host: `localhost:${port}` }),
      await send(good, {
        path: "//evil.example.com/oauth/callback?state=right&code=c0de",
      }),
    ];
    expect(refused.map(({ status }) => status)).toEqual([
      400, 400, 400, 404, 404, 405, 405, 403, 403, 404,
    ]);
    expect(await settled(answer)).toBe(false);

    const accepted = await send(good);
    expect(accepted.status).toBe(200);
    expect(accepted.headers).toMatchObject({
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'none'",
    });
    expect((await answer).get("code")).toBe("c0de");
    // Nothing of a request is in a page.
    for (const { text } of [accepted, ...refused])
      expect(text).not.toMatch(/c0de|right|wrong|evil/);
  });

  it("accepts nothing before it knows the state", async () => {
    const { redirectUri } = await listener();
    expect((await send(`${redirectUri}?state=&code=c0de`)).status).toBe(400);
    expect((await send(`${redirectUri}?code=c0de`)).status).toBe(400);
  });

  it("holds a pasted address to the same rules", async () => {
    const loopback = await listener();
    const { redirectUri } = loopback;
    const answer = loopback.answer("right");
    const { port } = new URL(redirectUri);
    for (const address of [
      "c0de",
      `http://127.0.0.1:${port}/other?state=right&code=c0de`,
      `http://localhost:${port}/oauth/callback?state=right&code=c0de`,
      `https://127.0.0.1:${port}/oauth/callback?state=right&code=c0de`,
    ])
      expect(loopback.paste(address)).toBe("address");
    expect(loopback.paste(`${redirectUri}?state=wrong&code=c0de`)).toBe(
      "state",
    );
    expect(await settled(answer)).toBe(false);
    expect(
      loopback.paste(`  ${redirectUri}?state=right&code=c0de\n`),
    ).toBeUndefined();
    expect((await answer).get("code")).toBe("c0de");
  });

  it("uses the configured address, on both addresses of localhost", async () => {
    const port = await freePort();
    const redirectUri = `http://localhost:${port}/callback`;
    const loopback = await listener(redirectUri);
    expect(loopback.redirectUri).toBe(redirectUri);
    const answer = loopback.answer("right");
    const host = `localhost:${port}`;
    expect((await send(`http://127.0.0.1:${port}/x`, { host })).status).toBe(
      404,
    );
    // Where the computer has no IPv6 there is no second address.
    const second = await send(
      `http://[::1]:${port}/callback?state=right&code=c0de`,
      { host },
    ).catch((error: NodeJS.ErrnoException) => error);
    if (second instanceof Error) {
      expect(["EADDRNOTAVAIL", "EAFNOSUPPORT", "ENETUNREACH"]).toContain(
        second.code,
      );
      return;
    }
    expect(second.status).toBe(200);
    expect((await answer).get("code")).toBe("c0de");
  });

  it("does not start beside another program that would get the answer", async () => {
    const other = http.createServer();
    const port = await freePort();
    const v6 = await new Promise<boolean>((resolve) => {
      other.once("error", () => resolve(false));
      other.listen(port, "::1", () => resolve(true));
    });
    if (v6) {
      open.push({
        close: () => new Promise((done) => other.close(() => done())),
      });
      await expect(
        openLoopback(`http://localhost:${port}/callback`),
      ).rejects.toThrow(LoopbackError);
      // And it left nothing listening.
      await listener(`http://127.0.0.1:${port}/callback`);
    } else await listener(`http://127.0.0.1:${port}/callback`);
    await expect(
      openLoopback(`http://127.0.0.1:${port}/callback`),
    ).rejects.toMatchObject({
      code: "EADDRINUSE",
      address: `127.0.0.1:${port}`,
    });
  });
});
