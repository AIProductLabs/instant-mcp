# Describe an API that has no description

**Goal:** give an agent a few calls of an API that publishes no OpenAPI file, by writing the calls
in the configuration.

This is for an internal service, or an older API whose documentation is a web page. If the API has
an OpenAPI or Swagger document, [start from its URL](start-from-an-api-url.md) in place of this: the
names, types and responses are then read for you.

The example calls [httpbin.org](https://httpbin.org), a public test service that needs no account and
answers with what it received. That shows what each call sends. Do not send it anything private.

## Steps

### 1. Write the calls

Save this as `instant-mcp.yaml`:

```yaml
version: 1

api:
  baseUrl: https://httpbin.org

operations:
  findItem:
    description: Finds an item by its id.
    request:
      method: GET
      path: /anything/items/{id}
      query:
        fields: "{fields}"
        format: json # always sent; the agent does not see it
      headers:
        X-Client-Version: "2"
      inputs:
        id: { type: string, description: The item's id. }
        fields: { type: array, items: { type: string }, optional: true }
    response:
      select: [method, url, args, headers.X-Client-Version]

  addNote:
    description: Adds a note to an item.
    allowWrite: true
    request:
      method: POST
      path: /anything/items/{id}/notes
      body:
        json:
          note: { text: "{text}" }
          source: agent
      inputs:
        id: { type: string }
        text: { type: string, maxLength: 500 }
    response:
      select: [method, url, json]

  sendForm:
    description: Sends the same note as a form.
    allowWrite: true
    request:
      method: POST
      path: /anything/legacy.php
      body:
        form:
          action: note.add
          text: "{text}"
          tag: "{tags}"
      inputs:
        text: { type: string }
        tags: { type: array, items: { type: string }, optional: true }
    response:
      select: [method, url, form]
```

Each entry is one tool. For your own API, take the method, the path and the parameters from its
documentation, or from a `curl` command that works.

- **`"{name}"` is an input**: a value the agent gives. Write it in quotes, and as the whole value.
  Only in `path` can it be part of a longer text.
- **Everything else is fixed.** It is sent with every call, and the agent neither sees nor changes it.
- **`inputs`** says what each input is. An input is required unless it has `optional: true`.
- **`description`** is what the agent chooses the tool by. Say what the call does and when to use it.
- **`allowWrite: true`** is needed for every method except `GET` and `HEAD`. If a `GET` of your API
  changes something, such as `GET /delete?id=1`, add `access: write` to its entry.

**A fixed value is not a secret.** For a key or a token use `credentials`: see
[Add an API key or token](add-credentials.md).

### 2. Check it

```sh
npx instant-mcp validate --config instant-mcp.yaml
```

```text
API: HTTP API httpbin.org
Description format: Configuration
Upstream: https://httpbin.org

Tools (3):                                          bytes  approx. tokens
  addNote   write  POST /anything/items/{id}/notes    417             105
  findItem  read   GET /anything/items/{id}           363              91
  sendForm  write  POST /anything/legacy.php          431             108
                                             total   1211             304
```

Nothing is sent. A mistake is named with its place:

```text
  - operations.addNote.request.body.json.note.text: must be written in quotes, as "{name}": without them YAML reads a mapping, not an input
```

`validate` also warns that it cannot check the paths under `response`, because nothing describes what
the API answers.

### 3. Try each call once

`validate` cannot know whether the API has such a path, or what it answers. Call each tool once
before an agent uses it: see
[Run a tool call by hand](check-a-configuration.md#3-run-a-tool-call-by-hand). For a write, use a
record you can change.

`findItem` with `{ "id": "a b&c", "fields": ["name", "size"] }` gives:

```text
HTTP 200 OK
Content-Type: application/json

{"args":{"fields":["name","size"],"format":"json"},"headers":{"X-Client-Version":"2"},"method":"GET","url":"https://httpbin.org/anything/items/a%20b%26c?fields=name&fields=size&format=json"}
```

`addNote` with `{ "id": "7", "body": { "text": "\",\"source\":\"x" } }` tries to change the fixed
`source`. The text stays text:

```text
{"method":"POST","url":"https://httpbin.org/anything/items/7/notes","json":{"note":{"text":"\",\"source\":\"x"},"source":"agent"}}
```

## Several calls at one path

Some APIs have one address for every call. Give each call an entry of its own, with the fixed part
that chooses it:

```yaml
operations:
  listUsers:
    description: Lists the users.
    allowWrite: true
    request:
      method: POST
      path: /rpc
      body:
        json: { jsonrpc: "2.0", id: 1, method: user.list }
```

A `POST` counts as a write even when it only reads, so it needs `allowWrite: true`.

**A JSON-RPC error often arrives with status 200.** Instant MCP then reports the call as a success;
the error is only in the body the agent reads.

## A service that takes XML

Older services often take XML, many of them as SOAP. When a SOAP service has a WSDL,
[start from that](use-a-soap-service.md): lists, faults and namespaces are then taken care of.
Otherwise write the body under `xml`, as the documentation
of the service shows it: a key is an element and `"@name"` is an attribute. This calls a public
calculator that needs no account. It has no `https` address, so do not send it anything private.

```yaml
version: 1

api:
  baseUrl: http://www.dneonline.com

operations:
  add:
    description: Adds two whole numbers.
    allowWrite: true
    request:
      method: POST
      path: /calculator.asmx
      headers:
        SOAPAction: '"http://tempuri.org/Add"'
      body:
        contentType: text/xml; charset=utf-8
        xml:
          soap:Envelope:
            "@xmlns:soap": http://schemas.xmlsoap.org/soap/envelope/
            soap:Body:
              Add:
                "@xmlns": http://tempuri.org/
                intA: "{a}"
                intB: "{b}"
      inputs:
        a: { type: integer }
        b: { type: integer }
```

`add` with `{ "body": { "a": 19, "b": 23 } }` gives:

```text
HTTP 200 OK
Content-Type: text/xml; charset=utf-8

<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema"><soap:Body><AddResponse xmlns="http://tempuri.org/"><AddResult>42</AddResult></AddResponse></soap:Body></soap:Envelope>
```

A value is always escaped, so `</intA>` in an argument is text and never ends an element. The answer
is XML, returned as text; `response.xmlToJson` can
[turn it into JSON](shape-a-response.md#an-answer-in-xml). Every rule is in
[XML bodies](../configuration.md#xml-bodies).

## What it does not do

- Multipart bodies.
- A list of records in XML, such as order lines with several fields each. A list of plain values
  repeats an element.
- An input inside a longer text, outside `path`.
- `serve --manage` and `serve` from environment variables. Use `serve --config`.
- `fetch` and `refresh`: there is no document to download. When the API changes, change the file.

## What has been run

On 2026-12-28 the configuration above was served over stdio by a build of this repository after 0.14.1,
and its three tools were called against httpbin.org. The output shown is from that run. A call of
`findItem` with the id `../admin` was refused and nothing was sent.

On the same day the XML configuration was served over stdio by a build made after 0.15.0, and `add`
was called once against the calculator. The answer shown is from that run.

## Related

- [A call described by hand](../configuration.md#a-call-described-by-hand): every rule
- [Return only the fields an agent needs](shape-a-response.md)
- [Allow a write operation safely](allow-a-write.md)
- [Fix common errors](fix-common-errors.md)
