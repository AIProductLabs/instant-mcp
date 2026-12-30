# Import a HAR file

**Goal:** serve an API that you only see your browser call, and that has no OpenAPI description.

A HAR file is a recording of what a browser sent and received. It shows calls, not rules: it does not
say what type a field has or what is required. `import har` takes the calls to one API, guesses the
types, writes an OpenAPI file once, and tells you what to check. From there everything works from that
file; Instant MCP never reads the recording again.

**A HAR file is a secret.** It holds the cookies and tokens you were signed in with, and what the pages
showed you. Do not send it to anyone, and delete it when you are done.

Before you start, check that you may use the API this way. One that only a website's own pages call can
change without notice.

## Steps

### 1. Record the calls

1. Open the browser's developer tools, and in them the **Network** panel.
2. Use the site: do each thing the agent should be able to do. Do it twice with different values, so
   that more parameters are seen.
3. Under **Fetch/XHR**, look at a request to find the API's origin: the scheme and host of its URL,
   such as `https://api.example.com`.
4. Save the session as HAR. A browser may offer one with and one without sensitive data: both work.

### 2. Import it

```sh
npx instant-mcp import har ./session.har --origin https://api.example.com
```

Only the requests to that origin are imported. The other sites in the file are not named, in the
document or on the terminal.

`--out <file>` names another file; one ending in `.json` is written as JSON. A file that exists is
not replaced without `--force`. The recording may have 5 MB: raise it with `--max-document-bytes`, to 64
MiB at most. With `--json` the command prints one JSON document in place of the text, also when it
fails: see [JSON output](../json-output.md#import-har-file---origin-origin---json).

### 3. Review the file

Open `openapi.yaml` and correct what was guessed. Each guess is marked `x-inferred: true`:

- **Paths.** A recorded path has real values in it. Numbers, email addresses, ids, and names of users
  that the session has elsewhere became parameters such as `{orders_value}`: give them better names.
  **Another word stays as it is**: `/search/flowers` is a path of its own. Look for words that are
  yours, and make them parameters.
- **Types.** `limit=10` became `number`. What was a number once and a word once is text.
- **What is required.** Add `required: true` to a parameter, or a `required` list to a body.
- **Headers.** One the page adds by itself, such as its version, may not be needed. Remove it.
- **Operations.** Remove those you do not want: a site also calls its API to count visits.

### 4. Write the configuration

```sh
npx instant-mcp init openapi.yaml --base-url https://api.example.com
```

For an API that needs a token, add `--token-env <NAME>`: see [Add an API key or token](add-credentials.md).
Use a token made for this, if the API has them. The one in the recording is your browser's, and ends with
its session.

## Check it worked

```sh
npx instant-mcp validate --config instant-mcp.yaml
```

It lists the operations you chose. Then [add the server to a client](connect-a-client.md) and ask for
something one of them returns. If the API refuses a call, compare the operation with the request in the
Network panel: a header the site needs, or a cookie, is the usual cause.

## What is not imported

- **Other origins.** They are read only so that their values, such as a token from a sign-in page, can
  be removed from the paths and names.
- **Pages, scripts, styles, images and fonts,** unless a script asked for them, and the `OPTIONS`
  requests a browser makes by itself.
- **Credentials.** Cookies, and headers and query parameters that carry a key, a token or a session.
- **Values.** What was sent, and every answer.
- **Headers the browser adds,** such as `Referer`, `Accept-Language` and `Cache-Control`.
- **WebSocket connections,** and **bodies** that are multipart, a file, XML, text or GraphQL. For
  GraphQL, use `init --graphql <url>`.
