# Implementation Plan: CORS on `/mcp` for MCP clients that run in a browser

**Branch**: `fv/92-work` | **Date**: 2026-12-06 | **Spec**: [spec.md](spec.md)

## Summary

`src/config/schema.ts` gets `server.cors.allowedOrigins`. `HttpTransportAdapter` takes the list as
`corsOrigins`, accepts a listed origin in its `Origin` check, answers that origin's preflight on
`/mcp` before authentication, and sets the CORS headers on that origin's other responses from
`/mcp`. `serve` passes the list and prints it. No dependency is added.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Compliant. Pages are listed one by one; the default is none and there is no wildcard. |
| II. Fixed, validated upstream destinations | Not affected. |
| III. Secrets out of config, logs, output | Compliant. The configuration holds origins, not secrets. A preflight is answered without reading a token. |
| IV. Small internal interfaces | Compliant. One option on the adapter; no new module. |
| V. Portable core | Compliant. Header handling in the adapter, on `node:http`. |
| VI. Safety boundaries are tested | Compliant. `test/transport/cors.test.ts` covers the Host and Origin checks with CORS configured, the refusal of other origins, and the unconfigured case. |

No deviations.

## Design decisions

- **No wildcard, with or without authentication.** The issue leaves this to a maintainer; none has
  decided otherwise, so it is refused, and the reasons are these. With a token, CORS decides which
  pages may read answers obtained with it; `*` would let any page that got hold of a token use it
  from a browser, and would say nothing about who the operator meant. Without a token the server
  is on a loopback address, where the `Origin` check is the protection against the web pages a
  person visits; `*` would remove it. A list costs the operator one line per page.
- **An entry must equal `new URL(entry).origin`.** Browsers send that form, and the comparison
  with `Origin` is a string comparison. An entry in another form (`https://A.example:443/`) would
  be accepted and never match, which is hard to find; it is an error instead. `URL` accepts `*` in
  a host name, so `*` is refused separately. The JSON Schema states the part it can (a pattern);
  case and the default port are the loader's.
- **`server.cors` is absent from the resolved configuration when the list is empty**, as
  `server.auth` is absent when unset, so "configured" is one test.
- **Any `OPTIONS /mcp` from a listed origin is answered `204`**, whether or not it carries
  `Access-Control-Request-Method`. Nothing else uses `OPTIONS` on this path.
- **The allowed request headers are a fixed list**: `authorization`, `content-type`, `accept`,
  `mcp-protocol-version` (the headers SDK 1.32 sends on a POST), and `mcp-session-id` and
  `last-event-id`, which it sends once a server has given it a session or a stream. This server
  gives neither, but a client that keeps one from elsewhere must not fail its preflight. Echoing
  `Access-Control-Request-Headers` would allow anything.
- **`Access-Control-Max-Age: 600`.** Long enough that a session does one preflight; short enough
  that a browser forgets an origin soon after it is removed from the list.
- **Headers are set on the response object before authentication**, so every later answer from
  `/mcp` to that origin has them: `401`, `403`, `405`, `400`, `413`, `504`, `500`, and the SDK
  transport's own response.
- **`Vary: Origin` is on every response from `/mcp` once a list is configured**, also to origins
  that are not listed, because the response then differs by `Origin`. It is not an
  `Access-Control-` header and gives an unlisted page nothing. With no list it is not sent.
- **The Host and Origin checks run first, and a request they refuse gets no CORS header.** A
  browser sets `Origin` itself, so a rebinding page sends its own origin and cannot claim a listed
  one. The test still sends the listed origin with a foreign `Host`, to show that the `Host` check
  does not depend on `Origin`.
- **Only `/mcp`.** `/healthz` is for probes. The protected resource metadata already sends
  `Access-Control-Allow-Origin: *` and is left as it is; see below.
- **A notice at startup**, like the one for `server.auth`, and a second line when there is no
  `server.auth`: a listed page can then call the tools with no token.

## Not done here

- **A preflight on the protected resource metadata.** The SDK client asks for it with an
  `MCP-Protocol-Version` header, which makes the browser send a preflight; that is answered `405`.
  The SDK then asks again without the header, which needs no preflight and succeeds. Answering the
  preflight would change responses when nothing is configured.
- **`Access-Control-Allow-Private-Network`.** Some browsers ask for it when a public page calls a
  loopback or private address. The issue says nothing else is relaxed.

## Not verified

- **A real browser.** The tests apply the browser's rules in a `fetch` wrapper (Origin, the
  preflight for headers that are not safelisted, the check of `Access-Control-Allow-Origin`, and
  hiding response headers that are not exposed) and run the SDK client through it. No browser and
  no MCP Inspector was run against the server.

## Verified

- `test/transport/cors.test.ts`, `test/config-server.test.ts`, `test/config-json-schema.test.ts`,
  `test/cli-http.test.ts`.
- The responses in `docs/how-to/connect-from-a-browser.md` are what this build answered to those
  `curl` commands (headers that every response has, such as `Date`, are left out).
