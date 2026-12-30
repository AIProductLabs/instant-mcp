import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import http from "node:http";
import https from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { isBlockedAddress } from "./address.js";
import {
  HttpClientError,
  type HttpClient,
  type HttpRequest,
  type HttpResponse,
  type HttpStreamResponse,
  type StreamingHttpClient,
} from "./types.js";
import { emptyRecord, setOwn } from "./own.js";

export interface NodeHttpClientOptions {
  /** Allow private, loopback, link-local, and metadata addresses. Default false. */
  readonly allowPrivateNetwork?: boolean;
}

class BlockedDestinationError extends Error {}

/**
 * Default {@link HttpClient} on `node:http`/`node:https`. Destination checks
 * run inside the socket's DNS lookup, so the address that is checked is the
 * address that is connected to (no gap for DNS rebinding). It ignores proxy
 * environment variables, never follows redirects, and never retries. `open`
 * is `send` with the body handed over as it arrives; the checks are the same
 * lookup and the same limits.
 */
export class NodeHttpClient implements HttpClient, StreamingHttpClient {
  private readonly allowPrivateNetwork: boolean;

  constructor(options: NodeHttpClientOptions = {}) {
    this.allowPrivateNetwork = options.allowPrivateNetwork ?? false;
  }

  private readonly lookup: LookupFunction = (hostname, options, callback) => {
    dnsLookup(
      hostname,
      { family: options.family ?? 0, hints: options.hints ?? 0, all: true },
      (error, addresses: LookupAddress[]) => {
        const reply = callback as (
          err: NodeJS.ErrnoException | null,
          address: string | LookupAddress[],
          family?: number,
        ) => void;
        if (error) return reply(error, "");
        const first = addresses[0];
        if (first === undefined) {
          return reply(
            Object.assign(new Error("no address"), { code: "ENOTFOUND" }),
            "",
          );
        }
        if (
          !this.allowPrivateNetwork &&
          addresses.some((a) => isBlockedAddress(a.address))
        ) {
          return reply(new BlockedDestinationError(), "");
        }
        if (options.all) return reply(null, addresses);
        return reply(null, first.address, first.family);
      },
    );
  };

