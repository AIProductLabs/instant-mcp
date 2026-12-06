# Use an API on your own network

**Goal:** expose an API that runs on your machine or inside your company's network.

By default Instant MCP refuses to connect to addresses that are not on the public internet. One
setting, `http.allowPrivateNetwork`, turns that check off for a configuration.

The examples use the [pet store setup](README.md#before-you-start), which listens on `127.0.0.1`.

## What the default refuses

Before every connection, the server resolves the host name and refuses these addresses:

- loopback (`127.0.0.1`, `::1`, and so `localhost`)
- private ranges (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, and IPv6 `fc00::/7`)
- link-local (`169.254.0.0/16`, `fe80::/10`), which includes the cloud metadata address
  `169.254.169.254`
- carrier-grade NAT (`100.64.0.0/10`), multicast, and other reserved ranges

The check is on the address the name resolves to, so a public-looking host name that points at a
private address is refused too. It protects against a base URL, a DNS change, or a redirect sending
the agent's requests, and your credential, to something inside your network.

A refused call is not a startup error. `validate` passes, and the first tool call fails with:

```text
Error (blocked-destination): the upstream address is private, loopback, link-local, or reserved; set http.allowPrivateNetwork to allow it
```

## Steps

### 1. Set the base URL to the private address

```yaml
api:
  openapi: ./openapi.yaml
  baseUrl: http://127.0.0.1:4010/v1
```

Plain `http` is accepted. The description is still a local file.

### 2. Allow private addresses

```yaml
http:
  allowPrivateNetwork: true
```

This has to be in the file. There is no environment variable or command-line option for it, so
that the file you reviewed is the only place it can be switched on.

### 3. Know what you turned off

With `allowPrivateNetwork: true`, the address check is off for every request this configuration
makes: all of the ranges above are allowed, including the cloud metadata address, and not only the
host you had in mind.

These stay on:

- Requests go only to `api.baseUrl`. Tool arguments cannot change the host, port, or base path.
- Redirects are followed only on the same origin and under the base path.
- The allowlist, and `allowWrite` for writes.

So the setting is as safe as the base URL is trustworthy. Use it for an API you run or your
organization runs, keep it in a configuration of its own, and leave it out of configurations for
public APIs.

## Check it worked

Run a read by hand, as in
[Check a configuration](check-a-configuration.md#3-run-a-tool-call-by-hand):

```sh
npx @modelcontextprotocol/inspector --cli -e PETSTORE_TOKEN=example-token \
  --method tools/call --tool-name listPets \
  -- npx instant-mcp serve -c instant-mcp/examples/petstore/instant-mcp.yaml
```

A result that starts with `HTTP 200` means the connection was allowed. Set `allowPrivateNetwork`
to `false` and run it again to see the `blocked-destination` error above.

`Error (network): the request failed (ECONNREFUSED)` is a different problem: the address was
allowed, but nothing is listening there. Check that the API is running and that the port in
`baseUrl` is right.

## Related

- [`http.allowPrivateNetwork`](../configuration.md#fields) and
  [How upstream requests are made](../configuration.md#how-upstream-requests-are-made)
- [Allow a write operation safely](allow-a-write.md): using a stand-in on your machine for testing
