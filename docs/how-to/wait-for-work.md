# Wait for work that finishes later

**Goal:** let the agent get the result of an export, a report or another job in one or two calls,
without asking again and again.

Many APIs answer at once and finish the work later. Without this setting the agent spends a turn on
each check, or stops and says "still running". In releases after 0.22.0.

## Steps

### 1. Find how the API says "not yet"

Read the API's documentation, or call the operation once and look. There are two common forms:

- **The same `GET` answers `202` until the result is there.** Go to step 2.
- **A field says how the work stands**, such as `"status": "running"`. Go to step 3.

### 2. For an API that answers `202`

GitHub computes a repository's statistics when they are first asked for, and answers `202` until then:

```yaml
version: 1
api:
  baseUrl: https://api.github.com
operations:
  contributorStats:
    description: Commits of a repository, for each contributor.
    request:
      method: GET
      path: /repos/{owner}/{repo}/stats/contributors
      inputs:
        owner: { type: string }
        repo: { type: string }
    response:
      select: ["[].total", "[].author.login"]
    wait:
      runningStatus: [202]
```

### 3. For an API with a field

One operation starts the work, and another says how it stands. Put `wait` on the second. Here
Software Heritage, an archive of source code, prepares a directory for download:

```yaml
version: 1
api:
  baseUrl: https://archive.softwareheritage.org/api/1
operations:
  prepareDownload:
    description: Ask the archive to prepare a directory for download.
    allowWrite: true
    request:
      method: POST
      path: /vault/flat/{swhid}/
      inputs:
        swhid: { type: string }
  downloadState:
    description: Whether a prepared directory is ready, with the address to download it from.
    request:
      method: GET
      path: /vault/flat/{swhid}/
      inputs:
        swhid: { type: string }
    wait:
      state: status
      finished: [done]
      failed: [failed]
```

List every value that is final. A value in neither list means "not finished", and the agent is told
which it was. If the API leaves the field out until the end, add `whenMissing: running`.

The calls are [described by hand](describe-an-api-by-hand.md). `wait` works the same for an operation
of an OpenAPI document.

### 4. Name the next call

After the call that starts the work, the agent has to guess which operation says how it stands, and with
which arguments. Say it with `continuesIn` on the start. In releases after 0.23.0. For the archive above,
the next call takes the argument the agent gave the first:

```yaml
  prepareDownload:
    allowWrite: true
    # description and request as above
    continuesIn:
      operation: downloadState
      arguments:
        swhid: { argument: swhid }
```

Most APIs answer with an id or with a link:

| The API answers with | Write |
| --- | --- |
| `{"id": "42"}` | `arguments: { exportId: { json: id } }` |
| a header `X-Job-Id: 42` | `arguments: { exportId: { header: X-Job-Id } }` |
| a header `Location: /v1/exports/42` | `address: { header: Location }` |
| `{"links": {"self": "https://..."}}` | `address: { json: links.self }` |

`exportId` stands for the argument's name in the status tool. An address is only read: the server never
requests it.

### 5. Change the times, if you need to

```yaml
    wait:
      runningStatus: [202]
      everySeconds: 10   # between two checks; default 5
      maxSeconds: 120    # the longest wait of one call; default 45
```

Many clients give a call up after 60 seconds, and Claude Code does over HTTP. Raise `maxSeconds` only
if yours waits longer. Work that takes longer than one call is not lost: the agent calls again.

## Check it worked

Call the tool. The result is the final answer, and the [log line](read-the-logs.md) has the number of
requests in `checks`:

```text
{"event":"tool-call","operationId":"contributorStats","durationMs":8830,"method":"GET","path":"/repos/rust-lang/rfcs/stats/contributors","status":200,"outcome":"ok","responseBytes":2442695,"truncated":false,"returnedBytes":4393,"checks":2}
```

GitHub keeps what it computed for a while, so `checks` is 1 for a repository that somebody asked for
before.

When the work takes longer than `maxSeconds`, the answer ends with a line for the agent:

```text
{"id":"42","status":"running"}

[Not finished after 44 seconds and 12 checks: status is "running". Call getExport again with the same arguments.]
```

With `continuesIn`, the answer of the start ends with the next call:

```text
{"id":7301,"status":"queued"}

[The work may go on after this answer. Do not call createExport again for it. Call getExport with {"exportId":"7301"}: it waits up to 45 seconds for the end.]
```

If it says that an argument `was not found in the answer`, look at the answer above it and correct the path
or the header.

If the line `Not finished` comes for work that is done, the value it names is missing from `finished` or `failed`.

## Related

- [Work that finishes later](../configuration.md#work-that-finishes-later) in the configuration
  reference: every rule
- [Naming the next call](../configuration.md#naming-the-next-call): what is read, and what is refused
- [Allow a write operation safely](allow-a-write.md), for the operation that starts the work

Run on 2026-12-30 against a build after 0.22.0. GitHub's statistics came after two checks. The archive
said `new` through two calls of 45 seconds for a directory it was asked to prepare, each with the line
above, and `done` at once for one that was ready; no job was seen to change from one to the other. The
export with the id 42 is a local test API, called from Claude Code.

`continuesIn` was run on the same day against a build after 0.23.0, from Claude Code, with a local test API
only. The archive's configuration with it was checked with `validate`, and not called.
