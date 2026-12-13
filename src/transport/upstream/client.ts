import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  CallToolResultSchema,
  LATEST_PROTOCOL_VERSION,
  McpError,
  SUPPORTED_PROTOCOL_VERSIONS,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { readVersion } from "../../cli/version.js";
import type { HttpSettings } from "../../config/index.js";
import {
  NodeHttpClient,
  type CredentialProvider,
  type StreamingHttpClient,
} from "../../executor/index.js";
import {
  ANSWER_ALLOWANCE_BYTES,
  DEFAULT_MAX_LIST_BYTES,
  DEFINITION_FIELDS,
  HANDSHAKE_MAX_BYTES,
  MAX_LIST_PAGES,
  MAX_LIST_TOOLS,
  parseUpstreamUrl,
  redactJson,
  redactText,
  timedOut,
  UpstreamError,
  UpstreamPoster,
  type PostContext,
  type UpstreamClient,
  type UpstreamContentBlock,
  type UpstreamRequestOptions,
  type UpstreamToolCall,
  type UpstreamToolDefinition,
  type UpstreamToolList,
  type UpstreamToolResult,
} from "../../mcp-upstream/index.js";
import { sanitizeLine } from "../../openapi/sanitize.js";
import { collectStoreReads } from "../../store/index.js";
import { PostTransport, withPostContext } from "./post-transport.js";

export interface McpUpstreamClientOptions {
  /** The MCP server's URL: the only address requests go to. */
  readonly url: string;
  /** The limits of one call, and whether a private address is allowed. */
  readonly http: HttpSettings;
  /** Default: {@link NodeHttpClient} honoring `http.allowPrivateNetwork`. */
  readonly httpClient?: StreamingHttpClient;
  /** Where the credential comes from. Absent means requests carry none. */
  readonly credentialProvider?: CredentialProvider;
  /** Bound on all pages of a tool list together. Default 5 MiB. */
  readonly maxListBytes?: number;
}

/**
 * One page of `tools/list`, read loosely: a definition is kept as it was
 * sent, so that a pin covers what the upstream said, and one malformed tool
 * does not hide the others. Definitions are checked where a catalog is made.
 */
const ToolPageSchema = z.looseObject({
  tools: z.array(z.looseObject({ name: z.string() })),
  nextCursor: z.string().optional(),
});

/** One handshake and what it settled. */
interface Connection {
  readonly client: Client;
  readonly transport: PostTransport;
  readonly protocolVersion: string;
  readonly server: { readonly name: string; readonly version: string };
}

/** The SDK cancels a request of its own accord only after the call's limit. */
const SDK_TIMEOUT_SLACK_MS = 5000;

/**
 * {@link UpstreamClient} on the SDK's client, over a transport that only
 * posts. The handshake is done once, on the first request that needs the
 * upstream, and shared by the calls that wait for it. The session, when the
 * upstream assigns one, is one for the process: never a caller's.
 *
 * It declares no client capability, so a conforming upstream asks nothing
 * of it (no sampling, no elicitation, no roots), and it sends `initialize`,
 * `tools/list` and `tools/call` and no other request.
 */
export class McpUpstreamClient implements UpstreamClient {
  private readonly poster: UpstreamPoster;
  private readonly http: HttpSettings;
  private readonly maxListBytes: number;
  private readonly version = readVersion();
  private connection: Promise<Connection> | undefined;
  private closed = false;
  /** Aborted by `close`: every exchange that is under way is dropped. */
  private readonly shutdown = new AbortController();

  /** Throws `UpstreamUrlError` for a URL that is not accepted. */
  constructor(options: McpUpstreamClientOptions) {
    this.http = options.http;
    this.maxListBytes = options.maxListBytes ?? DEFAULT_MAX_LIST_BYTES;
    this.poster = new UpstreamPoster({
      url: parseUpstreamUrl(options.url, {
        allowPrivateNetwork: options.http.allowPrivateNetwork,
      }),
      httpClient:
        options.httpClient ??
        new NodeHttpClient({
          allowPrivateNetwork: options.http.allowPrivateNetwork,
        }),
      ...(options.credentialProvider !== undefined && {
        credentialProvider: options.credentialProvider,
      }),
      userAgent: `instant-mcp/${this.version}`,
    });
  }

