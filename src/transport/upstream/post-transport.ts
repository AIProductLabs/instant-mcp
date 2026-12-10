import { AsyncLocalStorage } from "node:async_hooks";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  JSONRPCMessageSchema,
  type JSONRPCMessage,
} from "@modelcontextprotocol/sdk/types.js";
import {
  fromHttp,
  NOTIFICATION_TIMEOUT_MS,
  UpstreamError,
  type PostContext,
  type UpstreamPoster,
} from "../../mcp-upstream/index.js";

/**
 * The context of the call a message is sent for. The SDK's client takes no
 * such thing through `request`, so it travels beside it.
 */
const calls = new AsyncLocalStorage<PostContext>();

/** Runs `fn` with `context` as the limits of every request it sends. */
export function withPostContext<T>(context: PostContext, fn: () => T): T {
  return calls.run(context, fn);
}

/**
 * The transport under the SDK's client towards an MCP upstream: every
 * message is one bounded `POST` through {@link UpstreamPoster}. It opens no
 * stream with `GET`, which the SDK's own HTTP transport does, and so keeps
 * nothing open between calls.
 *
 * `send` of a request returns when its answer was handed to the client, and
 * drops the connection then, whether or not the upstream ended the stream.
 */
export class PostTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  /** Set from the answer to `initialize`, when the upstream assigns one. */
  sessionId?: string;
  /**
   * The revision the upstream answered `initialize` with, whether or not
   * the client accepts it.
   */
  offeredVersion?: unknown;
  private protocolVersion: string | undefined;

  constructor(
    private readonly poster: UpstreamPoster,
    private readonly timeoutMs: number,
    /**
     * Aborted when the client closes. The limits of a call include it, so
     * an exchange under way is dropped then; this transport sends nothing
     * afterwards.
     */
    private readonly shutdown: AbortSignal,
  ) {}

  start(): Promise<void> {
    return Promise.resolve();
  }

  /** Called by the SDK's client once the handshake settled on a revision. */
  setProtocolVersion(version: string): void {
    this.protocolVersion = version;
  }

  get negotiatedVersion(): string | undefined {
    return this.protocolVersion;
  }

  async send(message: JSONRPCMessage): Promise<void> {
    const call = calls.getStore();
    // Nothing is sent once the client closed: not the answer to a request
    // of the upstream, and not the notice of a cancelling.
    if (this.shutdown.aborted) {
      if ("method" in message && "id" in message)
        throw new UpstreamError("cancelled", "the server is shutting down");
      return;
    }
    const body = new TextEncoder().encode(JSON.stringify(message));
    const options = {
      ...(this.sessionId !== undefined && { sessionId: this.sessionId }),
      ...(this.protocolVersion !== undefined && {
        protocolVersion: this.protocolVersion,
      }),
    };

    if (!("method" in message && "id" in message)) {
      // A notification, or the answer to something the upstream asked.
      // Nobody waits for it, and it is sent even when the call it belongs
      // to was cancelled: the notice of the cancelling is one of these.
      const budget = Math.min(this.timeoutMs, NOTIFICATION_TIMEOUT_MS);
      const waited = call !== undefined && call.signal?.aborted !== true;
      const context: PostContext = {
        deadline: waited ? call.deadline : Date.now() + budget,
        timeoutMs: waited ? call.timeoutMs : budget,
        // Not the call's signal: the notice of a cancelling is sent after
        // it aborted. The client's closing still ends it.
        signal: this.shutdown,
        isWrite: false,
        maxBytes: 0,
        bytes: 0,
        secrets: call?.secrets ?? [],
      };
      await this.poster.post(
        body,
        { ...options, expectAnswer: false },
        context,
        () => true,
      );
      return;
    }

    const { id, method } = message;
    if (call === undefined)
      throw new Error("a request to the upstream needs the limits of a call");
    let answered = false;
    try {
      await this.poster.post(
        body,
        {
          ...options,
          expectAnswer: true,
          ...(method === "initialize" && {
            onSession: (sessionId: string) => (this.sessionId = sessionId),
          }),
        },
        call,
        (value) => {
          const parsed = JSONRPCMessageSchema.safeParse(value);
          if (!parsed.success)
            throw new UpstreamError(
              "invalid-response",
              "the upstream MCP server's answer is not a JSON-RPC message",
            );
          const received = parsed.data;
          if ("method" in received) {
            // A notification is read and, having no handler, dropped. A
            // request is answered "method not found" by the client.
            this.onmessage?.(received);
            return false;
          }
          if (received.id !== id)
            throw new UpstreamError(
              "invalid-response",
              "the upstream MCP server answered another request",
            );
          if (method === "initialize" && "result" in received)
            this.offeredVersion = received.result["protocolVersion"];
          answered = true;
          this.onmessage?.(received);
          return true;
        },
      );
      if (!answered)
        throw new UpstreamError(
          "invalid-response",
          "the upstream MCP server ended its answer without answering the request",
        );
    } catch (error) {
      if (answered) return;
      // The client is given an answer in every case, so that it forgets the
      // request; the reason is kept for whoever made the call.
      call.failure = fromHttp(error, call);
      this.onmessage?.({
        jsonrpc: "2.0",
        id,
        error: { code: -32000, message: "the request failed" },
      });
    }
  }

  close(): Promise<void> {
    this.onclose?.();
    return Promise.resolve();
  }
}
