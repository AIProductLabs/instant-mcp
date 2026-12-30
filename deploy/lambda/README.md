# Deploy to AWS Lambda

Instant MCP as an [AWS Lambda](https://aws.amazon.com/lambda/) function behind a function URL,
configured with environment variables only. The result is a public HTTPS URL that answers
`/healthz`, and a `/mcp` that only callers with a token can use. Nothing runs between requests. The
example is the public US National Weather Service API.

[`docs/deploy.md`](../../docs/deploy.md) explains what every deployment needs, on any host. This
page is the sequence for Lambda, and [what is different about a function](#what-is-different-about-a-function).

| | |
| --- | --- |
| Instant MCP version | The one in [`function/package.json`](function/package.json), which each release sets to itself. The entry the function uses, `instant-mcp/lambda`, is in the releases after 0.6.0. |
| Last verified on AWS | **Not yet.** No one has run these steps against an AWS account ([#38](https://github.com/AIProductLabs/instant-mcp/issues/38)). The limits and settings were checked against the AWS documentation on 2026-12-09. |
| Last verified without AWS | 2026-12-09, with SAM CLI 1.174.1: `sam validate --lint` accepted [`template.yaml`](template.yaml), `sam build` built it, and the built function ran in Lambda's Node.js 22 image (`public.ecr.aws/lambda/nodejs:22`) with the template's variables. `/healthz` answered, `/mcp` answered `401` without the token, and `alerts_active_area` returned a result from the weather API. The package was built from the source of this page, because that version was not yet on npm. |
| Rough monthly cost at idle | Lambda bills for requests and for the time they take, so a function that is not called costs nothing for compute. Its log group keeps what it logged. Not measured on an invoice. |

If a step does not do what this page says, please
[open an issue](https://github.com/AIProductLabs/instant-mcp/issues/new) with the output.

## Before you start

- An AWS account, and credentials that may create a CloudFormation stack, a Lambda function and an
  IAM role.
- The [AWS SAM CLI](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/install-sam-cli.html),
  and Node.js 22.12 or later with npm, which `sam build` uses.
- This directory: clone the repository and `cd deploy/lambda`.

Run the commands below from this directory.

## Steps

### 1. Put the API description in the package

A function downloads nothing when it starts. The description is a file in its package, and the
function serves it only when it has the hash you give in step 4.

```sh
npx instant-mcp fetch https://api.weather.gov/openapi.json --out function/openapi.json
```

```text
Saved: /home/you/instant-mcp/deploy/lambda/function/openapi.json (125225 bytes)
API: weather.gov API 3.15.0
Operations: 71
SHA-256: 0e2f7a9579e26062da8011de3a93d431beb57acfa611b986963ea522660d06d8
```

Keep the hash from your own output:

```sh
export API_SHA256=<the SHA-256 that fetch printed>
```

### 2. Make the token

The token that MCP clients will send. Keep it in your shell for the later steps:

```sh
export INSTANT_MCP_SERVER_TOKEN="$(npx instant-mcp token)"
```

Any value of at least 32 visible ASCII characters without spaces is accepted.

### 3. Set the API variables

The `Environment` section of [`template.yaml`](template.yaml) says which API is served and which
operations an agent may call. As committed, it serves three read operations of the weather API.
For your own API, change these lines:

```yaml
INSTANT_MCP_BASE_URL: https://api.weather.gov
INSTANT_MCP_OPERATIONS: point,gridpoint_forecast,alerts_active_area
```

`INSTANT_MCP_BASE_URL` is where requests go. It is stated here and not taken from the description,
so that the API's credential is only ever sent to an address you wrote. If you already have a
read-only `instant-mcp.yaml`, `npx instant-mcp env --config instant-mcp.yaml` prints the variables;
leave out `INSTANT_MCP_TRANSPORT`, `INSTANT_MCP_HOST` and `PORT`, which a function does not read,
and set `INSTANT_MCP_API` to the file in the package. All variables are in
[Configure a hosted server from environment variables](../../docs/how-to/configure-from-environment.md).
Only read operations can be exposed this way.

Do not put a secret in `template.yaml`. Anyone who can change the function's environment decides
what agents can call: give that access to the people you would let edit a configuration file.

### 4. Build and deploy

```sh
sam build
sam deploy --guided \
  --parameter-overrides ApiSha256="$API_SHA256" ServerToken="$INSTANT_MCP_SERVER_TOKEN"
```

`sam build` installs `instant-mcp` into the package, next to `index.mjs` and the description.
`sam deploy --guided` asks for a stack name and a Region, and saves the answers for the next
deploy. If it asks whether a function URL without authentication is acceptable, answer yes: Lambda
does not check callers of this URL, Instant MCP does, with the token.

For an API that needs a credential, add `ApiToken=<the API's key or token>`. It is what Instant MCP
sends to the API, and it is never what clients send.

When the deploy ends it prints the stack's outputs:

```text
Key                 McpUrl
Description         The URL to give to MCP clients.
Value               https://<url-id>.lambda-url.<region>.on.aws/mcp
```

```sh
export MCP_URL=<the value of McpUrl>
```

### 5. Check it

`/healthz` needs no token:

```sh
curl -s "${MCP_URL%/mcp}/healthz"
```

```text
{"status":"ok","version":"<version>","tools":3}
```

`/mcp` refuses a caller without the token. This prints `401`:

```sh
curl -s -o /dev/null -w '%{http_code}\n' -X POST "$MCP_URL" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

With the token, a tool call reaches the weather API:

```sh
curl -s -X POST "$MCP_URL" \
  -H "Authorization: Bearer $INSTANT_MCP_SERVER_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"alerts_active_area","arguments":{"area":"KS"}}}'
```

```text
{"result":{"content":[{"type":"text","text":"HTTP 200 OK\nContent-Type: application/geo+json\n\n{ ... \"title\": \"Current watches, warnings, and advisories for Kansas\", ... }"}]},"jsonrpc":"2.0","id":1}
```

### 6. Connect a client

With Claude Code:

```sh
claude mcp add --transport http weather "$MCP_URL" \
  --header "Authorization: Bearer $INSTANT_MCP_SERVER_TOKEN"
```

For the other clients, `npx instant-mcp connect --url "$MCP_URL" --auth bearer` prints the steps.

## What is different about a function

A function is `serve` configured from the environment, with these differences:

- **Inbound authentication is required.** A function URL is a public address. A function with
  neither `INSTANT_MCP_SERVER_TOKEN` nor the two OAuth variables does not start: every request is
  answered `503`, `/healthz` included, and the log says why. This is the rule that keeps `serve`
  on a loopback address, applied to an address that is never loopback. Nothing turns it off,
  including an authorizer in front of the function.
- **The description is a file in the package, and its hash is required.** `INSTANT_MCP_API` must be
  a path, and `INSTANT_MCP_API_SHA256` must be set. A URL is refused: a download at every cold
  start would make the start slower and would let the API change what is served without a deploy.
- **Nothing is written.** The package is read-only. No description is cached and no
  [store](../../docs/how-to/keep-secrets-between-restarts.md) is kept.
- **Read operations only**, as for any server configured from variables. A function cannot be given
  a configuration file.
- **No listener.** `INSTANT_MCP_TRANSPORT`, `INSTANT_MCP_HOST` and `PORT` are not read.
- **One request at a time.** Lambda gives each execution environment one request, and starts more
  environments for more. Each builds its own runtime. Nothing is shared between them, and nothing
  needs to be: the server keeps no session.

Everything else is the same code as the HTTP transport: the paths, the token check before the body
is read, the request size limit, the redaction of tokens, and the log line for each tool call.

## Limits

| Limit | Where it comes from | What happens |
| --- | --- | --- |
| A response of at most 6 MB | Lambda, for a response that is not streamed | Counted on the function's whole result, where the response body is escaped once more. A result over 6,000,000 bytes is not sent: the caller gets `500` with a message that names `INSTANT_MCP_HTTP_MAX_RESPONSE_BYTES`, and the log has a line. |
| A request of at most 4 MiB | Instant MCP (Lambda allows 6 MB) | `413`. |
| The time for one request | `http.timeoutMs` (`INSTANT_MCP_HTTP_TIMEOUT_MS`, 30 seconds by default) plus 5 seconds, and the function's `Timeout` less 1 second, whichever is shorter. Checking the caller's token is inside it | `504`, and the call to the API is cancelled. |
| 30 seconds for one request, through API Gateway | API Gateway HTTP APIs; it cannot be raised | API Gateway ends the request itself. See [below](#behind-an-api-gateway-http-api). |

**Response size.** `http.maxResponseBytes` limits what is read from the API: 5 MiB by default, which
is 5,242,880 bytes. That is the body before it is put in a tool result, where every quote and
backslash becomes two characters, and four in the function's result. A body of 1.5 MB that is
mostly quotes passes 6 MB. If an agent asks for results that large, lower the limit so that the
body is cut at a size that fits and no call ends in `500`:

```yaml
INSTANT_MCP_HTTP_MAX_RESPONSE_BYTES: "1048576"
```

Nothing is streamed, so the 200 MB limit of Lambda's response streaming does not apply.

**Time.** Keep the function's `Timeout` above `http.timeoutMs` plus 6 seconds, as the template
does (40 for the default 30). With a lower `Timeout` the function still answers `504` in time, but
a slow API gets less time than `http.timeoutMs` says.

[`wait`](../../docs/configuration.md#work-that-finishes-later) needs a configuration file, so a
function that is configured from its environment variables cannot use it.

## Cold starts

The first request to a new execution environment waits while Lambda starts it and the function
builds its runtime. The table is how long the runtime took to initialize the function
(`INIT REPORT` of the runtime interface emulator), measured on 2026-12-09 in Lambda's Node.js 22
image **on a developer machine, not on Lambda**, with the container held to the memory and to the
share of a CPU that Lambda gives a function of that size. Use it to compare sizes, not as what
Lambda will report. Lambda's own time to fetch and unpack the package (about 6 MB zipped, 31 MB
unpacked) is not in it.

| Memory | 2 KB description, 2 operations | 123 KB description (the weather API), 3 operations | 14.5 MB description (the GitHub API), 4 operations |
| --- | --- | --- | --- |
| No limit | 152 ms | 154 ms | 341 ms |
| 1024 MB | 388 ms | 394 ms | 989 ms |
| 512 MB | 1.0 s | 1.0 s | 2.6 s |
| 256 MB | 2.2 s | 2.3 s | 5.8 s |
| 128 MB | 5.0 s | 5.3 s | 16.7 s |

An empty function took 24 ms without a limit and 63 to 95 ms at 512 MB. Most of the rest is loading
the package's code, which does not depend on the API. The size of the description matters only when
it is megabytes, and the number of operations you select does not.

The template sets 512 MB. Raise `MemorySize` for a shorter cold start, or for a description of
several megabytes, which also needs the memory: outside the image, the Node.js process that built
the runtime used about 100 MB with the weather API and about 220 MB with the GitHub API. To measure
a description of your own, from the repository root:

```sh
node scripts/lambda-smoke.mjs --measure 5 --memory 512 \
  --description path/to/openapi.json --operations <id>,<id>
```

## Sign in with OAuth instead

A shared token identifies the deployment, not a person, and some clients (Claude on the web,
ChatGPT) cannot send one. Set it up with
[Let people sign in with OAuth](../../docs/how-to/sign-in-with-oauth.md), then in `template.yaml`
replace the `INSTANT_MCP_SERVER_TOKEN` variable and the `ServerToken` parameter with two
variables. Neither is a secret:

```yaml
INSTANT_MCP_OAUTH_ISSUER: https://<your identity provider>/
INSTANT_MCP_OAUTH_AUDIENCE: https://<url-id>.lambda-url.<region>.on.aws/mcp
```

The audience is the function's public URL with `/mcp`, so deploy once with the token to learn the
URL. Its path must be exactly `/mcp`: a client looks for where to sign in at
`/.well-known/oauth-protected-resource/mcp` on the same host, and the function has to be the one
that answers there. A function with another path in the audience does not start. The identity provider's metadata and keys are read when the function starts, which adds a
request to every cold start. If the provider does not answer, the function answers `503` and tries
again ten seconds later.

Not verified on AWS: that a function URL passes the `WWW-Authenticate` header of a `401` to the
client unchanged, which a client needs to find where to sign in. API Gateway REST APIs rename that
header; the AWS documentation does not say what a function URL or an HTTP API does.

## Behind an API Gateway HTTP API

The handler takes the events of an API Gateway HTTP API as well: they have the same format as a
function URL's (payload format version 2.0). In `template.yaml`, replace `FunctionUrlConfig` with:

```yaml
      Events:
        Mcp:
          Type: HttpApi
```

and change the outputs to the API's URL. Three things differ:

- **30 seconds.** API Gateway ends a request after 30 seconds. Set
  `INSTANT_MCP_HTTP_TIMEOUT_MS: "20000"` so that Instant MCP answers `504` first, with five seconds
  for a cold start.
- **The stage.** Use the `$default` stage, which SAM creates. With a named stage the URL is
  `/<stage>/mcp`; the handler removes the stage from the path when API Gateway sends it.
  OAuth does not work below a named stage, or below a base path of a custom domain: the sign-in
  metadata is at the root of the host, which API Gateway does not route to the function. A
  function whose `INSTANT_MCP_OAUTH_AUDIENCE` has such a path does not start. A shared token works
  there.
- **Payload format 1.0 and REST APIs are not supported.** Such an event is answered `400`.

The token check stays on: an authorizer on the API is in addition to it, not in place of it.

## Read the logs

```sh
sam logs --stack-name <stack name> --tail
```

Everything the function reports goes to its CloudWatch log group. When an execution environment
starts, the lines say which description was loaded and its hash, how many tools are served, and how
callers authenticate. After that there is one JSON line per tool call;
[Read the logs](../../docs/how-to/read-the-logs.md) explains the fields. Tokens and credentials are
never logged. A request refused with `401` is not logged.

## Change, update, remove

- **Rotate the token:** deploy again with a new `ServerToken`, then change the clients. The old
  token stops working when the deploy ends.
- **A new description:** run step 1 again with `--force`, review what changed, and deploy with the
  new hash.
- **A newer Instant MCP:** change the version in `function/package.json` to another
  [release](https://github.com/AIProductLabs/instant-mcp/releases), then build and deploy.
- **Remove everything:** `sam delete`.

The token and the API's credential are environment variables of the function. Anyone who may read
the function's configuration in your AWS account can read them.

## If it does not work

Every request answers `503` with `the server did not start: the reason is in the function's log`
when the function could not start. `sam logs` shows the reason, on a line that begins
`instant-mcp lambda:`.

| What the log says | What to do |
| --- | --- |
| `refusing to serve: without inbound authentication ...` | The token is empty or missing. Deploy with `ServerToken`. |
| `INSTANT_MCP_API_SHA256 is not set ...` | Deploy with `ApiSha256`, the hash from step 1. |
| `the API description does not match INSTANT_MCP_API_SHA256` | The packaged file is not the one whose hash you gave. Run step 1 again and deploy with the hash it prints. |
| `INSTANT_MCP_API must be the path of a file in the function's package, not a URL` | Download the description (step 1) and set `INSTANT_MCP_API` to the file's name. |
| `cannot load the OpenAPI document: OpenAPI document not found: /var/task/openapi.json` | `function/openapi.json` was not there when `sam build` ran. Do step 1, then build again. |
| `the document has no absolute servers entry ...; set INSTANT_MCP_BASE_URL to it` | Set `INSTANT_MCP_BASE_URL` in `template.yaml`. |
| `INSTANT_MCP_OAUTH_AUDIENCE must end in /mcp at the root of the function's address ...` | OAuth below a named API Gateway stage or a base path. Use a function URL, the `$default` stage, or a custom domain mapped to the stage, and set the audience to that address with `/mcp`. |
| `an invocation was not an HTTP request in payload format version 2.0` | The function was called by something other than a function URL or an HTTP API: a test event, a REST API, or payload format 1.0. |
| `a response of <n> bytes was not sent` | See [Limits](#limits). |

The client gets `403` with `Forbidden` from AWS, and the function logs nothing: the function URL has
no permission for public access. `sam deploy` adds it; a function URL created another way needs both
`lambda:InvokeFunctionUrl` and `lambda:InvokeFunction` in the function's resource-based policy.

`Cannot find package 'instant-mcp'`, or `Package subpath './lambda' is not defined`: the package
was not built with `sam build`, or `function/package.json` names a version without the entry.

Other messages are in
[Fix common errors](../../docs/how-to/fix-common-errors.md#serve-from-the-environment).

## Try it without an AWS account

From the repository root, with Docker:

```sh
node scripts/lambda-smoke.mjs
```

builds the function's package from the checkout and runs it in Lambda's Node.js image against a
mock API, with the events a function URL and an API Gateway HTTP API send.
