// What the tests of the built-in authorization server share
// (specs/185-authorization-server; specs/136, "Testing"): the server itself
// on the real HTTP transport and the real encrypted store, the offline
// upstream provider, a scripted browser with a cookie jar that enforces what
// a browser enforces, and a scripted MCP client. Everything is on loopback.
//
// The server is configured for `https://mcp.example.test`, as a deployment
// behind a proxy is, and listens on plain http on 127.0.0.1: the browser and
// the client send what is meant for the public address to that listener,
// which is what the proxy does.
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { AuthorizationServer } from "../../src/auth-server/server.js";
import { PersonStore } from "../../src/auth-server/store.js";
import type { UpstreamAuthRef } from "../../src/config/index.js";
import type {
  HttpClient,
  HttpRequest,
  HttpResponse,
} from "../../src/executor/index.js";
import {
  FileSecretStore,
  generateStoreKey,
  readStoreKeys,
} from "../../src/store/index.js";
import { HttpTransportAdapter } from "../../src/transport/index.js";
import {
  startUpstreamProvider,
  type TestPerson,
  type TestUpstreamProvider,
  type UpstreamProviderOptions,
} from "./upstream-provider.js";

export const PUBLIC_ORIGIN = "https://mcp.example.test";
export const PUBLIC_URL = `${PUBLIC_ORIGIN}/mcp`;
/** A client that is listed in `clients.registered`. */
export const REGISTERED_CLIENT = "registered-test-client";
export const REGISTERED_REDIRECT = "https://client.example.test/callback";
/** A client that identifies itself with a metadata document. */
export const DOCUMENT_CLIENT = "https://app.example.test/oauth/client.json";
export const DOCUMENT_REDIRECT = "http://127.0.0.1:33418/callback";

const posix = process.platform !== "win32";

/** One response, as the scripted browser saw it. Redirects are not followed. */
export interface Page {
  readonly status: number;
  readonly headers: Headers;
  /**
   * Where the browser goes next without the person doing anything: the
   * `Location` header of a redirect, or the address a page asks to be
   * refreshed to. Absolute.
   */
  readonly location: string | undefined;
  readonly text: string;
  /** Every `Set-Cookie` header of the response, as sent. */
  readonly setCookies: readonly string[];
}

interface Cookie {
  readonly value: string;
  readonly path: string;
}

/**
 * A browser, as far as these tests need one: it keeps cookies, sends them
 * back to the paths they are for, and does not follow redirects, so that a
 * test sees every step. It refuses what a browser refuses: a `__Host-`
 * cookie without `Secure`, with another `Path` than `/`, or with a
 * `Domain`; and a redirect in answer to a posted form, because every page
 * with a form here has `form-action 'self'`, which a browser applies to
 * each redirect after the form's submission, and each of them ends at
 * another origin (the provider, or the client).
 */
export class Browser {
  readonly jar = new Map<string, Cookie>();
  /** Cookies this browser did not accept. */
  readonly refused: string[] = [];
  readonly #real: () => string;
  readonly #origin: string;

  constructor(real: () => string, origin = PUBLIC_ORIGIN) {
    this.#real = real;
    this.#origin = origin;
  }

  get(url: string): Promise<Page> {
    return this.#send("GET", url);
  }

  post(url: string, form: Record<string, string>): Promise<Page> {
    return this.#send("POST", url, form);
  }

  /** The value of a cookie this browser holds, by the end of its name. */
  cookie(suffix: string): string | undefined {
    for (const [name, cookie] of this.jar)
      if (name.endsWith(suffix)) return cookie.value;
    return undefined;
  }

