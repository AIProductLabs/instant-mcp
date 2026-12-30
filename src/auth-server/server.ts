/**
 * The built-in authorization server of per-person sign-in
 * (specs/136-per-person-upstream; specs/185-authorization-server). It is
 * three things in one process: the authorization server MCP clients sign in
 * at, the check on tokens presented to `/mcp`, and the source of each
 * person's upstream credential.
 *
 * The protocol is the library's (`provider.ts`). What is written here is
 * what makes a proxy safe, and what no library has: the consent page that
 * comes before anything is sent upstream, the state that is made only for
 * an approved consent form and tied to the browser, the callback, and the
 * rule for who is admitted.
 *
 *   client -> /oauth/authorize -> consent page -> (Allow) -> provider
 *          -> /oauth/callback -> /oauth/authorize/<id> -> client, with a code
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import type http from "node:http";
import type Provider from "oidc-provider";
import { readVersion } from "../cli/version.js";
import type { UpstreamAuthRef } from "../config/index.js";
import type { HttpClient } from "../executor/index.js";
import { quote } from "../openapi/sanitize.js";
import type { FileSecretStore } from "../store/index.js";
import { Expiring, ProtocolState, RESOURCE_SCOPE } from "./adapter.js";
import { admitted, checkedClaims } from "./allow.js";
import { metadataDocumentFetch } from "./clients.js";
import { consentPage, errorPage, onwardPage, PAGE_HEADERS } from "./consent.js";
import { PersonCredentialProvider } from "./credential.js";
import {
  AUTHORIZATION_PATH,
  buildProvider,
  CODE_SECONDS,
  CONSENT_PATH,
  cookieNames,
  JWKS_PATH,
  loadLibrary,
  METADATA_PATH,
  PENDING_SECONDS,
  TOKEN_PATH,
  type CookieNames,
  type Library,
} from "./provider.js";
import { PersonTokenAuth } from "./resource.js";
import { PersonStore, type SigningKeys } from "./store.js";
import {
  describeUpstreamProblem,
  UPSTREAM_CALLBACK_PATH,
  UpstreamClient,
  type SignInStart,
} from "./upstream.js";

/** Largest consent form read. It carries one token and one button. */
const MAX_FORM_BYTES = 4 * 1024;
const PENDING_MS = PENDING_SECONDS * 1000;
const ID = /^[A-Za-z0-9_-]{1,128}$/;

/** What is kept for a consent page that was shown, until its form arrives. */
interface Consent {
  /** The value of the cookie set with the page. */
  readonly cookie: string;
  /** The token in the page's form. */
  readonly csrf: string;
  readonly clientId: string;
  readonly redirectUri: string;
}

/** What is kept for a sign-in sent to the provider, until it comes back. */
interface Sent extends Pick<SignInStart, "state" | "codeVerifier" | "nonce"> {
  /** The authorization request the sign-in is for. */
  readonly uid: string;
  readonly clientId: string;
}

export interface AuthorizationServerOptions {
  readonly auth: UpstreamAuthRef;
  /** The encrypted store, opened as a shared store. */
  readonly store: FileSecretStore;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** `info.title` of the API description, for the consent page. */
  readonly apiTitle: string;
  /** One line for the operator. Never a token, a secret or a provider's text. */
  readonly notify: (line: string) => void;
  /** Sends the requests to the upstream provider. For tests. */
  readonly httpClient?: HttpClient;
  /** Downloads metadata documents. For tests. */
  readonly documentClient?: HttpClient;
}

/**
 * The authorization server, started. `handle` answers its paths; `check`
 * decides about a request to `/mcp`; `credentials` gives the executor each
 * person's own upstream token.
 */
export class AuthorizationServer {
  readonly check: PersonTokenAuth;
  readonly credentials: PersonCredentialProvider;
  readonly #auth: UpstreamAuthRef;
  readonly #people: PersonStore;
  readonly #upstream: UpstreamClient;
  readonly #lib: Library;
  readonly #state: ProtocolState;
  readonly #apiTitle: string;
  readonly #notify: (line: string) => void;
  readonly #fetch: (url: string | URL, init?: unknown) => Promise<Response>;
  readonly #names: CookieNames;
  readonly #secure: boolean;
  readonly #host: string;
  readonly #consents = new Expiring<Consent>(() => Date.now());
  readonly #sent = new Expiring<Sent>(() => Date.now());
  #built:
    | {
        readonly keys: string;
        readonly provider: Provider;
        readonly callback: ReturnType<Provider["callback"]>;
      }
    | undefined;

