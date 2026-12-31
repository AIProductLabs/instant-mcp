// How `init --graphql`, `operations --graphql` and `refresh` obtain a
// GraphQL schema (specs/209-more-sources, "The snapshot"): the introspection
// query, one `POST` to the endpoint with the credential, or a published file
// downloaded without one. Nothing else is sent, and the credential goes to
// the endpoint and nowhere else: a redirect is not followed.
import type { GraphQLSchema } from "graphql";
import type { HttpSettings } from "../config/index.js";
import {
  HttpClientError,
  NodeHttpClient,
  echoedForms,
  redact,
  sendWith,
  unavailableMessage,
  type AppliedCredential,
  type CredentialProvider,
  type HttpClient,
} from "../executor/index.js";
import { clockNote } from "../executor/exchange.js";
import { emptyRecord } from "../executor/own.js";
import { DescriptionFetchError, downloadDescription } from "../fetch/index.js";
import { quote, sanitizeLine } from "../openapi/sanitize.js";
import {
  GraphqlSchemaError,
  INTROSPECTION_OPERATION,
  INTROSPECTION_QUERY,
  schemaFromIntrospection,
  schemaFromText,
} from "./snapshot.js";

/** What a request for a schema gives: the schema, or why there is none. */
export type FetchedSchema =
  | { readonly ok: true; readonly schema: GraphQLSchema }
  | { readonly ok: false; readonly code: string; readonly message: string };

export interface FetchSchemaOptions {
  /** `api.graphql.url`: where introspection is sent. */
  readonly url: string;
  /** `api.graphql.schemaUrl`: when set, the schema is downloaded from here. */
  readonly schemaUrl?: string;
  readonly http: HttpSettings;
  /** The largest answer or file read, in bytes. */
  readonly maxBytes: number;
  /** For introspection only. Never for `schemaUrl`. */
  readonly credentialProvider?: CredentialProvider;
  /** Default: a {@link NodeHttpClient} honoring `http.allowPrivateNetwork`. */
  readonly httpClient?: HttpClient;
}

function failed(code: string, message: string): FetchedSchema {
  return { ok: false, code, message };
}

/** A schema from a published file, downloaded without a credential. */
async function download(
  schemaUrl: string,
  options: FetchSchemaOptions,
): Promise<FetchedSchema> {
  let bytes: Uint8Array;
  try {
    ({ bytes } = await downloadDescription(schemaUrl, {
      maxBytes: options.maxBytes,
      timeoutMs: options.http.timeoutMs,
      allowPrivateNetwork: options.http.allowPrivateNetwork,
      ...(options.httpClient !== undefined && {
        httpClient: options.httpClient,
      }),
    }));
  } catch (error) {
    if (!(error instanceof DescriptionFetchError)) throw error;
    return failed(
      error.code,
      `cannot download the schema: ${error.message.replace("OpenAPI document", "schema")}`,
    );
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return failed("invalid-schema", "the downloaded schema is not UTF-8 text");
  }
  try {
    return { ok: true, schema: schemaFromText(text) };
  } catch (error) {
    if (!(error instanceof GraphqlSchemaError)) throw error;
    return failed(
      "invalid-schema",
      `the downloaded schema cannot be used: ${error.message}`,
    );
  }
}

/** The first error a GraphQL answer carries, as a clean, redacted line. */
function firstError(body: unknown, secrets: readonly string[]): string {
  if (typeof body !== "object" || body === null) return "";
  const errors = (body as { errors?: unknown }).errors;
  if (!Array.isArray(errors)) return "";
  const first: unknown = errors[0];
  const message =
    typeof first === "object" &&
    first !== null &&
    typeof (first as { message?: unknown }).message === "string"
      ? (first as { message: string }).message
      : "";
  const line = sanitizeLine(redact(message, secrets), 300);
  return line === undefined ? "" : `: ${quote(line)}`;
}

