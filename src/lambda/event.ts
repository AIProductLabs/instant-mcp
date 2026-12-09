// AWS Lambda's HTTP events, to and from web-standard requests and responses
// (see specs/038-lambda-adapter). Lambda function URLs and API Gateway HTTP
// APIs send the same event, "payload format version 2.0", and take the same
// result. Nothing here knows MCP.

/**
 * The fields of a payload format 2.0 event that are read. Lambda may leave
 * any of them out, so every one is optional and checked.
 */
export interface LambdaHttpEvent {
  readonly version?: string;
  /** The path as the client sent it, without the query string. */
  readonly rawPath?: string;
  readonly rawQueryString?: string;
  /** Names in lower case; the values of a repeated header joined with commas. */
  readonly headers?: Readonly<Record<string, string | undefined>> | null;
  readonly requestContext?: {
    readonly domainName?: string;
    /** `$default`, or the name of an API Gateway stage. */
    readonly stage?: string;
    readonly http?: { readonly method?: string };
  } | null;
  readonly body?: string | null;
  readonly isBase64Encoded?: boolean;
}

/** What the function returns: a whole response. No body is ever binary. */
export interface LambdaHttpResult {
  readonly statusCode: number;
  readonly headers: Record<string, string>;
  readonly body: string;
  readonly isBase64Encoded: false;
}

/** The part of Lambda's context object that is used. */
export interface LambdaContext {
  /** The time left before Lambda stops this invocation. */
  getRemainingTimeInMillis?(): number;
}

/**
 * The most a function may return, in bytes of the serialized result. Lambda
 * documents 6 MB for the response of a synchronous invocation; this is the
 * lower of the two readings of that figure.
 */
export const MAX_RESULT_BYTES = 6_000_000;

/** Stands in for a host name that is missing or cannot be in a URL. */
const PLACEHOLDER_HOST = "function.invalid";

/**
 * The request an event describes, or undefined when the event is not an HTTP
 * request in payload format 2.0 (a test event, another trigger, or an API
 * Gateway integration set to format 1.0).
 */
export function toRequest(event: LambdaHttpEvent): Request | undefined {
  if (typeof event !== "object" || event === null) return undefined;
  const method = event.requestContext?.http?.method;
  const rawPath = event.rawPath;
  if (
    event.version !== "2.0" ||
    typeof method !== "string" ||
    typeof rawPath !== "string" ||
    !rawPath.startsWith("/")
  )
    return undefined;

  const headers = new Headers();
  try {
    for (const [name, value] of Object.entries(event.headers ?? {}))
      if (typeof value === "string") headers.set(name, value);
  } catch {
    // A name or a value that cannot be a header.
    return undefined;
  }

  // An API Gateway stage other than `$default` is part of the URL
  // (`/prod/mcp`). AWS does not document whether `rawPath` carries it, so it
  // is removed when it is there. Only a path below the stage is changed: an
  // API whose stage is named `mcp` still answers at `/mcp`.
  const stage = event.requestContext?.stage;
  const path =
    typeof stage === "string" &&
    stage !== "" &&
    stage !== "$default" &&
    rawPath.startsWith(`/${stage}/`)
      ? rawPath.slice(stage.length + 1)
      : rawPath;
  const query = event.rawQueryString;
  // The name the function was called by. Routing does not depend on it, so
  // a name that cannot be part of a URL is replaced, not refused.
  const named =
    event.requestContext?.domainName ?? headers.get("host") ?? PLACEHOLDER_HOST;
  const host = URL.canParse(`https://${named}/`) ? named : PLACEHOLDER_HOST;

  const hasBody = method !== "GET" && method !== "HEAD";
  const body =
    typeof event.body !== "string"
      ? undefined
      : event.isBase64Encoded === true
        ? Buffer.from(event.body, "base64")
        : event.body;
  try {
    return new Request(
      `https://${host}${path}${typeof query === "string" && query !== "" ? `?${query}` : ""}`,
      {
        method,
        headers,
        ...(hasBody && body !== undefined && { body }),
      },
    );
  } catch {
    // A method, a host or a path that cannot be a request.
    return undefined;
  }
}

/** A JSON answer the adapter makes itself, in the form the transport uses. */
export function errorResult(
  statusCode: number,
  message: string,
): LambdaHttpResult {
  return {
    statusCode,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      error: { code: -32000, message },
      id: null,
    }),
    isBase64Encoded: false,
  };
}

/**
 * The result for a response. A result Lambda would refuse for its size is
 * replaced by a `500` that says so: Lambda's own answer to an oversized
 * result is an error with no reason in it. `tooLarge` is then the size.
 */
export async function toResult(
  response: Response,
): Promise<{ result: LambdaHttpResult; tooLarge?: number }> {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, name) => (headers[name] = value));
  const result: LambdaHttpResult = {
    statusCode: response.status,
    headers,
    body: await response.text(),
    isBase64Encoded: false,
  };
  // Lambda counts the result as it is serialized, where every quote and
  // backslash of the body is escaped once more.
  const size = Buffer.byteLength(JSON.stringify(result));
  if (size <= MAX_RESULT_BYTES) return { result };
  const refused = errorResult(
    500,
    `the response is ${size} bytes, more than the ${MAX_RESULT_BYTES} a function can return. ` +
      "Ask for less, or lower http.maxResponseBytes (INSTANT_MCP_HTTP_MAX_RESPONSE_BYTES)",
  );
  const requestId = headers["x-request-id"];
  return {
    result:
      requestId === undefined
        ? refused
        : {
            ...refused,
            headers: { ...refused.headers, "x-request-id": requestId },
          },
    tooLarge: size,
  };
}
