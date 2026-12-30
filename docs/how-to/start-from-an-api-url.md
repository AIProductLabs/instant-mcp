# Start from an API URL

**Goal:** get a working configuration for your own API without writing it by hand.

`init` takes one argument: an API base URL, the URL of an OpenAPI document, or a local OpenAPI
file. It writes `instant-mcp.yaml` and, when it downloaded the document, the document next to it.

For a common API such as GitHub, there may be a ready-made configuration with the operations
already chosen: see [Start from a preset](start-from-a-preset.md).

## Steps

### 1. Run `init`

```sh
npx instant-mcp init https://api.example.com --token-env EXAMPLE_TOKEN --out my-api
```

`init` then:

1. **Finds the description.** For a base URL it tries the URL itself, then `/openapi.json`,
   `/openapi.yaml`, `/swagger.json`, `/v3/api-docs`, and `/api-docs`, first under the path you gave
   and then at the root of the same host. If none is an OpenAPI 3.0, 3.1 or 3.2 or a Swagger 2.0 document, it lists what
   it tried and stops; pass the document's URL or a file instead. Downloads follow the same rules
   as [`fetch`](../configuration.md#downloading-and-pinning-a-description): https only, no
   credentials sent, private addresses refused, a size limit. The saved file is pinned by its
   SHA-256 in `api.source`.
2. **Works out the base URL.** `--base-url` if you gave it, otherwise the document's first absolute
   `servers` entry, otherwise the URL you gave. The output says which one was used. Check it: every
   request, and the credential, goes there.
3. **Proposes credentials.** From the document's security schemes: a bearer token, an API key in
   a header, or a username and password (HTTP Basic). An API key in the query is proposed only when
   the operations offer none of these, with a note on the risk: the key is then in the URL. A key in a
   cookie is proposed only when they offer nothing else. `--token-env` names the environment variable that holds the token or the
   password, and `--username-env` the one that holds the username. Without it the
   section is written as a comment. `init` never reads, asks for, or writes the token itself.
   On your own machine, `--keychain <service>/<account>` in its place names an entry of the
   operating system's keychain: see [Keep an API token in the keychain](keep-a-token-in-the-keychain.md).
4. **Selects read operations.** Only `GET`, `HEAD`, `OPTIONS`, and `QUERY`. Every other operation is in the
   file as a comment.
5. **Prints the result:** what `validate` prints, then the entry for your MCP client with absolute
   paths, and the `claude mcp add` command.

Nothing is overwritten: if `instant-mcp.yaml` or the description already exists in the target
directory, `init` stops. Pass `--force` to replace them.

### 2. Check the file

```sh
EXAMPLE_TOKEN=... npx instant-mcp validate --config my-api/instant-mcp.yaml
```

Then read `my-api/instant-mcp.yaml`. Selected operations are plain lines; the rest are comments:

```yaml
operations:
  listPets: # GET /pets: List all pets
  showPetById: # GET /pets/{petId}: Info for a specific pet

  # Write operations. init never selects these. To expose one, remove the
  # "# " and give it "{ allowWrite: true }" as its value.
  # deletePet: # DELETE /pets/{petId}
```

The first line of the file, `# yaml-language-server: $schema=...`, lets an editor with YAML support
complete field names and mark mistakes while you edit; see
[Get completion in your editor](editor-completion.md).

Remove operations the agent does not need: each one takes room in its context. To add a read
operation, remove the `# ` in front of its line. A write also needs `allowWrite: true`; see
[Allow a write operation safely](allow-a-write.md).

## When the API has many operations

`init` selects every read operation only when there are at most 20 (`--max-operations` changes the
number). Above that it does not pick a subset for you. It writes the file with every operation as
a comment, prints the document's tags with the number of read operations under each (or the read
operationIds with their paths when the document has no tags), and exits with status 1. `validate`
refuses that file with `operations: no operations selected` until you choose.

Choose by operationId or by tag, and write the file again:

```sh
npx instant-mcp init https://api.weather.gov --out weather \
  --operations point,gridpoint_forecast,alerts_active_area --force
npx instant-mcp init https://api.example.com --out my-api --tag pets --force
```

`--tag` may be repeated and combined with `--operations`. An explicit choice is never cut down to
the limit. A write operation named in `--operations` is an error, not a selection.

## A local file

```sh
npx instant-mcp init ./openapi.yaml --base-url https://api.example.com
```

The file is used where it is; it is not copied and not pinned. `--base-url` is required when the
document has no absolute `servers` entry.

## An API on your own machine

Plain `http` and private or loopback addresses need `--allow-private-network`, which is also
written to the configuration as `http.allowPrivateNetwork: true`. With the
[pet store setup](README.md#before-you-start) running:

```sh
npx instant-mcp init http://127.0.0.1:4010/v1 --allow-private-network \
  --token-env PETSTORE_TOKEN --out petstore
```

This finds the description at `/v1/openapi.yaml`, writes a bearer `credentials` section that names
`PETSTORE_TOKEN`, selects the four read operations, and lists `deletePet` and the other writes as
comments.

## What `init` does not do

- It does not choose operations interactively; the options above work without a terminal.
- It does not edit your MCP client's configuration; it prints the entry to paste.
- It does not sign you in. For an API with an OAuth sign-in page it writes the section as a comment;
  see [Call the API as one account that signs in](sign-in-as-one-account.md).
