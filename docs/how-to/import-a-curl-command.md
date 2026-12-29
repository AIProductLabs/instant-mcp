# Import a curl command

**Goal:** serve an API call that you have only as a curl command, such as one from the API's
documentation or one copied from a browser.

`import curl` reads the command and writes an OpenAPI file with that one operation. The command is
never run, and no file it names is opened. It does not say what type a field has or what is
required, so that is guessed, and you review the file. From there everything works from that file.

## Steps

### 1. Save the command

Put the command in a file, `request.sh`, as you would write it for bash:

```sh
curl "https://api.example.com/v1/orders/$ORDER_ID/notes?pinned=true" \
  -H "Authorization: Bearer $TOKEN"
```

Write what changes from call to call as `$NAME` in double quotes. In the path it becomes a parameter
with that name. `<name>`, `{name}` and `:name` in the path do the same.

From a browser's developer tools, use **Copy as cURL (bash)**, not the one for the Windows command
prompt.

### 2. Import it

```sh
npx instant-mcp import curl request.sh
```

It prints:

```text
Wrote: ./openapi.yaml
API: API from a curl command unversioned
Operations: 1

Left out of the operations:
  - the curl command: the header Authorization, which carries a credential
  - the values in the command

Check in the file:
  - the types of parameters and bodies: they are guessed, and marked x-inferred
  - what is required: only path parameters are marked so
  - names, descriptions and paths: remove anything private that is left

The request goes to api.example.com. The file does not say so: give the base URL yourself.
Next: instant-mcp init openapi.yaml --base-url <url>
```

To read the command from standard input, so that it is in no file, give `-` as the file. Paste it,
then press Ctrl+D:

```sh
npx instant-mcp import curl -
```

`--out <file>` names another file; one ending in `.json` is written as JSON. A file that exists is
not replaced without `--force`. With `--json` the command prints one JSON document in place of the
text, also when it fails: see [JSON output](../json-output.md#import-curl-file---json).

### 3. Review the file

Open `openapi.yaml` and correct what was guessed:

- **Title and operation id.** Change `title` and `operationId` now: the server and the tool are named
  after them. Add a `summary`: the agent reads it to choose the tool.
- **Types.** `pinned=true` became `boolean`. Each guess is marked `x-inferred: true`.
- **What is required.** Add `required: true` to a parameter, or a `required` list to a body.
- **Values in the path.** A long number or a random id became a parameter such as `orders_value`. A
  word stays as it is, so look for a name or an account that should be a parameter.

For a second command, import it to another file with `--out`, and copy what is under `paths`.

### 4. Write the configuration

```sh
npx instant-mcp init openapi.yaml --base-url https://api.example.com --token-env EXAMPLE_TOKEN
```

The token of the command is not copied: `EXAMPLE_TOKEN` is the variable that will hold it. For
another kind of credential see [Add an API key or token](add-credentials.md). `init` never selects a
write, such as a `POST`: see [Allow a write operation safely](allow-a-write.md).

## Check it worked

```sh
npx instant-mcp validate --config instant-mcp.yaml
```

It lists the operation as a tool. Then [add the server to a client](connect-a-client.md) and ask for
something it returns.

## What is not imported

- **Credentials.** `--user`, `--oauth2-bearer`, cookies, client certificates, and headers and query
  parameters that carry a key or token.
- **Values** of parameters, headers and bodies.
- **Headers a browser adds** to every request, such as `Origin`, `Referer` and `Sec-Fetch-Mode`.
- **How curl connects and what it prints:** a proxy, time limits, `--output`, and what the output is
  piped into.

These are refused, with a message that says what to change:

- **More than one command or URL.** A URL with `&` that is not in quotes counts as one: the shell ends
  the command there.
- **What only a shell can work out:** `$(...)`, `${NAME:-default}`, a here-document.
- **A request that is partly in another file:** `-d @body.json`. Write the body into the command.
- **A multipart form or an upload,** and a body that is not JSON or a URL-encoded form.
