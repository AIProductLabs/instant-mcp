# Let the agent read the next page

**Goal:** give the agent the response header that says where the next page is, where a new resource
is, or how long to wait.

Many APIs put this in a header and not in the body. Without this setting the agent sees only the
`Content-Type`. In releases after 0.17.0.

## Steps

### 1. Find the header

The API's documentation names it. Common ones:

| Header | What it says |
| --- | --- |
| `Link` | The addresses of the next, previous, first and last page |
| `X-Next-Page`, `X-Next-Cursor` and similar | The number or the cursor of the next page |
| `Location` | The address of a resource that was just created |
| `Retry-After` | How long to wait before the next call |

### 2. List it for the operation

```yaml
version: 1
api:
  baseUrl: https://api.github.com
operations:
  tags:
    description: The tags of a public repository, two at a time.
    request:
      method: GET
      path: /repos/{owner}/{repo}/tags
      query:
        per_page: "2"
        page: "{page}"
      inputs:
        owner: { type: string }
        repo: { type: string }
        page: { type: integer }
    response:
      select:
        - "[].name"
      headers:
        - Link
```

This call is [described by hand](describe-an-api-by-hand.md). `response.headers` works the same for an
operation of an OpenAPI document.

The operation must have an argument for the page, `page` here. Nothing in a header is followed: the
agent reads the value and calls the tool again.

## Check it worked

Call the tool with `owner: expressjs`, `repo: express` and `page: 1`. The header is under the
`Content-Type`:

```text
HTTP 200 OK
Content-Type: application/json; charset=utf-8
Link: <https://api.github.com/repositories/237159/tags?per_page=2&page=2>; rel="next", <https://api.github.com/repositories/237159/tags?per_page=2&page=153>; rel="last"
```

`rel="next"` has `page=2`, so the next call has `page: 2`.

If the line is not there, the API did not send the header. On the last page that is usual.

## Related

- [Response headers](../configuration.md#response-headers) in the configuration reference
- [Return only the fields an agent needs](shape-a-response.md)

The example was run on 2026-12-28 against a build after 0.17.0.
