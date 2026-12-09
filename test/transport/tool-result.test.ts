// What an MCP client is given for each kind of neutral result.
import { describe, expect, it } from "vitest";
import { toMcpToolResult } from "../../src/transport/index.js";

describe("toMcpToolResult", () => {
  it("writes an upstream response as status line, content type and body", () => {
    expect(
      toMcpToolResult({
        ok: true,
        status: 200,
        statusText: "OK",
        contentType: "application/json",
        body: '{"id":7}',
        truncated: false,
      }),
    ).toEqual({
      content: [
        {
          type: "text",
          text: 'HTTP 200 OK\nContent-Type: application/json\n\n{"id":7}',
        },
      ],
    });
  });

  it("leaves out a status text and a content type the response did not have", () => {
    expect(
      toMcpToolResult({
        ok: true,
        status: 204,
        body: "(empty body)",
        truncated: false,
      }),
    ).toEqual({
      content: [{ type: "text", text: "HTTP 204\n\n(empty body)" }],
    });
  });

  it("marks a non-2xx response as an error", () => {
    expect(
      toMcpToolResult({
        ok: false,
        status: 404,
        statusText: "Not Found",
        body: "no such pet",
        truncated: false,
      }),
    ).toEqual({
      isError: true,
      content: [{ type: "text", text: "HTTP 404 Not Found\n\nno such pet" }],
    });
  });

  it("writes a call without a response as its code and message", () => {
    expect(
      toMcpToolResult({
        ok: false,
        errorCode: "timeout",
        body: "no complete response within 2000 ms",
        truncated: false,
      }),
    ).toEqual({
      isError: true,
      content: [
        {
          type: "text",
          text: "Error (timeout): no complete response within 2000 ms",
        },
      ],
    });
  });

  it("gives an answer of the runtime's own as it is", () => {
    expect(
      toMcpToolResult({
        ok: true,
        contentType: "application/json",
        body: '{"total":0,"operations":[]}',
        truncated: false,
      }),
    ).toEqual({
      content: [{ type: "text", text: '{"total":0,"operations":[]}' }],
    });
  });
});
