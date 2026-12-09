# National Weather Service example

`openapi.json` is the OpenAPI description of the US National Weather Service API, downloaded
unaltered from <https://api.weather.gov/openapi.json> on 2026-12-06 (API version 3.12.2).
NWS publishes it in the public domain; see the
[NWS disclaimer](https://www.weather.gov/disclaimer). This example is not affiliated with or
endorsed by NOAA or the National Weather Service.

`instant-mcp.yaml` records that URL and the file's SHA-256 under `api.source`, so `validate` and
`serve` stop if the file is changed. To see whether NWS has published a new version, and which
operations it adds, removes, or changes:

```sh
npx instant-mcp refresh --config examples/nws/instant-mcp.yaml
```

Add `--write` to save the new document and its hash.

The walkthrough is in [docs/getting-started.md](../../docs/getting-started.md).

The same allowlist is the `nws` preset: `npx instant-mcp init nws --out weather` writes this
configuration and downloads the description (see
[Start from a preset](../../docs/how-to/start-from-a-preset.md)). A test keeps the two in step.