  private constructor(options: AuthorizationServerOptions, lib: Library) {
    const { auth } = options;
    const url = new URL(auth.publicUrl);
    this.#auth = auth;
    this.#lib = lib;
    this.#people = new PersonStore(options.store);
    this.#upstream = new UpstreamClient(auth, options.env, {
      ...(options.httpClient !== undefined && {
        httpClient: options.httpClient,
      }),
    });
    this.#apiTitle = options.apiTitle;
    this.#notify = options.notify;
    this.#secure = url.protocol === "https:";
    this.#host = url.host;
    this.#names = cookieNames(this.#secure);
    this.#fetch = metadataDocumentFetch({
      ...(options.documentClient !== undefined && {
        httpClient: options.documentClient,
      }),
      userAgent: `instant-mcp/${readVersion()}`,
    });
    this.#state = new ProtocolState({
      people: this.#people,
      publicUrl: auth.publicUrl,
      refreshTokenMs: auth.tokens.refreshTokenDays * 86_400_000,
      refuse: () => new lib.errors.InvalidGrant(),
    });
    this.check = new PersonTokenAuth({
      publicUrl: auth.publicUrl,
      people: this.#people,
    });
    this.credentials = new PersonCredentialProvider({
      store: this.#people,
      upstream: this.#upstream,
      notify: options.notify,
    });
  }

  /** Finishes the renewals that run. Before the store is closed. */
  close(): Promise<void> {
    return this.credentials.close();
  }

  /**
   * Loads the protocol library, makes the first signing key when the store
   * has none, and sets the library up once, so that a configuration it
   * refuses stops the server before it listens. Rejects with a
   * `StoreError` when the store cannot be read or written.
   */
  static async start(
    options: AuthorizationServerOptions,
  ): Promise<AuthorizationServer> {
    const server = new AuthorizationServer(options, await loadLibrary());
    await server.#provider(await server.#people.signingKeys());
    return server;
  }

  /** The client secret as the environment has it now, to redact. */
  secrets(): readonly string[] {
    return this.#upstream.secrets();
  }

  /** Whether a request path belongs to the authorization server. */
  handles(path: string): boolean {
    return path === METADATA_PATH || path.startsWith("/oauth/");
  }

  /** Answers one request to a path of the authorization server. Never rejects. */
  async handle(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const path = url.pathname;
      if (path === UPSTREAM_CALLBACK_PATH)
        return await this.#callback(req, res, url.searchParams);
      if (path.startsWith(CONSENT_PATH))
        return await this.#consent(req, res, path.slice(CONSENT_PATH.length));
      if (
        path === METADATA_PATH ||
        path === AUTHORIZATION_PATH ||
        path === TOKEN_PATH ||
        path === JWKS_PATH ||
        (path.startsWith(`${AUTHORIZATION_PATH}/`) &&
          ID.test(path.slice(AUTHORIZATION_PATH.length + 1)))
      )
        return await this.#library(req, res);
      this.#page(res, 404, "Not found", "There is no such page.");
    } catch (error) {
      // No detail: an unexpected error may quote request data.
      this.#notify(
        `the authorization server could not answer a request (${error instanceof Error ? error.name : "error"})`,
      );
      if (res.headersSent) res.destroy();
      else
        this.#page(
          res,
          500,
          "This sign-in cannot continue",
          "The server could not answer.",
        );
    }
  }

  /** The library as set up for the keys in the store now. */
  async #current(): Promise<Provider> {
    // Read at every request: a key rotated by a command is used from here.
    return this.#provider(
      (await this.#people.publishedKeys()) ??
        (await this.#people.signingKeys()),
    );
  }

  async #provider(keys: SigningKeys): Promise<Provider> {
    const ids = [keys.current, ...keys.published]
      .map((key) => key.kid)
      .join(" ");
    if (this.#built?.keys !== ids) {
      const provider = buildProvider(this.#lib, {
        auth: this.#auth,
        keys,
        state: this.#state,
        people: this.#people,
        fetch: this.#fetch,
        onServerError: (name) =>
          this.#notify(
            `the authorization server could not answer a request (${name})`,
          ),
      });
      this.#built = { keys: ids, provider, callback: provider.callback() };
    }
    return this.#built.provider;
  }

  async #library(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const callback = await this.#current().then(() => this.#built?.callback);
    if (callback === undefined) throw new Error("the library is not set up");
    // The address clients use is the configured one, whatever a proxy in
    // front of this listener wrote into these headers.
    req.headers.host = this.#host;
    req.headers["x-forwarded-proto"] = this.#secure ? "https" : "http";
    delete req.headers["x-forwarded-host"];
    await this.#state.request.run({}, async () => {
      await callback(req, res);
    });
  }

  /** The consent page, and the form it posts. */
  async #consent(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    uid: string,
  ): Promise<void> {
    if (!ID.test(uid))
      return this.#page(res, 404, "Not found", "There is no such page.");
    if (req.method === "POST") return this.#decided(req, res, uid);
    if (req.method !== "GET")
      return this.#page(
        res,
        405,
        "This sign-in cannot continue",
        "The request is not one this page answers.",
        { allow: "GET, POST" },
      );
    const provider = await this.#current();
    const interaction = await provider.Interaction.find(uid);
    // The page is for the browser the authorization request came from.
    if (
      interaction === undefined ||
      !same(cookies(req).get(this.#names.interaction), uid)
    )
      return this.#expired(res);
    const clientId = interaction.params["client_id"];
    const redirectUri = interaction.params["redirect_uri"];
    if (typeof clientId !== "string" || typeof redirectUri !== "string")
      return this.#expired(res);
    // The library has compared the redirect URI with this client's own
    // before it made the request something to consent to (D-07).
    const client = await provider.Client.find(clientId);
    if (client === undefined) return this.#expired(res);

    const consent: Consent = {
      cookie: random(),
      csrf: random(),
      clientId,
      redirectUri,
    };
    this.#consents.set(uid, consent, Date.now() + PENDING_MS);
    this.#setCookie(res, this.#names.consent, consent.cookie);
    this.#html(
      res,
      200,
      consentPage({
        action: `${CONSENT_PATH}${uid}`,
        csrf: consent.csrf,
        clientName: client.clientName ?? clientId,
        clientId,
        redirectUri,
        providerName: this.#auth.provider.name,
        scopes: this.#auth.provider.scopes,
        apiTitle: this.#apiTitle,
        publicUrl: this.#auth.publicUrl,
      }),
    );
  }

  /** The consent form: Allow sends the person to the provider, Deny back to the client. */
  async #decided(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    uid: string,
  ): Promise<void> {
    const form = await readForm(req);
    // Used up by the first form that names it, valid or not (D-04): a form
    // posted twice finds nothing.
    const consent = this.#consents.take(uid);
    this.#clearCookie(res, this.#names.consent);
    if (consent === undefined || form === undefined) return this.#expired(res);
    if (
      !same(cookies(req).get(this.#names.consent), consent.cookie) ||
      !same(form.get("csrf") ?? undefined, consent.csrf)
    )
      return this.#page(
        res,
        403,
        "This sign-in cannot continue",
        "The answer did not come from the page this server showed in this browser.",
      );
    const provider = await this.#current();
    const interaction = await provider.Interaction.find(uid);
    if (interaction === undefined) return this.#expired(res);

    if (form.get("decision") !== "allow") {
      return this.#finish(
        res,
        interaction,
        {
          error: "access_denied",
          error_description: "the person did not allow the request",
        },
        "form",
      );
    }

    // Only here, for an approved form, is anything about the provider made:
    // the state, its record and its cookie, in the response that sends the
    // person there (D-01, D-08).
    const start = await this.#upstream.begin();
    if ("problem" in start) {
      this.#notify(
        `a sign-in could not be started: ${describeUpstreamProblem(start, this.#auth.provider.name)}`,
      );
      return this.#page(
        res,
        502,
        "This sign-in cannot continue",
        `${this.#auth.provider.name} cannot be reached for sign-in at the moment.`,
      );
    }
    this.#sent.set(
      start.state,
      {
        uid,
        clientId: consent.clientId,
        state: start.state,
        codeVerifier: start.codeVerifier,
        ...(start.nonce !== undefined && { nonce: start.nonce }),
      },
      Date.now() + PENDING_MS,
    );
    this.#setCookie(res, this.#names.state, start.state);
    this.#onward(res, start.url);
  }

  /** The provider sent the person back. */
  async #callback(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    query: URLSearchParams,
  ): Promise<void> {
    if (req.method !== "GET")
      return this.#page(
        res,
        405,
        "This sign-in cannot continue",
        "The request is not one this page answers.",
        { allow: "GET" },
      );
    const state = query.get("state") ?? "";
    // Deleted first: a state is used once, whatever comes of it (D-08).
    const sent = state === "" ? undefined : this.#sent.take(state);
    this.#clearCookie(res, this.#names.state);
    // The state in the address, its record and the cookie of this browser
    // must agree. A link made in another browser has no such cookie here.
    if (
      sent === undefined ||
      !same(cookies(req).get(this.#names.state), sent.state)
    )
      return this.#page(
        res,
        400,
        "This sign-in cannot continue",
        "This sign-in was not started in this browser, was already used, or has expired.",
      );
    const provider = await this.#current();
    const interaction = await provider.Interaction.find(sent.uid);
    if (interaction === undefined) return this.#expired(res);

    const { name } = this.#auth.provider;
    const signedIn = await this.#upstream.complete(query, sent);
    if ("problem" in signedIn) {
      // The person said no at the provider: the client is told, as for Deny.
      if (
        signedIn.step === "callback" &&
        signedIn.problem === "refused" &&
        signedIn.error === "access_denied"
      )
        return this.#finish(res, interaction, {
          error: "access_denied",
          error_description: "the person did not allow the request",
        });
      this.#notify(
        `a sign-in failed: ${describeUpstreamProblem(signedIn, name)}`,
      );
      return this.#page(
        res,
        502,
        "This sign-in cannot continue",
        `The sign-in at ${name} could not be completed.`,
      );
    }

    // Who may sign in is decided before anything is stored (D-17).
    if (!admitted(this.#auth.allow, signedIn)) {
      this.#notify(
        `a sign-in was refused: the account with subject ${quote(signedIn.subject)} at ${name} is not admitted by server.auth.allow`,
      );
      // Nothing of theirs is kept: the tokens just issued are given back.
      const { tokens } = signedIn;
      if (this.#upstream.canRevoke)
        await (tokens.refreshToken !== undefined
          ? this.#upstream.revoke(tokens.refreshToken, "refresh_token")
          : this.#upstream.revoke(tokens.accessToken, "access_token"));
      await interaction.destroy();
      return this.#page(
        res,
        403,
        "You may not sign in here",
        `Your account at ${name} is not one this server admits. Ask whoever runs it.`,
      );
    }

    const { tokens } = signedIn;
    await this.#people.putGrant({
      subject: signedIn.subject,
      accessToken: tokens.accessToken,
      ...(tokens.refreshToken !== undefined && {
        refreshToken: tokens.refreshToken,
      }),
      ...(tokens.expiresAt !== undefined && { expiresAt: tokens.expiresAt }),
      obtainedAt: tokens.obtainedAt,
      scopes: tokens.scopes ?? [],
      claims: checkedClaims(this.#auth.allow, signedIn),
    });
    // The sign-in's record, started with a value nobody holds: the client's
    // first refresh token takes its place when the code is redeemed. Until
    // then it lives as long as a code and an access token can.
    const placeholder = random();
    const until =
      Date.now() +
      (CODE_SECONDS + this.#auth.tokens.accessTokenMinutes * 60) * 1000;
    const signIn = await this.#people.startSignIn({
      subject: signedIn.subject,
      clientId: sent.clientId,
      refreshToken: placeholder,
      endsAt: until,
    });
    // Removed by a command between the two lines above.
    if (signIn === undefined) return this.#expired(res);
    this.#state.started(signIn.id, placeholder, until);
    const grant = new provider.Grant({
      jti: signIn.id,
      accountId: signedIn.subject,
      clientId: sent.clientId,
    });
    grant.addResourceScope(this.#auth.publicUrl, RESOURCE_SCOPE);
    await grant.save();
    await this.#finish(res, interaction, {
      login: { accountId: signedIn.subject },
      consent: { grantId: signIn.id },
    });
  }

  /**
   * Records the outcome of an authorization request and sends the browser
   * to the library, which answers the client: with a code, or with the
   * error. The library requires its own cookie of that browser there.
   */
  async #finish(
    res: http.ServerResponse,
    interaction: NonNullable<
      Awaited<ReturnType<Provider["Interaction"]["find"]>>
    >,
    result: Record<string, unknown>,
    /** What is being answered: the consent form, or a link the person followed. */
    answering: "form" | "link" = "link",
  ): Promise<void> {
    const left = interaction.exp - Math.floor(Date.now() / 1000);
    if (left <= 0) return this.#expired(res);
    interaction.result = result;
    await interaction.save(left);
    const resume = new URL(interaction.returnTo).pathname;
    if (answering === "form") this.#onward(res, resume);
    else this.#redirect(res, resume);
  }

  /**
   * Sends the browser on from the answer to a posted form. Never a
   * redirect: a browser applies the `form-action` of the page the form was
   * on to every redirect that follows its submission, and the consent page
   * allows this server only. The provider, and the client the person ends
   * at, are elsewhere. A page that sends the browser on starts a navigation
   * of its own, which that rule does not reach.
   */
  #onward(res: http.ServerResponse, location: string): void {
    this.#html(res, 200, onwardPage(location));
  }

  #expired(res: http.ServerResponse): void {
    this.#page(
      res,
      400,
      "This sign-in cannot continue",
      "This sign-in has expired, was already answered, or was started in another browser.",
    );
  }

  #setCookie(res: http.ServerResponse, name: string, value: string): void {
    res.appendHeader(
      "set-cookie",
      `${name}=${value}; Path=/; Max-Age=${PENDING_SECONDS}; HttpOnly; SameSite=Lax${this.#secure ? "; Secure" : ""}`,
    );
  }

  #clearCookie(res: http.ServerResponse, name: string): void {
    res.appendHeader(
      "set-cookie",
      `${name}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${this.#secure ? "; Secure" : ""}`,
    );
  }

  /** A redirect, in answer to a GET. A form is answered with {@link #onward}. */
  #redirect(res: http.ServerResponse, location: string): void {
    res.writeHead(303, { ...PAGE_HEADERS, location });
    res.end();
  }

  #html(
    res: http.ServerResponse,
    status: number,
    body: string,
    headers: Record<string, string> = {},
  ): void {
    res.writeHead(status, {
      ...PAGE_HEADERS,
      "content-type": "text/html; charset=utf-8",
      ...headers,
    });
    res.end(body);
  }

  #page(
    res: http.ServerResponse,
    status: number,
    heading: string,
    message: string,
    headers: Record<string, string> = {},
  ): void {
    this.#html(res, status, errorPage(heading, message), headers);
  }
}

