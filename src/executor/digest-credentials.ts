// The `digest` credential (specs/317-http-digest): which requests are sent,
// and in which order. What is in them is in digest.ts.
import { randomBytes } from "node:crypto";
import type {
  CredentialSource,
  DigestCredentialsRef,
} from "../config/index.js";
import {
  answerChallenge,
  chooseChallenge,
  type DigestChallenge,
} from "./digest.js";
import {
  HttpClientError,
  type AppliedCredential,
  type CredentialProvider,
  type CredentialRequest,
  type CredentialUnavailable,
  type HttpClient,
  type HttpRequest,
  type HttpResponse,
  type PerRequestOptions,
  type RefusedCredentialRequest,
} from "./types.js";
import { UsernamePassword, type Pair } from "./username-password.js";

/** A challenge that is being answered, for one or more requests. */
interface Session {
  readonly origin: string;
  readonly challenge: DigestChallenge;
  /** One for the session: with `-sess` the first one is part of the key. */
  readonly cnonce: string;
  count: number;
}

/**
 * A username and a password that answer an HTTP Digest challenge.
 *
 * The first request of a handshake carries no credential and no body. A read
 * uses the challenge of an earlier call again and is repeated once when the
 * server no longer accepts it. A write always starts with a handshake of its
 * own, so its nonce is new and its body is sent once.
 */
export class DigestCredentialProvider implements CredentialProvider {
  readonly #values: UsernamePassword;
  readonly #allowMd5: boolean;
  /** The pair each credential handed out was made for. */
  readonly #pairs = new WeakMap<AppliedCredential, Pair>();
  /** The last challenge whose answer was accepted. */
  #session: Session | undefined;

  constructor(
    ref: DigestCredentialsRef,
    providerFor: (source: CredentialSource) => CredentialProvider,
  ) {
    this.#values = new UsernamePassword(ref, providerFor);
    this.#allowMd5 = ref.allowMd5 === true;
  }

  async resolve(
    context: CredentialRequest,
  ): Promise<AppliedCredential | CredentialUnavailable> {
    const pair = await this.#values.read(context);
    if ("unavailable" in pair) return pair;
    const applied: AppliedCredential = {
      headers: {},
      perRequest: {
        send: (client, request, options) =>
          this.#send(pair, client, request, options),
      },
    };
    this.#pairs.set(applied, pair);
    return applied;
  }

  /** As for `basic`: only a value from the keychain can have changed. */
  async invalidate(context: RefusedCredentialRequest): Promise<boolean> {
    const { refused, ...request } = context;
    const used = refused === undefined ? undefined : this.#pairs.get(refused);
    const now = this.#values.current();
    if (
      used !== undefined &&
      now !== undefined &&
      (used.username !== now.username || used.password !== now.password)
    )
      return true;
    return this.#values.changed(request);
  }

  secrets(): readonly string[] {
    return this.#values.secrets();
  }

  async #send(
    pair: Pair,
    client: HttpClient,
    request: HttpRequest,
    { isWrite, secrets }: PerRequestOptions,
  ): Promise<HttpResponse | CredentialUnavailable> {
    const deadline = Date.now() + request.timeoutMs;
    const { origin } = request.url;
    const send = (next: HttpRequest) => {
      const timeoutMs = deadline - Date.now();
      if (timeoutMs <= 0)
        throw new HttpClientError(
          "timeout",
          `no complete response within ${request.timeoutMs} ms`,
        );
      return client.send({ ...next, timeoutMs });
    };
    const signed = async (session: Session) => {
      session.count++;
      const { authorization, response } = answerChallenge(session.challenge, {
        ...pair,
        method: request.method,
        uri: `${request.url.pathname}${request.url.search}`,
        cnonce: session.cnonce,
        count: session.count,
      });
      secrets.push(authorization, response);
      const answer = await send({
        ...request,
        headers: { ...request.headers, authorization },
      });
      if (answer.status !== 401) this.#session = session;
      else if (this.#session === session) this.#session = undefined;
      return answer;
    };
    const started = (
      refusal: HttpResponse,
    ): Session | CredentialUnavailable => {
      const challenge = chooseChallenge(
        refusal.headers["www-authenticate"],
        this.#allowMd5,
      );
      return "kind" in challenge
        ? { unavailable: "digest", problem: challenge }
        : {
            origin,
            challenge,
            cnonce: randomBytes(16).toString("hex"),
            count: 0,
          };
    };

    const held = this.#session;
    let refusal: HttpResponse;
    if (!isWrite && held?.origin === origin) {
      refusal = await signed(held);
      // The nonce is old, or this path has a realm of its own. Not every
      // server says `stale`, so any 401 is answered, once.
      if (refusal.status !== 401) return refusal;
    } else {
      refusal = await send(withoutBody(request));
      if (refusal.status !== 401) {
        // Nobody asked for a sign-in. Without a body this was the whole
        // request, and with one a redirect that keeps the body can still be
        // followed: the next address starts a handshake of its own.
        if (
          request.body === undefined ||
          refusal.status === 307 ||
          refusal.status === 308
        )
          return refusal;
        return {
          unavailable: "digest",
          problem: { kind: "not-asked", status: refusal.status },
        };
      }
    }
    const session = started(refusal);
    return "unavailable" in session ? session : signed(session);
  }
}

/**
 * The first request of a handshake: the same method and address, without the
 * body, the headers that describe it, and any `Authorization` of the call.
 */
function withoutBody(request: HttpRequest): HttpRequest {
  const { method, url, headers, timeoutMs, maxResponseBytes, signal } = request;
  return {
    method,
    url,
    headers: Object.fromEntries(
      Object.entries(headers).filter(
        ([name]) => name !== "authorization" && !name.startsWith("content-"),
      ),
    ),
    timeoutMs,
    maxResponseBytes,
    ...(signal !== undefined && { signal }),
  };
}