  listTools(options: UpstreamRequestOptions = {}): Promise<UpstreamToolList> {
    return this.run(options, false, this.maxListBytes, async (context) => {
      const tools: UpstreamToolDefinition[] = [];
      const names = new Set<string>();
      const cursors = new Set<string>();
      let cursor: string | undefined;
      for (let page = 1; ; page++) {
        if (page > MAX_LIST_PAGES)
          throw new UpstreamError(
            "response-too-large",
            `the upstream MCP server's tool list has more than ${MAX_LIST_PAGES} pages`,
          );
        const result = await this.request(
          context,
          {
            method: "tools/list",
            ...(cursor !== undefined && { params: { cursor } }),
          },
          ToolPageSchema,
        );
        for (const tool of result.tools) {
          if (tools.length >= MAX_LIST_TOOLS)
            throw new UpstreamError(
              "response-too-large",
              `the upstream MCP server lists more than ${MAX_LIST_TOOLS} tools`,
            );
          if (names.has(tool.name))
            throw new UpstreamError(
              "invalid-response",
              "the upstream MCP server lists two tools with one name",
            );
          names.add(tool.name);
          tools.push(definitionOf(tool));
        }
        cursor = result.nextCursor;
        if (cursor === undefined) break;
        if (cursors.has(cursor))
          throw new UpstreamError(
            "invalid-response",
            "the upstream MCP server's tool list repeats a page",
          );
        cursors.add(cursor);
      }
      const { protocolVersion, server } = await this.within(
        this.handshaken(),
        context,
      );
      return { protocolVersion, server, tools };
    });
  }

