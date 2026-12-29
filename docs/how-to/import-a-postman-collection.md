# Import a Postman collection

**Goal:** serve an API that publishes a Postman collection and no OpenAPI description.

A collection has example requests. It does not say what type a field has, what is required, or where
the API is. `import postman` guesses the types, writes an OpenAPI file once, and tells you what to
check. From there everything works from that file; Instant MCP never reads the collection again.

## Steps

### 1. Export the collection

In Postman, export the collection as **Collection v2.1**. Other versions are refused.

### 2. Import it

```sh
npx instant-mcp import postman ./echo.json
```

For Postman's own Echo collection it prints (shortened, on 2026-12-28):

```text
Wrote: ./openapi.yaml
API: Postman Echo unversioned
Operations: 30

Requests left out (7):
  - DigestAuth Success: it has the method and path of "DigestAuth Request", which was imported
  - POST Raw Text, PUT Request, PATCH Request, DELETE Request: its body is not JSON or a URL-encoded form
  ...

Left out of the operations:
  - Basic Auth: the header Authorization, which carries a credential
  - saved values, example values and example responses

Check in the file:
  - Response Status Code: a part of the path looked like an example value and is now the parameter {status_value}
  - the types of parameters and bodies: they are guessed, and marked x-inferred
  - what is required: only path parameters are marked so
  - names, descriptions and paths: remove anything private that is left

The requests go to postman-echo.com. The file does not say so: give the base URL yourself.
```

`--out <file>` names another file; one ending in `.json` is written as JSON. A file that exists is
not replaced without `--force`.

If the requests go to more than one host, the command lists them and stops. Name the API's host as
the collection writes it, in quotes when it is a variable:

```sh
npx instant-mcp import postman ./collection.json --host '{{baseUrl}}'
```

Two names for the same API can be given together: `--host '{{baseUrl}},api.example.com'`.

#### From a script

With `--json` the command prints one JSON document in place of the text, also when it fails. The
exit status is the same. This imports a collection in a CI job, stops with the reason if it cannot,
and lists the requests that were left out:

```sh
npx instant-mcp import postman ./collection.json --force --json > result.json \
  || { jq -r '.errors[] | "\(.code): \(.message)"' result.json; exit 1; }
jq -r '.leftOut[] | [.code, .request, .reason] | @tsv' result.json
```

Decide on `code`, which does not change between releases; `reason` and `message` are for a person.
When the requests go to several hosts, the error is `several-hosts` and has them as a list, each as
`--host` takes it:

```sh
jq -r '.errors[] | select(.code == "several-hosts") | .hosts[] | "\(.requests)\t\(.host)"' result.json
```

All fields and codes are in [JSON output](../json-output.md#import-postman-file---json).

### 3. Review the file

Open `openapi.yaml` and correct what was guessed. Each guess is marked `x-inferred: true`:

- **Types.** `limit=10` became `number`. A field whose example was empty accepts anything.
- **What is required.** Add `required: true` to a parameter, or a `required` list to a body.
- **Path parameters.** Requests that call the same path `/pets/:petId` and `/pets/:id` get one name.
  The command lists each one it renamed.
- **Operation ids.** They come from the requests' names. Change them now: a configuration names them.
- **Text.** Names and descriptions are shown to the agent. Values saved in the collection are removed
  from them, as `[removed]`, but a secret written only in a description may be left.

### 4. Write the configuration

```sh
npx instant-mcp init openapi.yaml --base-url https://postman-echo.com \
  --operations getRequest,timestampValidity
```

The base URL is what the host variable stands for in Postman, including a path such as `/v1`. For an
API that needs a token, add `--token-env <NAME>`: see [Add an API key or token](add-credentials.md).

## Check it worked

```sh
npx instant-mcp validate --config instant-mcp.yaml
```

It lists the operations you chose. Then [add the server to a client](connect-a-client.md) and ask for
something one of them returns. If the API refuses a call, compare the operation with the request in
Postman: a type or a required field is the usual cause.

## What is not imported

- **Scripts.** They are never run. If one computes a signature or fetches a token, the API needs that
  done another way.
- **Credentials.** `auth` blocks, and headers and query parameters that carry a key or token.
- **Values.** Saved variables, example values and example responses.
- **Bodies** that are multipart, a file, XML, text or GraphQL. For GraphQL, use `init --graphql <url>`.
- **A second request with the same method and path.** Add what it shows to the operation by hand.
