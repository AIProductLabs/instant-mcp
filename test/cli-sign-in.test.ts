// `instant-mcp serve` with `server.auth.type: upstream`
// (specs/185-authorization-server): the whole of per-person sign-in, from a
// configuration file to a tool call the API answers as the person. `serve`
// runs in this process; the `auth` commands run as separate processes, the
// built CLI, beside it. The upstream provider, the browser and the client
// are scripted; nothing leaves the machine.
import { execFile } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { decodeProtectedHeader } from "jose";
import { afterEach, describe, expect, it, vi } from "vitest";
import { run, type CliIo } from "../src/cli/run.js";
import { generateStoreKey } from "../src/store/index.js";
import { textOf } from "./executor/helpers.js";
import {
  Browser,
  codeOf,
  csrfOf,
  PUBLIC_ORIGIN,
  PUBLIC_URL,
  REGISTERED_CLIENT,
  REGISTERED_REDIRECT,
  TestClient,
  tokensOf,
  type Tokens,
} from "./helpers/sign-in.js";
import {
  startUpstreamProvider,
  type TestPerson,
  type TestUpstreamProvider,
} from "./helpers/upstream-provider.js";

const ROOT = resolve(__dirname, "..");
const CLI = join(ROOT, "dist/cli/main.js");
const PETSTORE = join(ROOT, "test/openapi/fixtures/petstore.yaml");
const execute = promisify(execFile);
const posix = process.platform !== "win32";

const dirs: string[] = [];
const stops: AbortController[] = [];
const exits: Promise<number>[] = [];
const providers: TestUpstreamProvider[] = [];

afterEach(async () => {
  vi.useRealTimers();
  for (const stop of stops.splice(0)) stop.abort();
  await Promise.all(exits.splice(0));
  await Promise.all(providers.splice(0).map((p) => p.close()));
  for (const dir of dirs.splice(0)) {
    if (posix) chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
});

function capture(): CliIo & { out: string; err: string } {
  const io = {
    out: "",
    err: "",
    stdout: (text: string) => void (io.out += text),
    stderr: (text: string) => void (io.err += text),
  };
  return io;
}

interface Deployment {
  readonly provider: TestUpstreamProvider;
  readonly config: string;
  readonly env: Record<string, string>;
}

async function deployment(
  allow = ["      anyone: true"],
  more: string[] = [],
): Promise<Deployment> {
  const provider = await startUpstreamProvider();
  providers.push(provider);
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-cli-sign-in-"));
  dirs.push(dir);
  const config = join(dir, "instant-mcp.yaml");
  writeFileSync(
    config,
    [
      "version: 1",
      "api:",
      `  openapi: ${JSON.stringify(PETSTORE)}`,
      `  baseUrl: ${provider.apiUrl}`,
      "operations:",
      "  listPets: {}",
      "credentials:",
      "  type: person",
      "http:",
      "  allowPrivateNetwork: true",
      "server:",
      "  transport: http",
      "  port: 0",
      "  auth:",
      "    type: upstream",
      `    publicUrl: ${PUBLIC_URL}`,
      "    provider:",
      "      name: Test Provider",
      `      authorizationEndpoint: ${provider.origin}/authorize`,
      `      tokenEndpoint: ${provider.origin}/token`,
      `      revocationEndpoint: ${provider.origin}/revoke`,
      `      clientId: ${provider.clientId}`,
      "      clientSecretEnv: UPSTREAM_CLIENT_SECRET",
      "      scopes: [read]",
      "      identity:",
      `        endpoint: ${provider.origin}/me`,
      "        subject: id",
      "    allow:",
      ...allow,
      "    clients:",
      "      registered:",
      `        - clientId: ${REGISTERED_CLIENT}`,
      "          name: Registered Client",
      `          redirectUris: [${REGISTERED_REDIRECT}]`,
      ...more,
      "    allowPrivateNetwork: true",
      "store:",
      "  path: ./people.db",
      "  keyEnv: STORE_KEY",
      "",
    ].join("\n"),
  );
  return {
    provider,
    config,
    env: { ...provider.env, STORE_KEY: generateStoreKey() },
  };
}

/** `instant-mcp serve`, in this process, until `stop`. */
async function serve(d: Deployment) {
  const io = capture();
  const stop = new AbortController();
  stops.push(stop);
  const exit = run(["serve", "--config", d.config], io, {
    env: d.env,
    signal: stop.signal,
  });
  exits.push(exit);
  const listening = /over http at (\S+)\n/;
  await expect
    .poll(() => listening.test(io.err) || io.err.includes("cannot"), {
      timeout: 10_000,
    })
    .toBe(true);
  const url = listening.exec(io.err)?.[1];
  if (url === undefined) throw new Error(`serve did not start: ${io.err}`);
  return { io, url, real: new URL(url).origin, stop, exit };
}

/** A person signs in with a browser, and the client gets its tokens. */
async function signIn(
  d: Deployment,
  real: string,
  person: TestPerson,
): Promise<{ tokens: Tokens; client: TestClient }> {
  d.provider.person = person;
  const browser = new Browser(() => real);
  const client = new TestClient(
    () => real,
    REGISTERED_CLIENT,
    REGISTERED_REDIRECT,
  );
  const start = await browser.get(client.authorizeUrl());
  const consent = await browser.get(start.location ?? "");
  const sent = await browser.post(start.location ?? "", {
    csrf: csrfOf(consent),
    decision: "allow",
  });
  const answer = await d.provider.authorize(sent.location ?? "");
  const callback = await browser.get(
    `${PUBLIC_ORIGIN}/oauth/callback?${answer.toString()}`,
  );
  const back = await browser.get(callback.location ?? "");
  return {
    tokens: tokensOf(await client.redeem(codeOf(back) ?? "")),
    client,
  };
}

/** An MCP client that sends the token, as one that signed in does. */
async function connect(url: string, token: string): Promise<Client> {
  const client = new Client({ name: "test", version: "0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  return client;
}

async function listPets(url: string, token: string) {
  const client = await connect(url, token);
  try {
    const result = await client.callTool({ name: "listPets", arguments: {} });
    return {
      isError: result.isError === true,
      text: textOf(result as { content: unknown[] }),
    };
  } finally {
    await client.close();
  }
}

function ping(url: string, token: string): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  });
}