  async #send(
    method: string,
    url: string,
    form?: Record<string, string>,
  ): Promise<Page> {
    const target = new URL(url, this.#origin);
    if (target.origin !== this.#origin)
      throw new Error(`the browser was sent outside the server: ${url}`);
    const cookie = [...this.jar]
      .filter(([, kept]) => target.pathname.startsWith(kept.path))
      .map(([name, kept]) => `${name}=${kept.value}`)
      .join("; ");
    const response = await fetch(
      `${this.#real()}${target.pathname}${target.search}`,
      {
        method,
        redirect: "manual",
        headers: {
          ...(cookie !== "" && { cookie }),
          ...(form !== undefined && {
            "content-type": "application/x-www-form-urlencoded",
          }),
        },
        ...(form !== undefined && {
          body: new URLSearchParams(form).toString(),
        }),
      },
    );
    const setCookies = response.headers.getSetCookie();
    for (const header of setCookies) this.#store(header);
    const header = response.headers.get("location");
    if (method === "POST" && response.status >= 300 && response.status < 400)
      throw new Error(
        `a browser would stop here: the form at ${target.pathname} was answered with a redirect (${response.status} to ${header ?? "nowhere"}), which the form-action of its page does not allow`,
      );
    const text = await response.text();
    const location = header ?? refreshOf(text);
    return {
      status: response.status,
      headers: response.headers,
      location:
        location === null
          ? undefined
          : new URL(location, this.#origin).toString(),
      text,
      setCookies,
    };
  }

  #store(header: string): void {
    const [pair = "", ...attributes] = header.split(";").map((p) => p.trim());
    const at = pair.indexOf("=");
    const name = pair.slice(0, at);
    const value = pair.slice(at + 1);
    const attribute = (wanted: string) =>
      attributes
        .map((a) => a.split("="))
        .find(([key]) => key?.toLowerCase() === wanted);
    const path = attribute("path")?.[1] ?? "/";
    if (
      // A browser keeps a Secure cookie only for an https page.
      (attribute("secure") !== undefined &&
        !this.#origin.startsWith("https:")) ||
      (name.startsWith("__Host-") &&
        (attribute("secure") === undefined ||
          path !== "/" ||
          attribute("domain") !== undefined))
    ) {
      this.refused.push(header);
      return;
    }
    const maxAge = attribute("max-age")?.[1];
    const expires = attribute("expires")?.[1];
    const gone =
      value === "" ||
      (maxAge !== undefined && Number(maxAge) <= 0) ||
      (expires !== undefined && Date.parse(expires) <= Date.now());
    if (gone) this.jar.delete(name);
    else this.jar.set(name, { value, path });
  }
}

/** The address a page asks the browser to go on to, or null. */
function refreshOf(html: string): string | null {
  const found = /<meta http-equiv="refresh" content="0;url=([^"]*)">/.exec(
    html,
  )?.[1];
  if (found === undefined) return null;
  return found.replace(/&#(\d+);/g, (_all, code: string) =>
    String.fromCharCode(Number(code)),
  );
}

/** The hidden token of a consent page. */
export function csrfOf(page: Page): string {
  const found = /name="csrf" value="([^"]+)"/.exec(page.text)?.[1];
  if (found === undefined) throw new Error("the page has no consent form");
  return found;
}

export interface TokenAnswer {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

/** An MCP client, as far as signing in goes: PKCE, a state, the token endpoint. */
export class TestClient {
  readonly verifier = randomBytes(32).toString("base64url");
  readonly state = randomBytes(8).toString("hex");
  readonly #real: () => string;

  constructor(
    real: () => string,
    readonly id: string,
    readonly redirectUri: string,
    /** The server's URL, when it is not {@link PUBLIC_URL}. */
    readonly publicUrl: string = PUBLIC_URL,
  ) {
    this.#real = real;
  }

  get challenge(): string {
    return createHash("sha256").update(this.verifier).digest("base64url");
  }

  /** The authorization request; `change` replaces parameters, `null` removes one. */
  authorizeUrl(change: Record<string, string | null> = {}): string {
    const query = new URLSearchParams({
      response_type: "code",
      client_id: this.id,
      redirect_uri: this.redirectUri,
      code_challenge: this.challenge,
      code_challenge_method: "S256",
      state: this.state,
      resource: this.publicUrl,
    });
    for (const [name, value] of Object.entries(change)) {
      if (value === null) query.delete(name);
      else query.set(name, value);
    }
    return `${new URL(this.publicUrl).origin}/oauth/authorize?${query.toString()}`;
  }

