/**
 * How an MCP client becomes known to per-person sign-in
 * (specs/136-per-person-upstream, "Registration", D-07, D-12): by a Client
 * ID Metadata Document it publishes, or by an entry the operator wrote in
 * `clients.registered`. There is no other way, and no registration endpoint.
 *
 * The library that speaks the protocol downloads a metadata document
 * through the function made here, so that the request goes through this
 * project's own address guard, and it is handed only the members this mode
 * uses, checked. Every client is public: none has a secret.
 */
import { redirectUriProblem, type RegisteredClient } from "../config/index.js";
import {
  HttpClientError,
  NodeHttpClient,
  type HttpClient,
} from "../executor/index.js";
import { sanitizeLine } from "../openapi/sanitize.js";
import { isLoopbackRedirect } from "./consent.js";

/** Largest metadata document read. */
export const MAX_METADATA_DOCUMENT_BYTES = 5 * 1024;
/** Time limit for downloading one. */
export const METADATA_DOCUMENT_TIMEOUT_MS = 5_000;
/** Most redirect URIs a document may list, as for a registered client. */
export const MAX_REDIRECT_URIS = 16;
/** Longest client name shown on the consent page. */
export const MAX_CLIENT_NAME_LENGTH = 100;

/** A client as the protocol library is told about it. */
export interface ClientMetadata {
  readonly client_id: string;
  readonly client_name: string;
  readonly redirect_uris: readonly string[];
  /**
   * `native` for a client with a loopback redirect URI, whose port is then
   * not compared (OAuth 2.1): a program on the person's computer listens on
   * a port that changes. Every other redirect URI is compared as text.
   */
  readonly application_type: "native" | "web";
  readonly token_endpoint_auth_method: "none";
  readonly grant_types: readonly string[];
  readonly response_types: readonly string[];
}

function clientMetadata(
  clientId: string,
  name: string,
  redirectUris: readonly string[],
): ClientMetadata {
  return {
    client_id: clientId,
    client_name: name,
    redirect_uris: [...redirectUris],
    application_type: redirectUris.some(
      (uri) => uri.startsWith("http:") && isLoopbackRedirect(uri),
    )
      ? "native"
      : "web",
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  };
}

/** An entry of `clients.registered`, for the library. */
export function registeredClientMetadata(
  client: RegisteredClient,
): ClientMetadata {
  return clientMetadata(client.clientId, client.name, client.redirectUris);
}

/**
 * What a downloaded metadata document says, reduced to what this mode
 * uses, or why it is refused. `url` is the client id the document was
 * downloaded for: the document must name exactly that.
 */
export function readMetadataDocument(
  url: string,
  text: string,
): { readonly client: ClientMetadata } | { readonly refused: string } {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return { refused: "it is not JSON" };
  }
  if (typeof doc !== "object" || doc === null || Array.isArray(doc))
    return { refused: "it is not a JSON object" };
  const get = (name: string): unknown =>
    Object.hasOwn(doc, name)
      ? (doc as Record<string, unknown>)[name]
      : undefined;
  if (get("client_id") !== url)
    return { refused: "its client_id is not the address it was read from" };
  const name = sanitizeLine(get("client_name"), MAX_CLIENT_NAME_LENGTH);
  if (name === undefined) return { refused: "it has no client_name" };
  const uris = get("redirect_uris");
  if (
    !Array.isArray(uris) ||
    uris.length === 0 ||
    uris.length > MAX_REDIRECT_URIS ||
    !uris.every(
      (uri): uri is string =>
        typeof uri === "string" && redirectUriProblem(uri) === undefined,
    )
  )
    return {
      refused: `redirect_uris must list 1 to ${MAX_REDIRECT_URIS} addresses, each https, or http on a loopback address`,
    };
  // Every client here is public. A document that asks to authenticate, with
  // a secret or with a key, describes a client this server does not have.
  const method = get("token_endpoint_auth_method");
  if (method !== undefined && method !== "none")
    return { refused: "it asks for a client authentication method" };
  if (get("client_secret") !== undefined)
    return { refused: "it contains a client secret" };
  return { client: clientMetadata(url, name, uris) };
}

/**
 * Whether a metadata document may be downloaded from the host of
 * `clientId`. Without `clients.metadataDocumentHosts`, from any host; with
 * it, only from those, each matched exactly and on the default port.
 */
export function documentHostAllowed(
  hosts: readonly string[] | undefined,
  clientId: string,
): boolean {
  if (hosts === undefined) return true;
  let url: URL;
  try {
    url = new URL(clientId);
  } catch {
    return false;
  }
  return url.port === "" && hosts.includes(url.hostname);
}

export interface MetadataDocumentFetchOptions {
  /**
   * Default: {@link NodeHttpClient} with the address guard on. A document's
   * address is chosen by whoever sends an authorization request, so it is
   * never fetched from a private, loopback, link-local or metadata address,
   * whatever `server.auth.allowPrivateNetwork` says.
   */
  readonly httpClient?: HttpClient;
  readonly userAgent: string;
}

/**
 * The `fetch` the protocol library downloads a metadata document with: one
 * bounded GET over https, no redirect followed, through `HttpClient`. It
 * answers with the checked document, so that the library never sees a
 * member this mode did not read. Rejects when the document cannot be had
 * or is refused; the library turns that into `invalid_client`, and the
 * person sees an error page.
 */
export function metadataDocumentFetch(
  options: MetadataDocumentFetchOptions,
): (url: string | URL, init?: unknown) => Promise<Response> {
  const client =
    options.httpClient ?? new NodeHttpClient({ allowPrivateNetwork: false });
  return async (input) => {
    const address = String(input);
    let url: URL;
    try {
      url = new URL(address);
    } catch {
      throw new Error("the client id is not a URL");
    }
    if (url.protocol !== "https:")
      throw new Error("a metadata document is read over https only");
    let response;
    try {
      response = await client.send({
        method: "GET",
        url,
        headers: {
          accept: "application/json",
          // node:http does not decompress, and the size limit is on the bytes read.
          "accept-encoding": "identity",
          "user-agent": options.userAgent,
        },
        timeoutMs: METADATA_DOCUMENT_TIMEOUT_MS,
        maxResponseBytes: MAX_METADATA_DOCUMENT_BYTES,
      });
    } catch (error) {
      if (!(error instanceof HttpClientError)) throw error;
      throw new Error(
        `the metadata document could not be read (${error.code})`,
        { cause: error },
      );
    }
    // A redirect is not followed: the document is at the client id, or the
    // client is not known.
    if (response.status !== 200)
      throw new Error(`the metadata document answered HTTP ${response.status}`);
    if (response.truncated)
      throw new Error(
        `the metadata document is larger than ${MAX_METADATA_DOCUMENT_BYTES} bytes`,
      );
    const read = readMetadataDocument(
      address,
      new TextDecoder().decode(response.body),
    );
    if ("refused" in read)
      throw new Error(`the metadata document is refused: ${read.refused}`);
    const headers = new Headers({ "content-type": "application/json" });
    // How long it may be kept, which the library reads: at least 30 seconds
    // and at most a day, in a cache of fixed size.
    for (const name of ["cache-control", "expires"]) {
      const value = response.headers[name];
      if (value !== undefined) headers.set(name, value);
    }
    return new Response(JSON.stringify(read.client), { status: 200, headers });
  };
}