/** An `auth` command as an operator runs it: another process. */
async function command(d: Deployment, ...args: string[]) {
  const { stdout } = await execute(
    process.execPath,
    [CLI, "auth", ...args, "--config", d.config],
    { env: { PATH: process.env["PATH"] ?? "", ...d.env } },
  );
  return stdout;
}

describe("serve with per-person sign-in", () => {
  it("says what it serves, and where a client finds its authorization server", async () => {
    const d = await deployment();
    const { io, url, real } = await serve(d);
    expect(io.err).toContain(
      "callers of /mcp sign in at Test Provider through this server, and each calls the API as themselves",
    );
    expect(io.err).toContain("Run one instance on a store");
    expect(io.err).toContain("server.auth.allow.anyone: everyone");
    expect(io.err).not.toContain(d.provider.clientSecret);

    const refused = await fetch(url, { method: "POST", body: "{}" });
    expect(refused.status).toBe(401);
    expect(refused.headers.get("www-authenticate")).toContain(
      `resource_metadata="${PUBLIC_ORIGIN}/.well-known/oauth-protected-resource/mcp"`,
    );
    const resource = (await (
      await fetch(`${real}/.well-known/oauth-protected-resource/mcp`)
    ).json()) as Record<string, unknown>;
    expect(resource["resource"]).toBe(PUBLIC_URL);
    expect(resource["authorization_servers"]).toEqual([PUBLIC_ORIGIN]);
    const metadata = (await (
      await fetch(`${real}/.well-known/oauth-authorization-server`)
    ).json()) as Record<string, unknown>;
    expect(metadata).toMatchObject({
      issuer: PUBLIC_ORIGIN,
      authorization_endpoint: `${PUBLIC_ORIGIN}/oauth/authorize`,
      token_endpoint: `${PUBLIC_ORIGIN}/oauth/token`,
      client_id_metadata_document_supported: true,
    });
    // Health stays open, and says nothing about people.
    expect((await fetch(`${real}/healthz`)).status).toBe(200);
  });

  it("calls the API as each person, and passes no token through", async () => {
    const d = await deployment();
    const { io, url, real } = await serve(d);
    const alice = await signIn(d, real, { id: 1001 });
    const bob = await signIn(d, real, { id: 1002 });

    const asAlice = await listPets(url, alice.tokens.accessToken);
    expect(asAlice.isError).toBe(false);
    expect(asAlice.text).toContain('"calledAs":"1001"');
    const asBob = await listPets(url, bob.tokens.accessToken);
    expect(asBob.text).toContain('"calledAs":"1002"');
    // The API echoes the credential it was sent: it is redacted, and it is
    // not the token the client holds.
    expect(asAlice.text).not.toContain(alice.tokens.accessToken);
    expect(asAlice.text).not.toMatch(/Bearer [A-Za-z0-9]/);
    for (const request of d.provider.server.requests) {
      const seen = `${request.url} ${request.body} ${JSON.stringify(request.headers)}`;
      for (const tokens of [alice.tokens, bob.tokens]) {
        expect(seen).not.toContain(tokens.accessToken);
        expect(seen).not.toContain(tokens.refreshToken);
      }
    }
    // Each call is logged with the person it was made for.
    const lines = io.err
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines.map((line) => line["subject"])).toEqual(["1001", "1002"]);
    expect(io.err).not.toContain(d.provider.clientSecret);
  });

  it("lets a shared token list the tools and not call them, beside people", async () => {
    const shared = "sign-in-shared-token-0123456789-abcdefg";
    const made = await deployment(undefined, [
      "    tokens:",
      "      env: CI_TOKEN",
    ]);
    const d = { ...made, env: { ...made.env, CI_TOKEN: shared } };
    const { io, url, real } = await serve(d);
    expect(io.err).toContain(
      "1 shared token is accepted too, and can list the tools and not call them\n",
    );
    const script = await connect(url, shared);
    const { tools } = await script.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(["listPets"]);
    await script.close();

    const { tokens } = await signIn(d, real, { id: 1003 });
    expect((await listPets(url, tokens.accessToken)).isError).toBe(false);
    // After a person's call: their credential is not used for the script.
    const asked = d.provider.server.requests.length;
    const refused = await listPets(url, shared);
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("Error (credential-unavailable)");
    expect(d.provider.server.requests).toHaveLength(asked);

    expect((await ping(url, `${shared}x`)).status).toBe(401);
    expect(io.err).not.toContain(shared);
  });

  it("does not start when the variable of its shared token is not set", async () => {
    const d = await deployment(undefined, [
      "    tokens:",
      "      env: CI_TOKEN",
    ]);
    const io = capture();
    expect(await run(["serve", "--config", d.config], io, { env: d.env })).toBe(
      1,
    );
    expect(io.err).toContain("environment variable CI_TOKEN is not set");
  });

  it("renews a person's token at the provider when the API refuses it", async () => {
    const d = await deployment();
    const { url, real } = await serve(d);
    const { tokens } = await signIn(d, real, { id: 2001 });
    expect((await listPets(url, tokens.accessToken)).isError).toBe(false);
    // Every access token the provider issued so far ends, as by expiry.
    for (const request of d.provider.server.requests) {
      const bearer = /^Bearer (.+)$/.exec(
        request.headers.authorization ?? "",
      )?.[1];
      if (bearer !== undefined) d.provider.expire(bearer);
    }
    // A token the provider issued a moment ago is not renewed on the API's
    // word; this one is a minute old.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 61_000 });
    const after = await listPets(url, tokens.accessToken);
    expect(after.text).toContain('"calledAs":"2001"');
    expect(after.isError).toBe(false);

    // And when the provider has ended the grant, the call says to sign in
    // again; the person's own access to this server is over with it.
    d.provider.endGrant(2001);
    const ended = await listPets(url, tokens.accessToken).catch(
      (error: unknown) => ({ isError: true, text: String(error) }),
    );
    expect(ended.isError).toBe(true);
    expect(ended.text).not.toContain("calledAs");
  });

  it("admits only whom the configuration admits", async () => {
    const d = await deployment(['      subjects: ["3001"]']);
    const { io, real } = await serve(d);
    expect(io.err).not.toContain("allow.anyone");
    d.provider.person = { id: 3002 };
    const browser = new Browser(() => real);
    const client = new TestClient(
      () => real,
      REGISTERED_CLIENT,
      REGISTERED_REDIRECT,
    );
    const start = await browser.get(client.authorizeUrl());
    const consent = await browser.get(start.location ?? "");
    const sent = await browser.post(start.location ?? "", {
      csrf: csrfOf(consent),
      decision: "allow",
    });
    const answer = await d.provider.authorize(sent.location ?? "");
    const callback = await browser.get(
      `${PUBLIC_ORIGIN}/oauth/callback?${answer.toString()}`,
    );
    expect(callback.status).toBe(403);
    expect(callback.location).toBeUndefined();
    expect(io.err).toContain(
      'a sign-in was refused: the account with subject "3002" at Test Provider is not admitted',
    );
    // What the provider issued for them was given back.
    expect(d.provider.revoked.length).toBe(1);
    expect(await command(d, "list")).not.toContain("3002");
    const admitted = await signIn(d, real, { id: 3001 });
    expect(
      (await ping(`${real}/mcp`, admitted.tokens.accessToken)).status,
    ).toBe(200);
  });

  it("refuses a person at their next request once `auth remove` was run beside it (D-18)", async () => {
    const d = await deployment();
    const { url, real } = await serve(d);
    const gone = await signIn(d, real, { id: 4001 });
    const kept = await signIn(d, real, { id: 4002 });
    expect((await ping(url, gone.tokens.accessToken)).status).toBe(200);
    expect(await command(d, "list")).toContain("4001");

    expect(await command(d, "remove", "4001")).toContain("4001");

    expect((await ping(url, gone.tokens.accessToken)).status).toBe(401);
    const refreshed = await gone.client.refresh(gone.tokens.refreshToken);
    expect(refreshed.status).toBe(400);
    expect(refreshed.body["access_token"]).toBeUndefined();
    expect((await ping(url, kept.tokens.accessToken)).status).toBe(200);
    expect((await listPets(url, kept.tokens.accessToken)).text).toContain(
      '"calledAs":"4002"',
    );
    // They may sign in again: removal is not a ban.
    const again = await signIn(d, real, { id: 4001 });
    expect((await ping(url, again.tokens.accessToken)).status).toBe(200);
  });

  it("signs with a key `auth rotate-key` made beside it, and refuses the old key's tokens once it is withdrawn", async () => {
    const d = await deployment();
    const { url, real } = await serve(d);
    const before = await signIn(d, real, { id: 5001 });
    const oldKid = decodeProtectedHeader(before.tokens.accessToken).kid;

    await command(d, "rotate-key");
    const renewed = tokensOf(
      await before.client.refresh(before.tokens.refreshToken),
    );
    const newKid = decodeProtectedHeader(renewed.accessToken).kid;
    expect(newKid).not.toBe(oldKid);
    // The old key is still published: its tokens work until they expire.
    expect((await ping(url, before.tokens.accessToken)).status).toBe(200);
    expect((await ping(url, renewed.accessToken)).status).toBe(200);
    const jwks = (await (await fetch(`${real}/oauth/jwks`)).json()) as {
      keys: Record<string, unknown>[];
    };
    expect(jwks.keys.map((key) => key["kid"]).sort()).toEqual(
      [oldKid, newKid].sort(),
    );
    for (const key of jwks.keys) expect(key["d"]).toBeUndefined();

    // A key that leaked is withdrawn at once.
    await command(d, "rotate-key", "--now");
    expect((await ping(url, before.tokens.accessToken)).status).toBe(401);
    expect((await ping(url, renewed.accessToken)).status).toBe(401);
    const last = tokensOf(await before.client.refresh(renewed.refreshToken));
    expect((await ping(url, last.accessToken)).status).toBe(200);
    expect([oldKid, newKid]).not.toContain(
      decodeProtectedHeader(last.accessToken).kid,
    );
  });

  it("keeps every sign-in across a restart, and still ends one whose refresh token comes back", async () => {
    const d = await deployment();
    const first = await serve(d);
    const person = await signIn(d, first.real, { id: 6001 });
    const spent = person.tokens.refreshToken;
    const current = tokensOf(await person.client.refresh(spent));
    first.stop.abort();
    expect(await first.exit).toBe(0);

    const second = await serve(d);
    const client = new TestClient(
      () => second.real,
      REGISTERED_CLIENT,
      REGISTERED_REDIRECT,
    );
    expect((await ping(second.url, current.accessToken)).status).toBe(200);
    expect((await listPets(second.url, current.accessToken)).text).toContain(
      '"calledAs":"6001"',
    );
    const next = tokensOf(await client.refresh(current.refreshToken));
    expect((await ping(second.url, next.accessToken)).status).toBe(200);
    // The token spent before the restart is still known as spent.
    expect((await client.refresh(spent)).status).toBe(400);
    expect((await ping(second.url, next.accessToken)).status).toBe(401);
    expect((await client.refresh(next.refreshToken)).status).toBe(400);
  });
});
