# Feature Specification: WebSocket, webhook and message queue APIs

**Feature Branch**: `fv/321-work` (issue AIProductLabs/instant-mcp#321)

**Created**: 2026-12-30

**Status**: Proposed. This document and [plan.md](plan.md) are the deliverable of #321: a specification and a
recommendation for each protocol, for a decision. No runtime code changes with them.

**Input**: "#278 left these out because they are not a request with a reply. They are common: 50% of respondents use
webhooks, 35% WebSockets, 8% MQTT and 5% AMQP." The figures are from Postman's 2025 State of the API survey, as the issue
quotes them.

Earlier work this builds on: [312-streamed-answers](../312-streamed-answers/spec.md) (listening up to a limit),
[313-finish-later](../313-finish-later/spec.md) (nothing is kept between calls),
[269-describe-by-hand](../269-describe-by-hand/spec.md) and [272-grpc-unary](../272-grpc-unary/spec.md) (a gateway in
place of a second network client).

## Recommendation

**Build no new connection type now. Publish one guide, for message queues over HTTP, which work today.**

| | Recommendation | Why | What would change it |
| --- | --- | --- | --- |
| **Send to a queue or topic** (AMQP, Kafka, MQTT) | **No client. A guide.** | RabbitMQ, Kafka through a REST proxy and MQTT through EMQX were each called by an unchanged build | A named broker with no HTTP interface, where none can be added |
| **Read from a queue** | **No client. The same guide**, with the rules below | The same. The danger is a lost message, and a client of our own would have it too. | The same |
| **Amazon SQS, AWS IoT Core** | **Wait for #276** | They have an HTTP interface, but want each request signed | #276 is built |
| **WebSocket, one request and its answer** | **Not now.** The design is below. | It can be done safely. Both public APIs tried offer the same call over HTTP. | A named API that has the call only over a WebSocket |
| **WebSocket, listen for a short time** | **Not now**, and only together with the row above | The same connection, with the limits of `response.stream` | The same |
| **Receive webhooks** | **No** | It makes this a server with a store and a public address that strangers write to, and the agent would still have to ask | See "MCP's own events" |
| **AsyncAPI as a source** | **No** | It describes the protocols that are not built, not the HTTP interfaces that work | A WebSocket kind is built |

## What works today

One call of a tool, by a build of 0.23.0 plus #372, with calls described by hand:

| Broker | Send | Read | What reading does |
| --- | --- | --- | --- |
| RabbitMQ 4.4, management API | Works | Works | **Removes the message**, or puts it back marked `redelivered` |
| Redpanda 26.3, its REST proxy for Kafka | Works | Works, from an offset | Nothing. The same call gave the same record twice. |
| EMQX 6.3 (MQTT), its REST API | Works | Only the last retained message | Nothing |
| Google Pub/Sub, REST | The description loads; not called | The same | Hides the message until it is acknowledged, or for a time |

From the documentation, not run:

- **Azure Service Bus** has both forms: peek-lock, which needs a second call to complete, and receive-and-delete.
- **Confluent Cloud's REST API** sends only: it "can't currently consume records".
- **Amazon SQS** keeps a message until it is deleted, and hides it for 30 seconds by default after it was read.
- **RabbitMQ calls its two endpoints a poor fit for production.** Publishing over HTTP is "highly inefficient", and reading is
  "for development and troubleshooting only". For the few messages an agent sends the first is acceptable. For reading, the
  guide must repeat the warning.

## Sending one message

- **Sending is a write**: `allowWrite: true`, sent once, never retried. The calls that were run are `POST`s, so that is so already.
- **The operator fixes the queue or topic** in the path or the body. An input there would let the agent write to any queue
  the account can reach.
- **No answer in time does not mean "not sent".** The agent may send it again. When the receiver can drop duplicates, the
  guide gives the message an id as a required input.
- **"Accepted" does not mean "received".** RabbitMQ answers `200` with `routed: false` when no queue takes the message, and EMQX
  `202` with `no_matching_subscribers`. The description of the tool should say so.
- **The account is the limit that counts.** These HTTP interfaces often administer the whole broker. The guide uses an account
  that can do only what the tools need.

## Reading, and the message that is lost

**A message that is removed when it is read can be lost, and nothing in this server can prevent it.** Both were seen with
RabbitMQ and `ack_requeue_false`:

1. **The client gave up before the answer came.** The queue was empty afterwards, and the agent had nothing.
2. **`response.maxBytes` cut the answer.** Three messages were taken. The agent saw the text of the first; all three were gone.

`http.maxResponseBytes`, `select` and `omit` can do the same as the second. So:

| How the broker reads | Is it a read? | The rule |
| --- | --- | --- |
| **From an offset** (Kafka) | Yes | The best form. The agent carries the offset, and nothing is kept or lost. |
| **A lease, then an acknowledgement** (Pub/Sub, SQS, Service Bus) | **No**: it hides the message from others and counts a delivery | Two tools. The second takes the id from the first, and is called after the work is done. A lost answer comes back when the lease ends. |
| **Removed when read** | **No** | Only where a lost message does not matter. One message at a time and no `maxBytes`. |
| **Read and put back** | **No**: it marks the message and can change the order | For looking only |

- **All but the first need `allowWrite: true`.** None of them is a `GET`, so nothing changes. Where a broker removes with a `GET`,
  the operator writes `access: write`.
- **The server never acknowledges by itself.** It cannot know whether the agent used the message. An automatic acknowledgement
  after the answer is written only moves the loss to the client.
- **A lease is mostly shorter than a person's approval.** The guide says to set it to minutes. A message can always come twice.
- **Up to N messages or T seconds** is what these interfaces take as parameters. The operator fixes both, with the time below
  `http.timeoutMs`.
- **What a message says is untrusted**, more than most answers: whoever may write to the queue writes to the agent. It is a
  tool result like any other, redacted and limited, and never an instruction. The guide advises against giving one agent both a
  queue that strangers fill and a write that matters.

### Why no client of our own

- **Three protocols, three clients.** AMQP, Kafka and MQTT share nothing on the wire. Each library resolves names, connects
  again and keeps connections by itself, and every rule of
  [principle II](../../.specify/memory/constitution.md) would be made and tested again for each. Kafka also sends the client
  to other addresses, those of its brokers.
- **They are made for a connection that stays.** A stateless server would connect, sign in and leave for every call.
- **The alternative is complete.** Unlike a hand-written SOAP call, the HTTP interface gives the same message and the same
  acknowledgement.

## WebSocket: the design, if it is built

One tool call opens a connection, sends one message, waits for the answer, and closes. **Nothing stays open between calls.**

```yaml
operations:
  serverTime:
    websocket:
      path: /ws-api/v3
      send:
        json: { id: "{$callId}", method: time }
      answer:
        where: { id: "{$callId}" }
    access: read
```

- **An answer is found by an id, never by its place.** Kraken sent a status message first, so "the first message" was the wrong
  one. `{$callId}` is made by the server for each call. Without `where` the entry is refused.
- **Everything is a write until the entry says `access: read`.** A WebSocket has no methods to tell by.
- **Sent once.** A connection that closes after the message was sent is an error which says that it may have been carried
  out. In the prototype the server had received it.
- **Listening** has `collect: { where, maxItems, maxMs }` in place of `answer`, with the meaning of `response.stream`: a limit
  is not an error, a break is.
- **Messages before the first `send`**, such as a sign-in or a subscription, are a fixed list of the operator's, each with its
  own `where`. More than that is not offered.

| Rule | How it holds |
| --- | --- |
| Address check | In the `lookup` of the socket, as today. The `ws` package passes it on; **the `WebSocket` built into Node.js ignored it** and connected to a loopback address, so it must not be used. A literal address is checked before connecting. |
| Pinned origin | `wss:` at the host and port of `api.baseUrl`. `ws:` only with `allowPrivateNetwork`. No argument reaches the address. |
| Redirects | Refused |
| Secrets | In the headers of the handshake, as today. In a message only through `credentials`, never as a fixed text. Redacted in what comes back. |
| Size | The largest message, and all of them together, stay under `http.maxResponseBytes`. Compression is off, so nothing can expand. |
| Time | One `http.timeoutMs` for connecting, sending and waiting |
| Call limit | One connection counts as one call |
| Text only | A binary message is an error |

It needs `ws` as a dependency (8.23, which has none of its own), or about as much code as the HTTP client. The recommendation is `ws`.

## Webhooks

**The recommendation is not to receive them.** What it would take:

| Part | What it means here |
| --- | --- |
| A public address | Not possible over stdio, which is how most people run this. Over HTTP, a second path that anyone on the internet can call. |
| A check of the sender | One for each provider. GitHub signs the body alone. Standard Webhooks signs the id, the time and the body. Others have a scheme of their own. |
| A quick answer | GitHub gives 10 seconds. So the event has to be stored before anything is done with it. |
| A place to keep events | Shared by the replicas, with a limit and an end, and protected: events hold personal data. There is none today for anything but sign-in. |
| Whose event it is | With per-person sign-in, an event of one person must not reach another. The provider does not say whose it is. |
| Telling the agent | **Not possible.** MCP as this server speaks it has no message that starts an agent's turn. The agent would have to ask. |

The last row decides it: **an agent that has to ask can ask the API.**

### What to use in its place

1. **The API's own list.** Many providers keep what they send: Stripe's events, for 30 days, and GitHub's repository events. An
   unchanged build read GitHub's. It is a read, signed in as usual, and nothing is lost.
2. **The provider's log of deliveries.** GitHub has one for each webhook, with the payload.
3. **A service that receives and keeps webhooks and has an HTTP API**, or a queue behind a small function. The first part of this
   document then applies. Instant MCP stays without a store, and the check of the sender is done where the event arrives.
4. **`wait` on a status operation** (#313), when the webhook would only say that a job is done.

**Registering a webhook is an ordinary call** and works today. It tells an API to send data to an address, so the operator fixes
that address and does not make it an input.

### MCP's own events

The [Events extension](https://modelcontextprotocol.io/seps/3415-events-extension) (SEP-3415, `io.modelcontextprotocol/events`)
is what the last row of the table lacks: a client subscribes, and an agent starts when something happens. Its text, read on
2026-12-30, has the status "Final". The server offers polling, a stream or signed webhooks to the client.

**Later, and then only polling**, which the extension says needs no state in the server: `events/poll` would call a list
operation the operator named, and the client carries the cursor. No webhook is received for it, and none is sent. Two things
stand against it now:

- **It needs protocol revision `2026-07-28`**, and this server speaks up to `2025-11-25`. MCP's tasks wait for the same move.
- **The official SDK does not have it yet.** Its implementation for TypeScript is in review.

Sending webhooks to a client is a different decision, not made here: a request to an address that the caller supplies, which
principle II forbids.

## AsyncAPI

**Not read.** #209 left it out as "event streams, not request and response". That is no longer quite right: version 3 can say
which message answers which, and where the id is. AsyncAPI's own example for Kraken does both. Still:

- **It describes the broker's protocol.** Nothing in it leads to the HTTP interface, which is what works.
- **Its official parser brings 18 direct dependencies.** This project has 8 in all.
- **If a WebSocket kind is built, the description by hand comes first.** AsyncAPI could then fill it in, once, as the imports of
  #319 do.

## How often these occur

One public description for each of 677 providers in the APIs.guru directory, of which 672 could be read, on 2026-12-30:

| | Providers |
| --- | --- |
| Have a path that names webhooks, mostly to register one | 55 |
| Of these, also have a `GET` whose path ends in `event` or `events` | 17 |
| Describe the webhooks they send (`webhooks`, `x-webhooks`) | 6 |
| Describe a callback | 9 |
| Name a `ws:` or `wss:` server | 0 |

This says little of WebSockets, which OpenAPI is not made for, and it misses event lists that have another name.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Send a message to a queue today (Priority: P1)

1. **Given** the guide and a broker with an HTTP interface, **When** the tool is called, **Then** one message is in the queue.
2. **Given** an argument that names another queue, **Then** nothing is sent.
3. **Given** a call that gets no answer in time, **Then** it was sent once.

### User Story 2 - Read a queue without losing a message (Priority: P1)

1. **Given** a broker that reads from an offset, **When** the same call is made twice, **Then** both have the same messages.
2. **Given** a lease and a client that gives up, **Then** the message comes again after the lease.
3. **Given** reading that removes, **When** the entry lacks `allowWrite: true`, **Then** it is not a tool.

### User Story 3 - Only if a WebSocket kind is built (Priority: P3)

1. **Given** other messages before the answer, **Then** the one with the call's id is returned.
2. **Given** a host that resolves to a private address, **Then** no handshake is sent, and the error names the reason.
3. **Given** a redirect, a message over the limit, a binary message, or no handshake in time, **Then** the call ends with an
   error and the connection is closed.
4. **Given** a connection that breaks after the message was sent, **Then** it is not sent again, and the error says that it may
   have been carried out.
5. **Given** a stream that never ends, **Then** `collect` returns at the first limit with the messages so far.

## Requirements *(mandatory)*

Now, for the guide:

- **FR-001**: It MUST show a complete configuration for sending, for reading from an offset, and for a lease with its
  acknowledgement, and MUST say what was run.
- **FR-002**: It MUST say that reading which removes can lose messages, name both ways, and use one message at a time without
  `maxBytes`.
- **FR-003**: It MUST fix the queue or topic, and use an account with no more rights than the tools need.
- **FR-004**: It MUST say that a message is untrusted text.

If a WebSocket kind is built:

- **FR-005**: The address, origin, time, size and redaction rules MUST hold for it, each with a test of the allowed and the
  refused path.
- **FR-006**: An operation MUST be a write unless its entry says `access: read`.
- **FR-007**: A message MUST be sent once, and an answer MUST be matched by an id.
- **FR-008**: No connection may outlive its call.

Whatever is built:

- **FR-009**: The server MUST NOT acknowledge or remove a message on its own.
- **FR-010**: No address in a message or an event may be requested.

## Decisions for the reviewer

1. **No client for AMQP, Kafka or MQTT.** The HTTP interface of the broker, or a gateway in front of it, is the way.
2. **Publish the guide** "Use a message queue", with one broker for each way of reading. It needs a new issue.
3. **No WebSocket kind now.** Reopen when someone names an API that has the call only there. The design above is the start.
4. **Never receive webhooks in this server.** The other choice needs a store, a public path and a check for each provider, and
   the agent would still have to ask.
5. **MCP Events later, by polling only**, together with the move to protocol revision `2026-07-28`.
6. **AsyncAPI is not a source.** It is looked at again only if decision 3 changes.
7. **SQS and AWS IoT Core wait for #276**, and count as a reason to build it.

## Out of scope

- Connections that stay open between calls, and messages that start an agent's turn.
- Socket.IO, STOMP, NATS, Redis and other protocols on top of these. The rule is the same: use an HTTP interface if there is one.
- Audio and video over a WebSocket.
- Creating queues, topics and subscriptions. If the broker has a call for it, the operator can list it.
