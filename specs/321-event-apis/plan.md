# Implementation Plan: WebSocket, webhook and message queue APIs

**Branch**: `fv/321-work` | **Date**: 2026-12-30 | **Spec**: [spec.md](spec.md)

## Summary

Issue #321 asks for a specification and a decision, and no runtime code. Nothing in `src/` changes with it.

**Recommendation: no new connection type.** Brokers are reached over their HTTP interface, which works today and deserves a
guide. A WebSocket kind is designed and waits for an API that needs it. Webhooks are not received.

## What was tried

Run on 2026-12-30 on Linux with Node.js 22.23, on this branch without changes to `src/`. The brokers ran in containers on
loopback with `allowPrivateNetwork: true`, and each call went through `serve` over stdio and the official SDK's client.

| # | Question | What happened |
| --- | --- | --- |
| P1 | RabbitMQ 4.4.2: send and read by hand-described calls | Sent, `routed: true`. Read with `ack_requeue_true`: both messages, again with `redelivered: true` the second time. With `ack_requeue_false`: both, and then an empty list. The fixed `%2F` in the path arrived as written. |
| P2 | The client gives up before the answer to a read that removes (a proxy held the answer for 1.5 seconds, the client waited 0.7) | **The message was lost.** The queue was empty. |
| P3 | `maxBytes: 300` on a read that removes, with three messages | **All three were removed.** The agent saw the text of one. The note says that the answer was cut, not that messages are gone. |
| P4 | Redpanda 26.3.2, REST proxy: send, and read from an offset | Both work, with `contentType: application/vnd.kafka.json.v2+json` and `accept`. Reading is a `GET`, and twice the same offset gave the same record. |
| P5 | EMQX 6.3.4: publish, and read the retained message | Works. `202` with `no_matching_subscribers` when nobody listens. The payload comes back in base64. A value outside the `enum` was refused before sending. |
| P6 | Google Pub/Sub's Discovery document | `init` read it. `publish`, `pull` and `acknowledge` are tools with `allowWrite: true`, and `pull` is none without it. |
| P7 | GitHub's events of a public repository, in place of a webhook | Three events, as a read. |

P2 and P3 were checked by reading the queue afterwards from outside. The same check found a message that had not been taken.

### WebSocket prototype

About 40 lines with `ws` 8.23.4 and this repository's address check, against a local server that misbehaves. It was not
committed.

| # | Question | What happened |
| --- | --- | --- |
| W1 | A name that resolves to loopback, not allowed | Refused in the lookup. The server saw no handshake. |
| W2 | The same with the `WebSocket` built into Node.js, given the same `lookup` | **It connected.** The option is ignored without a word. |
| W3 | An event and another caller's answer come first | Found by id, two skipped. Taking the first message gave the event. |
| W4 | A message over the limit; a redirect; no handshake | An error each time. The redirect was not followed. |
| W5 | The server drops the connection after it received the message | An error, and the server had received it once |
| W6 | `wss://ws.kraken.com/v2`, `ping` | Answered by id. One status message came first. |
| W7 | `wss://ws-api.binance.us/ws-api/v3`, `time` | Answered by id |

Both exchanges answer a time request over plain HTTP too, which is why they are no reason to build this.

### Read, not run

- The documentation of RabbitMQ, Amazon SQS, Pub/Sub, Azure Service Bus, Confluent Cloud, EMQX, AWS IoT Core, GitHub, Stripe
  and Standard Webhooks, on 2026-12-30.
- SEP-3415 at the `main` branch of the protocol's repository, on 2026-12-30. Articles about it disagree on its status; the text
  itself says "Final".
- AsyncAPI's example for Kraken, and the dependencies of `@asyncapi/parser` 3.6.6.

### Not verified

- **No lease was run.** Pub/Sub was loaded and not called, and SQS and Service Bus were only read about. The guide must run one.
- No broker with TLS, a cluster or an account with few rights. RabbitMQ ran with its administrator, EMQX with an administrator's key.
- Confluent's own REST proxy was not run. Redpanda's speaks the same version 2 calls.
- No WebSocket with a sign-in, and listening was not prototyped.
- No webhook was received, and no service that keeps webhooks was tried.
- No chat application was run.

## The survey

`paths`, `webhooks`, `x-webhooks`, `callbacks`, `servers` and `schemes` of the preferred version of each provider's first API in the
APIs.guru list, by a script that is not committed. Many of the descriptions are old. A path was counted for webhooks by its name.

## If a decision is to build

| What | Where | New issue |
| --- | --- | --- |
| The guide "Use a message queue" | `docs/how-to/` | Yes, if decision 2 is accepted |
| WebSocket kind | A client beside `src/executor/node-http-client.ts` that shares its lookup; an entry `websocket` in `src/config/schema.ts`; a kind in `src/catalog` | Only when an API needs it |
| `events/poll` | After the move to protocol revision `2026-07-28` | Together with that move |

## Constitution Check

Checked against version 1.1.0, for what is recommended.

| Principle | |
| --- | --- |
| I. Explicit, allowlisted exposure | **Holds.** Sending, and reading that removes or hides, are writes and need `allowWrite: true`. |
| II. Fixed, validated upstream destinations | **Holds.** One HTTP client, one origin. Receiving webhooks and sending them to a caller's address are both declined. |
| III. Secrets | **Holds.** Nothing is stored. |
| IV. Small internal interfaces | **Holds.** No new part. |
| V. Portable core | **Holds.** Stateless on every transport. |
| VI. Safety boundaries are tested | **Nothing new to test** now. FR-005 has the list for a WebSocket kind. |

## Risks

- **An operator uses a read that removes and loses messages.** The server cannot see it: to it, that is a `POST` like any other.
  The guide is the only protection.
- **The HTTP interface of a broker often administers it.** The allowlist limits the agent, not whoever gets the credential.
- **"Use a gateway" is one more process** for a broker without an HTTP interface, as for gRPC.
