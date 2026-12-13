/**
 * The boundary between the runtime and an MCP server it calls (the
 * "upstream"). Nothing here knows the MCP SDK: the client that speaks the
 * protocol is in `src/transport/upstream`, behind {@link UpstreamClient}.
 * See specs/137-mcp-upstream and specs/177-mcp-upstream-client.
 */

/** Why a request to the upstream gave no result. */
export type UpstreamErrorCode =
  /** The credential provider gave none. */
  | "credential-unavailable"
  /** The upstream answered 401 or 403. */
  | "upstream-refused"
  /** Another HTTP status that is not a success. */
  | "upstream-http"
  /** The upstream answered the request with a JSON-RPC error. */
  | "upstream-error"
  /** The answer is not valid JSON-RPC, or is not the answer to the request. */
  | "invalid-response"
  /** The answer, or the tool list, is over a limit. */
  | "response-too-large"
  | "timeout"
  /** The upstream forgot the session, and the call is a write. */
  | "upstream-session-ended"
  /** The upstream speaks no protocol revision this client speaks. */
  | "upstream-protocol"
  /** The result asks for input, or is a task: neither is proxied. */
  | "upstream-unsupported"
  | "blocked-destination"
  | "redirect-refused"
  | "too-many-redirects"
  | "network"
  /** `http.maxCallsPerMinute` has no room to send the request again. */
  | "call-limit"
  | "cancelled";

/**
 * A request to the upstream that gave no result. The message is fixed text
 * with, at most, a status, a number or a protocol revision. The one
 * exception is `upstream-error`, which quotes the upstream's message as one
 * cleaned line of at most 200 characters, with secrets redacted. No message
 * holds the credential or the session id.
 */
export class UpstreamError extends Error {
  override readonly name = "UpstreamError";
  constructor(
    readonly code: UpstreamErrorCode,
    message: string,
    /** The HTTP status, for `upstream-refused`, `upstream-http` and a lost session. */
    readonly status?: number,
    /** The JSON-RPC error code, for `upstream-error`. */
    readonly rpcCode?: number,
  ) {
    super(message);
  }
}

/** Per-request options. */
export interface UpstreamRequestOptions {
  /**
   * Aborted when the caller no longer wants the result. The request is
   * dropped and the upstream is told once, without waiting for it.
   */
  readonly signal?: AbortSignal;
  /**
   * More values to redact from what this request returns and throws, besides
   * the credential and the session id.
   */
  readonly secrets?: readonly string[];
  /**
   * Called once, when a request of this call is handed to the HTTP client:
   * from then on the upstream may have received it. A call that fails
   * before that sent nothing, and a write among them did not run.
   */
  readonly onDispatch?: () => void;
  /**
   * Called before each request of this call is handed to the HTTP client
   * (the first, one that follows a redirect, one sent again in a new
   * session), after everything the call waited for before it. When it
   * throws an {@link UpstreamError} the request is not sent and the call
   * fails with that error.
   */
  readonly beforeDispatch?: () => void;
  /**
   * Called when this call is about to be sent a second time: after a 401
   * with a renewed credential, or in a new session. Not for a redirect.
   * When it throws an {@link UpstreamError} the call is not sent again and
   * fails with that error.
   */
  readonly beforeRepeat?: () => void;
}

/**
 * What `tools/list` says about one tool: the seven fields a pin covers, as
 * the upstream sent them, and nothing else (`icons` and `_meta` are
 * dropped). Only `name` has been checked to be a string. Everything is
 * untrusted: it is validated where it becomes a catalog.
 */
export interface UpstreamToolDefinition {
  readonly name: string;
  readonly title?: unknown;
  readonly description?: unknown;
  readonly inputSchema?: unknown;
  readonly outputSchema?: unknown;
  readonly annotations?: unknown;
  readonly execution?: unknown;
}

/** The fields of a definition, in the order of the specification. */
export const DEFINITION_FIELDS = [
  "name",
  "title",
  "description",
  "inputSchema",
  "outputSchema",
  "annotations",
  "execution",
] as const;

/** The whole tool list of the upstream, all pages. */
export interface UpstreamToolList {
  /** The protocol revision the handshake settled on. */
  readonly protocolVersion: string;
  /** What the upstream calls itself. Untrusted text, for the operator only. */
  readonly server: { readonly name: string; readonly version: string };
  readonly tools: readonly UpstreamToolDefinition[];
}

/** One block of a tool result: `type` says which kind. */
export type UpstreamContentBlock = Readonly<Record<string, unknown>> & {
  readonly type: string;
};

/** The result of `tools/call`, as the upstream gave it, with secrets redacted. */
export interface UpstreamToolResult {
  readonly content: readonly UpstreamContentBlock[];
  readonly structuredContent?: Readonly<Record<string, unknown>>;
  /** True when the tool ran and reported a failure. */
  readonly isError: boolean;
  /**
   * Replaces, in a text made from this result afterwards, what was redacted
   * in the result: the credential and the session id of the call. Writing a
   * result back as JSON can spell a secret in a way it was not spelled
   * before. Absent: there is nothing to replace.
   */
  readonly redact?: (text: string) => string;
}

export interface UpstreamToolCall {
  /** The tool's name, as the upstream writes it. */
  readonly name: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  /** A write is never sent twice: not after a 401, not after a lost session. */
  readonly isWrite: boolean;
}

/**
 * An MCP client of one upstream, for tools only. An implementation makes
 * every request to the one configured URL, keeps the handshake and the
 * session to itself, and fails with an {@link UpstreamError}.
 */
export interface UpstreamClient {
  /** Every tool the upstream lists, for the configured credential. */
  listTools(options?: UpstreamRequestOptions): Promise<UpstreamToolList>;
  /** One `tools/call`. The caller has checked policy and the arguments. */
  callTool(
    call: UpstreamToolCall,
    options?: UpstreamRequestOptions,
  ): Promise<UpstreamToolResult>;
  /** Ends the upstream session, if there is one. Bounded; never fails. */
  close(): Promise<void>;
}

/** A tool list longer than this is an error, not a shorter list. */
export const MAX_LIST_TOOLS = 5000;
/** A tool list in more pages than this is an error. */
export const MAX_LIST_PAGES = 200;
/** Default bound on all pages of a tool list together: `api.maxDocumentBytes`. */
export const DEFAULT_MAX_LIST_BYTES = 5 * 1024 * 1024;
/**
 * Read beyond `http.maxResponseBytes` for one call: the JSON-RPC message
 * around the result, and what an event stream sends before the answer.
 */
export const ANSWER_ALLOWANCE_BYTES = 64 * 1024;
/** Bound on the answers of one handshake. */
export const HANDSHAKE_MAX_BYTES = 1024 * 1024;
/** How long the `DELETE` that ends a session may take. */
export const SESSION_END_TIMEOUT_MS = 1000;
/** The longest a message nobody waits for (a notification) may take. */
export const NOTIFICATION_TIMEOUT_MS = 5000;
export const MAX_REDIRECTS = 5;
