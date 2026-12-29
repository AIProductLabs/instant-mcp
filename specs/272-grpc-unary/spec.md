# Feature Specification: gRPC services, unary calls

**Feature Branch**: `fv/272-work` (issue AIProductLabs/instant-mcp#272)

**Created**: 2026-12-29

**Status**: Proposed. This document and [plan.md](plan.md) are the deliverable of #272: a
specification and a recommendation, for a decision. No runtime code changes with them. The guide
[Use a gRPC service](../../docs/how-to/use-a-grpc-service.md) is new and works today.

**Input**: "14% of respondents in Postman's 2025 State of the API survey use gRPC, mostly for internal
services. #209 set it to wait because it needs a second network client."

Earlier work this builds on: [209-more-sources](../209-more-sources/spec.md),
[269-describe-by-hand](../269-describe-by-hand/spec.md) and
[271-soap-wsdl](../271-soap-wsdl/spec.md) for the shape of a new kind.

## Recommendation

**Do not build a gRPC kind now. Document the two ways that work today, and close two gaps that help
every source.** Build the kind when someone names a service that neither way reaches. Its design is
below, so that work can start from it.

| The service | Today | With a kind |
| --- | --- | --- |
| Speaks the Connect protocol | Works, with no gateway: a unary call is a JSON `POST` over HTTP/1.1 | Nothing new to call |
| Speaks only gRPC, and a gateway can stand in front | Works, with no change to the service | One process fewer |
| Speaks only gRPC, and no gateway is possible | Not reachable | Reachable |

Only the last row needs the kind, and nobody has asked for it. It would cost a second network client,
for which every rule of [principle II](../../.specify/memory/constitution.md) is made and tested again, a
protobuf library, and a new source with its own snapshot.

This differs from SOAP (#271), where the alternative was a hand-written call that could not express many
operations and hid two silent failures. A gateway has the whole description, and it turns a gRPC error
into an HTTP error.

### What the two gaps are

1. **A request message that contains itself is skipped** when it comes from an OpenAPI file. #310 is open
   for this. It affects 18 of the 579 unary methods surveyed.
2. **A method that only reads needs `allowWrite: true`** when it is called with `POST`, which is always so
   without a `get:` annotation, and the client is told that
   it is a write. `access: read` on a `POST` was left to an issue of its own in #209 (decision 4), and none
   exists yet. JSON-RPC (#274) needs the same.

## Compared: ways to send a call

| | gRPC | gRPC-Web | Connect | A gateway |
| --- | --- | --- | --- | --- |
| HTTP version | 2 | 1.1 or 2 | 1.1 or 2 | 1.1 to the gateway |
| Body of a unary call | Protobuf in a frame | Protobuf in a frame | **JSON**, no frame | **JSON** |
| Where the status is | Trailers, or headers when there is no body | A last frame in the body | The HTTP status, with a JSON error | The HTTP status |
| Existing client | No | Yes | Yes | Yes |
| Needs a protobuf library | Yes | Yes | No | No |
| Who offers it | Every gRPC server | Mostly proxies | Servers built with a Connect library | Whoever runs one |

- **gRPC-Web is not worth building.** A plain gRPC server does not answer it, so it usually needs a proxy,
  and the same proxy can speak JSON.
- **Connect needs no kind.** `protoc-gen-connect-openapi` writes an OpenAPI file from the `.proto` files, with
  `features=connectrpc` so that HTTP annotations, which Connect does not serve, are ignored, and
  one call can be written by hand with `request`. A public Connect service was called by hand
  with an unchanged 0.18.0.

## The gateway

Envoy with its gRPC-JSON transcoder reads a compiled descriptor set. With `auto_mapping` it needs no HTTP
annotations: `POST /shop.v1.OrderService/GetOrder` takes the request as JSON. The same path is in the
generated OpenAPI file, so the two fit without editing. A method that has an annotation is served only at the
annotated path, by both, as long as the generator keeps its default `features`. grpc-gateway, which is generated Go code, publishes
an OpenAPI 2 file of its own and works too in principle; it was not run.

What holds, and what the guide says:

- **The allowlist, the write rule, redaction and limits are the existing ones.** Nothing new is trusted.
- **The network rules of Instant MCP end at the gateway.** The gateway connects where its own configuration
  says. An argument cannot change that.
- **The gateway has no allowlist by operation.** Whoever reaches it can call every method of the services
  it lists. So it listens on loopback or a private network, and lists only the services that are needed.
- **A gateway on a private address needs `http.allowPrivateNetwork`.**
- **Fields that are not in the message are refused by Instant MCP**, because the generated schema is closed.
  Envoy itself ignored one and answered 200.
- **`allow-get` is not used.** That option adds a `GET` for each method marked `NO_SIDE_EFFECTS`, and a
  `GET` is a read, so the `.proto` file would decide what the operator must.
- **A `get:` annotation does make a read**, as a `GET` in any OpenAPI file does. The guide tells the operator to
  check the method first.

## The design, if it is built

```yaml
version: 1
api:
  grpc:
    url: https://orders.internal.example.com # scheme, host and port only
    descriptor: ./orders.binpb # a compiled descriptor set, with imports
    sha256: 9c1e…
    protocol: grpc # or connect
operations:
  orders.v1.OrderService/GetOrder:
    access: read # the operator says so; the file cannot
  orders.v1.OrderService/CreateOrder:
    allowWrite: true
```

### The source

| Source | Decision | Why |
| --- | --- | --- |
| **Compiled descriptor set** | The only format that is saved, pinned and read | One file with every import, and comments when built with source information. `buf build -o` and `protoc --include_imports --include_source_info --descriptor_set_out` make it. |
| `.proto` files | Not read. The message names the two commands. | A compiler with import paths would be needed. The one found for JavaScript from a known publisher is version 0.0.1. |
| Server reflection | For `init` and `refresh` only, saved as a descriptor set | Many servers have it turned off, and it carries no comments, so tools would have no descriptions |

- **The pin is the SHA-256 of the saved file.** `serve` and `validate` read only that file and stop on
  `hash-mismatch`.
- **From reflection the set is put in a fixed order first**: files by name, no duplicates. The protocol does
  not promise an order.
- **Reflection uses a streaming method**, but one request and a closed stream are enough, so a unary client
  can ask. It goes to `api.grpc.url` only, with the credential, under every rule below.
- **`refresh`** reads the file again, or asks again, and compares meaning for each listed method: gone, now
  streaming, field removed, number or type changed, new enum value. A changed field number is always shown:
  the JSON looks the same and the meaning of the bytes is not.
- **Bounds:** `api.maxDocumentBytes`, and a file whose imports are missing is refused.

### From protobuf to the tool's input

The standard JSON mapping (ProtoJSON). Names are the JSON names; descriptions are the comments, cleaned like
any text from an upstream. Every object is closed.

| Protobuf | Input schema |
| --- | --- |
| Message | An object. **No field is required**: proto3 cannot say so. proto2 `required` is required. |
| `int32`, `uint32` and the like | Integer, with the range |
| `int64`, `uint64`, `fixed64` and the like | **String of digits**, so that nothing is rounded. A number is refused. The range is checked before the call. |
| `float`, `double` | Number, or `"NaN"`, `"Infinity"`, `"-Infinity"` |
| `bytes` | String, base64 |
| `enum` | The names. A number is refused, although ProtoJSON allows it. |
| `repeated` | Array |
| `map` | An object with any name, limited by the value's schema. Keys are checked before the call when they are not strings. |
| `oneof` | Each field is optional, and the description says that at most one may be given. Two are refused before the call. |
| `optional` | Optional. Left out and the zero value are different, and the description says so. |
| Recursion, and a type used twice | `$defs` with a local `$ref`. The root is always written out. |
| `Timestamp`, `Duration`, `FieldMask` | String, in the format of ProtoJSON |
| `Struct`, `Value`, `ListValue` | Any object, any value, any array |
| Wrappers such as `StringValue` | The plain value or `null` |
| `Empty` | An object with no fields |
| `Any` | **Not offered**, and `validate` lists it. A method where it is the whole request is unusable. The operator would have to choose the types. |
| Groups, extensions | Not offered |

The limits of GraphQL hold: 256 KiB and 64 levels.

### Unary methods only

A method with `stream` on either side is skipped with a warning, and stops startup when it is listed.

### The network

**The existing client cannot be extended**: `node:http` does not speak HTTP/2, so this is a second client
behind the same `HttpClient` idea, on `node:http2`. `@grpc/grpc-js` is not used: it resolves names, reads
proxy variables, retries and keeps connections by itself, and each of these would have to be turned off or
wrapped to keep our rules.

| Rule | How it holds with HTTP/2 |
| --- | --- |
| Address check | In the `lookup` given to the socket, as today, and a check of a literal address before connecting. **The reason must be taken from the session**: the stream fails first, with a general code, and hides it. |
| Pinned origin | `:authority` and `:path` come from the configuration and the descriptor. No argument reaches them. |
| Redirects | gRPC has none. A 3xx is an error. |
| Time limit | One timer for the whole call. It is sent as `grpc-timeout` too, so that the server stops. |
| Cancel | The stream is reset, and the server is told |
| Size | Bytes are counted as they arrive, and the length in the frame is checked before anything is kept. It must equal what arrives. |
| Trailers and headers | `maxHeaderListSize`, since the message of an error is in them |
| Compression | None is offered. A compressed frame is refused, so nothing can expand. |
| Server push | Turned off |
| Connections | One for each call, closed after it, as today |
| TLS | ALPN must give `h2`. `http:` means HTTP/2 without TLS, and only with `allowPrivateNetwork`. |
| Retry | A write is never sent twice, also not after `GOAWAY` or a refused stream. A read may be sent once more after `UNAUTHENTICATED` with a renewed credential. |

The content type is `application/grpc` with no suffix. `application/grpc+proto` is valid too, and Google's
Pub/Sub answered it with 404.

With `protocol: connect` the existing client sends JSON, and only the errors are new.

### The answer

| What came back | The client gets |
| --- | --- |
| Status 0 and one message | The message as ProtoJSON. `select`, `omit` and `maxBytes` work. |
| Any other status, in trailers or headers | `isError: true`, code `grpc-error`, with the name of the status and its message, redacted. For a write that may have run, the fixed line of GraphQL. |
| No status, no frame with status 0, two frames, or bytes that do not decode | `invalid-response` |
| Over `http.maxResponseBytes` | `response-too-large`. Half of a message cannot be decoded. |

An enum value the descriptor does not know is given as its number.

### Reads and writes

**Every method is a write until its entry says `access: read`, also with
`idempotency_level = NO_SIDE_EFFECTS`.** The option is the author's word, and often absent: 76 of the 77
methods that have it come from one publisher. `validate` may mention it. It never fills in `access`.

### Sign-in

Credentials become metadata, which is HTTP headers. Bearer, a header, Basic and OAuth client credentials
work as today. A header name that starts with `grpc-` or `:` or ends in `-bin` is refused. Query and cookie
credentials are refused. Client certificates, common inside a service mesh, are #277.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Use a gRPC service today (Priority: P1)

An operator with a plain gRPC server follows the guide.

1. **Given** the `.proto` files, **When** the guide is followed, **Then** a listed method is a tool and its
   answer is JSON, with a 64-bit id unchanged.
2. **Given** a method that is not listed, **Then** the agent cannot call it.
3. **Given** a gRPC error, **Then** the result is an error with its message.
4. **Given** a field the message does not have, **Then** nothing is sent.

### User Story 2 - Use a Connect service today (Priority: P1)

1. **Given** a Connect service, **Then** a unary method is called with no gateway.

### User Story 3 - Only if the kind is built (Priority: P3)

1. **Given** a method marked `NO_SIDE_EFFECTS` with an empty entry, **Then** it is not a tool.
2. **Given** a host that resolves to a private address, **Then** nothing is sent and the error names the
   reason.
3. **Given** an answer over the limit, a header list over the limit, a compressed frame, or a frame with a
   wrong length, **Then** it is refused.
4. **Given** a descriptor set changed by hand, **Then** startup fails with `hash-mismatch`.

## Requirements *(mandatory)*

Now:

- **FR-001**: A how-to guide MUST show a complete configuration for a plain gRPC server behind a gateway and
  for a Connect service, and MUST say what was run.
- **FR-002**: The guide MUST say that the gateway exposes every method of its services to whoever reaches it.

If the kind is built:

- **FR-003**: Every method MUST be a write unless its entry says `access: read`, whatever the descriptor says.
- **FR-004**: `serve` and `validate` MUST read only the pinned descriptor set.
- **FR-005**: The address, origin, time, size and redaction rules MUST hold for the HTTP/2 client, each with a
  test of the allowed and the refused path.
- **FR-006**: The header list MUST be bounded, and a compressed or badly framed message MUST be refused.
- **FR-007**: A streaming method MUST be skipped with a warning, and MUST stop startup when listed.
- **FR-008**: A 64-bit integer MUST NOT be rounded in either direction.
- **FR-009**: What the input cannot express MUST be left out with a warning. It MUST NOT be offered as
  something else.

## Decisions for the reviewer

1. **Do not build the kind now.** Reopen when someone names a service that has no Connect endpoint and where
   no gateway can run.
2. **Publish the guide**, with Envoy as the gateway.
3. **Open an issue for `access: read` on a `POST`**, and keep #310. Both help gRPC and other sources.
4. **If it is built: a descriptor set is the only format that is pinned.** Reflection only fills it, and
   `.proto` files are not compiled.
5. **If it is built: our own small client on `node:http2`**, not `@grpc/grpc-js`.
6. **If it is built: `Any` is not offered.** 32 of the 579 methods surveyed can take one.
