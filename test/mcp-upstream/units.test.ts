import { describe, expect, it } from "vitest";
import {
  EventStreamReader,
  parseUpstreamUrl,
  redactJson,
  redactText,
  UpstreamUrlError,
} from "../../src/mcp-upstream/index.js";

const bytes = (text: string) => new TextEncoder().encode(text);

describe("EventStreamReader", () => {
  it("gives the data of each complete event, in order", () => {
    const reader = new EventStreamReader();
    expect(
      reader.push(bytes('event: message\ndata: {"a":1}\n\ndata: {"b":2}\n\n')),
    ).toEqual(['{"a":1}', '{"b":2}']);
  });

  it("waits for the blank line, across pieces of any size", () => {
    const reader = new EventStreamReader();
    const all = bytes('id: 7\ndata: {"text":"héllo"}\n\n');
    const seen: string[] = [];
    // One byte at a time: a multi-byte character is split too.
    for (const byte of all) seen.push(...reader.push(Uint8Array.of(byte)));
    expect(seen).toEqual(['{"text":"héllo"}']);
  });

  it("reads CRLF, CR and LF line ends, also split between pieces", () => {
    const reader = new EventStreamReader();
    expect(reader.push(bytes("data: one\r"))).toEqual([]);
    expect(reader.push(bytes("\n\r\ndata: two\r\rdata: three\n\n"))).toEqual([
      "one",
      "two",
      "three",
    ]);
  });

  it("joins data lines, and drops comments, other fields and other events", () => {
    const reader = new EventStreamReader();
    expect(
      reader.push(
        bytes(
          "﻿: keep-alive\nretry: 100\ndata: a\ndata:b\nnothing\n\n" +
            "event: endpoint\ndata: /elsewhere\n\n" +
            "id: 1\ndata: \n\n" +
            "id: 2\n\n",
        ),
      ),
    ).toEqual(["a\nb"]);
  });

  it("gives nothing for an event the stream did not finish", () => {
    const reader = new EventStreamReader();
    expect(reader.push(bytes('data: {"a":1}\n'))).toEqual([]);
  });
});

describe("parseUpstreamUrl", () => {
  const strict = { allowPrivateNetwork: false };

  it("accepts https with a host, a port and a path", () => {
    expect(
      parseUpstreamUrl("https://mcp.example.com:8443/v1/mcp", strict).href,
    ).toBe("https://mcp.example.com:8443/v1/mcp");
  });

  it("accepts plain http only when a private network is allowed", () => {
    expect(() => parseUpstreamUrl("http://mcp.internal/mcp", strict)).toThrow(
      UpstreamUrlError,
    );
    expect(
      parseUpstreamUrl("http://mcp.internal/mcp", { allowPrivateNetwork: true })
        .protocol,
    ).toBe("http:");
  });

  it.each([
    ["not a URL", "mcp.example.com/mcp"],
    ["another scheme", "ftp://mcp.example.com/mcp"],
    ["a script", "javascript:alert(1)"],
    ["user info", "https://user:secret-pass@mcp.example.com/mcp"],
    ["a user name", "https://user@mcp.example.com/mcp"],
    ["a query", "https://mcp.example.com/mcp?key=secret-key"],
    ["an empty query", "https://mcp.example.com/mcp?"],
    ["a fragment", "https://mcp.example.com/mcp#x"],
  ])("refuses %s, without repeating the URL", (_name, value) => {
    let message = "";
    try {
      parseUpstreamUrl(value, { allowPrivateNetwork: true });
    } catch (error) {
      expect(error).toBeInstanceOf(UpstreamUrlError);
      message = (error as Error).message;
    }
    expect(message).not.toBe("");
    expect(message).not.toMatch(/secret|example\.com/);
  });
});

describe("redactJson", () => {
  it("replaces a secret in every string, member names included", () => {
    const value = {
      text: "token abc123 here",
      list: ["abc123", 7, null, true, { deep: "xabc123x" }],
      abc123: "named",
    };
    expect(redactJson(value, ["abc123"])).toEqual({
      text: "token [REDACTED] here",
      list: ["[REDACTED]", 7, null, true, { deep: "x[REDACTED]x" }],
      "[REDACTED]": "named",
    });
    // The value given is not changed.
    expect(value.text).toBe("token abc123 here");
  });

  it("replaces the forms a secret takes inside JSON and inside a URL", () => {
    const secret = 'a"b c+d';
    const out = redactJson(
      { json: JSON.stringify({ secret }), url: encodeURIComponent(secret) },
      [secret],
    );
    expect(JSON.stringify(out)).not.toContain("b c+d");
    expect(out.url).toBe("[REDACTED]");
  });

  it("keeps a member named __proto__ a member", () => {
    const value = JSON.parse('{"__proto__":{"polluted":"s3cret"}}') as object;
    const out = redactJson(value, ["s3cret"]);
    expect(Object.keys(out)).toEqual(["__proto__"]);
    expect(({} as { polluted?: string }).polluted).toBeUndefined();
    expect(JSON.stringify(out)).toBe('{"__proto__":{"polluted":"[REDACTED]"}}');
  });

  it("gives the value back when there is nothing to redact", () => {
    const value = { a: "b" };
    expect(redactJson(value, [])).toBe(value);
    expect(redactJson(value, [""])).toBe(value);
    expect(redactText("a b", ["b"])).toBe("a [REDACTED]");
  });
});
