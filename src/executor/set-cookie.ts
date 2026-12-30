import type { HttpResponse } from "./types.js";

/** What is read of a cookie an answer sets (RFC 6265, 5.2). */
export interface SetCookie {
  readonly value: string;
  /** From now. Absent for a cookie of the session. Not positive: deleted. */
  readonly lifetimeMs?: number;
}

/**
 * The cookies an answer sets, by name. The last one of a name counts, as in a
 * browser. `Domain` and `Path` are not read: who asks decides where a cookie
 * goes. `now` is the time `Expires` is compared with.
 */
export function readSetCookie(
  response: Pick<HttpResponse, "headers" | "setCookies">,
  now: number,
): ReadonlyMap<string, SetCookie> {
  const joined = response.headers["set-cookie"];
  // A client that does not keep them apart: right for one cookie.
  const lines = response.setCookies ?? (joined === undefined ? [] : [joined]);
  const cookies = new Map<string, SetCookie>();
  for (const line of lines) {
    const [pair = "", ...attributes] = line.split(";");
    const equals = pair.indexOf("=");
    if (equals < 1) continue;
    let maxAge: number | undefined;
    let expires: number | undefined;
    for (const attribute of attributes) {
      const at = attribute.indexOf("=");
      if (at < 0) continue;
      const name = attribute.slice(0, at).trim().toLowerCase();
      const value = attribute.slice(at + 1).trim();
      if (name === "max-age" && /^-?\d{1,12}$/.test(value))
        maxAge = Number(value) * 1000;
      if (name === "expires") {
        const date = Date.parse(value);
        if (!Number.isNaN(date)) expires = date - now;
      }
    }
    const lifetimeMs = maxAge ?? expires;
    const name = pair.slice(0, equals).trim();
    cookies.set(name, {
      value: pair.slice(equals + 1).trim(),
      ...(lifetimeMs !== undefined && { lifetimeMs }),
    });
  }
  return cookies;
}
