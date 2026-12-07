# Pet store example

An offline example: `mock-api.mjs` serves a tiny pet store on your own machine, and
`instant-mcp.yaml` exposes two of its read operations with a bearer token taken from the
environment. The same setup is exercised by `test/e2e/examples.test.ts`.

The walkthrough is in [docs/getting-started.md](../../docs/getting-started.md#offline-example-pet-store).

The mock also serves `openapi.yaml` without a token at `/v1/openapi.yaml`, so `instant-mcp init`
can be tried against it: see
[Start from an API URL](../../docs/how-to/start-from-an-api-url.md#an-api-on-your-own-machine).
