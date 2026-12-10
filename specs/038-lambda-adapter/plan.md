# Implementation Plan: Serverless function adapter (AWS Lambda)

**Branch**: `fv/38-work` | **Date**: 2026-12-09 | **Spec**: [spec.md](spec.md)

## Summary

A Lambda function is `serve` configured from the environment (#35), with the listener replaced by
a conversion: an event becomes a web-standard `Request`, the HTTP transport's handler answers it
with a `Response`, and that becomes the function's result. The handler's checks are moved out of
its `node:http` form so that both forms run the same ones. The adapter itself is three small
modules outside the core, and a second entry in the package's `exports`.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Compliant. The function's configuration is built by `prepareApi`, the code of `serve --api` and of `serve` from the environment: read operations only, by name or by tag. |
| II. Fixed, validated upstream destinations | Compliant, and stricter. The description is a packaged file whose hash is required; nothing is downloaded. The private-network rule and the origin rule are the executor's, unchanged. |
| III. Secrets out of config, logs, output | Compliant. Tokens are read from the environment; the template takes them as `NoEcho` parameters and a test fails if it holds one. Inbound tokens are redacted from results and log lines by the code the HTTP transport uses; tests assert it for the function. A failed start tells the caller nothing but where to look. |
| IV. Small internal interfaces | Compliant. No new public extension point: the web-standard handler is not exported. `McpRequestHandler` gains a second form behind the same options. |
| V. Portable core | Compliant. The principle allows a serverless adapter "only after protocol streaming, authentication, and platform limits are validated", and requires it to "live outside the core". The validation is the Investigation section of the spec; the adapter is `src/lambda`, which the core does not import. The core gained no AWS type and no dependency. |
| VI. Safety boundaries are tested | Compliant. The refusal without inbound authentication, the refusal of a downloaded description, the hash, the `401` that runs no tool, the write-scope `403`, and redaction each have a test through the function or through the web-standard form. |

No deviations.

## Design decisions

- **One set of checks, two forms.** `McpRequestHandler.#route` was one method that read a
  `node:http` request and wrote a response. It is now `#before` (everything decided before the
  body is read: how the request arrived, path, CORS, the caller, the method) and `#parse` (the
  JSON body and the write-scope rule), which return an answer as data, and two thin forms that do
  the I/O: `handle(req, res)` for a listener, as before, and `respond(request, local)` for a
  web-standard request. The alternative, a second handler for functions, would have been a second
  copy of the authentication order, which is the thing that must not drift.
- **The `node:http` form keeps its own I/O.** Its body reading, its timer and its `connection:
  close` answers are unchanged; rebuilding it on top of the web form would have changed how a
  slow or oversized body is cut off, for no gain to this issue. The existing transport tests pass
  unchanged.
- **The web form answers with a complete response.** It reads the body itself under the size
  limit, gives the SDK's `WebStandardStreamableHTTPServerTransport` the parsed message, reads the
  transport's JSON response to its end, and closes the MCP server. The deadline is a race, since
  there is no socket to destroy; when it wins, the server is closed, which aborts the call and its
  upstream request.
- **A web request is never local.** A listener knows the address a connection arrived on. A
  function does not, and a header must not decide it. `createWebHandler` therefore treats every
  request as arriving from a network: the loopback `Host` and `Origin` checks do not apply, and
  without `server.auth` every request is refused, `/healthz` included. This is the second place
  the rule holds; the first is the start.
- **`createWebHandler` is internal.** It is in `src/lib/server.ts` beside `createHttpHandler`,
  with which it shares its setup, and it is not exported from `src/index.ts`. A second platform
  would be the reason to export it.
- **The function refuses to start; it does not fail to import.** `createLambdaFunction` begins
  building at once and never rejects. The entry awaits it at the top level, so the work is done in
  Lambda's initialization phase. A failure is logged once and every invocation is answered `503`.
  After ten seconds an invocation starts another attempt, so that a provider that was unreachable
  does not leave an execution environment broken for its lifetime, and so that a caller without a
  token cannot make the function parse the description on every request.
- **An unexpected error names its type only** in the log. What it says may quote what it was
  given.
- **`prepareApi` gets `writeNothing`.** It wrote the generated configuration next to the cached
  description. A function's package is read-only, and there is nothing to cache.
- **The result size is checked on the serialized result**, where the body is a JSON string inside
  JSON. The limit used is 6,000,000 bytes, the lower reading of "6 MB".
- **The time Lambda leaves is used as a deadline**, less one second, when it is shorter than the
  transport's own. The function then answers `504` and cancels the call itself, instead of being
  stopped mid-call.
- **The deadline is started before the caller is authenticated**, in the web form. The time
  Lambda leaves is measured once, before the request is handed over; a key refresh that used some
  of it must not be given back to the tool call. The start is inside the same time when an
  invocation has to wait for it. (Raised in review of the pull request.)
- **OAuth below a stage is refused at the start, not made to work.** The metadata address that
  RFC 9728 derives from a resource of `https://host/prod/mcp` is
  `https://host/.well-known/oauth-protected-resource/prod/mcp`, outside the stage. Advertising a
  different address inside the stage would serve clients that follow the challenge and fail the
  ones that derive the address, so the combination is refused with a message that names the
  alternatives. A custom domain mapped to a stage has a root, and works.
- **Only the stage prefix with a slash after it is removed** from the path. A stage that is named
  `mcp` must not turn `/mcp` into `/`.
- **The entry exports `handler` and four types.** No factory is exported: a host that wants other
  wiring has the library entry. Every exported name is a promise (CONTRIBUTING, "The library
  entry").
- **No dependency is added.** The event and result types are four small interfaces; the adapter
  does not need `@types/aws-lambda`.
- **The template uses a function URL.** It is the smaller of the two triggers and has no 30-second
  limit. The README gives the three lines for an HTTP API.
- **Secrets are `NoEcho` parameters that become environment variables.** That is where the runtime
  reads them. The README says who can read them there.
- **The function's `package.json` names the version, and Release Please moves it.** Unlike the
  Fly.io recipe, whose image version states what was verified, this file must name a version that
  has the entry, which is every release from the next one on. A test compares it with the
  package's version, so a release that did not move it fails CI.
- **Intrinsic functions in long form** (`Ref:`), so that the test reads the template with the YAML
  parser the package already has.

## Not done here

- **Parsing the description once.** Measured in the spec: 77 ms of 341 for a 14.5 MB description.
- **Bundling the function into one file.** Loading the package's modules is most of a cold start.
  A bundler would probably shorten it; that was not measured, and it would be a second build path
  to keep working.
- **A configuration file in the package.** Out of scope in the spec.

## Not verified here

- **Nothing was deployed to AWS.** The worker had the AWS CLI but no credentials. The issue's
  acceptance line "A deployed function (recorded in the pull request) answers `/healthz` and an
  authenticated tool call" is therefore open until someone follows `deploy/lambda/README.md` and
  records the date in it and in `docs/deploy.md`.
- **What was checked instead**, on 2026-12-09:
  - `sam validate --lint` (SAM CLI 1.174.1) accepted `template.yaml`, and the variant with an
    `HttpApi` event that the README describes.
  - `sam build` built the template, with the dependency pointed at a tarball of this branch. It
    failed at first: the function's `package.json` had no `version`, which SAM's builder requires.
  - The built function ran in `public.ecr.aws/lambda/nodejs:22` on a read-only file system with
    the template's variables: `/healthz` answered, `/mcp` answered `401` without the token, and
    `tools/call alerts_active_area` returned a result from the live weather API. The log lines
    were the ones the README describes.
  - `node scripts/lambda-smoke.mjs` passed: the same image, the pet store mock, both events.
- **The events in `test/fixtures/lambda/` are the AWS documentation's examples**, not recordings
  from a deployed function. The issue says "recorded".
- **Read in the AWS documentation, not observed:** the 6 MB and 30-second limits; that SAM adds
  both permissions a public function URL needs; that top-level await runs in the initialization
  phase; the payload format.
- **Not in the AWS documentation, and not observed:** whether `rawPath` carries a named stage;
  whether `WWW-Authenticate` reaches the client unchanged from a function URL or an HTTP API,
  which OAuth sign-in depends on; what `sam deploy --guided` asks about a function URL without
  authentication. These are the places to look first if the verification run fails.
- **The cold-start figures are from a developer machine**, as the spec says with them.

## Files

| File | Change |
| --- | --- |
| `src/transport/http.ts` | `#before` and `#parse` shared by `handle` and the new `respond` |
| `src/lib/server.ts` | `createWebHandler`, sharing its setup with `createHttpHandler` |
| `src/cli/serve-api.ts` | `writeNothing` |
| `src/lambda/event.ts` | Events to requests, responses to results, the size check |
| `src/lambda/handler.ts` | `createLambdaFunction`: the start, its refusals, the handler |
| `src/lambda/index.ts` | The `instant-mcp/lambda` entry |
| `package.json` | `./lambda` in `exports` |
| `deploy/lambda/` | `template.yaml`, `function/index.mjs`, `function/package.json`, `README.md` |
| `scripts/lambda-smoke.mjs`, `.github/workflows/lambda.yml` | The function in Lambda's runtime image |
| `scripts/smoke-lib.mjs`, `scripts/pack-smoke.mjs` | The entry, from the packed tarball |
| `release-please-config.json` | Moves the version in `deploy/lambda/function/package.json` |
| `test/lambda/`, `test/transport/web.test.ts`, `test/deploy.test.ts`, `test/fixtures/lambda/` | Tests |
| `docs/`, `README.md`, `CONTRIBUTING.md` | The recipe's section, the limits, the messages, the entry |
