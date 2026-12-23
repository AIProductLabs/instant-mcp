# Choose which operations to expose

**Goal:** from an API description with many operations, pick a few for the agent, then add one more
later.

An operation becomes a tool only when its `operationId` is listed under `operations` in the
configuration. This guide uses the [weather setup](README.md#before-you-start), whose description
has 69 operations.

## Steps

### 1. List the operationIds in the description

Descriptions are large, and often a single line of JSON, so do not read them by eye. This prints
one line per operation: method, path, and operationId.

```sh
node -e '
const doc = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
for (const [path, item] of Object.entries(doc.paths))
  for (const [method, op] of Object.entries(item))
    if (op && op.operationId) console.log(method.toUpperCase().padEnd(7) + path + "  ->  " + op.operationId);
' openapi.json
```

Add `| grep -i alert` to the end to narrow it down:

```text
GET    /alerts  ->  alerts_query
GET    /alerts/active  ->  alerts_active
GET    /alerts/active/count  ->  alerts_active_count
GET    /alerts/active/zone/{zoneId}  ->  alerts_active_zone
GET    /alerts/active/area/{area}  ->  alerts_active_area
GET    /alerts/active/region/{region}  ->  alerts_active_region
GET    /alerts/types  ->  alerts_types
GET    /alerts/{id}  ->  alerts_single
```

For a YAML description, `grep -n "operationId:" openapi.yaml` lists the ids with line numbers; the
method and path are a few lines above each one.

An operation with no `operationId` cannot be allowlisted. `validate` warns about each one it
skips.

### 2. Start small

List only the operations the agent's job needs. Every tool's name, description, and argument schema
is sent to the agent, so a short list costs less context and leaves the agent fewer ways to pick
the wrong tool. Prefer reads; a write needs an extra opt-in (see
[Allow a write operation safely](allow-a-write.md)).

```yaml
operations:
  point: # GET /points/{latitude},{longitude}
  gridpoint_forecast: # GET /gridpoints/{wfo}/{x},{y}/forecast
  alerts_active_area: # GET /alerts/active/area/{area}
```

Write the operationId exactly as the description does, including its case. The comments are for
you; an entry needs no value.

### 3. Add one

Add a line for the new operationId:

```yaml
operations:
  point:
  gridpoint_forecast:
  alerts_active_area:
  alerts_active_zone: # GET /alerts/active/zone/{zoneId}
```

Then restart or reload your MCP client. The server reads the configuration once, when the client
starts it.

### 4. Give a tool a better name

A tool is named after its operationId. When that says nothing, such as a hash a generator wrote,
set `name`:

```yaml
operations:
  3f2a9c0e5b7d41868e0f6a1c2d9b4e73: # GET /orders/{id}
    name: get_order
```

The entry is still found by its operationId, and the logs keep it; the agent sees and calls
`get_order`. The rules are in
[Choosing a tool's name](../configuration.md#choosing-a-tools-name).

If your client refuses names with a dot or longer than 64 characters, set
[`tools.names: strict`](../configuration.md#names-for-strict-clients) instead of naming each
operation by hand.

## Check it worked

```sh
npx instant-mcp validate --config instant-mcp.yaml
```

```text
Tools (4):                                                           bytes  approx. tokens
  alerts_active_area  read   GET /alerts/active/area/{area}           1829             458
  alerts_active_zone  read   GET /alerts/active/zone/{zoneId}          845             212
  gridpoint_forecast  read   GET /gridpoints/{wfo}/{x},{y}/forecast   1835             459
  point               read   GET /points/{latitude},{longitude}        509             128
                                                              total   5018            1257
```

The list under "Tools" is exactly what the agent will see. The columns on the right show what each
tool adds to the agent's context: the new one costs about 212 tokens, in every conversation,
whether or not the agent calls it. See
[What the tool list costs the agent](check-a-configuration.md#what-the-tool-list-costs-the-agent).
A misspelled operationId stops with
`allowlisted operationId "..." is not in the API description`; see
[Fix common errors](fix-common-errors.md).

## Related

- [How the allowlist becomes tools](../configuration.md#how-the-allowlist-becomes-tools): tool
  names, argument names, and what happens when two names clash.
- [Check a configuration before giving it to an agent](check-a-configuration.md)
