# Import an Insomnia export

**Goal:** serve an API whose requests you have in Insomnia, and that has no OpenAPI description.

A collection has example requests. It does not say what type a field has, what is required, or where
the API is. `import insomnia` guesses the types, writes an OpenAPI file once, and tells you what to
check. From there everything works from that file; Instant MCP never reads the export again.

If the Insomnia project is a design document with an OpenAPI description of its own, use that
description instead: nothing in it is guessed.

## Steps

### 1. Export the collection

In Insomnia, export the collection as Insomnia's own format. Both the current one (version 5, a
`.yaml` file) and the one before it (version 4, JSON or YAML) are read. The export holds the values of
your environments, so treat the file as a secret, and delete it when you are done.

### 2. Import it

```sh
npx instant-mcp import insomnia ./insomnia.yaml
```

For the export of Swagger's pet store that Insomnia keeps
[with its own tests](https://github.com/Kong/insomnia/blob/develop/packages/insomnia-inso/src/db/fixtures/insomnia-v4/insomnia_v4.json),
with `--host '{{ _.base_url }}'`, it prints (shortened, on 2026-12-29):

```text
Wrote: ./openapi.yaml
API: Swagger Petstore 1.0.0 unversioned
Operations: 11

Requests left out (2):
  - Example 2, Example 1: it goes to another host, jsonplaceholder.typicode.com

Left out of the operations:
  - Returns pet inventories by status: the header api_key, which carries a credential
  - Logs user into the system: the query parameter password, which carries a credential
  - environments, cookies, example values and saved examples

The requests go to {{base_url}}. The file does not say so: give the base URL yourself.
```

If the requests go to more than one host, the command lists them and stops. Name the API's host, in
quotes when it is a variable. `{{ _.base_url }}` and `{{base_url}}` are the same:

```sh
npx instant-mcp import insomnia ./insomnia.yaml --host '{{ _.base_url }}'
```

`--out <file>` names another file; one ending in `.json` is written as JSON. A file that exists is
not replaced without `--force`. With `--json` the command prints one JSON document in place of the
text, also when it fails: see [JSON output](../json-output.md#import-insomnia-file---json).

### 3. Review the file

Open `openapi.yaml` and correct what was guessed. Each guess is marked `x-inferred: true`:

- **Types.** `limit=10` became `number`. A field whose example was empty accepts anything.
- **What is required.** Add `required: true` to a parameter, or a `required` list to a body.
- **Headers of folders.** A header set on a folder or on the collection is in each of its requests, as
  Insomnia sends it.
- **Operation ids.** They come from the requests' names. Change them now: a configuration names them.
- **Text.** Names and descriptions are shown to the agent. Values saved in the export are removed from
  them, as `[removed]`, but a secret written only in a description may be left.

### 4. Write the configuration

```sh
npx instant-mcp init openapi.yaml --base-url https://api.example.com
```

The base URL is what the host variable stands for in your Insomnia environment, including a path such
as `/v1`. For an API that needs a token, add `--token-env <NAME>`: see
[Add an API key or token](add-credentials.md).

## Check it worked

```sh
npx instant-mcp validate --config instant-mcp.yaml
```

It lists the operations you chose. Then [add the server to a client](connect-a-client.md) and ask for
something one of them returns. If the API refuses a call, compare the operation with the request in
Insomnia: a type or a required field is the usual cause.

## What is not imported

- **Scripts and template tags.** They are never run. `{% uuid %}` in a path becomes a parameter with
  the tag's name.
- **Credentials.** `authentication`, cookies, certificates, and headers and query parameters that carry
  a key or token.
- **What is switched off.** A header, parameter or form field that is disabled is not in the operation.
- **Values.** Environments, example values and saved examples.
- **gRPC, WebSocket and Socket.IO requests.** For gRPC, see [Use a gRPC service](use-a-grpc-service.md).
- **Bodies** that are multipart, a file, XML, text or GraphQL. For GraphQL, use `init --graphql <url>`.
- **A second request with the same method and path.** Add what it shows to the operation by hand.
