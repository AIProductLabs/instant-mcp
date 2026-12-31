# How-to guides

Short guides for one task each. They assume Instant MCP already runs for you; if it does not, start
with [Getting started](../getting-started.md). Every field is described in the
[configuration reference](../configuration.md).

| I want to                                           | Guide                                                    |
| --------------------------------------------------- | -------------------------------------------------------- |
| Use GitHub or another common API without choosing operations myself | [Start from a preset](start-from-a-preset.md) |
| Create a configuration for my own API               | [Start from an API URL](start-from-an-api-url.md)        |
| Use an API that publishes no description            | [Describe an API that has no description](describe-an-api-by-hand.md) |
| Add an API to a client with no configuration file   | [Run from an API URL](run-from-an-api-url.md)            |
| Let the agent set up an API, with my approval       | [Add an API from inside the chat](add-an-api-from-chat.md) |
| Give an agent a few tools of an MCP server that already exists | [Use an MCP server as the upstream](use-an-mcp-server.md) |
| Pick the operations an agent may use                | [Choose which operations to expose](choose-operations.md) |
| Give an agent hundreds of operations without filling its context | [Serve a large API through three tools](serve-a-large-api.md) |
| Use Google Calendar, Drive, Gmail or another Google API | [Use a Google API](use-a-google-api.md) |
| Use a SOAP service                                  | [Use a SOAP service](use-a-soap-service.md) |
| Use a gRPC service                                  | [Use a gRPC service](use-a-grpc-service.md) |
| Send a message to RabbitMQ, Kafka, MQTT or Pub/Sub, or read from a queue | [Use a message queue](use-a-message-queue.md) |
| Use Amazon SQS, S3 or another AWS service, or a private API behind API Gateway | [Call an AWS service](call-an-aws-service.md) |
| Use an API described in RAML, API Blueprint, WADL, TypeSpec or Smithy | [Convert the description to OpenAPI](convert-another-format.md) |
| Use an API that has only a Postman collection       | [Import a Postman collection](import-a-postman-collection.md) |
| Use an API that I have only as requests in Insomnia | [Import an Insomnia export](import-an-insomnia-export.md) |
| Use an API that I have only as requests in Bruno | [Import a Bruno collection](import-a-bruno-collection.md) |
| Use an API that I only see my browser call | [Import a HAR file](import-a-har-file.md) |
| Use an API call that I have only as a curl command  | [Import a curl command](import-a-curl-command.md) |
| Call an API that needs a key or token               | [Add an API key or token](add-credentials.md)            |
| Keep that key out of my client's configuration file | [Keep an API token in the keychain](keep-a-token-in-the-keychain.md) |
| Call an API whose tokens expire within the hour     | [Call an API that issues short-lived tokens](use-oauth-client-credentials.md) |
| Call an API that wants a token signed with a private key (Google service accounts, Okta, App Store Connect) | [Sign in with a private key](sign-in-with-a-private-key.md) |
| Call an API that I sign in to in my browser         | [Call the API as one account that signs in](sign-in-as-one-account.md) |
| Call an API that has only a login with a password   | [Call an API that you sign in to with a password](sign-in-with-a-login-call.md) |
| Let the agent create, change, or delete something   | [Allow a write operation safely](allow-a-write.md)       |
| Make a large result smaller                         | [Return only the fields an agent needs](shape-a-response.md) |
| Let the agent see an image, a PDF or another file   | [Return an image or a file](return-a-file.md)            |
| Let the agent read the next page of a list          | [Let the agent read the next page](follow-pages.md)      |
| Read events or lines of JSON that arrive one by one | [Read an answer that arrives as a stream](read-a-stream.md) |
| Get the result of an export, a report or another job that takes a while | [Wait for work that finishes later](wait-for-work.md) |
| Get completion and error marks while I edit the file | [Get completion in your editor](editor-completion.md)   |
| Review a configuration before an agent uses it      | [Check a configuration](check-a-configuration.md)        |
| Add the server to Claude, Cursor, or VS Code        | [Add the server to an MCP client](connect-a-client.md)   |
| Send a file to an API                               | [Upload a file](upload-a-file.md)                        |
| Add an API to Claude Desktop without a terminal     | [Install the Claude Desktop extension](install-in-claude-desktop.md) |
| Add an API to Claude Code with two commands         | [Install the Claude Code plugin](install-in-claude-code.md) |
| See the exact steps for my client, or whether it is known to work | [Clients](../clients.md)                   |
| Reach an API on my machine or my company's network  | [Use an API on your own network](private-network.md)     |
| Let a client on another machine connect             | [Require a token over HTTP](require-a-token.md)          |
| Let people sign in from Claude or ChatGPT           | [Let people sign in with OAuth](sign-in-with-oauth.md)   |
| Have each person call the API with their own GitHub or Google account | [Let each person call the API as themselves](call-the-api-as-each-person.md) |
| Keep what people signed in with when the server restarts | [Keep secrets between restarts](keep-secrets-between-restarts.md) |
| Run it in a container, without Node.js              | [Run with Docker](run-with-docker.md)                    |
| Run it on a host that takes variables, not files    | [Configure a hosted server from environment variables](configure-from-environment.md) |
| Put it on a public HTTPS URL (Fly.io)                | [Deploy to a host](../deploy.md)                         |
| Run it as a function that costs nothing when idle (AWS Lambda) | [Deploy to AWS Lambda](../../deploy/lambda/README.md) |
| Connect a client that runs in a web page            | [Connect a client that runs in a browser](connect-from-a-browser.md) |
| Understand an error message                         | [Fix common errors](fix-common-errors.md)                |
| See what the agent called                           | [Read the logs](read-the-logs.md)                        |
| Find the tools an agent never uses                  | [See which tools are used](see-which-tools-are-used.md)  |
| Drive Instant MCP from a script, a CI job, or a page | [JSON output for scripts and tools](../json-output.md)  |
| Check a configuration or run the server inside my own Node.js program | [Use Instant MCP from another program](../library.md) |

## Before you start

The guides use two setups. Each guide says which one it needs.

**Weather.** The public US National Weather Service API, which needs no key. In an empty directory,
download its description:

```sh
curl -o openapi.json https://api.weather.gov/openapi.json
```

Save this next to it as `instant-mcp.yaml`:

```yaml
version: 1

api:
  openapi: ./openapi.json
  baseUrl: https://api.weather.gov

operations:
  point: # GET /points/{latitude},{longitude}
  gridpoint_forecast: # GET /gridpoints/{wfo}/{x},{y}/forecast
  alerts_active_area: # GET /alerts/active/area/{area}
```

**Pet store.** A small API that runs on your own machine and checks a bearer token. It is in the
repository, not in the npm package:

```sh
git clone --depth 1 https://github.com/AIProductLabs/instant-mcp.git
PETSTORE_TOKEN=example-token node instant-mcp/examples/petstore/mock-api.mjs
```

Leave it running and use a second terminal for the guide. Run the guide's commands from the
directory that contains the `instant-mcp` clone, not from inside it: inside the checkout,
`npx instant-mcp` resolves to the unbuilt local project instead of the published package.

On Windows PowerShell, set a variable on its own line first (`$env:PETSTORE_TOKEN = "example-token"`)
instead of writing it in front of the command.

## Versions

The commands in these guides were run against `instant-mcp` 0.3.0, and the output shown is what that
version printed. `npx instant-mcp` runs the latest release; `npx instant-mcp --version`
prints which one you have.
