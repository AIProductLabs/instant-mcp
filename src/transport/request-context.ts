import { AsyncLocalStorage } from "node:async_hooks";

interface RequestContext {
  readonly requestId: string;
  subject?: string;
  token?: string;
  writeChallenge?: string;
  deadline?: number;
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

/**
 * Record who the caller of the current request is, once it is authenticated.
 * `token` is the credential the request carried; it is kept only so that it
 * can be redacted from this request's log line and result.
 */
export function setRequestCaller(caller: {
  readonly subject?: string;
  readonly token?: string;
  readonly writeChallenge?: string;
}): void {
  const store = storage.getStore();
  if (store === undefined) return;
  if (caller.subject !== undefined) store.subject = caller.subject;
  if (caller.token !== undefined) store.token = caller.token;
  if (caller.writeChallenge !== undefined)
    store.writeChallenge = caller.writeChallenge;
}

/**
 * The authenticated caller of the current request, when it has an identity:
 * the exact verified subject. Clean it (`sanitizeLine`) before printing it.
 */
export function currentSubject(): string | undefined {
  return storage.getStore()?.subject;
}

/** Record when the current request is given up, in milliseconds since the epoch. */
export function setRequestDeadline(deadline: number): void {
  const store = storage.getStore();
  if (store !== undefined) store.deadline = deadline;
}

/** When the current request is given up. Undefined outside an HTTP request. */
export function currentRequestDeadline(): number | undefined {
  return storage.getStore()?.deadline;
}

/** The access token the current request carried, to redact; never to forward. */
export function currentRequestToken(): string | undefined {
  return storage.getStore()?.token;
}

/**
 * Set when the caller of the current request may not call a tool whose
 * operation is a write: the `WWW-Authenticate` value that says which scopes
 * such a call needs. Undefined when the caller may call every tool, and
 * outside an HTTP request.
 */
export function currentWriteChallenge(): string | undefined {
  return storage.getStore()?.writeChallenge;
}
