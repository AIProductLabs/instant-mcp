# Import a Bruno collection

**Goal:** serve an API whose requests you have in Bruno, and that has no OpenAPI description.

A collection has example requests. It does not say what type a field has, what is required, or where
the API is. `import bruno` guesses the types, writes an OpenAPI file once, and tells you what to
check. From there everything works from that file; Instant MCP never reads the collection again.

## Steps

### 1. Find the collection

Name one of these:

- **The collection's folder,** as Bruno keeps it on disk: the one with `bruno.json` or
  `opencollection.yml` in it. The requests may be `.bru` or `.yml` files.
- **The YAML file that Bruno exports** (OpenCollection). It holds the values of your variables, so treat
  it as a secret, and delete it when you are done.

Bruno's older JSON export is not read. Open it in Bruno, and use the collection's folder.

### 2. Import it

```sh
npx instant-mcp import bruno ./my-collection
```

If the requests go to more than one host, the command lists them and stops. Name the API's host, in
quotes when it is a variable:

```sh
npx instant-mcp import bruno ./my-collection --host '{{baseUrl}}'
```

`--out <file>` names another file; one ending in `.json` is written as JSON. A file that exists is
not replaced without `--force`. All files of the collection together may have 5 MB: raise it with
`--max-document-bytes`. With `--json` the command prints one JSON document in place of the text, also
when it fails: see [JSON output](../json-output.md#import-bruno-path---json).

### 3. Review the file

Open `openapi.yaml` and correct what was guessed. Each guess is marked `x-inferred: true`:

- **Types.** `limit=10` became `number`. A field whose example was empty accepts anything.
- **What is required.** Add `required: true` to a parameter, or a `required` list to a body.
- **Headers of folders.** A header set on a folder or on the collection is in each of its requests, as
  Bruno sends it.
- **Operation ids.** They come from the requests' names. Change them now: a configuration names them.
- **Text.** Names and docs are shown to the agent. Values saved in the collection are removed from
  them, as `[removed]`, but a secret written only in the docs may be left.

### 4. Write the configuration

```sh
npx instant-mcp init openapi.yaml --base-url https://api.example.com
```

The base URL is what the host variable stands for in your Bruno environment, including a path such as
`/v1`. For an API that needs a token, add `--token-env <NAME>`: see
[Add an API key or token](add-credentials.md).

## Check it worked

```sh
npx instant-mcp validate --config instant-mcp.yaml
```

It lists the operations you chose. Then [add the server to a client](connect-a-client.md) and ask for
something one of them returns. If the API refuses a call, compare the operation with the request in
Bruno: a type or a required field is the usual cause.

## What is not imported

- **Scripts, tests and assertions.** They are never run.
- **Credentials.** `auth`, and headers and query parameters that carry a key or token.
- **What is switched off.** A header, parameter or form field that is disabled is not in the operation.
- **Values.** Environments, variables, example values and saved examples. The `.env` files in the
  collection's folder are read only so that their values can be removed from the text.
- **gRPC and WebSocket requests.** For gRPC, see [Use a gRPC service](use-a-grpc-service.md).
- **Bodies** that are multipart, a file, XML, text or GraphQL. For GraphQL, use `init --graphql <url>`.
- **A second request with the same method and path.** Add what it shows to the operation by hand.
- **Links, and what `ignore` names.** A link in the folder is not followed.
