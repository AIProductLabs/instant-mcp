# Implementation Plan: gRPC services, unary calls

**Branch**: `fv/272-work` | **Date**: 2026-12-29 | **Spec**: [spec.md](spec.md)

## Summary

Issue #272 asks for a specification and a decision, and no runtime code. Nothing in `src/` changes with it.

**Recommendation: do not build a gRPC kind now.** Publish the guide for the two ways that work today, and
close two gaps that help every source. The design is kept in the specification for the day a service needs it.

## What was tried

A throwaway prototype, run on 2026-12-29 on Linux: a unary client on `node:http2` that uses this
repository's address check, a converter from descriptor sets to JSON Schema, and a small gRPC server in Go
(grpc-go 1.86.0) that misbehaves on request. The pull request's first commit adds it under
`specs/272-grpc-unary/prototype/` and the next removes it, so it can be read there and is not merged.

### Nine public descriptor sets

From the Buf Schema Registry. Schema sizes are without descriptions.

| Descriptor set | Unary | Streaming | `NO_SIDE_EFFECTS` | HTTP annotation | Input contains itself | Largest input schema |
| --- | --- | --- | --- | --- | --- | --- |
| SpiceDB (`authzed/api`) | 22 | 11 | 0 | 19 | 0 | 3 KB |
| Buf's registry | 145 | 0 | 76 | 0 | 1 | 4 KB |
| Eliza (Connect's demo) | 1 | 2 | 1 | 0 | 0 | under 1 KB |
| Cosmos SDK | 198 | 0 | 0 | 123 | 2 | 5 KB |
| Envoy | 29 | 56 | 0 | 19 | 2 | 6 KB |
| Google, common types | 9 | 2 | 0 | 7 | 0 | 2 KB |
| gRPC's own | 33 | 16 | 0 | 0 | 0 | 10 KB |
| OpenTelemetry | 4 | 0 | 0 | 0 | 4 | 10 KB |
| Temporal | 138 | 0 | 0 | 106 | 9 | 25 KB |
| **Total** | **579** | **87** | **77** | **274** | **18** | |

| # | Question | What happened |
| --- | --- | --- |
| P1 | Can the input of a unary method be a JSON Schema? | A schema was made for all 579. Those of the first 150 methods of each set were compiled by Ajv, with no failure. |
| P2 | Does a Connect service work with Instant MCP today? | Yes. Eliza was called over stdio with a `request` written by hand. Buf's registry answered the same form of call from `curl`. |
| P3 | Does a plain gRPC server work through a gateway? | Yes, with Envoy 1.36 and `auto_mapping`, and the OpenAPI file of `protoc-gen-connect-openapi` 0.31.0 as it was generated. A 64-bit id came back unchanged, and the token was redacted. A method with a `get:` annotation worked at its annotated path, as a read, and Envoy answered 404 at the RPC path. |
| P4 | What becomes of an error? | `NOT_FOUND` became 404 with `{"code":5,"message":…}`, reported as an error. |
| P5 | And of a wrong field? | Instant MCP refused it before sending. Envoy alone ignored it and answered 200. |
| P6 | Is every message accepted by the OpenAPI reader? | No. One that contains itself is skipped (#310). |
| P7 | Do the network rules fit `node:http2`? | Yes for the address check, by name and as a literal, the time limit, cancelling and the size limit. The server saw the cancel. |
| P8 | Is the client simple? | About 20 dense lines worked. Three faults were in them: the first, second and third finding after Connect below. |
| P9 | Does reflection give the same bytes twice? | Yes from one server, asked twice. Without comments. |
| P10 | Does ProtoJSON need checks of its own? | The library refuses two fields of a `oneof`, a 64-bit number out of range and an unknown enum name. It accepts an unknown enum number. |

### Findings that changed the design

- **Connect is the cheap path, and it is already open.** #209 ranked gRPC by the cost of HTTP/2 alone.
- **The reason for a blocked address was lost.** The stream fails with `ERR_HTTP2_STREAM_CANCEL` before the
  session reports the real error. A client written the obvious way reports a network fault.
- **The prototype accepted a frame whose length was wrong.** It has to be compared with what arrived.
- **`application/grpc+proto` is refused by Google's Pub/Sub** with 404; `application/grpc` is answered.
- **`allow-get` turns `NO_SIDE_EFFECTS` into a read.** `operations` listed the added `GET` as `read`. The
  guide does not use it.
- **Connect and the gateway need different files** when methods have HTTP annotations. By default the generator
  writes the annotated paths, which Envoy serves and a Connect server does not. `features=connectrpc` writes the
  RPC paths.
- **Envoy stops at 1 MiB by default**: an answer of 3 MiB became a 500 with a clear text.

### Not verified

- No internal service was tried, and none with TLS on the way from the gateway to the service.
- No successful call over TLS with the HTTP/2 client. Pub/Sub was asked without a credential and answered
  `PERMISSION_DENIED`, which shows that the connection and the status work. `grpcb.in`, a public test
  server, did not answer.
- A Connect service with HTTP annotations was not called. Its generated file was only listed.
- grpc-gateway, gRPC-Web and Connect's own errors were not run.
- That few plain gRPC servers answer gRPC-Web or Connect was read, not measured.
- Reflection was tried with grpc-go only.
- `GOAWAY`, refused streams, renewed credentials, `refresh` and the configuration were not prototyped.
- etcd's descriptor set could not be downloaded, so it is not in the table.

## Why not build it

| | Cost or value |
| --- | --- |
| A second network client | Principle II and the operational constraints, made and tested twice, and kept the same from then on |
| A protobuf library | `@bufbuild/protobuf` 2.17.0: no dependencies, 2 MB unpacked |
| A source | Descriptor sets, reflection, the converter, the comparison for `refresh`, `init`, `operations` |
| What the operator still does | Makes a descriptor set: the same first step as for the gateway |
| What the operator is spared | Running one container |

The cost of waiting is low. The gateway is the usual way to give gRPC to clients that speak HTTP and JSON.

**What would change this:** a named service with no Connect endpoint, where a gateway cannot run. Several
people who give up at the gateway step would count too.

## What would change in the code, if it is built

| Place | Change | Issue |
| --- | --- | --- |
| `src/config`, `schema/` | `api.grpc`, its pin | 1 |
| `src/grpc` (new) | The descriptor set, the input schema, the comparison for `refresh` | 1 |
| `src/openapi/types.ts`, `src/catalog`, `src/cli`, `src/init` | `GrpcOperation`, its tool, `init --grpc`, `operations --grpc` | 1 |
| `src/executor` | An HTTP/2 client beside `node-http-client.ts`, with the address check shared | 2 |
| `src/grpc/executor.ts` | The frame, the status and the answer | 2 |
| `src/grpc/reflection.ts` | `init` and `refresh` from a running server | 3 |
| `vitest.config.ts` | Both places join the safety-critical coverage floors | 1, 2 |

**Fixtures:** a descriptor set with each row of "From protobuf to the tool's input"; a local HTTP/2 server
for each row of "The network", on both sides of each limit; an answer with trailers only, with none, with two
frames, with a wrong length and with a compressed frame; the cases of `test/executor` for `node:http`, run
against both clients. **By hand:** a grpc-go server, and one public service.

## Constitution Check

Checked against version 1.1.0, for the recommendation and for the design.

| Principle | Now | If built |
| --- | --- | --- |
| I. Explicit, allowlisted exposure | **Holds.** Unchanged. | **Holds.** A write until the operator says otherwise. |
| II. Fixed, validated upstream destinations | **Holds up to the gateway**, whose own destination is the operator's. The guide says so. | **Has to be made again** for the second client. |
| III. Secrets | **Holds.** | **Holds.** Metadata from the credential provider; the status message is redacted. |
| IV. Small internal interfaces | **Holds.** | **Holds.** One source, one executor, one client. |
| V. Portable core on the official SDK | **Holds.** | **Holds**, with one new dependency. |
| VI. Safety boundaries are tested | No boundary changes. | **Planned** in the fixtures above. |

No amendment is needed.

## Follow-up issues

To be opened when the decision is recorded in #272:

1. **`access: read` on a `POST`**, for OpenAPI and for a call described by hand. Used by gRPC, JSON-RPC (#274)
   and many search endpoints.

Already open: **#310**, request schemas that contain themselves.

Only when someone names a service: the three issues of the table above, in that order.

## Risks

- **People do not find the guide** and conclude that gRPC is not supported. It is in the list of guides and in
  the roadmap.
- **The generator is a community plugin.** The guide names the version that was run. The OpenAPI file is
  saved and reviewed like any other.
- **A gateway open to a network exposes every method.** The guide binds it to loopback and says why.