  send(request: HttpRequest): Promise<HttpResponse> {
    const { url } = request;
    const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
    if (
      isIP(host) !== 0 &&
      !this.allowPrivateNetwork &&
      isBlockedAddress(host)
    ) {
      return Promise.reject(blocked());
    }
    const { signal } = request;
    if (signal?.aborted) return Promise.reject(cancelled());
    const transport = url.protocol === "https:" ? https : http;

    return new Promise<HttpResponse>((resolve, reject) => {
      let settled = false;
      const timers: NodeJS.Timeout[] = [];
      // The caller gave up (client gone, server shutting down): drop the
      // request so that nothing keeps running, or keeps the process alive.
      const onAbort = () => {
        fail(cancelled());
        req?.destroy();
      };
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        timers.forEach(clearTimeout);
        signal?.removeEventListener("abort", onAbort);
        fn();
      };
      const fail = (error: unknown) =>
        finish(() => reject(toClientError(error)));

      const headers: Record<string, string> = { ...request.headers };
      if (request.body !== undefined) {
        headers["content-length"] = String(request.body.byteLength);
      }
      let req: http.ClientRequest | undefined;
      try {
        req = transport.request(url, {
          method: request.method,
          headers,
          agent: false,
          lookup: this.lookup,
        });
      } catch (error) {
        fail(error);
        return;
      }
      const sent = req;
      signal?.addEventListener("abort", onAbort, { once: true });
      const timer = setTimeout(() => {
        fail(
          new HttpClientError(
            "timeout",
            `no complete response within ${request.timeoutMs} ms`,
          ),
        );
        sent.destroy();
      }, request.timeoutMs);
      timers.push(timer);

      sent.on("error", fail);
      sent.on("response", (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let truncated = false;
        const done = () =>
          finish(() => {
            res.destroy();
            resolve({
              status: res.statusCode ?? 0,
              statusText: res.statusMessage ?? "",
              headers: flattenHeaders(res.headers),
              ...setCookiesOf(res.headers),
              body: new Uint8Array(Buffer.concat(chunks, size)),
              truncated,
            });
          });
        res.on("data", (chunk: Buffer) => {
          if (settled) return;
          const room = request.maxResponseBytes - size;
          if (chunk.byteLength > room) {
            if (room > 0) chunks.push(chunk.subarray(0, room));
            size += Math.max(room, 0);
            truncated = true;
            done();
            return;
          }
          chunks.push(chunk);
          size += chunk.byteLength;
        });
        res.on("end", done);
        res.on("error", fail);
        res.on("close", () => {
          if (!res.complete)
            fail(
              new HttpClientError(
                "network",
                "the connection closed before the response ended",
              ),
            );
        });
      });
      sent.end(request.body);
    });
  }

  open(request: HttpRequest): Promise<HttpStreamResponse> {
    const { url, signal } = request;
    const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
    if (
      isIP(host) !== 0 &&
      !this.allowPrivateNetwork &&
      isBlockedAddress(host)
    ) {
      return Promise.reject(blocked());
    }
    if (signal?.aborted) return Promise.reject(cancelled());
    const transport = url.protocol === "https:" ? https : http;

    return new Promise<HttpStreamResponse>((resolve, reject) => {
      // Before the headers are in, a failure rejects `open`. After, it ends
      // the body: the reader is given what had arrived, then the failure.
      let opened = false;
      let over = false;
      let failure: HttpClientError | undefined;
      let truncated = false;
      let size = 0;
      const chunks: Uint8Array[] = [];
      let wake: (() => void) | undefined;
      let req: http.ClientRequest | undefined;
      let res: http.IncomingMessage | undefined;
      // One limit for the whole exchange, the reading of the body included.
      const timer = setTimeout(
        () =>
          stop(
            new HttpClientError(
              "timeout",
              `no complete response within ${request.timeoutMs} ms`,
            ),
          ),
        request.timeoutMs,
      );

      const onAbort = () => stop(cancelled());
      /** Ends the exchange once: with a failure, or at the end of the body. */
      const stop = (error?: unknown) => {
        if (over) return;
        over = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        if (error !== undefined) failure = toClientError(error);
        res?.destroy();
        req?.destroy();
        if (!opened && failure !== undefined) reject(failure);
        wake?.();
      };

      const headers: Record<string, string> = { ...request.headers };
      if (request.body !== undefined) {
        headers["content-length"] = String(request.body.byteLength);
      }
      try {
        req = transport.request(url, {
          method: request.method,
          headers,
          agent: false,
          lookup: this.lookup,
        });
      } catch (error) {
        stop(error);
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      const body: AsyncIterable<Uint8Array> = {
        [Symbol.asyncIterator]: () => ({
          next: async () => {
            for (;;) {
              const chunk = chunks.shift();
              if (chunk !== undefined) return { done: false, value: chunk };
              if (failure !== undefined) throw failure;
              if (over) return { done: true, value: undefined };
              await new Promise<void>((resolve) => (wake = resolve));
            }
          },
          // A reader that leaves its loop early drops the connection.
          return: () => {
            chunks.length = 0;
            stop();
            return Promise.resolve({ done: true, value: undefined });
          },
        }),
      };

      req.on("error", stop);
      req.on("response", (response) => {
        res = response;
        opened = true;
        response.on("data", (chunk: Buffer) => {
          if (over) return;
          const room = request.maxResponseBytes - size;
          if (chunk.byteLength > room) {
            if (room > 0) chunks.push(chunk.subarray(0, room));
            size += Math.max(room, 0);
            truncated = true;
            stop();
            return;
          }
          chunks.push(chunk);
          size += chunk.byteLength;
          wake?.();
        });
        response.on("end", () => stop());
        response.on("error", stop);
        response.on("close", () => {
          if (!response.complete)
            stop(
              new HttpClientError(
                "network",
                "the connection closed before the response ended",
              ),
            );
        });
        resolve({
          status: response.statusCode ?? 0,
          statusText: response.statusMessage ?? "",
          headers: flattenHeaders(response.headers),
          body,
          get truncated() {
            return truncated;
          },
          close: () => {
            chunks.length = 0;
            stop();
          },
        });
      });
      req.end(request.body);
    });
  }
}

function cancelled(): HttpClientError {
  return new HttpClientError("cancelled", "the request was cancelled");
}

function blocked(): HttpClientError {
  return new HttpClientError(
    "blocked-destination",
    "the upstream address is private, loopback, link-local, or reserved; set http.allowPrivateNetwork to allow it",
  );
}

function toClientError(error: unknown): HttpClientError {
  if (error instanceof HttpClientError) return error;
  if (error instanceof BlockedDestinationError) return blocked();
  const code = (error as { code?: unknown } | null)?.code;
  return new HttpClientError(
    "network",
    typeof code === "string" && /^[A-Z_]{2,40}$/.test(code)
      ? `the request failed (${code})`
      : "the request failed",
  );
}

/** Each `Set-Cookie` header, before the join of {@link flattenHeaders}. */
function setCookiesOf(
  headers: http.IncomingHttpHeaders,
): Pick<HttpResponse, "setCookies"> {
  const setCookies = headers["set-cookie"];
  return setCookies === undefined ? {} : { setCookies };
}

function flattenHeaders(
  headers: http.IncomingHttpHeaders,
): Record<string, string> {
  const out = emptyRecord<string>();
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    setOwn(out, name, Array.isArray(value) ? value.join(", ") : value);
  }
  return out;
}
