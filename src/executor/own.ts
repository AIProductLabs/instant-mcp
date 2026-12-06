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
