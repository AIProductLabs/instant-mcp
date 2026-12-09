# Feature Specification: Serverless function adapter (AWS Lambda)

**Feature Branch**: `fv/38-work` (issue AIProductLabs/instant-mcp#38)

**Created**: 2026-12-09

**Status**: Implemented and run in Lambda's runtime image on a developer machine. **Nothing has
been deployed to AWS**, so one of the issue's three acceptance lines is open: it needs an AWS
account, which is the maintainer's (see "Not verified here" in [plan.md](plan.md)).

**Input**: "`docs/product-direction.md` lists a serverless function as a possible operating model
'after transport and platform fit are established'. A function suits Instant MCP's shape: requests
are independent, and the stateless HTTP mode (#32) needs no session between them. This issue
establishes the fit and adds one adapter."

## Investigation

The issue asks for three things to be established first. The constitution (principle V) asks for
the same before a serverless adapter is added: protocol streaming, authentication, and platform
limits.

### Is response streaming needed?

No. Since #32 the HTTP transport answers every request with one JSON document
(`enableJsonResponse`), opens no SSE stream and keeps no session. No tool result is produced in
parts: the executor reads the upstream response up to `http.maxResponseBytes` and returns it
whole. A function URL in its default mode (`BUFFERED`) and an API Gateway HTTP API both return a
whole response, which is all that is needed. API Gateway HTTP APIs cannot stream at all, so an
adapter that needed streaming could not support them.

The MCP SDK has a transport written against web-standard `Request` and `Response`
(`WebStandardStreamableHTTPServerTransport`); the `node:http` transport the server already uses is
a wrapper around it. A function therefore runs the same protocol code as a container.

### Where is the description loaded from?

From a file in the function's package, pinned by its hash. The two alternatives were measured or
ruled out:

- **Downloaded at a cold start** (what `serve` from the environment does on a container host):
  adds a network request, with its own failure and timeout, to every cold start, inside Lambda's
  10-second limit for initialization. It also lets the API change what the function serves between
  two cold starts of the same deployment. Ruled out; the adapter refuses a URL.
- **Downloaded and cached in `/tmp`**: `/tmp` belongs to one execution environment and is empty in
  a new one, so it saves nothing at a cold start, which is the only time the description is read.
  Ruled out.

A packaged file costs what parsing costs, below.

### How long is a cold start?

Measured on 2026-12-09 with `node scripts/lambda-smoke.mjs --measure <n> --memory <MB>`: the
function of `deploy/lambda`, in `public.ecr.aws/lambda/nodejs:22` (Node.js 22.23.5), on a developer
machine (AMD Ryzen 9 9950X3D). The figure is the `INIT REPORT` duration of the image's runtime
interface emulator: from the start of the runtime to the end of the handler module's import, which
is when the Instant MCP runtime is built. Each cell is the median of 5 starts (7 without a limit,
3 for the largest description). With a memory size, the container was limited to that memory and
to `memory / 1769` of a CPU, the share Lambda documents for a function of that size.

**These are not measurements of Lambda.** They leave out the time Lambda takes to fetch and unpack
the package (5.98 MB zipped, 31 MB unpacked), and a container throttled by a CPU quota is not how
Lambda schedules a function. They are good for comparing descriptions and memory sizes, and as an
upper estimate of what the package's own code costs.

| Memory (CPU share) | Pet store: 2.4 KB, 2 operations | Weather API: 123 KB, 3 operations | GitHub API: 14.5 MB, 4 operations | An empty function |
| --- | --- | --- | --- | --- |
| No limit | 152 ms (149 to 159) | 154 ms (152 to 160) | 341 ms (332 to 351) | 24 ms |
| 1024 MB (0.58) | 388 ms | 394 ms | 989 ms | |
| 512 MB (0.29) | 1,003 ms | 1,014 ms | 2,553 ms | 63 to 95 ms |
| 256 MB (0.14) | 2,235 ms | 2,324 ms | 5,831 ms | |
| 128 MB (0.07) | 5,027 ms | 5,335 ms | 16,746 ms | 342 to 536 ms |

Where the time goes, in one Node.js process outside the image, without a limit:

| Step | Pet store | Weather API | GitHub API |
| --- | --- | --- | --- |
| Loading the package's modules | 107 ms | 84 ms | 86 ms |
| Reading the description and building the configuration (`prepareApi`) | 16 ms | 16 ms | 131 ms |
| Building the runtime (`createRuntime`), which parses the description again | 8 ms | 7 ms | 77 ms |
| Making the request handler | under 1 ms | under 1 ms | under 1 ms |
| Memory of the process (RSS) | 100 MB | 102 MB | 220 MB |

What follows from this:

- **Loading the code is most of a cold start** for a description of ordinary size, and it does not
  depend on the API. A description of 123 KB adds about 25 ms.
- **A large description is affordable.** 14.5 MB adds about 190 ms without a limit. The issue
  rules out "per-request cold loading of large descriptions"; this is per execution environment,
  and it is done once.
- **The number of selected operations does not matter**; the size of the document does.
- **Memory size is the setting that matters.** At 128 MB a cold start of several seconds is to be
  expected, and a description of megabytes does not fit comfortably. The template sets 512 MB.
- **The description is parsed twice**, once to build the configuration and once by the runtime, as
  `serve --api` does. Parsing once would save about 77 ms of 341 for the GitHub API and nothing
  noticeable for a small one. It is not done here: it would pass a description from one loader to
  another, around the check that a runtime is built only from a description that was validated
  when loaded.
- **The work is done in the initialization phase**, because the entry awaits it at the top level
  of the module. Lambda documents that phase as limited to 10 seconds, and repeated inside the
  first invocation if it does not finish.

### Platform limits

Read in the AWS documentation on 2026-12-09.

| Limit | Value | Meets |
| --- | --- | --- |
| Response of a synchronous invocation | 6 MB | `http.maxResponseBytes` (5 MiB by default), after escaping: FR-011 |
| Request of a synchronous invocation | 6 MB | The transport's own 4 MiB limit, which is lower |
| Request through an API Gateway HTTP API | 30 seconds, not adjustable; 10 MB | `http.timeoutMs` plus 5 seconds (35 by default): documented, FR-013 |
| Function timeout | Configurable | FR-012 |
| Initialization phase | 10 seconds | See above |
| Streamed response | 200 MB, function URLs and REST APIs only | Not used |

The AWS documentation does not say, and no deployment was available to find out: whether `rawPath`
carries the name of an API Gateway stage other than `$default`; whether a function URL or an HTTP
API passes `WWW-Authenticate` to the client unchanged (REST APIs rename it); and whether header
names arrive in lower case from a function URL (they do from an HTTP API).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Serve an API from a function (Priority: P1)

An operator packages a one-line function with an API description, sets variables, and gets a URL
that serves the selected read operations to callers who hold a token. Nothing runs between
requests.

**Independent Test**: `test/lambda/handler.test.ts`, "lists and calls tools with the SDK client",
for both events; `node scripts/lambda-smoke.mjs` in Lambda's runtime image.

**Acceptance Scenarios**:

1. **Given** a function with the variables of `deploy/lambda/template.yaml`, **When** a function
   URL event for `GET /healthz` arrives, **Then** the result is `200` with the version and the
   tool count, without a token and without a call to the API.
2. **Given** the same function, **When** an MCP client sends `tools/list` and `tools/call` with
   the token, through function URL events or API Gateway HTTP API events, **Then** it gets what
   the HTTP transport answers.
3. **Given** the same function, **When** `/mcp` is called without the token, **Then** the result
   is `401` and no tool runs.

### User Story 2 - A function is never open (Priority: P1)

An operator who forgets the token does not get a public URL that anyone can use with the upstream
credential.

**Independent Test**: "a function that cannot start", "without inbound authentication";
`test/transport/web.test.ts`, "refuses every request when there is no inbound authentication".

**Acceptance Scenarios**:

1. **Given** a function with no `INSTANT_MCP_SERVER_TOKEN` and no OAuth variables, **When** any
   request arrives, `/healthz` included, **Then** the result is `503`, the caller is told only
   that the reason is in the log, and the log says that inbound authentication is missing.
2. **Given** the same, **Then** no MCP server is built and no request reaches the API.

### User Story 3 - What is served is what was reviewed (Priority: P1)

The function serves the description that was packaged and pinned, and does not change with what
the API publishes.

**Independent Test**: "with a description that would be downloaded", "without the hash of the
description", "with a description that is not the one that was pinned".

### User Story 4 - A platform limit is an answer, not a silence (Priority: P2)

A request that would outlast the function, or a result too large for Lambda, gets a JSON answer
that names the cause, and the call to the API is stopped.

**Independent Test**: "the Lambda handler: limits".

### User Story 5 - Trust what the recipe says about itself (Priority: P1)

As for #37: the recipe states what was verified, how, and when, and that it has not been run on
AWS.

### Edge Cases

- An event that is not an HTTP request in payload format 2.0 (a console test event, another
  trigger, format 1.0, a method or a header that cannot be a request): `400`, and a log line.
- A body that arrives base64-encoded is decoded.
- An API Gateway stage other than `$default`: `/<stage>/mcp` is served as `/mcp`; a stage named
  like an endpoint does not hide the endpoint.
- A token in the query string is ignored.
- A start that failed for a reason that may pass (an identity provider that did not answer) is
  tried again by an invocation that arrives ten seconds later, not by every invocation.
- Lambda leaves less time than one second: `504` at once, and nothing is started.
- A host name in the event that cannot be part of a URL does not fail the request.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The package MUST export `instant-mcp/lambda`, whose `handler` is the handler of a
  Lambda function. A function's own code MUST be able to be
  `export { handler } from "instant-mcp/lambda";` and nothing else.
- **FR-002**: The handler MUST accept the events of a Lambda function URL and of an API Gateway
  HTTP API (payload format version 2.0) and return the result both take.
- **FR-003**: The runtime MUST be built once for an execution environment, while it is
  initialized, and serve every invocation.
- **FR-004**: Each invocation MUST be answered by the HTTP transport's request handling, through
  the SDK's web-standard Streamable HTTP transport. Every check on a request (path, CORS, inbound
  authentication, method, size, the write-scope rule) MUST be one piece of code for the listener
  and for the function.
- **FR-005**: The function MUST be configured from the environment variables of #35, read once.
- **FR-006**: `INSTANT_MCP_API` MUST name a local file. A URL MUST be refused without a request
  being made.
- **FR-007**: `INSTANT_MCP_API_SHA256` MUST be set, and a description with another hash MUST NOT
  be served.
- **FR-008**: Without inbound authentication the function MUST NOT serve any request. No option
  and no variable turns this off.
- **FR-009**: A function that cannot start MUST answer every invocation `503` with a fixed message
  and MUST write the reason to its log. The message to the caller MUST NOT contain the reason.
- **FR-010**: Nothing MUST be written to the file system.
- **FR-011**: A result larger than Lambda returns MUST be replaced by a `500` that says so and
  names the setting to lower, and MUST be logged.
- **FR-012**: A request MUST be answered `504` before Lambda's own limit for the invocation, and
  the call to the API MUST be cancelled. The limit MUST cover everything the invocation waits
  for: checking the caller's token, which can wait on an identity provider, and a start that is
  being tried again (answered `503`).
- **FR-012a**: With OAuth, an audience whose path is not `/mcp` MUST stop the start. Below a named
  API Gateway stage or a base path, the protected resource metadata (RFC 9728) would be at an
  address the function is never called for.
- **FR-013**: `deploy/lambda/` MUST contain a minimal template and a README that documents the
  response size and duration limits of the platform and how they meet `http.maxResponseBytes` and
  `http.timeoutMs`.
- **FR-014**: The tokens that authenticate callers, and the upstream credential, MUST NOT appear
  in the function's log or in a tool result.
- **FR-015**: The recipe MUST state the date and the manner of its verification, and MUST NOT
  state a verification that did not happen.
- **FR-016**: The handler's own module MUST be the only one that reads `process.env` or writes to
  standard error on import. The library entry (`instant-mcp`) keeps its rule.

### Additions to the issue's list, recorded

- **The description hash is required**, not only supported. The issue says "pinned by hash".
- **A failed start answers `503`** instead of failing the module's import. An import that throws
  makes Lambda start the function again for every request and gives the caller an error with no
  body; this way `/healthz` says that the function is not serving, and the cost of a wrong
  variable is bounded.
- **The stage of an API Gateway API is removed from the path** when it is there.
- **`scripts/lambda-smoke.mjs` and the `Lambda` workflow** run the function in Lambda's runtime
  image. The issue asks for a local test with no AWS account; this is the closest to the platform
  that such a test gets.
- **The packed-tarball smoke test** imports `instant-mcp/lambda` from the installed package.

## Out of scope

- Other function platforms (Cloudflare Workers, Vercel, Azure Functions). The request handling is
  written against web-standard `Request` and `Response` so that a later adapter is small; no such
  function is exported from the package yet.
- Per-request cold loading of large descriptions.
- A configuration file in the package, and with it write operations, CORS, OAuth scopes and a
  store. A function is configured from variables, as the issue says.
- A function without Instant MCP's own inbound authentication, behind an IAM-authenticated URL or
  an API Gateway authorizer.
- API Gateway REST APIs and payload format 1.0.
- Response streaming.

## Success Criteria *(mandatory)*

- **SC-001**: The handler passes the tool-call tests of the HTTP transport when it is called with
  function URL and API Gateway events, locally and with no AWS account
  (`test/lambda/handler.test.ts`, with the SDK's client).
- **SC-002**: The function of `deploy/lambda`, built from the checkout, answers `/healthz`, the
  token check, `tools/list` and a tool call in Lambda's Node.js runtime image
  (`scripts/lambda-smoke.mjs`).
- **SC-003**: Cold-start measurements are in this document.
- **SC-004 (open)**: A deployed function answers `/healthz` and an authenticated tool call. Not
  done: see [plan.md](plan.md), "Not verified here".