  async token(form: Record<string, string>): Promise<TokenAnswer> {
    const response = await fetch(`${this.#real()}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
    });
    const text = await response.text();
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      body = { text };
    }
    return { status: response.status, body };
  }

  redeem(
    code: string,
    change: Record<string, string> = {},
  ): Promise<TokenAnswer> {
    return this.token({
      grant_type: "authorization_code",
      code,
      client_id: this.id,
      redirect_uri: this.redirectUri,
      code_verifier: this.verifier,
      ...change,
    });
  }

  refresh(refreshToken: string): Promise<TokenAnswer> {
    return this.token({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: this.id,
    });
  }
}

/** The tokens of a completed sign-in. */
export interface Tokens {
  readonly accessToken: string;
  readonly refreshToken: string;
}

export function tokensOf(answer: TokenAnswer): Tokens {
  const { access_token: accessToken, refresh_token: refreshToken } =
    answer.body;
  if (typeof accessToken !== "string" || typeof refreshToken !== "string")
    throw new Error(
      `the token endpoint gave no tokens: ${answer.status} ${JSON.stringify(answer.body)}`,
    );
  return { accessToken, refreshToken };
}

/** A metadata document the fake network serves, and how. */
export interface ServedDocument {
  readonly status?: number;
  readonly body: unknown;
  readonly headers?: Readonly<Record<string, string>>;
}

export interface HarnessOptions {
  readonly provider?: UpstreamProviderOptions;
  /** Changes `server.auth` before the server starts. */
  readonly auth?: (auth: UpstreamAuthRef) => UpstreamAuthRef;
  /** Downloads metadata documents with the real client and its address guard. */
  readonly realDocumentClient?: boolean;
}

export interface Harness {
  readonly provider: TestUpstreamProvider;
  readonly auth: UpstreamAuthRef;
  /** The store's file, and its key's environment. */
  readonly path: string;
  readonly env: Readonly<Record<string, string>>;
  /** The store as the server holds it. */
  people: PersonStore;
  server: AuthorizationServer;
  /** Where the server listens now. */
  real: string;
  /** Lines the server wrote for the operator. */
  readonly notices: string[];
  /** Metadata documents by address. */
  readonly documents: Map<string, ServedDocument>;
  /** Addresses a metadata document was asked for. */
  readonly documentRequests: string[];
  browser(): Browser;
  /** The registered client, or one with a metadata document. */
  client(kind?: "registered" | "document", redirectUri?: string): TestClient;
  /**
   * Publishes a metadata document at `id` and returns the client it
   * describes. `more` replaces or adds members of the document.
   */
  publish(
    id: string,
    redirectUris: readonly string[],
    more?: Readonly<Record<string, unknown>>,
  ): TestClient;
  /** One more process on the store: a command beside the server. */
  command(): Promise<PersonStore>;
  /** A request to `/mcp` with a token. */
  mcp(token?: string): Promise<Response>;
  /** Stops the server and starts it again on the same store. */
  restart(): Promise<void>;
  close(): Promise<void>;
}

/**
 * The sign-in of the person the provider knows the browser as, from the
 * authorization request to the client's redirect URI. Each step is returned
 * so that a test can stop where it wants.
 */
export async function approve(
  harness: Harness,
  browser: Browser,
  client: TestClient,
): Promise<{
  readonly consent: Page;
  readonly toProvider: Page;
  readonly callback: Page;
  readonly back: Page;
}> {
  const start = await browser.get(client.authorizeUrl());
  if (start.location === undefined)
    throw new Error(`no consent page: ${start.status} ${start.text}`);
  const consent = await browser.get(start.location);
  const toProvider = await browser.post(start.location, {
    csrf: csrfOf(consent),
    decision: "allow",
  });
  if (toProvider.location === undefined)
    throw new Error(`not sent to the provider: ${toProvider.text}`);
  const answer = await harness.provider.authorize(toProvider.location);
  const callback = await browser.get(
    `${new URL(harness.auth.publicUrl).origin}/oauth/callback?${answer.toString()}`,
  );
  if (callback.location === undefined)
    return { consent, toProvider, callback, back: callback };
  const back = await browser.get(callback.location);
  return { consent, toProvider, callback, back };
}

/** The code in the redirect to a client, or undefined. */
export function codeOf(page: Page): string | undefined {
  if (page.location === undefined) return undefined;
  return new URL(page.location).searchParams.get("code") ?? undefined;
}

/** A whole sign-in: the person approves, and the client redeems the code. */
export async function signIn(
  harness: Harness,
  person: TestPerson,
  client: TestClient = harness.client(),
  browser: Browser = harness.browser(),
): Promise<Tokens> {
  harness.provider.person = person;
  const { back } = await approve(harness, browser, client);
  const code = codeOf(back);
  if (code === undefined)
    throw new Error(`no code: ${back.status} ${back.location} ${back.text}`);
  return tokensOf(await client.redeem(code));
}

const harnesses: Harness[] = [];
const dirs: string[] = [];

/** Closes every harness a test started. For `afterEach`. */
export async function closeHarnesses(): Promise<void> {
  await Promise.all(harnesses.splice(0).map((h) => h.close()));
  for (const dir of dirs.splice(0)) {
    if (posix) chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function startHarness(
  options: HarnessOptions = {},
): Promise<Harness> {
  const provider = await startUpstreamProvider(options.provider);
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-sign-in-"));
  dirs.push(dir);
  const path = join(dir, "store.json");
  const env = { ...provider.env, SIGN_IN_STORE_KEY: generateStoreKey() };
  const base: UpstreamAuthRef = {
    ...provider.auth(PUBLIC_URL),
    allow: { anyone: true },
    clients: {
      registered: [
        {
          clientId: REGISTERED_CLIENT,
          name: "Registered Client",
          redirectUris: [REGISTERED_REDIRECT],
        },
      ],
    },
    // The offline provider is on loopback, over plain http.
    allowPrivateNetwork: true,
  };
  const auth = options.auth?.(base) ?? base;

  const notices: string[] = [];
  const documents = new Map<string, ServedDocument>([
    [
      DOCUMENT_CLIENT,
      {
        body: {
          client_id: DOCUMENT_CLIENT,
          client_name: "Document Client",
          redirect_uris: [DOCUMENT_REDIRECT],
        },
      },
    ],
  ]);
  const documentRequests: string[] = [];
  const documentClient: HttpClient = {
    send(request: HttpRequest): Promise<HttpResponse> {
      const address = request.url.toString();
      documentRequests.push(address);
      const served = documents.get(address);
      const body = Buffer.from(
        served === undefined
          ? "not found"
          : typeof served.body === "string"
            ? served.body
            : JSON.stringify(served.body),
      );
      return Promise.resolve({
        status: served === undefined ? 404 : (served.status ?? 200),
        statusText: "",
        headers: served?.headers ?? {},
        body: body.subarray(0, request.maxResponseBytes),
        truncated: body.length > request.maxResponseBytes,
      });
    },
  };

  const stores: FileSecretStore[] = [];
  const open = async () => {
    const store = await FileSecretStore.open({
      path,
      keys: readStoreKeys(["SIGN_IN_STORE_KEY"], env),
      shared: true,
    });
    stores.push(store);
    return store;
  };

  let adapter: HttpTransportAdapter | undefined;
  let store: FileSecretStore | undefined;
  const harness: Harness = {
    provider,
    auth,
    path,
    env,
    people: undefined as unknown as PersonStore,
    server: undefined as unknown as AuthorizationServer,
    real: "",
    notices,
    documents,
    documentRequests,
    browser: () =>
      new Browser(() => harness.real, new URL(auth.publicUrl).origin),
    client: (kind = "registered", redirectUri) =>
      kind === "registered"
        ? new TestClient(
            () => harness.real,
            REGISTERED_CLIENT,
            redirectUri ?? REGISTERED_REDIRECT,
            auth.publicUrl,
          )
        : new TestClient(
            () => harness.real,
            DOCUMENT_CLIENT,
            redirectUri ?? DOCUMENT_REDIRECT,
            auth.publicUrl,
          ),
    publish: (id, redirectUris, more = {}) => {
      documents.set(id, {
        body: {
          client_id: id,
          client_name: "Published Client",
          redirect_uris: redirectUris,
          ...more,
        },
      });
      return new TestClient(
        () => harness.real,
        id,
        redirectUris[0] ?? "",
        auth.publicUrl,
      );
    },
    command: async () => new PersonStore(await open()),
    mcp: (token) =>
      fetch(`${harness.real}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...(token !== undefined && { authorization: `Bearer ${token}` }),
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      }),
    restart: async () => {
      await adapter?.close();
      await store?.close();
      await start();
    },
    close: async () => {
      await adapter?.close();
      await Promise.all(stores.splice(0).map((s) => s.close()));
      await provider.close();
    },
  };

  async function start(): Promise<void> {
    store = await open();
    harness.people = new PersonStore(store);
    harness.server = await AuthorizationServer.start({
      auth,
      store,
      env,
      apiTitle: "Test API",
      notify: (line) => notices.push(line),
      ...(options.realDocumentClient !== true && { documentClient }),
    });
    adapter = new HttpTransportAdapter({
      createServer: () =>
        new Server({ name: "sign-in-test", version: "0.0.0" }),
      info: { version: "0.0.0", toolCount: 0 },
      port: 0,
      auth: harness.server.check,
      routes: harness.server,
      shutdownGraceMs: 100,
    });
    harness.real = new URL(await adapter.listen()).origin;
  }

  await start();
  harnesses.push(harness);
  return harness;
}
