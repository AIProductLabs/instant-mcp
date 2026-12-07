# Get completion and error checking in your editor

**Goal:** while you edit `instant-mcp.yaml`, the editor completes field names, shows what each field
means, and marks a mistake such as an unknown field, before you run anything.

This works through a [JSON Schema](https://json-schema.org/) of the configuration file. The schema
is generated from the rules `instant-mcp` itself loads the file with, so the two do not disagree
about field names, types, or limits.

You need an editor with YAML language support based on
[yaml-language-server](https://github.com/redhat-developer/yaml-language-server): VS Code or Cursor
with the [YAML extension](https://marketplace.visualstudio.com/items?itemName=redhat.vscode-yaml),
Neovim, Helix, Zed, and others. JetBrains IDEs read the same comment line.

## Steps

### 1. Add the schema line

Put this comment on the first line of `instant-mcp.yaml`, with the version you run
(`npx instant-mcp --version`) in place of `X.Y.Z`:

```yaml
# yaml-language-server: $schema=https://raw.githubusercontent.com/AIProductLabs/instant-mcp/vX.Y.Z/schema/instant-mcp.v1.schema.json
version: 1
```

`instant-mcp init` writes this line for you, with its own version. The schema is in releases after
0.3.0; with 0.3.0 or older, use `main` in place of `vX.Y.Z`.

The URL names a release tag, so the editor checks the file against the rules of that version and
they do not change underneath you. When you upgrade `instant-mcp`, change the version in the line.

### 2. Or use the copy in `node_modules`

The npm package contains the same file. In a project that has `instant-mcp` installed
(`npm install instant-mcp`), point at it with a path relative to the configuration file. The editor
then needs no network access, and the schema always matches the installed version:

```yaml
# yaml-language-server: $schema=./node_modules/instant-mcp/schema/instant-mcp.v1.schema.json
version: 1
```

### 3. A JSON configuration

A comment cannot go in a `.json` file, and `instant-mcp` rejects a `$schema` field like any other
field it does not know. Associate the file in the editor's settings instead. In VS Code
(`.vscode/settings.json`):

```json
{
  "json.schemas": [
    {
      "fileMatch": ["instant-mcp.json"],
      "url": "./node_modules/instant-mcp/schema/instant-mcp.v1.schema.json"
    }
  ]
}
```

## Check it worked

Open the file in the editor and:

1. On an empty line under `http:`, ask for completion (Ctrl+Space in VS Code). The list shows
   `timeoutMs`, `maxResponseBytes`, and `allowPrivateNetwork`.
2. Hover over `baseUrl`. The editor shows its description.
3. Add a line `retries: 3` under `http:`. The editor underlines it with
   `Property retries is not allowed.` Remove the line again.

If nothing happens, check that the comment is spelled exactly as above, and that the editor could
download the URL (VS Code reports a failed download on the first line of the file).

## What the schema does not check

The schema covers field names, types, allowed values, and numeric limits. Some rules cannot be
written in JSON Schema, so a file with no marks in the editor can still be refused. These are
checked by `instant-mcp validate`:

- that each operationId under `operations` exists in the OpenAPI document;
- the form of `api.baseUrl`, `api.source.url`, and the `server.auth` URLs (http or https, no query,
  no fragment, no user info);
- that `credentials.header` is not a header the HTTP client manages;
- that the file at `api.openapi` exists and has the hash in `api.source.sha256`;
- that the environment variable named in `credentials.env` is set.

Run [`validate`](check-a-configuration.md) before you give a configuration to an agent.
