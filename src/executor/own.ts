/**
 * An empty record with no prototype. Keys that come from outside (parameter
 * names, header names) cannot shadow or reach an `Object.prototype` member on
 * it: `hasOwnProperty` and `__proto__` are ordinary keys like any other.
 */
export function emptyRecord<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

/**
 * Define `key` as an own, enumerable data property. Unlike `target[key] = v`,
 * a key of `__proto__` (a legal parameter or header name) does not invoke the
 * prototype setter.
 */
export function setOwn<T>(
  target: Record<string, T>,
  key: string,
  value: T,
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}
