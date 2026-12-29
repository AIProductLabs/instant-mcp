# Return only the fields an agent needs

**Goal:** cut a large JSON result down to the fields the agent uses, so each call takes less of
its context.

The allowlist keeps the tool list small. A result can cost more than the whole list: one forecast
from the weather API is about 13 KB of JSON, most of it geometry and JSON-LD context, and the agent
carries it for the rest of the conversation. A `response` section on an operation says which
fields of its results to return.

This guide uses the [weather setup](README.md#before-you-start).

## Steps

### 1. Look at one result and pick the fields

Call the operation once by hand
([Check a configuration](check-a-configuration.md#3-run-a-tool-call-by-hand)) and note where the
fields you want are. In a forecast they are under `properties.periods`, an array with one entry
per period:

```json
{
  "@context": ["..."],
  "type": "Feature",
  "geometry": { "type": "Polygon", "coordinates": ["..."] },
  "properties": {
    "units": "us",
    "periods": [
      {
        "number": 1,
        "name": "Tonight",
        "temperature": 23,
        "icon": "https://api.weather.gov/icons/...",
        "detailedForecast": "Partly cloudy, with a low around 23."
      }
    ]
  }
}
```

### 2. List the paths to keep

```yaml
operations:
  point: # GET /points/{latitude},{longitude}
  gridpoint_forecast: # GET /gridpoints/{wfo}/{x},{y}/forecast
    response:
      select:
        - properties.periods[].name
        - properties.periods[].detailedForecast
  alerts_active_area: # GET /alerts/active/area/{area}
```

A path is object keys joined by `.`. `[]` after a key means every element of that array. A path
that ends at an object or an array keeps all of it: `properties.periods` keeps every field of every
period. The full rules are in the
[configuration reference](../configuration.md#response-shaping).

To drop a few heavy fields and keep everything else, use `omit` instead:

```yaml
    response:
      omit:
        - "@context"
        - geometry
        - properties.periods[].icon
```

`maxBytes` cuts the result to a size, after `select` and `omit`:

```yaml
    response:
      select:
        - properties.periods
      maxBytes: 4000
```

### 3. Check the paths

```sh
npx instant-mcp validate --config instant-mcp.yaml
```

A path that is not written correctly stops `validate` and `serve`. The message names the operation
and the position of the path in its list:

```text
instant-mcp validate: Invalid configuration in /path/to/instant-mcp.yaml:
  - operations.gridpoint_forecast.response.select[0]: is not a valid path: a missing key at character 12
```

A path that is written correctly but matches nothing in the response the OpenAPI document describes
gives a warning. It is usually a spelling mistake:

```text
instant-mcp validate: warning: operations.gridpoint_forecast.response.select[1]: path "properties.periods[].detailedForcast" matches nothing in the response the OpenAPI document describes for this operation; check its spelling
```

The warning does not stop anything, and a description that says little about its responses gives
no warnings at all. At call time a path that matches nothing is not an error: the field is just not
in the result.

## Check it worked

Call the tool again. The result has only the fields you listed, followed by a line that tells the
agent the result is not the whole response:

```text
HTTP 200 OK
Content-Type: application/geo+json

{"properties":{"periods":[{"name":"Tonight","detailedForecast":"Partly cloudy, with a low around 23. Southwest wind 5 to 10 mph."},{"name":"Tuesday","detailedForecast":"Sunny, with a high near 46. West wind 0 to 5 mph."}, ...]}}

[response shaped by the server configuration: fields were left out; 1483 of 12891 bytes returned]
```

The [log line](read-the-logs.md) for the call has both sizes: `responseBytes` is what the API sent
and `returnedBytes` is what the agent received.

```text
{"event":"tool-call","operationId":"gridpoint_forecast","durationMs":285,"method":"GET","path":"/gridpoints/TOP/31,80/forecast","status":200,"outcome":"ok","responseBytes":12891,"truncated":false,"returnedBytes":1483}
```

## An answer in XML

An XML answer is returned as text, and `select` cannot be used on it. With `xmlToJson: true` it is
turned into JSON first. This is the European Central Bank's list of exchange rates, which has no
OpenAPI document, so the call is [described by hand](describe-an-api-by-hand.md):

```yaml
version: 1
api:
  baseUrl: https://www.ecb.europa.eu/stats/eurofxref
operations:
  dailyRates:
    description: Euro reference rates of the last working day.
    request:
      method: GET
      path: /eurofxref-daily.xml
    response:
      xmlToJson: true
      select:
        - Envelope.Cube.Cube[].@time
        - Envelope.Cube.Cube[].Cube[].@currency
        - Envelope.Cube.Cube[].Cube[].@rate
      maxBytes: 300
```

A path starts with the name of the root element. Prefixes are left out (`gesmes:Envelope` is
`Envelope`), and an attribute is `@name`. **Write `[]` after every element that can be there more
than once**: it then is an array also when there is one, as the outer `Cube[]` is here. Call the
tool once without `select` to see the names. The result:

```text
HTTP 200 OK
Content-Type: application/json

{"Envelope":{"Cube":{"Cube":[{"@time":"2026-12-28","Cube":[{"@currency":"USD","@rate":"1.0677"},{"@currency":"JPY","@rate":"173.58"},{"@currency":"CZK","@rate":"24.518"},{"@currency":"DKK","@rate":"7.4747"},{"@currency":"GBP","@rate":"0.83538"},{"@currency":"HUF","@rate":"365.85"},{"@currency":"PLN"

[response shaped by the server configuration: fields were left out and the result was cut to its first 300 bytes; 300 of 1217 bytes returned]
```

Every value is text: `007` stays `"007"`. An answer that cannot be converted, for example one with
a `DOCTYPE`, is returned as text with a line that says why. All the rules are in
[An XML answer as JSON](../configuration.md#an-xml-answer-as-json).

## What is never shaped

- **Errors.** A response with a status other than 2xx is returned as the API sent it, so the agent
  sees the real error. Headers you [list](follow-pages.md) are returned with it.
- **Responses that are not JSON.** Text, HTML and the rest pass through unchanged, and so does XML
  without `xmlToJson`. A response counts as JSON when its `Content-Type` is `application/json` or
  ends in `+json`. An image or another file is left out, unless you
  [return it](return-a-file.md). An answer in pieces can be [read as a list](read-a-stream.md).
- **Values.** Fields are kept or left out. Nothing is renamed, converted, or summarized.

## Related

- [Response shaping](../configuration.md#response-shaping) in the configuration reference
- [Check a configuration](check-a-configuration.md)
- [Read the logs](read-the-logs.md)

The commands in this guide were run against a build of this repository after `instant-mcp` 0.4.0,
and the output shown is what that build printed. The XML example was run on
2026-12-28 against a build after 0.15.0.
