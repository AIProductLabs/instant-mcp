# Use a gRPC service

**Goal:** give an agent a few methods of a gRPC service.

Instant MCP does not speak gRPC itself. It calls the service as JSON over HTTP, which works in two cases:

- **The service speaks the [Connect protocol](https://connectrpc.com/docs/protocol/).** Nothing has to stand in front of it.
- **It speaks only gRPC.** A gateway in front translates. The service itself does not change.

Only unary methods work: one request, one answer. Streaming methods are left out.

The example is a service `shop.v1.OrderService` with a method `GetOrder`, on `127.0.0.1:50551`. Replace
these with your own.

## Steps

You need the service's `.proto` files, [Buf](https://buf.build/docs/cli/installation/) and Go. Run the
commands in the folder that has the `.proto` files and `buf.yaml`.

### 1. Find out which case you have

Send one call that only reads. The path is the package, the service and the method:

```sh
curl --http1.1 -i -H 'Content-Type: application/json' -d '{"id": "1"}' \
  http://127.0.0.1:50551/shop.v1.OrderService/GetOrder
```

A JSON answer means that the service speaks Connect: skip step 3, and use the service's own address as
`baseUrl` in step 4. Anything else means that you need the gateway.

### 2. Make an OpenAPI file

```sh
go install connectrpc.com/protoc-gen-connect-openapi@v0.31.0
```

Save this as `buf.gen.yaml`. **For a service that speaks Connect:**

```yaml
version: v2
plugins:
  - local: protoc-gen-connect-openapi
    out: openapi
    opt: [format=json, features=connectrpc]
```

**For the gateway**, leave `features` out:

```yaml
version: v2
plugins:
  - local: protoc-gen-connect-openapi
    out: openapi
    opt: [format=json]
```

The two differ when a method has a `google.api.http` annotation, such as `get: "/v1/orders/{id}"`. The gateway
serves that method only at the annotated path. A Connect service serves it only at the path of step 1, and
`features=connectrpc` ignores the annotation.

```sh
buf generate
```

There is one file for each `.proto` file, here `openapi/shop/v1/shop.openapi.json`. The comments in the
`.proto` files become the descriptions the agent reads.

**Do not add the option `allow-get`.** It adds a `GET` for methods the `.proto` file marks as free of side
effects, and Instant MCP takes a `GET` for a read. That is yours to decide.

### 3. Start the gateway

[Envoy](https://www.envoyproxy.io/docs/envoy/latest/configuration/http/http_filters/grpc_json_transcoder_filter)
needs the compiled `.proto` files:

```sh
buf build -o shop.binpb
```

Save this as `envoy.yaml`:

```yaml
static_resources:
  listeners:
    - address: { socket_address: { address: 127.0.0.1, port_value: 18080 } }
      filter_chains:
        - filters:
            - name: envoy.filters.network.http_connection_manager
              typed_config:
                "@type": type.googleapis.com/envoy.extensions.filters.network.http_connection_manager.v3.HttpConnectionManager
                stat_prefix: grpc
                route_config:
                  virtual_hosts:
                    - name: all
                      domains: ["*"]
                      routes:
                        - match: { prefix: / }
                          route: { cluster: shop, timeout: 10s }
                http_filters:
                  - name: envoy.filters.http.grpc_json_transcoder
                    typed_config:
                      "@type": type.googleapis.com/envoy.extensions.filters.http.grpc_json_transcoder.v3.GrpcJsonTranscoder
                      proto_descriptor: /etc/envoy/shop.binpb
                      services: [shop.v1.OrderService]
                      auto_mapping: true
                      convert_grpc_status: true
                      request_validation_options:
                        reject_unknown_method: true
                  - name: envoy.filters.http.router
                    typed_config:
                      "@type": type.googleapis.com/envoy.extensions.filters.http.router.v3.Router
  clusters:
    - name: shop
      type: STATIC
      typed_extension_protocol_options:
        envoy.extensions.upstreams.http.v3.HttpProtocolOptions:
          "@type": type.googleapis.com/envoy.extensions.upstreams.http.v3.HttpProtocolOptions
          explicit_http_config: { http2_protocol_options: {} }
      load_assignment:
        cluster_name: shop
        endpoints:
          - lb_endpoints:
              - endpoint:
                  address:
                    socket_address: { address: 127.0.0.1, port_value: 50551 }
```

```sh
docker run --rm --network host \
  -v "$PWD/envoy.yaml:/etc/envoy/envoy.yaml:ro" \
  -v "$PWD/shop.binpb:/etc/envoy/shop.binpb:ro" \
  envoyproxy/envoy:v1.36-latest
```

`auto_mapping` gives each method without a `google.api.http` annotation the path of step 1, and `convert_grpc_status` turns a gRPC error into an
HTTP one with a message. This connects to the service without TLS.

**The gateway has no list of allowed methods.** Whoever reaches it can call every method of the services under
`services`. Name only the services you need, and keep it on `127.0.0.1` or a private network.

### 4. Configure Instant MCP

Save this as `instant-mcp.yaml`:

```yaml
version: 1

api:
  openapi: ./openapi/shop/v1/shop.openapi.json
  baseUrl: http://127.0.0.1:18080

http:
  allowPrivateNetwork: true # the gateway is on this machine

credentials:
  type: bearer
  env: SHOP_TOKEN

operations:
  shop.v1.OrderService.GetOrder:
    allowWrite: true
```

- **A method called with `POST` needs `allowWrite: true`**, also when it only reads. That is every method,
  except behind the gateway one with a `get:` annotation. Your client shows it as a write.
- **A method with a `get:` annotation is a read** and needs no `allowWrite`. Check that it changes nothing
  before you list it.
- **The credential reaches the service** as the gRPC metadata `authorization`. Leave `credentials` out if
  the service needs none.
- Leave `http` out when `baseUrl` is a public address.

### 5. Check it and try a call

```sh
npx instant-mcp validate --config instant-mcp.yaml
```

Then [run a tool call by hand](check-a-configuration.md#3-run-a-tool-call-by-hand).
`shop.v1.OrderService.GetOrder` with `{ "body": { "id": "9007199254740993" } }` gives:

```text
HTTP 200 OK
Content-Type: application/json

{"id":"9007199254740993","status":"STATUS_PAID","person":"[REDACTED]","amounts":{"eur":"9007199254740993"}}
```

The example service puts the token it received into `person`, and Instant MCP removes it. A 64-bit number is a
string in JSON, so that no digit is lost. An order that does not exist is an error:

```text
HTTP 404 Not Found
Content-Type: application/json

{"code":5,"message":"no order 7 — café"}
```

## A Connect service without the `.proto` files

[Write the call by hand](describe-an-api-by-hand.md). This one is public and needs no account:

```yaml
version: 1

api:
  baseUrl: https://demo.connectrpc.com

operations:
  say:
    description: Says one sentence to Eliza.
    allowWrite: true
    request:
      method: POST
      path: /connectrpc.eliza.v1.ElizaService/Say
      headers:
        Connect-Protocol-Version: "1"
      body:
        json:
          sentence: "{sentence}"
      inputs:
        sentence: { type: string }
```

Check the names of the fields: this service ignored one it does not know and answered 200.

## What it does not do

- Streaming methods.
- A method whose request contains itself, such as a tree. `validate` says that it was skipped
  ([#310](https://github.com/AIProductLabs/instant-mcp/issues/310)).
- An answer over 1 MiB, with Envoy's default limit: the result is an error that says so.

## What has been run

On 2026-12-29, on Linux, with a build of this repository at 0.18.0: steps 2 to 5 against a small gRPC server
in Go, and the Connect configuration against the public service. A method with a `get:` annotation was called
through the gateway too. The file made with `features=connectrpc` was listed with `operations`, and not
called. The gateway was not run with a service that
uses TLS, nor on macOS or Windows, where `--network host` works differently.

## Related

- [Choose which operations to expose](choose-operations.md)
- [Use an API on your own network](private-network.md)
- [Return only the fields an agent needs](shape-a-response.md)
- [`specs/272-grpc-unary`](../../specs/272-grpc-unary/spec.md): why there is no gRPC client in Instant MCP
