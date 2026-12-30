# Use a Google API

> **Preview.** A call with a real Google token has not been made yet: Google's answers with
> made-up credentials are below, and the rest is tracked in
> [#229](https://github.com/AIProductLabs/instant-mcp/issues/229).
> [What has been run](#what-has-been-run) has the details.

**Goal:** an agent reads your Google Calendar (or Drive, Tasks, People, Sheets…) through Instant
MCP, using the description Google publishes. You write no description yourself.

Google publishes no OpenAPI description of its APIs. It publishes a **Discovery document** for
each, and `api.openapi` reads one as it is. How each part is read is in
[Google Discovery documents](../configuration.md#google-discovery-documents).

## Steps

### 1. Find the document

Each API's document is at
`https://www.googleapis.com/discovery/v1/apis/<api>/<version>/rest`. Google's directory lists them
all: `https://www.googleapis.com/discovery/v1/apis`. For Calendar:
`https://www.googleapis.com/discovery/v1/apis/calendar/v3/rest`.

### 2. Write the configuration

```sh
npx instant-mcp init 'https://www.googleapis.com/discovery/v1/apis/calendar/v3/rest' \
  --token-env GOOGLE_ACCESS_TOKEN \
  --operations calendar.calendarList.list,calendar.events.list
```

It prints (on 2026-12-14):

```text
Description: https://www.googleapis.com/discovery/v1/apis/calendar/v3/rest (saved to ./calendar.discovery.json, SHA-256 41159e3edd1b9ddc143ebe07161b8c3b00de03b6c7e800294db3104757b3b8f1)
Base URL: https://www.googleapis.com/calendar/v3 (from the document's servers entry)
Credentials: bearer token from the environment variable GOOGLE_ACCESS_TOKEN (scheme google_oauth2)
Wrote: ./instant-mcp.yaml

API: Calendar API v3
Description format: Google Discovery
Upstream: https://www.googleapis.com/calendar/v3

Tools (2):                                                               bytes  approx. tokens
  calendar.calendarList.list  read   GET /users/me/calendarList           2377             595
  calendar.events.list        read   GET /calendars/{calendarId}/events   6751            1688
                                                                  total   9128            2283

36 other operations are listed in the file as comments.
```

The tools are named by Google's method ids, which have dots. If your client refuses such a name, add
[`tools.names: strict`](../configuration.md#names-for-strict-clients) to the file, and
`calendar.events.list` becomes `calendar_events_list`. The other 36 methods are in `instant-mcp.yaml` as
comments, writes among them; remove the `# ` to add one, as in
[Choose which operations to expose](choose-operations.md).

The document is saved sorted, so its hash stays the same when Google sends it again with its
members in another order. `instant-mcp refresh --config instant-mcp.yaml` says `No change` until
Google publishes a new revision.

Without `--operations`, `init` selects every read when there are at most 20. Gmail has 30, so
there `init` selects none and lists the tags (`users.messages`, `users.labels`…): pick with
`--tag` or `--operations`. For Gmail, Sheets and most newer APIs `init` also says
`This is a different origin from the URL you gave`: the API is at `gmail.googleapis.com` and the
document at `www.googleapis.com`. That is expected for Google.

### 3. Get an access token

Google's APIs that read your own data (Calendar, Gmail, Drive) want an OAuth access token for
your account with the right scope. Google gives each one for about an hour. Instant MCP does not
renew a token in `GOOGLE_ACCESS_TOKEN`: when it expires, calls answer `401` until you set a new
one.

Pick one:

- **To try it, the OAuth 2.0 Playground.** At
  <https://developers.google.com/oauthplayground>, under Step 1, type the scope
  (`https://www.googleapis.com/auth/calendar.readonly`), choose **Authorize APIs**, sign in, then
  **Exchange authorization code for tokens**. Copy the **Access token**. It uses the Playground's
  own OAuth client, so you register nothing.
- **From the command line, `gcloud`.** With the Google Cloud CLI and an OAuth client of type
  **Desktop app** of your own (Google Auth Platform → Clients, downloaded as
  `client_secret.json`):

  ```sh
  gcloud auth application-default login --client-id-file=client_secret.json \
    --scopes=https://www.googleapis.com/auth/calendar.readonly,https://www.googleapis.com/auth/cloud-platform
  export GOOGLE_ACCESS_TOKEN="$(gcloud auth application-default print-access-token)"
  ```

  If Google answers that the API needs a quota project, name the project that the API is
  enabled in as a [fixed header](../configuration.md#fixed-headers):

  ```yaml
  api:
    headers:
      x-goog-user-project: my-project
  ```

- **To sign in once and have the token renewed**, for your own account on your own machine: see
  [Call the API as one account that signs in](sign-in-as-one-account.md#worked-example-google). Use
  its `credentials` section in place of `GOOGLE_ACCESS_TOKEN`.

- **For a program with an account of its own**, a service account and its key: see
  [Google: a service account](sign-in-with-a-private-key.md#google-a-service-account). It sees only what is shared with
  it. Use that `credentials` section in place of `GOOGLE_ACCESS_TOKEN`.

- **For several people, each with their own account**, on a server: Instant MCP signs each person
  in at Google and keeps and renews their token. See
  [Let each person call the API as themselves](call-the-api-as-each-person.md#worked-example-google).

Pick the narrowest scope that the methods you chose need. Each method's scopes are under `scopes`
in its entry in the saved document (`calendar.discovery.json`).

**An API key instead.** Some APIs read public data with an API key (APIs & Services →
Credentials → Create credentials → API key). Send it in Google's header, not in the URL:

```yaml
credentials:
  type: header
  header: x-goog-api-key
  env: GOOGLE_API_KEY
```

Google also accepts the key in the query (`?key=`). Do not use `type: query` for it: the key would
be in every URL, which proxies and servers write to their logs, and the header does the same without
that. The `key` parameter of the document is not offered to the agent.

### 4. Check it, then call one tool

Put the token in the environment of the shell you run the next commands in (with an API key,
`GOOGLE_API_KEY` instead):

```sh
export GOOGLE_ACCESS_TOKEN=... # the access token from step 3
npx instant-mcp validate --config instant-mcp.yaml
```

Then call a read by hand, as in
[Check a configuration](check-a-configuration.md#3-run-a-tool-call-by-hand):

```sh
(
  echo '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"by-hand","version":"0"}}}'
  echo '{"jsonrpc":"2.0","method":"notifications/initialized"}'
  echo '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"calendar.events.list","arguments":{"calendarId":"primary","maxResults":5}}}'
  sleep 5
) | npx instant-mcp serve --config instant-mcp.yaml
```

With an expired or wrong token, Google's refusal comes back as the tool error:

```text
HTTP 401 Unauthorized
Content-Type: application/json; charset=UTF-8

{
  "error": {
    "code": 401,
    "message": "Request had invalid authentication credentials. Expected OAuth 2 access token, login cookie or other valid authentication credential. …",
    …
    "status": "UNAUTHENTICATED"
  }
}
```

With a wrong API key in `x-goog-api-key`: `HTTP 400 Bad Request` and `API key not valid. Please
pass a valid API key.`

Then [add the server to your client](add-credentials.md#2-pass-the-variable-from-your-client)
with `GOOGLE_ACCESS_TOKEN` in its `env`.

## What to know about Google's APIs

- **Ids, not resource names.** Many Google methods take a full name such as
  `projects/p/topics/t`. Instant MCP gives the tool one argument per part (`projectsId`,
  `topicsId`) and refuses a value with a `/`, so an argument cannot reach another path. The
  agent takes a name from a result apart itself; the last argument's description says how.
- **Some reads are `POST`**, such as Calendar's `calendar.freebusy.query` and BigQuery's
  `jobs.query`. Every method other than `GET` is a write here, and needs `allowWrite: true`:
  see [Allow a write operation safely](allow-a-write.md).
- **`fields`** is offered on every method. An agent can ask for only some fields
  (`items(summary,start)`), which makes the answer smaller.
- **Large documents.** Compute Engine's and one of Vertex AI's are over the default 5 MiB, and
  are not loaded until the limit is raised: give `init` a larger `--max-document-bytes`, and set
  `api.maxDocumentBytes` in the configuration so that `validate`, `serve` and `refresh` load it
  too. Such an API also has many methods; to keep the tool list small as well, [serve it
  through three tools](serve-a-large-api.md).

## Methods that cannot be used yet

`validate` names each method it skips, with a warning, and listing one in `operations` is an
error. On 2026-12-29 every method of Docs, Sheets, Gmail, Calendar, Drive, People and Tasks converts.

Three methods have a [very large input schema](../configuration.md#very-large-schemas):
`docs.documents.create`, `sheets.spreadsheets.create` and `sheets.spreadsheets.batchUpdate` take
about 33,000, 35,000 and 47,000 tokens of the agent's context. List one only when the agent needs it.

Skipped in any API: a method whose path variable spans segments and that has no `flatPath`, and a
method with a parameter outside the path and the query. A file's content can be downloaded
(`alt=media`) where the operation has [`response.files`](return-a-file.md#files-at-google). Not
supported for any API: uploading a file's content (Drive's `files.create` sends the metadata
only), batch requests, and push notifications (`watch` methods are
listed, but nothing receives what Google sends).

## What has been run

| What | With | When | Result |
| --- | --- | --- | --- |
| `init` and `refresh` for Calendar | Google's Discovery document | 2026-12-14 | The output in step 2; `refresh`: `No change` |
| `init` and `validate` for Gmail, Sheets and Docs | Google's Discovery documents | 2026-12-14 | Sheets and Docs: three methods were skipped, whose schemas were too large then |
| Loading Gmail, Sheets and Docs again | Google's Discovery documents | 2026-12-29 | All methods, `gmail.users.messages.send` and `sheets.spreadsheets.batchUpdate` among them. Nothing was sent |
| `calendar.events.list` with a made-up access token | `www.googleapis.com/calendar/v3` | 2026-12-14 | Google answered `401 UNAUTHENTICATED`, as shown in step 4 |
| `calendar.events.list` with a made-up key in `x-goog-api-key` | The same | 2026-12-14 | Google answered `400 API key not valid` |

Not run yet: a call with a real access token or API key, and the Playground and `gcloud` steps in
step 3. If you run one, the date, the API and what happened are worth an issue or a pull request
against this page.

## Related

- [Google Discovery documents](../configuration.md#google-discovery-documents): how each part of
  the document is read
- [Start from an API URL](start-from-an-api-url.md): `init` in general
- [Let each person call the API as themselves](call-the-api-as-each-person.md): Google sign-in for
  each person, with the Calendar document