function random(): string {
  return randomBytes(32).toString("base64url");
}

/** Compares two values of a flow in the same time, whatever they are. */
function same(presented: string | undefined, expected: string): boolean {
  if (presented === undefined) return false;
  const left = Buffer.from(presented, "utf8");
  const right = Buffer.from(expected, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

/** The cookies a request carries. The first of a name counts. */
function cookies(req: http.IncomingMessage): Map<string, string> {
  const found = new Map<string, string>();
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at <= 0) continue;
    const name = part.slice(0, at).trim();
    if (!found.has(name)) found.set(name, part.slice(at + 1).trim());
  }
  return found;
}

/** A posted form, or undefined when it is not one or is too long. */
function readForm(
  req: http.IncomingMessage,
): Promise<URLSearchParams | undefined> {
  return new Promise((resolve, reject) => {
    const type = (req.headers["content-type"] ?? "").split(";", 1)[0] ?? "";
    if (
      type.trim().toLowerCase() !== "application/x-www-form-urlencoded" ||
      Number(req.headers["content-length"] ?? 0) > MAX_FORM_BYTES
    ) {
      req.resume();
      return resolve(undefined);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_FORM_BYTES) {
        req.removeAllListeners("data");
        req.resume();
        resolve(undefined);
      } else chunks.push(chunk);
    });
    req.once("end", () =>
      resolve(new URLSearchParams(Buffer.concat(chunks).toString("utf8"))),
    );
    req.once("error", reject);
    req.once("close", () => resolve(undefined));
  });
}
