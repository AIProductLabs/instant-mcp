# Start from a preset

**Goal:** get a working configuration for a common API in one command, with operations a person
already chose.

A preset is a ready-made configuration that ships inside the `instant-mcp` package: a short
allowlist of read operations picked for being useful to an agent, the API's base URL, and the name
of the environment variable its token is read from. It is the answer for very large APIs. GitHub
describes about 1,300 operations; its preset exposes eight.

This guide needs `instant-mcp` after 0.6.0. `npx instant-mcp presets` prints
`unknown command 'presets'` on a version that does not have it.

## Steps

### 1. See which presets there are

```sh
npx instant-mcp presets
```

```text
Presets (2):
  github  GitHub REST API: read repositories, issues and pull requests, with a token
  nws     US National Weather Service API: forecasts and active alerts, no key needed

Create a configuration from one:
  instant-mcp init <name> --out <dir>
```

Each preset has a page that says what it exposes, how to get a token, and the least access that
token needs: [`presets/nws`](../../presets/nws/README.md),
[`presets/github`](../../presets/github/README.md).

### 2. Run `init` with the name

```sh
npx instant-mcp init nws --out weather
```

`init` then:

1. **Copies the preset's configuration** to `weather/instant-mcp.yaml`, as it is.
2. **Downloads the API description** from the address the preset names, by the same rules as
   [`fetch`](../configuration.md#downloading-and-pinning-a-description): https only, no credentials
   sent, private addresses refused, a size limit. It is saved next to the configuration. The
   description is not in the package: GitHub's is about 14.5 MB.
3. **Checks the description against the preset.** A preset records the SHA-256 of the description
   it was checked against. When the download has that hash, the output says so. When it does not,
   see [When the API has changed](#when-the-api-has-changed).
4. **Prints the result:** what `validate` prints, the path of the preset's page, the variable to
   set if the API needs a token, and the entry for your MCP client.

```text
Preset: nws (US National Weather Service API: forecasts and active alerts, no key needed)
Description: https://api.weather.gov/openapi.json (saved to /path/to/weather/openapi.json, SHA-256 ae478b69cdac6449e3b834dca636300f830dde552ac6abc180b1d5e82e2f1d35)
  This is the description the preset was checked against.
Base URL: https://api.weather.gov (from the preset)
Credentials: none (the preset needs none)
Wrote: /path/to/weather/instant-mcp.yaml

Configuration: /path/to/weather/instant-mcp.yaml
API: weather.gov API 3.12.2
Description format: OpenAPI 3.1
Upstream: https://api.weather.gov

Tools (3):                                                           bytes  approx. tokens
  alerts_active_area  read   GET /alerts/active/area/{area}           1829             458
  gridpoint_forecast  read   GET /gridpoints/{wfo}/{x},{y}/forecast   1835             459
  point               read   GET /points/{latitude},{longitude}        509             128
                                                              total   4173            1045
```

Nothing is overwritten: if `instant-mcp.yaml` or the description already exists in the target
directory, `init` stops before it downloads anything. Pass `--force` to replace them. `--dry-run`
does everything except write, and `--json` prints the result as one document: see
[JSON output](../json-output.md#init-url-or-file---json-and---dry-run).

### 3. For an API that needs a token, set the variable

```sh
npx instant-mcp init github --out github
export GITHUB_TOKEN=github_pat_...
```

`init` does not read the token and needs none. The configuration holds only the variable's name.
The [preset's page](../../presets/github/README.md) says how to create a token that can read and
cannot write.

## When the API has changed

An API's description changes when the API does, and a preset was checked against one version of
it. When `init <name>` downloads another one, it does one of two things:

- **Every operation the preset allowlists is still in the description, and still a read:** `init`
  goes on, with a warning, and the configuration pins the description it downloaded:

  ```text
    Warning: this is a newer description than the one the preset was checked against
    (SHA-256 ae47...1d35). Every operation the preset allowlists is still in
    it, and the configuration pins the one downloaded now. Read the tool list below
    before you connect a client.
  ```

  The check is by operationId, method and whether it writes. It does not compare parameters, so a
  parameter may have been added or renamed; the tool list `init` prints is the new one.

- **An allowlisted operation is gone, or is now a write:** `init` stops and writes nothing. It
  never drops an operation from a preset or turns a write on to make the preset fit. Report it;
  until the preset is updated, use [`init` with the API's URL](start-from-an-api-url.md) and
  `--operations`.

If the description has grown past the size the preset allows, `init` stops with `too-large`. Run it
again with a larger `--max-document-bytes`: the value is then written to the configuration as
`api.maxDocumentBytes`, so `validate` and `serve` load the description without the option.

After `init`, the description on your disk does not change until you run
[`refresh --write`](../configuration.md#downloading-and-pinning-a-description).

## Changing a preset's choices

The file `init` writes is an ordinary configuration, and yours to edit: remove an operation the
agent does not need, or add one (see [Choose which operations to expose](choose-operations.md)).
`npx instant-mcp operations ./github/api.github.com.json --max-document-bytes 20971520` lists every
operation of the description you downloaded.

`--operations`, `--tag`, `--max-operations`, `--base-url`, `--token-env` and `--keychain` are not
used with a preset, because the preset states what they decide. To keep the token in the operating
system's keychain, replace `env: GITHUB_TOKEN` in the file with `keychain: instant-mcp/github`: see
[Keep an API token in the keychain](keep-a-token-in-the-keychain.md).

A preset enables no write operation. To let the agent change something, see
[Allow a write operation safely](allow-a-write.md).

## A file with a preset's name

`init` reads its argument as a preset only when it is a plain name (lower-case letters, digits and
`-`) and no file with that name is in the current directory. A file named `github` is read as an
OpenAPI document, as it always was. To be explicit about a file, write `./github`.

## Check it worked

```sh
npx instant-mcp validate --config weather/instant-mcp.yaml
```

prints `Tools (3):` and the three tools above, and exits with status 0. For `github`, set
`GITHUB_TOKEN` first; `validate` checks that it is set and does not contact GitHub.

## Related

- [Start from an API URL](start-from-an-api-url.md): for an API that has no preset.
- [Add the server to an MCP client](connect-a-client.md)
- [Contributing a preset](../../CONTRIBUTING.md#presets)
