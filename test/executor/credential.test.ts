// What credential providers share (specs/181-refused-credential): telling
// the refused credential from the one held, and when a token is replaced.
import { describe, expect, it } from "vitest";
import {
  sameCredential,
  statedLifetimeMs,
  tokenTimes,
} from "../../src/executor/index.js";

describe("sameCredential", () => {
  const bearer = (token: string) => ({
    headers: { authorization: `Bearer ${token}` },
  });

  it("holds for the same headers, whatever the case of their names", () => {
    expect(sameCredential(bearer("a"), bearer("a"))).toBe(true);
    expect(
      sameCredential(bearer("a"), { headers: { Authorization: "Bearer a" } }),
    ).toBe(true);
    expect(sameCredential({ headers: {} }, { headers: {} })).toBe(true);
  });

  it("does not hold for another value, another header, or one more header", () => {
    expect(sameCredential(bearer("a"), bearer("b"))).toBe(false);
    // The value is compared as it is: its case matters.
    expect(sameCredential(bearer("a"), bearer("A"))).toBe(false);
    expect(
      sameCredential(bearer("a"), { headers: { "x-api-key": "Bearer a" } }),
    ).toBe(false);
    expect(
      sameCredential(bearer("a"), {
        headers: { authorization: "Bearer a", "x-api-key": "k" },
      }),
    ).toBe(false);
    expect(sameCredential(bearer("a"), { headers: {} })).toBe(false);
  });
});

describe("tokenTimes", () => {
  it("replaces a token a minute before it expires", () => {
    expect(tokenTimes(1_000, 3_600_000)).toEqual({
      renewAt: 1_000 + 3_600_000 - 60_000,
      expiresAt: 1_000 + 3_600_000,
    });
  });

  it("replaces a short-lived token in the last tenth of its life", () => {
    expect(tokenTimes(0, 100_000)).toEqual({
      renewAt: 90_000,
      expiresAt: 100_000,
    });
    expect(tokenTimes(5, 0)).toEqual({ renewAt: 5, expiresAt: 5 });
  });
});

describe("statedLifetimeMs", () => {
  it("reads seconds, as a number or a string of digits", () => {
    expect(statedLifetimeMs(3600)).toBe(3_600_000);
    expect(statedLifetimeMs("28800")).toBe(28_800_000);
    expect(statedLifetimeMs(0)).toBe(0);
  });

  it("is undefined when no usable life is stated", () => {
    for (const value of [undefined, null, -1, "1e3", "", "soon", NaN, {}])
      expect(statedLifetimeMs(value)).toBeUndefined();
    expect(statedLifetimeMs(Infinity)).toBeUndefined();
  });
});
