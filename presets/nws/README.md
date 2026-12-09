# Preset: US National Weather Service

```sh
npx instant-mcp init nws --out weather
```

Last verified: 2026-12-09, by the Instant MCP maintainers, against API version 3.12.2
(description SHA-256 `ae478b69cdac6449e3b834dca636300f830dde552ac6abc180b1d5e82e2f1d35`).

The API of the US National Weather Service at <https://api.weather.gov>. It needs no account and
no key. NWS publishes its API description in the public domain; see the
[NWS disclaimer](https://www.weather.gov/disclaimer). This preset is not affiliated with or
endorsed by NOAA or the National Weather Service.

## What it exposes

Three of the 69 operations in the description, all reads:

| Tool                 | Request                                    | What it is for                                  |
| -------------------- | ------------------------------------------ | ----------------------------------------------- |
| `point`              | `GET /points/{latitude},{longitude}`       | The forecast office and grid cell of a location |
| `gridpoint_forecast` | `GET /gridpoints/{wfo}/{x},{y}/forecast`   | The forecast for that grid cell                 |
| `alerts_active_area` | `GET /alerts/active/area/{area}`           | Active alerts for a state or marine area        |

An agent asked for a forecast calls `point` with coordinates, then `gridpoint_forecast` with the
office and grid cell from the answer. The other 66 operations are never listed to the agent and
cannot be called by name.

## Credentials

None. NWS asks callers to identify themselves with a `User-Agent`; Instant MCP sends
`instant-mcp/<version>` on every request. The API covers the United States only.

## The description

`init nws` downloads <https://api.weather.gov/openapi.json> (about 120 KB), saves it as
`openapi.json` next to the configuration, and pins it by its SHA-256. NWS replaces the file at that
address when it releases a new version, so the download can be newer than the one this preset was
checked against. `init` then says so, and goes on only if all three operations are still in it.

The same configuration, with the description committed, is the example the
[getting started guide](../../docs/getting-started.md) walks through:
[`examples/nws`](../../examples/nws).