  callTool(
    call: UpstreamToolCall,
    options: UpstreamRequestOptions = {},
  ): Promise<UpstreamToolResult> {
    const maxBytes = this.http.maxResponseBytes + ANSWER_ALLOWANCE_BYTES;
    return this.run(options, call.isWrite, maxBytes, async (context) => {
      const result = await this.request(
        context,
        {
          method: "tools/call",
          params: { name: call.name, arguments: { ...call.arguments } },
        },
        CallToolResultSchema,
      );
      // A task in place of a result, and a result that asks the caller for
      // something first (revision 2026-07-28), are not proxied.
      const kind: unknown = result["resultType"];
      if (
        result["task"] !== undefined ||
        (kind !== undefined && kind !== "complete")
      )
        throw new UpstreamError(
          "upstream-unsupported",
          "the upstream MCP server's tool asks for input or runs as a task, and neither is proxied",
        );
      const { secrets } = context;
      return {
        content: result.content as readonly UpstreamContentBlock[],
        ...(result.structuredContent !== undefined && {
          structuredContent: result.structuredContent,
        }),
        isError: result.isError === true,
        redact: (text: string) => redactText(text, secrets),
      };
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    // First, so that no call, no handshake and no notice of a cancelling
    // keeps a connection or a timer after this returns. The `DELETE` below
    // has limits of its own.
    this.shutdown.abort();
    const pending = this.connection;
    this.connection = undefined;
    if (pending === undefined) return;
    // A handshake that was still running has just been dropped, and with
    // it any session it was about to get: there is none to end.
    const connection = await pending.catch(() => undefined);
    if (connection === undefined) return;
    const { transport } = connection;
    if (transport.sessionId !== undefined)
      await this.poster.endSession(
        transport.sessionId,
        transport.negotiatedVersion,
      );
    await connection.client.close().catch(() => undefined);
  }

  /**
   * One request of a caller: its limits, its secrets, and one kind of
   * failure. What it returns and what it throws have the secrets redacted.
   */
  private run<T>(
    options: UpstreamRequestOptions,
    isWrite: boolean,
    maxBytes: number,
    fn: (context: PostContext) => Promise<T>,
  ): Promise<T> {
    const context: PostContext = {
      deadline: Date.now() + this.http.timeoutMs,
      timeoutMs: this.http.timeoutMs,
      signal:
        options.signal === undefined
          ? this.shutdown.signal
          : AbortSignal.any([options.signal, this.shutdown.signal]),
      isWrite,
      maxBytes,
      bytes: 0,
      secrets: [...(options.secrets ?? [])],
      onDispatch: options.onDispatch,
      beforeDispatch: options.beforeDispatch,
      beforeRepeat: options.beforeRepeat,
    };
    // Every value read from the store while the request ran is redacted too,
    // whether or not the provider lists it.
    return collectStoreReads(
      (value) => context.secrets.push(value),
      async () => {
        try {
          return redactJson(await fn(context), context.secrets);
        } catch (error) {
          throw this.failure(error, context);
        }
      },
    );
  }

  /** Sends one request, on a new session once if the upstream forgot the old. */
  private async request<T extends z.ZodType>(
    context: PostContext,
    request: { method: string; params?: Record<string, unknown> },
    schema: T,
  ): Promise<z.infer<T>> {
    for (let again = false; ; again = true) {
      const pending = this.handshaken();
      const connection = await this.within(pending, context);
      try {
        return await this.send(connection, context, request, schema);
      } catch (error) {
        const failure = this.failure(error, context);
        if (failure.code !== "upstream-session-ended") throw failure;
        // The next request, of this call or another, does the handshake.
        if (this.connection === pending) this.connection = undefined;
        // A write is not sent twice: its caller is told, and calls again.
        if (context.isWrite) throw failure;
        if (again)
          throw new UpstreamError(
            "upstream-http",
            `the upstream MCP server answered HTTP ${failure.status}`,
            failure.status,
          );
        context.beforeRepeat?.();
      }
    }
  }

  private async send<T extends z.ZodType>(
    connection: Connection,
    context: PostContext,
    request: { method: string; params?: Record<string, unknown> },
    schema: T,
  ): Promise<z.infer<T>> {
    const { signal } = context;
    if (signal?.aborted)
      throw new UpstreamError("cancelled", "the request was cancelled");
    // The SDK tells the upstream once that the request was cancelled, and
    // sends the reason with it: a fixed word, not whatever the caller's
    // signal carries.
    const cancel = new AbortController();
    // At shutdown the notice is not sent: the transport sends nothing then.
    const onAbort = () => cancel.abort("cancelled");
    signal?.addEventListener("abort", onAbort, { once: true });
    context.failure = undefined;
    try {
      return (await withPostContext(context, () =>
        connection.client.request(request as never, schema as never, {
          signal: cancel.signal,
          timeout:
            Math.max(0, context.deadline - Date.now()) + SDK_TIMEOUT_SLACK_MS,
        }),
      )) as z.infer<T>;
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  }

  /**
   * The handshake of this process: started by the first request that needs
   * the upstream, and shared by every call that waits for it. It has limits
   * of its own, so that a caller who gives up does not end it for the
   * others. One that failed is not kept: the next request starts another.
   */
  private handshaken(): Promise<Connection> {
    if (this.closed)
      return Promise.reject(
        new UpstreamError("cancelled", "the server is shutting down"),
      );
    if (this.connection !== undefined) return this.connection;
    const pending = this.handshake();
    this.connection = pending;
    pending.catch(() => {
      if (this.connection === pending) this.connection = undefined;
    });
    return pending;
  }

  /** Waits for the handshake, for no longer than the call may last. */
  private within(
    pending: Promise<Connection>,
    context: PostContext,
  ): Promise<Connection> {
    const { signal } = context;
    return new Promise<Connection>((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      };
      const onAbort = () => {
        done();
        reject(new UpstreamError("cancelled", "the request was cancelled"));
      };
      const timer = setTimeout(
        () => {
          done();
          reject(timedOut(context));
        },
        Math.max(0, context.deadline - Date.now()),
      );
      // Attached in every case, so that a handshake that fails is never a
      // rejection nobody handles.
      pending.then(
        (connection) => {
          done();
          const { sessionId } = connection.transport;
          if (sessionId !== undefined) context.secrets.push(sessionId);
          resolve(connection);
        },
        (error: unknown) => {
          done();
          reject(error);
        },
      );
      if (signal?.aborted) return onAbort();
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  private async handshake(): Promise<Connection> {
    const context: PostContext = {
      deadline: Date.now() + this.http.timeoutMs,
      timeoutMs: this.http.timeoutMs,
      signal: this.shutdown.signal,
      isWrite: false,
      maxBytes: HANDSHAKE_MAX_BYTES,
      bytes: 0,
      secrets: [],
    };
    const transport = new PostTransport(
      this.poster,
      this.http.timeoutMs,
      this.shutdown.signal,
    );
    // No capability: the upstream is offered nothing to ask for.
    const client = new Client(
      { name: "instant-mcp", version: this.version },
      { capabilities: {} },
    );
    // What goes wrong outside a request (a notification that was not
    // accepted) has no caller to tell, and is not logged: it may hold text
    // of the upstream.
    client.onerror = () => undefined;
    return collectStoreReads(
      (value) => context.secrets.push(value),
      async () => {
        try {
          await withPostContext(context, () =>
            client.connect(transport, {
              timeout: this.http.timeoutMs + SDK_TIMEOUT_SLACK_MS,
            }),
          );
        } catch (error) {
          const offered = transport.offeredVersion;
          if (
            context.failure === undefined &&
            offered !== undefined &&
            !SUPPORTED_PROTOCOL_VERSIONS.includes(offered as string)
          )
            throw new UpstreamError(
              "upstream-protocol",
              `the upstream MCP server speaks protocol revision ${revision(offered, context.secrets)}; Instant MCP speaks ${LATEST_PROTOCOL_VERSION} and earlier`,
            );
          throw this.failure(error, context);
        }
        const info = client.getServerVersion();
        return {
          client,
          transport,
          protocolVersion: transport.negotiatedVersion ?? "",
          server: redactJson(
            { name: info?.name ?? "", version: info?.version ?? "" },
            context.secrets,
          ),
        };
      },
    );
  }

  /** One kind of error for whatever a request met, with nothing secret in it. */
  private failure(error: unknown, context: PostContext): UpstreamError {
    const failure = this.classify(error, context);
    // Whatever made the error, it is redacted for the call that receives
    // it. The handshake is shared, and its error was made without knowing
    // the values this caller named; the session id of this call may be
    // newer than the error too. A changed message means a new error, so
    // that the stack does not keep the old one.
    const message = redactText(failure.message, context.secrets);
    return message === failure.message
      ? failure
      : new UpstreamError(
          failure.code,
          message,
          failure.status,
          failure.rpcCode,
        );
  }

  private classify(error: unknown, context: PostContext): UpstreamError {
    if (error instanceof UpstreamError) return error;
    // What the transport met, which the SDK reports as an error of its own.
    if (context.failure !== undefined) return context.failure;
    if (context.signal?.aborted)
      return new UpstreamError("cancelled", "the request was cancelled");
    if (Date.now() >= context.deadline) return timedOut(context);
    if (error instanceof McpError) {
      // The one place text of the upstream is in an error: one line, cut.
      const said = sanitizeLine(
        redactText(
          error.message.replace(/^MCP error -?\d+: /, ""),
          context.secrets,
        ),
        200,
      );
      return new UpstreamError(
        "upstream-error",
        `the upstream MCP server answered with an error (${error.code})` +
          (said === undefined ? "" : `: ${said}`),
        undefined,
        error.code,
      );
    }
    // A result that is not what the protocol says it is, and anything else.
    return new UpstreamError(
      "invalid-response",
      "the upstream MCP server's answer is not a valid result",
    );
  }
}

/** The seven fields of a definition, as sent. */
function definitionOf(tool: {
  readonly name: string;
  readonly [key: string]: unknown;
}): UpstreamToolDefinition {
  const definition: Record<string, unknown> = {};
  for (const field of DEFINITION_FIELDS)
    if (Object.hasOwn(tool, field) && tool[field] !== undefined)
      definition[field] = tool[field];
  return definition as unknown as UpstreamToolDefinition;
}

/**
 * A protocol revision the upstream named, safe to print. It is text of the
 * upstream like any other: one that repeats the credential or the session
 * id has it redacted, and what is left is then not a revision.
 */
function revision(value: unknown, secrets: readonly string[]): string {
  return typeof value === "string" &&
    /^[0-9A-Za-z.-]{1,32}$/.test(redactText(value, secrets))
    ? value
    : "that is not known";
}
