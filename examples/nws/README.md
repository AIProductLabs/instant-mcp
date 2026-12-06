# National Weather Service example

`openapi.json` is the OpenAPI description of the US National Weather Service API, downloaded
unaltered from <https://api.weather.gov/openapi.json> on 2026-12-06 (API version 3.12.2).
NWS publishes it in the public domain; see the
[NWS disclaimer](https://www.weather.gov/disclaimer). This example is not affiliated with or
endorsed by NOAA or the National Weather Service.

To refresh it:

```sh
curl -fsSL -o examples/nws/openapi.json https://api.weather.gov/openapi.json
```

The walkthrough is in [docs/getting-started.md](../../docs/getting-started.md).
