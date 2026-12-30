import { readVersion } from "../cli/version.js";
import {
  DEFAULT_MAX_REDIRECTS,
  HttpClientError,
  NodeHttpClient,
  type HttpClient,
  type HttpResponse,
} from "../executor/index.js";

export type DescriptionFetchErrorCode =
  | "invalid-url"
  | "insecure-url"
  | "blocked-destination"
  | "timeout"
  | "network"
  | "http-status"
  | "redirect-refused"
  | "too-many-redirects"
  | "too-large"
  | "unsupported-encoding";

/** The download produced no document. Messages never contain a query string. */
export class DescriptionFetchError extends Error {
  override readonly name = "DescriptionFetchError";
  constructor(
    readonly code: DescriptionFetchErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface DownloadOptions {
  /** The download stops, and fails, once the body is longer than this. */
  readonly maxBytes: number;
  /** One budget for the whole download, redirects included. */
  readonly timeoutMs: number;
  /**
   * Allow private, loopback, link-local, and metadata addresses, and plain
   * `http:` URLs. Default false.
   */
  readonly allowPrivateNetwork?: boolean;
  /** Default: {@link NodeHttpClient} honoring `allowPrivateNetwork`. */
  readonly httpClient?: HttpClient;
  readonly maxRedirects?: number;
  /** When set, a redirect to any other origin is refused. */
  readonly allowedOrigins?: ReadonlySet<string>;
}

export interface DownloadedDescription {
  /** The body exactly as received. */
  readonly bytes: Uint8Array;
  /** The URL the body came from, after redirects. */
  readonly finalUrl: URL;
  /** The `Content-Type` of the answer; empty when it has none. */
  readonly contentType: string;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** `origin + path`, for messages: a query string may carry a token. */
function display(url: URL): string {
  return `${url.origin}${url.pathname}`;
}

/** Throws unless `url` may be downloaded from under the given options. */
function checkUrl(url: URL, allowPrivateNetwork: boolean, what: string): void {
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new DescriptionFetchError(
      "invalid-url",
      `${what} must be an https URL`,
    );
  }
  if (url.username !== "" || url.password !== "") {
    throw new DescriptionFetchError(
      "invalid-url",
      `${what} must not contain credentials`,
    );
  }
  if (url.protocol === "http:" && !allowPrivateNetwork) {
    throw new DescriptionFetchError(
      "insecure-url",
      `${what} must use https; plain http is accepted only with --allow-private-network`,
    );
  }
}

/**
 * Download an OpenAPI description with one bounded GET per hop. It sends no
 * credentials, refuses private and reserved addresses on every connection
 * (the check runs on the address that is connected to), follows a limited
 * number of redirects, and stops reading at `maxBytes`. The caller validates
 * the bytes; nothing is written here.
 */
export async function downloadDescription(
  rawUrl: string,
  options: DownloadOptions,
): Promise<DownloadedDescription> {
  const allowPrivateNetwork = options.allowPrivateNetwork ?? false;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const client =
    options.httpClient ?? new NodeHttpClient({ allowPrivateNetwork });

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new DescriptionFetchError(
      "invalid-url",
      "the URL must be an absolute https URL",
    );
  }
  checkUrl(url, allowPrivateNetwork, "the URL");
  // A fragment is never sent; drop it so it cannot reach a message either.
  url.hash = "";

  const headers = {
    "user-agent": `instant-mcp/${readVersion()}`,
    accept: "application/json, application/yaml, */*;q=0.5",
    // node:http does not decompress, and the size cap is on the bytes saved.
    "accept-encoding": "identity",
  };

  const deadline = Date.now() + options.timeoutMs;
  const timedOut = () =>
    new DescriptionFetchError(
      "timeout",
      `no complete response within ${options.timeoutMs} ms`,
    );

  for (let redirects = 0; ; redirects++) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) throw timedOut();

    let response: HttpResponse;
    try {
      response = await client.send({
        method: "GET",
        url,
        headers,
        timeoutMs: remainingMs,
        maxResponseBytes: options.maxBytes,
      });
    } catch (error) {
      if (!(error instanceof HttpClientError)) throw error;
      if (error.code === "timeout") throw timedOut();
      if (error.code === "blocked-destination") {
        throw new DescriptionFetchError(
          "blocked-destination",
          `${display(url)} is at a private, loopback, link-local, or reserved address; pass --allow-private-network to allow it`,
        );
      }
      throw new DescriptionFetchError(
        "network",
        `${error.message}: ${display(url)}`,
      );
    }

    const location = response.headers["location"];
    if (REDIRECT_STATUSES.has(response.status) && location !== undefined) {
      let next: URL;
      try {
        next = new URL(location, url);
      } catch {
        throw new DescriptionFetchError(
          "redirect-refused",
          `${display(url)} redirected to an invalid URL`,
        );
      }
      try {
        checkUrl(next, allowPrivateNetwork, "the redirect target");
      } catch (error) {
        throw new DescriptionFetchError(
          "redirect-refused",
          `${display(url)} redirected to a URL that is not allowed: ${(error as Error).message}`,
        );
      }
      if (options.allowedOrigins?.has(next.origin) === false) {
        throw new DescriptionFetchError(
          "redirect-refused",
          `${display(url)} redirected to ${next.origin}, which is not an allowed origin`,
        );
      }
      if (redirects >= maxRedirects) {
        throw new DescriptionFetchError(
          "too-many-redirects",
          `more than ${maxRedirects} redirects`,
        );
      }
      next.hash = "";
      url = next;
      continue;
    }

    if (response.status < 200 || response.status >= 300) {
      throw new DescriptionFetchError(
        "http-status",
        `${display(url)} answered HTTP ${response.status}`,
      );
    }
    const encoding = response.headers["content-encoding"]?.trim().toLowerCase();
    if (encoding !== undefined && encoding !== "" && encoding !== "identity") {
      throw new DescriptionFetchError(
        "unsupported-encoding",
        `${display(url)} sent a compressed body although none was asked for`,
      );
    }
    if (response.truncated) {
      throw new DescriptionFetchError(
        "too-large",
        `the document is larger than the ${options.maxBytes}-byte limit; the download was stopped. Raise the limit with --max-document-bytes`,
      );
    }
    return {
      bytes: response.body,
      finalUrl: url,
      contentType: response.headers["content-type"] ?? "",
    };
  }
}
