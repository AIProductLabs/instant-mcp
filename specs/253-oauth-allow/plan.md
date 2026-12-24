# Implementation Plan: Who may call the server, with inbound OAuth

**Branch**: `fv/253-work` | **Date**: 2026-12-23 | **Spec**: [spec.md](spec.md)

## Summary

The `allow` section is built by one function in `src/config/schema.ts` for both modes, with its own
wording for each. `OAuthTokenAuth` asks `admitsToken` (`src/transport/allow.ts`) once a token is
verified.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Compliant. The catalog is unchanged; this narrows who may call it. |
| II. Fixed, validated upstream destinations | Compliant. Nothing new is fetched. |
| III. Secrets out of config, logs, output | Compliant. The log entry has no subject, claim or token; a test checks stderr. |
| IV. Small internal interfaces | Compliant. `challenge` becomes optional on a refusal; one optional callback on the request handler, one method on `Runtime`. |
| V. Portable core on the official SDK | Compliant. The check is in the HTTP transport, so it holds for `serve` and the library. |
| VI. Safety boundaries are tested | Compliant. Each form, each kind of claim value, the order of the checks and the 403 have tests. |

No deviations.

## How a refusal travels

1. `authenticate` returns `{ ok: false, status: 403 }` with no `challenge`. No other refusal lacks one.
2. `McpRequestHandler` answers 403 without the header and calls `callerRefused`.
3. `Runtime.callerRefused` logs the entry. The request's caller was never recorded, so no layer can
   add the subject to it.

`admitted` in `src/auth-server/allow.ts` stays apart: it compares an identity that was already cut
down to scalar claims, and must not begin to accept lists.
