import { AsyncLocalStorage } from "node:async_hooks";

const reads = new AsyncLocalStorage<(value: string) => void>();

/**
 * Runs `fn`, and gives `sink` every value a store returns while it runs, in
 * the calls `fn` makes and awaits. The executor runs each tool call inside
 * it, so a value read for a request is redacted from that request's result
 * and log line whether or not the code that read it lists it as a secret.
 */
export function collectStoreReads<T>(
  sink: (value: string) => void,
  fn: () => T,
): T {
  return reads.run(sink, fn);
}

/** Called by a store with each value it returns. */
export function noteStoreRead(value: string): void {
  reads.getStore()?.(value);
}
