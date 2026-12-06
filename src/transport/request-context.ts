import { AsyncLocalStorage } from "node:async_hooks";

interface RequestContext {
  readonly requestId: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

/** Run `fn` with a request id that {@link currentRequestId} returns inside it. */
export function withRequestId<T>(requestId: string, fn: () => T): T {
  return storage.run({ requestId }, fn);
}

/**
 * The id of the HTTP request being handled, for log lines. Undefined outside
 * an HTTP request (stdio has no request id).
 */
export function currentRequestId(): string | undefined {
  return storage.getStore()?.requestId;
}
