import { describe, expect, it } from "vitest";
import { encodedForms, redact, redactPath } from "../../src/executor/index.js";

describe("redaction", () => {
  it("replaces each secret, the longest first", () => {
    expect(redact("a=token b=token-long", ["token", "token-long"])).toBe(
      "a=[REDACTED] b=[REDACTED]",
    );
  });

  // An empty string matches between every character: redacting it would
  // garble the text, and a set of forms holding it would hide nothing.
  it("ignores an empty secret", () => {
    expect(redact("plain text", [""])).toBe("plain text");
    expect(encodedForms([""])).toEqual([]);
    expect(encodedForms(["", "a+b"])).toEqual([
      "a+b",
      "a%2Bb",
      "a%2bb",
      "a%252Bb",
    ]);
  });

  it("lists the percent-encoded and JSON-escaped forms of a secret", () => {
    expect(encodedForms(["p\"w'd"])).toEqual([
      "p\"w'd",
      "p%22w'd",
      "p%2522w'd",
      "p%22w%27d",
      "p%2522w%2527d",
      "p\\\"w'd",
    ]);
  });

  it("finds a secret however a URL or JSON writes it", () => {
    const secret = "k/1+2=(3) *";
    for (const text of [
      "k%2F1%2B2%3D(3)%20*",
      "k%2f1%2b2%3d(3)%20*",
      "k%2F1%2B2%3D%283%29%20%2A",
      "k%2F1%2B2%3D%283%29+%2A",
      "k%252F1%252B2%253D%25283%2529%2520%252A",
      "k\\/1+2=(3) *",
    ])
      expect(redact(`<${text}>`, encodedForms([secret])), text).toBe(
        "<[REDACTED]>",
      );
  });

  it("replaces a path that reveals a secret once decoded", () => {
    expect(redactPath("/items/s3cret", ["s3cret"])).toBe("/items/[REDACTED]");
    expect(redactPath("/items/s%33cret", ["s3cret"])).toBe("[REDACTED]");
    expect(redactPath("/items/%zz", ["s3cret"])).toBe("/items/%zz");
  });
});
