# Read an answer that arrives as a stream

**Goal:** let the agent call an operation that sends its answer in pieces: server-sent events, or one
JSON value per line. Search, export and AI APIs do this.

Without this setting, a stream that never ends is a `timeout`, and lines of JSON are left out. In
releases after 0.18.0.

## Steps

### 1. Turn it on for the operation

```yaml
version: 1
api:
  baseUrl: https://stream.wikimedia.org
operations:
  recentChanges:
    description: Edits to Wikipedia and its sister projects, as they happen.
    request:
      method: GET
      path: /v2/stream/recentchange
    response:
      stream:
        maxItems: 5
        maxMs: 10000
      select:
        - "[].title"
        - "[].wiki"
```

This stream never ends. The call returns after five items or ten seconds, whichever comes first.
`stream: {}` takes the defaults: 1000 items, and the time and size limits of `http`.

The call is [described by hand](describe-an-api-by-hand.md). `response.stream` works the same for an
operation of an OpenAPI document.

### 2. Say how the stream ends, if the API does not close it

Some APIs send a last event and leave the connection open. Name it, and the call does not wait for a
limit:

```yaml
    response:
      stream:
        endData: "[DONE]"   # the text of the last item; it is not returned
        endEvent: done      # or the name of the last event; its data is returned
```

### 3. Choose the fields

The items are one JSON list, so each path in `select` and `omit` starts with `[]`.
[Return only the fields an agent needs](shape-a-response.md) has the rest.

An API that streams only when it is asked to, with an argument such as `stream`, answers with one JSON
object otherwise. If the agent does not need the pieces, that answer is easier to read, and needs no
`response.stream`.

## Check it worked

Call the tool. The result is a list, and a line says why the reading stopped:

```text
HTTP 200 OK
Content-Type: application/json

[{"title":"File:Vladimiro Tarnawsky.jpg","wiki":"commonswiki"}, ...]

[stream stopped at response.stream.maxItems; 5 complete items read, and there may be more]
[response shaped by the server configuration: fields were left out; 368 of 6399 bytes returned]
```

A stream that the API ended has no such line. The other lines are in
[Fix common errors](fix-common-errors.md#a-stream-that-stopped).

## Related

- [An answer that arrives as a stream](../configuration.md#an-answer-that-arrives-as-a-stream) in the
  configuration reference

The first example was run on 2026-12-29 against a build after 0.18.0. The settings in step 2 are covered
by tests, and have not been run against a public API.