/** The schema at the endpoint, by the introspection query. */
async function introspect(options: FetchSchemaOptions): Promise<FetchedSchema> {
  const { http, url } = options;
  const signal = AbortSignal.timeout(http.timeoutMs);
  const headers = Object.assign(emptyRecord<string>(), {
    "content-type": "application/json",
    accept: "application/graphql-response+json, application/json;q=0.9",
  });
  const secrets: string[] = [];
  const provider = options.credentialProvider;
  let applied: AppliedCredential = { headers: {} };
  if (provider !== undefined) {
    const resolved = await provider.resolve({ signal });
    if ("unavailable" in resolved)
      return failed("credential-unavailable", unavailableMessage(resolved));
    applied = resolved;
    for (const [name, value] of Object.entries(resolved.headers)) {
      headers[name.toLowerCase()] = value;
      secrets.push(...echoedForms(value));
    }
    secrets.push(...provider.secrets({}));
  }
  const client =
    options.httpClient ??
    new NodeHttpClient({ allowPrivateNetwork: http.allowPrivateNetwork });
  let response;
  const sentAt = Date.now();
  try {
    response = await sendWith(
      applied,
      client,
      {
        method: "POST",
        url: new URL(url),
        headers,
        body: new TextEncoder().encode(
          JSON.stringify({
            query: INTROSPECTION_QUERY,
            operationName: INTROSPECTION_OPERATION,
          }),
        ),
        timeoutMs: http.timeoutMs,
        maxResponseBytes: options.maxBytes,
        signal,
      },
      { isWrite: false, secrets },
    );
  } catch (error) {
    if (!(error instanceof HttpClientError)) throw error;
    return failed(
      error.code,
      error.code === "blocked-destination"
        ? `${url} is a private, loopback, link-local or reserved address; pass --allow-private-network for a local server`
        : error.code === "timeout"
          ? `the GraphQL endpoint did not answer the introspection query in time`
          : `cannot reach the GraphQL endpoint (${error.code})`,
    );
  }
  if ("unavailable" in response)
    return failed("credential-unavailable", unavailableMessage(response));
  if (response.status >= 300 && response.status < 400)
    return failed(
      "redirect-refused",
      `the GraphQL endpoint answered the introspection query with ${response.status}, a redirect, which is not followed: the credential is sent to api.graphql.url only. Set api.graphql.url to the address it redirects to`,
    );
  if (response.truncated)
    return failed(
      "too-large",
      `the answer to the introspection query is more than ${options.maxBytes} bytes; raise the limit with --max-document-bytes or api.maxDocumentBytes`,
    );
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(response.body)) as unknown;
  } catch {
    body = undefined;
  }
  if (response.status < 200 || response.status >= 300) {
    const clock = clockNote(applied, response, sentAt, Date.now());
    return failed(
      "upstream-status",
      `the GraphQL endpoint answered the introspection query with ${response.status}${firstError(body, secrets)}${
        response.status === 401 || response.status === 403
          ? "; it may need a credential: name one with --token-env or --keychain"
          : ""
      }. If it does not allow introspection, give the address of a published schema with --schema-url${clock === undefined ? "" : ` ${clock}`}`,
    );
  }
  if (body === undefined)
    return failed(
      "invalid-response",
      "the answer to the introspection query is not JSON",
    );
  // An error in a 200 answer is redacted here, from the server's whole
  // text, before it is shortened: a credential cut in two by the
  // shortening would no longer match the secret it is redacted by.
  const errors =
    typeof body === "object" && body !== null
      ? (body as { errors?: unknown }).errors
      : undefined;
  if (Array.isArray(errors) && errors.length > 0)
    return failed(
      "invalid-schema",
      `the answer to the introspection query cannot be used: the server answered the introspection query with an error${firstError(body, secrets)}`,
    );
  try {
    return { ok: true, schema: schemaFromIntrospection(body) };
  } catch (error) {
    if (!(error instanceof GraphqlSchemaError)) throw error;
    return failed(
      "invalid-schema",
      redact(
        `the answer to the introspection query cannot be used: ${error.message}`,
        secrets,
      ),
    );
  }
}

/** The schema: from `schemaUrl` when it is set, else by introspection. */
export async function fetchSchema(
  options: FetchSchemaOptions,
): Promise<FetchedSchema> {
  return options.schemaUrl !== undefined
    ? download(options.schemaUrl, options)
    : introspect(options);
}
