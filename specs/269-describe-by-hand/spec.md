# Feature Specification: Describe an HTTP call by hand

**Feature Branch**: `fv/269-work` (issue AIProductLabs/instant-mcp#269)

**Created**: 2026-12-28

**Status**: Proposed. Nothing here is implemented. This document and [plan.md](plan.md) are the
deliverable of #269: a specification and a recommendation, for a decision. No runtime code changes
with them.

**Input**: "An API that publishes no description can be used today only if someone writes an
OpenAPI file for it. For three calls to an internal service that is a lot to learn. Describing the
calls in the configuration would reach any HTTP API, and would be the fallback when no other
source fits."

Earlier work this builds on: [209-more-sources](../209-more-sources/spec.md),
[214-fixed-headers](../214-fixed-headers/spec.md), [267-form-bodies](../267-form-bodies/spec.md),
[051-response-shaping](../051-response-shaping/spec.md).

## Recommendation

**Build it as a section of the configuration.** Each entry under `operations` gets a `request`
that says what is sent. At load, each one is turned into a small OpenAPI object in memory and read
by the loader that exists. It stays kind `http`: the same catalog, policy and executor.

```yaml
version: 1
api:
  baseUrl: https://billing.example.com/api
operations:
  listInvoices:
    description: Invoices of one customer, newest first.
    request:
      method: GET
      path: /invoices
      query:
        customer: "{customer}"
        limit: "{limit}"
        format: json # always sent; the agent does not see it
      inputs:
        customer: { type: string }
        limit: { type: integer, maximum: 100, optional: true }
  addNote:
    description: Adds a note to an invoice.
    allowWrite: true
    request:
      method: POST
      path: /invoices/{number}/notes
      body:
        json:
          note: { text: "{text}" }
          source: agent
      inputs:
        number: { type: string }
        text: { type: string }
credentials:
  type: bearer
  env: BILLING_TOKEN
```

The agent sees two tools. `addNote` takes `{ "path": { "number": … }, "body": { "text": … } }`.

## The format: configuration or a generated file

| | A section in the configuration (recommended) | A command that writes an OpenAPI file |
| --- | --- | --- |
| Loaders | One. The section becomes an OpenAPI object in memory. | One |
| What a person learns | `request`, with six keys | The command, then OpenAPI at the first change |
| Fixed values the agent must not choose | Yes | No. OpenAPI can only ask the caller to send a constant. |
| Two calls with the same method and path | Yes | No. An OpenAPI path holds one operation for each method. |
| XML bodies | A template | Only once the loader reads OpenAPI's `xml` keywords |
| Files to keep together | One | Two, and a pin |
| `serve --manage`, environment-only start | Not supported | As OpenAPI today |

The two rows with "No" decide it. An API without a description is often one of the older or
RPC-like kind: every call is `POST /rpc`, or `GET /api.php?action=…`. Those need a fixed value, and
they need several calls at one path.

Someone who wants an OpenAPI file can still write one, and `import postman` (#270) writes one from
a collection. A command that writes one from nothing is not proposed.

A third form, a file of its own in the same short format, is not proposed either: it adds a file
and a pin for text the operator already owns.

## The `request` section

| Key | Meaning |
| --- | --- |
| `method` | `GET`, `HEAD`, `POST`, `PUT`, `PATCH` or `DELETE` |
| `path` | A path under `api.baseUrl`, starting with `/`. `{name}` is an input. |
| `query` | Mapping of parameter name to an input or a fixed value |
| `headers` | The same, for headers |
| `body` | One of `json`, `form` or `xml`, each a template. Refused with `GET` and `HEAD`. |
| `inputs` | Every input: its name, its type and its limits |

**An input** is `type` (`string`, `integer`, `number`, `boolean`, `array`, `object`), and
optionally `description`, `enum`, `format`, `pattern`, `minimum`, `maximum`, `minLength`,
`maxLength`, `items` and `optional: true`. For anything more, `schema` holds a whole JSON Schema
in place of these. References (`$ref`) are refused.

**Inputs are required unless `optional: true`.** JSON Schema's default is the other way, but a
person who lists three inputs means all three. A path input is always required.

**A reference is the whole value, in quotes: `"{name}"`.** This is the rule that keeps a value from
changing the text around it.

- `"Hello {name}"` is refused at load, in a query, a header and a body. `path` is the exception:
  it is a path template as in OpenAPI, so `/files/{name}.pdf` works, with today's encoding.
- `"{{name}}"` is the text `{name}`.
- Without the quotes, YAML reads `{name}` as a mapping with an empty value and reports nothing. A
  mapping whose one key has no value is therefore refused, and the message says to add the quotes.
- Every input is used exactly once, and every reference is declared. Anything else is refused at
  load. An id that is needed in the path and in the body is two inputs in the first version.

**Where an input goes** follows from where it is used, so it is not written twice. The arguments
keep the groups every API tool has (`path`, `query`, `header`, `body`). In `query` and `header` the
agent sees the parameter's own name, as today; in `body` it sees the input's name.

**The operation's id** is the entry's key. `name`, `description` and `response` work as they do.
A tool without a `description` gets `METHOD /path`, and `validate` warns.

**With other keys.** `request` is refused beside `api.openapi`, `api.mcp` and `api.graphql`. With
none of those, every entry needs one. When no entry has one, the message stays today's
"`api.openapi` is required". `api.source` and `api.maxDocumentBytes` are refused.

## Bodies

A template is a value, not text. A reference is replaced by the argument **as a value**, and one
serializer writes the result. No step puts an argument into text that is parsed or sent as it is.

| | `json` | `form` | `xml` |
| --- | --- | --- | --- |
| Template | Any JSON value | A mapping of field to value | A mapping with one root element |
| An input can be | Any type | A plain value, or a list of them (the field is repeated) | A plain value, or a list of them (the element is repeated) |
| Written by | `JSON.stringify` | The form encoder of #267 | A new writer |
| Optional input left out | The member, or the list entry, is left out | The field is left out | The element or attribute is left out |
| Sent as | `application/json`, or a `+json` type | `application/x-www-form-urlencoded` | `application/xml`, `text/xml` or a `+xml` type, in UTF-8 |

- `body.contentType` picks among the types in the last row. SOAP 1.1 needs `text/xml`.
- An input of type `object` or `array` in `json` stands for that whole value. What it contains is
  what its schema allows, and it cannot reach beyond its place.
- A body with no inputs is still sent. The tool then has no `body` argument.
- Multipart is left to #268. It can become a fourth key.
- Plain text and raw bodies are not in the first version: they have no structure to protect a
  value with.

### XML bodies

```yaml
body:
  contentType: text/xml
  xml:
    soap:Envelope:
      "@xmlns:soap": http://schemas.xmlsoap.org/soap/envelope/
      soap:Body:
        Add:
          "@xmlns": http://tempuri.org/
          intA: "{a}"
          intB: "{b}"
```

- A key is an element, written in the order given. `"@name"` is an attribute and `"#text"` is the
  text beside attributes. A list repeats the element.
- **Names come only from the configuration.** An input is never an element name, an attribute name
  or a prefix, so an `object` input is refused at load.
- In a value `&`, `<`, `>`, both quotes, tab, and both line-break characters are written as
  character references, in text and in attributes alike. An XML reader then gives back exactly
  what was sent. No CDATA is written.
- A value with a character XML 1.0 cannot carry (most control characters, half a surrogate pair)
  is refused as `invalid-arguments`. It is never dropped.
- Names are checked at load, and a prefix must be declared in the template. No DTD, comment or
  processing instruction can be written.

A list of records (order lines, each with several fields) cannot be written in the first version.

## Responses

- **JSON**: as today, with `response.select`, `omit` and `maxBytes`. There is no response schema,
  so `validate` cannot check the paths and says so.
- **XML**: as today by default. It is returned as text, bounded by `http.maxResponseBytes`.
- **XML, converted when asked**: `response.xmlToJson: true` turns a successful XML answer into
  JSON, and `select`, `omit` and `maxBytes` then apply to it. The key works for every operation of
  kind `http`, with an OpenAPI file too.

### Converting XML

| XML | JSON |
| --- | --- |
| Element with text only | A string. Never a number or a boolean: `007` stays `"007"`. |
| Element with children or attributes | An object; attributes as `@name`, text beside them as `#text` |
| Repeated element | An array |
| Element named with `[]` in `select` or `omit` | Always an array, also when there is one |
| Empty element | `""` |
| Prefix, `xmlns` | Dropped. `soap:Body` is `Body`: the prefix is the server's choice and can change. |
| Comments, processing instructions | Dropped |

A plain conversion cannot know that a list of one is a list. The operator's `[]` says so. For
SOAP the schema can say so, and the converter takes that from its caller.

**Limits.** A `DOCTYPE` is refused, so no entity but XML's own five exists and nothing can expand
or load a file. Elements nest at most 64 deep. The input is at most `http.maxResponseBytes`. An
answer that was cut, does not parse, or breaks a limit is returned as text with a note, as a body
that is not valid JSON is today. Secrets are redacted before the conversion and again after it.

The character set comes from `Content-Type`, then from the XML declaration. Today every text is
read as UTF-8, and older XML services often answer in ISO-8859-1.

## The safety rules carry over

1. **The allowlist is `operations`.** Writing an entry is what exposes it; there is no second
   list. Removing the entry removes the tool.
2. **`GET` and `HEAD` are reads. Every other method is a write**, is not a tool without
   `allowWrite: true`, and is never sent twice.
3. **`access: write` is allowed on a `GET`**, because older services have calls such as
   `GET /delete?id=…`. The entry is then a write in every respect. `access: read` on another
   method is refused; that question belongs to OpenAPI as well (see decision 5).
4. **The destination is `api.baseUrl`.** `path` cannot hold a host, a query, a fragment or a `..`
   segment. Values keep today's rules: `/`, `\` and `..` in a path value are refused in every
   encoded form.
5. **Fixed values are not secrets.** `headers` follows the rules of `api.headers`: no
   `Authorization`, no header the client manages, none that `credentials` uses. A query parameter
   that `credentials` uses is refused as well. An entry's header wins over the same one in
   `api.headers`.
6. **Size limits, time limits, address checks, redirects and `http.maxCallsPerMinute`** are the
   executor's, unchanged.
7. **Nothing is pinned**, because the text is the operator's own file. `fetch` and `refresh` say
   there is nothing to download.
8. **An OpenAPI file cannot use templates or fixed values.** They are attached after the loader has
   run, from the configuration only. No `x-` keyword in a document turns them on.
9. **A builder must not write a `request`.** `serve --manage` and environment-only start do not
   support them (constitution, principle I).

An entry that is wrong stops startup and names its place. OpenAPI skips an operation with a
warning because the document is someone else's. This one is the operator's.

## What it shares with SOAP and JSON-RPC

| Part | Here | SOAP (#271) | JSON-RPC (#274) |
| --- | --- | --- | --- |
| Values placed as data | All bodies | The envelope | `params` |
| XML writer | `body.xml` | Same | |
| XML to JSON | `response.xmlToJson` | Same, with lists known from the schema | |
| A header for each call | `headers` | `SOAPAction` | |
| Several calls at one path | Yes | Yes | Yes |
| An error in a 200 | Not seen as one | SOAP 1.1 answers a fault with 500 | Needs its own rule |

One SOAP or JSON-RPC call can therefore be written by hand once this is built. A JSON-RPC error
that arrives with status 200 would be reported as a success, and the guide must say so. #274 is
the fix. #271 adds reading a WSDL; its XML rules should be the ones here.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Three calls to an internal service (Priority: P1)

An operator with no OpenAPI knowledge exposes the few calls they need from one file.

**Independent Test**: The configuration above, against a local server.

1. **Given** the example, **When** `serve` starts, **Then** the client has two tools, and
   `format=json` is in the request and not in the tool.
2. **Given** `addNote` without `allowWrite`, **Then** it is not a tool.
3. **Given** a path value `../admin` or `%2e%2e%2fadmin`, **Then** nothing is sent.
4. **Given** the text `","source":"x`, **Then** `source` is still `agent`.
5. **Given** two entries with `POST /rpc` and different fixed bodies, **Then** both are tools.

### User Story 2 - A mistake is explained (Priority: P1)

1. **Given** `text: {text}` without quotes, **Then** startup fails, names the place and says to
   add quotes.
2. **Given** an input that is not used, used twice or not declared, or `"Hello {name}"`, **Then**
   startup fails and names the input.
3. **Given** `request` beside `api.openapi`, **Then** startup fails and says to choose one.

### User Story 3 - A service that speaks XML (Priority: P2)

1. **Given** a value `</a><b>1</b>`, **When** it is sent, **Then** a reader finds it as the text of
   its element, and no element `b`.
2. **Given** an answer with one `item` and `select: [order.item[]]`, **Then** `item` is an array.
3. **Given** an answer with a `DOCTYPE`, **Then** it is returned as text with a note, and nothing
   is loaded.

### User Story 4 - Nothing changes for existing configurations (Priority: P1)

1. **Given** a configuration without `request` and `xmlToJson`, **Then** its tools and requests are
   the same bytes as before, and the XML parser is not loaded.

### Fixtures and the real runs

- A configuration with one entry for each row of "The `request` section" and "Bodies", and a local
  server that records requests.
- Property tests: for any argument, the shape of a JSON, form or XML body outside the input's
  place is the same, and the value read back is the value given.
- XML answers written by hand: one item and many, namespaces, mixed text, a `DOCTYPE`, unknown
  entities, deep nesting, ISO-8859-1, and an answer cut at the limit.
- Run by hand and recorded: one public JSON API that needs no account, and one public XML service.

## Requirements *(mandatory)*

- **FR-001**: An operation MUST be describable in its `operations` entry, and MUST go through the
  OpenAPI normalizer, the catalog and `ApiExecutor` as kind `http`.
- **FR-002**: Each entry MUST be converted on its own, so that entries can share a method and path.
- **FR-003**: An argument MUST be placed as a value and encoded by the serializer of its place. It
  MUST NOT be substituted into text.
- **FR-004**: A reference outside `path` MUST be a whole value. An unquoted, undeclared, unused or repeated
  reference MUST be refused at load.
- **FR-005**: Fixed values MUST be sent as written, MUST NOT appear in the tool, and MUST NOT be
  changeable by an argument.
- **FR-006**: `GET` and `HEAD` MUST be reads unless `access: write`. Every other method MUST need
  `allowWrite: true`.
- **FR-007**: Templates and fixed values MUST come only from the configuration, never from an API
  description.
- **FR-008**: Element and attribute names in an XML body MUST come only from the configuration. A
  value XML cannot carry MUST be refused.
- **FR-009**: XML answers MUST be converted only with `xmlToJson: true`. A `DOCTYPE` MUST be
  refused, and depth and size bounded.
- **FR-010**: The feature MUST ship with a how-to guide that shows a complete configuration.

## Decisions for the reviewer

1. **In the configuration, not a command that writes OpenAPI.** The reasons are fixed values and
   several calls at one path.
2. **Inside `operations`**, so the definition and the allowlist are one place. The choice not
   taken, `api.calls` with `operations` listing the names, looks like the other sources and says
   each name twice.
3. **`"{name}"` as the reference.** It matches the path and it must be quoted. `$name` needs no
   quotes, but gives a second notation.
4. **Inputs are required unless marked optional.**
5. **`access: write` on a `GET` is allowed; `access: read` on a `POST` is not yet.** The second is
   useful (many searches are a `POST`), changes OpenAPI too, and #209 left it to its own issue.
6. **No mixing with `api.openapi` in the first version.** Adding one missing call to a published
   description would be useful, but then one configuration has two sources.
7. **XML answers stay text unless asked**, and list elements are named with `[]`.
8. **One new dependency for reading XML**, loaded only with `xmlToJson`. `saxes` was tried (ISC,
   one small dependency, reports a `DOCTYPE` and expands nothing). Its last
   release, 6.0.0, is from November 2021. The other candidate, `fast-xml-parser`, is active and larger, with
   six dependencies. The choice can be made in that issue. The XML writer needs none.
