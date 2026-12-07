// Inbound bearer tokens: reading them from the environment, the minimum
// length, and the check of an Authorization header.
import { describe, expect, it } from "vitest";
import {
  BearerTokenAuth,
  generateToken,
  InboundAuthError,
  resolveBearerTokens,
} from "../../src/transport/index.js";

const A = "auth-test-token-a-0123456789abcdef";
const B = "auth-test-token-b-0123456789abcdef";
const SHORT = "auth-test-short-token-31-chars-";

function failure(run: () => unknown): Error {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(InboundAuthError);
    return error as Error;
  }
  throw new Error("did not throw");
}

describe("resolveBearerTokens", () => {
  const ref = (...env: string[]) => ({ type: "bearer" as const, env });

  it("reads every variable that is set", () => {
    expect(resolveBearerTokens(ref("T1"), { T1: A })).toEqual([A]);
    expect(resolveBearerTokens(ref("T1", "T2"), { T1: A, T2: B })).toEqual([
      A,
      B,
    ]);
  });

  it("skips a variable that is unset or empty, as long as one is set", () => {
    expect(resolveBearerTokens(ref("T1", "T2"), { T2: B })).toEqual([B]);
    expect(resolveBearerTokens(ref("T1", "T2"), { T1: "", T2: B })).toEqual([
      B,
    ]);
  });

  it("fails when no variable is set, naming the variables", () => {
    expect(failure(() => resolveBearerTokens(ref("T1"), {})).message).toContain(
      "environment variable T1 is not set",
    );
    expect(
      failure(() => resolveBearerTokens(ref("T1", "T2"), { T1: "" })).message,
    ).toContain("none of the environment variables T1, T2 is set");
    // Inherited members are not variables.
    expect(
      failure(() => resolveBearerTokens(ref("toString"), {})).message,
    ).toContain("is not set");
  });

  it("refuses a token under 32 characters without printing it", () => {
    expect(SHORT).toHaveLength(31);
    const error = failure(() =>
      resolveBearerTokens(ref("T1", "T2"), { T1: A, T2: SHORT }),
    );
    expect(error.message).toContain("T2");
    expect(error.message).toContain("shorter than 32 characters");
    expect(error.message).not.toContain(SHORT);
    expect(error.message).not.toContain(A);
  });

  it("refuses a token that a header cannot carry, without printing it", () => {
    for (const bad of [`${A} with space`, `${A}\n`, `${A}é`]) {
      const error = failure(() => resolveBearerTokens(ref("T1"), { T1: bad }));
      expect(error.message).toContain("T1");
      expect(error.message).not.toContain(A);
    }
  });
});

describe("BearerTokenAuth", () => {
  it("accepts any configured token", () => {
    const auth = new BearerTokenAuth([A, B]);
    expect(auth.size).toBe(2);
    expect(auth.check(`Bearer ${A}`)).toBe("ok");
    expect(auth.check(`Bearer ${B}`)).toBe("ok");
    // The scheme name is case-insensitive (RFC 9110).
    expect(auth.check(`bearer ${A}`)).toBe("ok");
    expect(auth.check(`BEARER  ${A} `)).toBe("ok");
  });

  it("reports a missing header", () => {
    const auth = new BearerTokenAuth([A]);
    expect(auth.check(undefined)).toBe("missing");
    expect(auth.check("")).toBe("missing");
  });

  it.each([
    ["another token", `Bearer ${B}`],
    ["a prefix of the token", `Bearer ${A.slice(0, -1)}`],
    ["the token with more after it", `Bearer ${A}x`],
    ["the token in another case", `Bearer ${A.toUpperCase()}`],
    ["the token without a scheme", A],
    ["another scheme", `Basic ${A}`],
    ["the scheme alone", "Bearer"],
    ["two tokens", `Bearer ${A} ${A}`],
    ["a list", `Bearer ${A}, Bearer ${A}`],
  ])("rejects %s", (_name, header) => {
    expect(new BearerTokenAuth([A]).check(header)).toBe("invalid");
  });

  it("cannot be built without a token, or with a weak one", () => {
    expect(failure(() => new BearerTokenAuth([])).message).toContain(
      "at least one token",
    );
    const error = failure(() => new BearerTokenAuth([A, SHORT]));
    expect(error.message).toContain("at least 32");
    expect(error.message).not.toContain(SHORT);
  });
});

describe("generateToken", () => {
  it("makes a different token each time that passes the checks", () => {
    const first = generateToken();
    const second = generateToken();
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first).not.toBe(second);
    expect(new BearerTokenAuth([first]).check(`Bearer ${first}`)).toBe("ok");
    expect(
      resolveBearerTokens({ type: "bearer", env: ["T"] }, { T: first }),
    ).toEqual([first]);
  });
});
