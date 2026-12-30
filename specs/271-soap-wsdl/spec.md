# Feature Specification: SOAP services from a WSDL

**Feature Branch**: `fv/271-work` (issue AIProductLabs/instant-mcp#271)

**Created**: 2026-12-28

**Status**: Proposed. Nothing here is implemented. This document and [plan.md](plan.md) are the
deliverable of #271: a specification and a recommendation, for a decision. No runtime code changes
with them.

**Input**: "SOAP is the most used request-and-reply style that Instant MCP does not cover. It is
common in older enterprise systems, which seldom have an MCP server of their own."

Earlier work this builds on: [269-describe-by-hand](../269-describe-by-hand/spec.md),
[290-xml-bodies](../290-xml-bodies/spec.md), [291-xml-answers](../291-xml-answers/spec.md),
and [228-graphql-kind](../228-graphql-kind/spec.md) with
[230-graphql-calls](../230-graphql-calls/spec.md) for the shape of a new kind.

## Recommendation

**Build it, as a new kind `soap`, for WSDL 1.1 with document/literal, over SOAP 1.1 and 1.2.** Start
with two issues: reading the WSDL, then calling. WS-Security username tokens come third. Derived
types and custom SOAP headers wait until someone names a service that needs them.

```yaml
version: 1
api:
  soap:
    url: https://hr.example.com/services/Employees # the only address calls go to
    wsdl: ./employees.wsdl.json # every file of the description, in one snapshot
    sha256: 4b0c…
    source: https://hr.example.com/services/Employees?wsdl
operations:
  GetEmployee:
    access: read # a WSDL cannot say this, so you do
  UpdateAddress:
    allowWrite: true
credentials:
  type: basic
  usernameEnv: HR_USER
  env: HR_PASSWORD
```

### What a WSDL adds to a call written by hand

One SOAP call can be written by hand today with `body.xml`, and that stays the answer for a few
simple calls. Reading the WSDL adds five things:

| | By hand | From the WSDL |
| --- | --- | --- |
| Lists of records, records that can be left out | Cannot be written | Yes |
| Namespaces, order of elements, `SOAPAction` | Copied by the operator | Read from the file |
| Required fields, types, allowed values | Written again by the operator | Read from the file |
| A list of one in the answer | The operator adds `[]` to each path | Known from the schema |
| A fault with status 200 | Reported as a success | An error |

Two of these were seen on public services, and both are silent failures:

- **A wrong namespace gave a wrong answer.** The calculator, asked for 19 + 23 with `intA` and `intB`
  in no namespace, answered `200` and `0`. With the namespace it answered `42`.
- **A fault came with status 200.** The EU's VAT number service answers an invalid number with
  `200` and a `Fault`. This also corrects #269, which says that SOAP 1.1 answers a fault with 500.

In five large services, the full input of 556 of 639 operations holds a list of records or a record
that can be left out. An operator who needs only some fields can still write many of them by hand.

### Why not decide the other way

The case against is that nobody has asked for it by name, and that XSD is large. The survey in the
plan answers the second: the subset below covers every operation of seven of the eight document/literal
services tried, and about half of NetSuite's. If the decision is no, the hand-written call and
`xmlToJson` remain, and the guide should warn of the two failures above.

## Reading a WSDL

| | First version |
| --- | --- |
| WSDL 1.1 | Read |
| WSDL 2.0 | Refused, and the message says so |
| document/literal, one body part with an `element` | Read, "wrapped" or not |
| rpc/literal | The operation is unusable, with a warning. Can be added when needed. |
| rpc/encoded | The operation is unusable, for good. WS-I Basic Profile rules it out, and its arrays and references are a second type system. |
| SOAP 1.1 and SOAP 1.2 | Both are sent |
| HTTP GET/POST bindings, attachments (MIME, MTOM), WS-Addressing | Not supported |

- **One port for each configuration.** With several, `api.soap.port` names one. With no `port`: the
  only SOAP port, or, when two differ only in version, the SOAP 1.1 one. Otherwise startup fails and
  lists them. The version follows from the port.
- **A file without a `service`** (ONVIF publishes these) is read by its binding, when it has one SOAP
  binding.
- **The id is the operation's name.** Two operations of one port with the same name (overloading) are
  both unusable.
- **An unusable operation is a warning when it is not listed, and stops startup when it is**, as for
  GraphQL.
- **A policy that asks for signing, encryption or WS-Addressing** gives a warning, since the service
  will probably refuse the call.

### The other files

A WSDL can load more with `wsdl:import`, `xsd:import` and `xsd:include`. NetSuite's has 47 files,
Bing Ads' 8 and ONVIF's 11 from three hosts.

- **Only `init` and `refresh` download.** `serve` and `validate` read the snapshot and nothing else.
- **Allowed addresses.** The origin of `source`. Another one only when the operator lists it in
  `api.soap.importOrigins`; the message names the one that is missing. Every file goes through the
  existing download rules: `https`, no private address, limits, and redirects checked. A redirect to
  an origin that is not allowed is refused.
- **No credential is sent**, as with `fetch`. For a WSDL behind a sign-in, the operator saves the files,
  and `init --wsdl <file>` reads them from its folder. A path that leaves the folder is refused.
- **A file that cannot be read is a gap, not the end.** Its types are unknown, and the operations
  that need them are unusable. The W3C's schema for XML signatures has a `DOCTYPE`, which is
  refused, and WS-Security schemas import it.
- **Bounds:** 200 files, each file and all together at most `api.maxDocumentBytes`, four downloads
  at once, and import cycles are followed once. Its default of 5 MiB holds each service
  tried.
- `xsd:redefine` is refused.

**The snapshot is one file with one hash.** It is JSON: for each file its address, its place in the
import order and its text as a list of lines, so that a review shows what changed. The pin is the
SHA-256 of the snapshot's bytes, checked at load. One hash per file would let a set be approved in
parts.

**`refresh`** downloads the set again and compares meaning, for each listed operation: gone, new
required input, input changed, answer changed, action changed. Other changes are counted. It writes
only with `--write`.

## From XSD to the tool's input

The agent sees the content of the body element: `UpdateAddress` takes
`{ "employeeId": …, "address": { … } }`. There are no `path`, `query` or `body` groups, as with
GraphQL.

**The input is always an object**, because an MCP tool takes nothing else:

- A body element that holds a plain value or an `xsd:list` becomes `{ "value": … }`, and `value` is
  required. When that element is `nillable`, `value` accepts `null`.
- A `nillable` body element with fields of its own is offered with its fields. `null` for the whole body
  is not offered, and `validate` says so.
- A body element with no content is an object with no fields.
- The schema of the root is written out, never a `$ref` alone, also when the root is recursive.

| XSD | Input schema |
| --- | --- |
| `sequence`, `all` | An object, closed. The order is not the agent's concern: the writer uses the schema's. |
| `minOccurs`, `maxOccurs` | Required or not; an array when more than one is allowed, with the limits as `minItems` and `maxItems` |
| `choice` | Each branch is optional, and the description says that one is given. The writer refuses two, or none when one is needed. |
| `extension` of a complex type | The fields of the base, then its own |
| `restriction` of a complex type | Its own elements **in place of** the base's, since a restriction states again what it keeps. Attributes are inherited, except one it states again or prohibits. With `simpleContent`, the base's text with the limits of both. |
| `group`, `attributeGroup` | Their content |
| Attribute | A field with the attribute's name; `<name>_attribute` when an element or the text field has that name. See [Names](#names). |
| Text beside attributes | The field `value` |
| Simple types | String, boolean, or integer up to 32 bits. `long`, `integer` and `decimal` are strings of digits, so that no id or amount is rounded. |
| Limits on a value | See [Limits on a value](#limits-on-a-value) |
| `list` | An array |
| `fixed` | Written by the writer, and not shown, **only when there is nothing to decide**: the element or attribute is required, occurs once and is not inside a `choice`. Otherwise it is a field whose only allowed value is the fixed one, never `null`, so that the agent can choose the branch, send it or leave it out. |
| `nillable` | `null` is accepted, and written as `xsi:nil="true"` with the required `fixed` attributes. **Not when the type has a required attribute that is not `fixed`**: `null` has no place for its value and the element would be invalid. Then only a full value is accepted, and `validate` says so. |
| Recursion, and a type used twice | `$defs` with a local `$ref`, as for GraphQL |
| `documentation` | The description, cleaned as other text from an upstream is |

**What has no safe form is refused**: `any` and `anyType`, an abstract type or element, mixed content,
a repeated `choice` or `sequence` of several elements, and two fields of one name (see [Names](#names)).

- In a part that can be left out, that part is not offered, and `validate` lists it.
- In a required part, the operation is unusable, and the message names the part.

A type that others derive from, and that is not abstract, is offered as itself: the agent cannot
send a derived one. `validate` says so. A substitution group is offered as its head element, unless
that is abstract.

### Names

**Every field of an object has a name of its own.** The names are made in this order: elements by their
local name, the text as `value`, then attributes, with `_attribute` added when the name is taken. When two
fields still have one name, there is no way to tell their values apart, and the rules for what has no
safe form apply:

- Two elements of one name, also from two namespaces: both are the refused part, which is required when
  either is.
- An attribute whose name is taken with `_attribute` as well, or two attributes of one local name: the
  attributes that clash are the refused part. No further name is made up.

Types in `$defs` can share a local name too, since a WSDL has many namespaces. They are never merged: the
second gets the first free number, in the order of the snapshot, so the names do not change between starts.

### Limits on a value

A JSON Schema keyword is used only where it means the same as the XSD one. `minimum` does nothing to a
string, and a `long` or a `decimal` is a string here. So the executor checks the other limits itself, after
the input schema and before anything is sent. A value that breaks one is `invalid-arguments`.

| Limit | Checked by |
| --- | --- |
| `enumeration` | The keyword `enum` |
| `length`, `minLength`, `maxLength` on text | `minLength`, `maxLength` |
| The same on a `list` | `minItems`, `maxItems` |
| The same on `base64Binary` and `hexBinary` | The executor, which counts bytes and not characters |
| `minInclusive`, `maxInclusive`, `minExclusive`, `maxExclusive` on an integer up to 32 bits, `float` or `double` | `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum` |
| The same on `long`, `integer`, `decimal` and the types made from them | The executor. It compares the digits as text, never as a floating-point number, so nothing is rounded. |
| The range of a built-in type, such as `unsignedLong` or `nonNegativeInteger` | As the two rows above |
| `totalDigits`, `fractionDigits` | The executor |
| The form of a name, a date, a time or a duration, and an `xs:float` in single precision ([328](../328-soap-limits-refresh/spec.md)) | The executor |
| `pattern`, and a range on a date, a time or a duration | **Not checked.** The service decides. XSD's expressions are not JavaScript's, and dates without a time zone have no full order. |

Every limit that the input schema does not carry is in the field's description, also when the executor
checks it, so that the agent knows it before the call.

**Size.** The limits of GraphQL hold: 256 KiB and 64 levels for an input schema. None of the services
tried reached the first; the largest was 78 KB, eBay's `AddOrder`. That is still far too much for a
tool list, so `validate` prints the token estimate, and the guide points at search mode.

## The call

One `POST` to `api.soap.url`:

| | SOAP 1.1 | SOAP 1.2 |
| --- | --- | --- |
| `Content-Type` | `text/xml; charset=utf-8` | `application/soap+xml; charset=utf-8; action="…"` |
| Action | `SOAPAction: "…"`, sent also when empty | In `Content-Type`; left out when empty |
| Envelope namespace | `http://schemas.xmlsoap.org/soap/envelope/` | `http://www.w3.org/2003/05/soap-envelope` |

- Arguments are checked against the input schema and the other [limits](#limits-on-a-value) first.
  Nothing is sent when they do not fit.
- **The envelope is built from the schema and the arguments.** Every name comes from the snapshot. An
  argument is only ever the text of an element or an attribute, written by the escaping of #290, and
  a character XML cannot carry is refused.
- `elementFormDefault`, `attributeFormDefault` and `form` decide which names have a namespace.
- The action must be printable ASCII with no quote, or the operation is unusable, since it is put in
  a header.
- Redirects follow the rule of GraphQL: 307 or 308 on the same origin.
- A write is never sent twice. A read may be sent once more after a 401 with a renewed credential.

**The address.** `api.soap.url` is the only address. `init` proposes the WSDL's when it is `https`, for the operator to
approve, and `validate` warns when the two differ. After that the WSDL's address has no effect. It
often is wrong: Workday's is the word `Human_Resources`, and the VAT service's is `http`.

## The answer

| What came back | The client gets |
| --- | --- |
| An envelope with a body | The content of the answer's element, as JSON |
| A `Fault` in the body, **whatever the status** | `isError: true`, code `soap-fault`, with the code, the reason and the detail as text, redacted and not shaped. For a write, a fixed line says that it may have taken effect. |
| An empty 200 or 202, for an operation with no output | A fixed line: accepted, no answer |
| Another status that is not a success | As an API error today |
| Not an envelope of the version that was sent, a `DOCTYPE`, too deep, or not well-formed | `invalid-response` |
| Over `http.maxResponseBytes` | `response-too-large`. It is not cut, since a fault could be in the part that is missing. |

The conversion is that of #291, with these additions:

- **Lists come from the schema.** An element that may repeat is always an array, also when there is one.
  For a type that others derive from, it is an array when it may repeat in any of them.
- An element that a type names more than once counts as one that may repeat. So do two elements of one
  local name from two namespaces, since prefixes are dropped.
- **The result is always an object.** An answer's element that holds text, or is nil and has no other
  attributes, becomes `{ "value": … }`, and one with no content becomes `{}` when its type has fields or
  is empty. A path in `select` then always has a name to start from.
- **The result starts inside the answer's element**, so a path is `CountryInfo.Languages.tLanguage[].sName`
  and not `Envelope.Body.…`. `select`, `omit` and `maxBytes` work, and `validate` checks the paths
  against the schema.
- **Values stay text.** `007` is `"007"`, as in #291.
- `xsi:nil="true"` is `null`. An element that also has other attributes is an object with them and
  `"@nil": "true"`, so that they are not lost.
- `response.xmlToJson` is refused, because the answer is always converted.
- SOAP headers of the answer are dropped.

A fault can hold a stack trace with paths of the server; the calculator's does. It goes to the
agent like the body of any API error, and is not written to the log.

## XML safety

- **One parser**, `saxes`, for the WSDL, the schemas and the answers. #291 added it, so this adds no
  dependency. It is loaded only for a configuration with `api.soap`.
- **A `DOCTYPE` is refused everywhere.** So there are no entities but XML's own five, nothing expands
  and nothing is loaded.
- **Bounds:** 64 levels, `api.maxDocumentBytes` for the files, `http.maxResponseBytes` for an answer,
  and the schema limits above. A type is converted once and referred to, so nesting cannot multiply
  the work.
- **A fault is found by namespace**, not by the word `Fault`: a service can have an element of that name.
- The snapshot is untrusted text, also when it is pinned. Names and descriptions pass the same
  cleaning as those of an OpenAPI file.

## Reads and writes

**Every operation is a write until its entry says `access: read`.** This is the rule of `api.mcp`.
A name such as `GetEmployee` proves nothing, so `init` lists every operation as a comment and never
fills in `access` from its name. A listed operation with neither `access: read` nor `allowWrite: true`
is not a tool, and `validate` says what to add.

## Sign-in

| | First version | Later |
| --- | --- | --- |
| HTTP Basic, bearer, a header, OAuth client credentials | Yes: they exist and are HTTP | |
| WS-Security username token | Third issue: `credentials.type: wss-username`, with the password as text or as a digest | |
| Client certificate | | #277 |
| Signed or encrypted messages, SAML | | Its own specification |
| A service's own SOAP header | | When someone names the service |

- **The username token** is written by the executor in a `wsse:Security` header with
  `mustUnderstand="1"`. As text it needs `https`. The digest has a new nonce and time for each call.
  Username and password are redacted, also as they are written in XML.
- **Many large services use a header of their own.** eBay, PayPal, NetSuite and Bing Ads all do. Basic
  and username tokens do not reach them. Bing Ads needs two secrets in it (#275), and NetSuite a
  signature for each call (#276).
- `validate` names each header the binding asks for. The first version sends none of them.
- **A secret is never an argument**, so a header is never offered to the agent.

## Existing features

| Feature | With `soap` |
| --- | --- |
| `init --wsdl <url or file>` | Writes the snapshot and the configuration, with each operation as a comment |
| `operations --wsdl` | Lists the operations, with what cannot be used and why |
| `validate`, `refresh`, search mode, `stats`, library | As for `graphql`; `kind` is `soap`, with no `method` or `path` |
| `serve --api`, environment-only start, `serve --manage` | Not supported |
| With `api.openapi`, `api.mcp`, `api.graphql`, `baseUrl` or a `request` | Refused |

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Use a service from its WSDL (Priority: P1)

An operator gives the address of a WSDL, chooses two operations, and an agent calls them.

**Independent Test**: The fixtures below, against a local server.

1. **Given** a WSDL with two imported schemas, **When** `init --wsdl` runs, **Then** one snapshot and a
   configuration with no operation enabled are written.
2. **Given** `GetEmployee` with `access: read`, **Then** it is a tool; with an empty entry it is not.
3. **Given** an argument `</name><admin>1</admin>`, **Then** the service reads it as the text of `name`.
4. **Given** answers with one and with two employees, **Then** `employee` is an array in both.

### User Story 2 - A fault is an error (Priority: P1)

1. **Given** a `Fault` with status 200, **Then** the result is `isError` with its reason.
2. **Given** an answer whose own element is named `Fault` in another namespace, **Then** it is a success.

### User Story 3 - The description cannot send calls elsewhere (Priority: P1)

1. **Given** a WSDL whose address is another host, **Then** calls go to `api.soap.url`.
2. **Given** an import from a host that is not listed, or a private address, **Then** `init` downloads
   nothing from it and names it.
3. **Given** a snapshot changed by hand, **Then** startup fails with `hash-mismatch`.
4. **Given** a schema or an answer with a `DOCTYPE`, **Then** it is refused and nothing is loaded.

### User Story 4 - What cannot be used is explained (Priority: P2)

1. **Given** a listed operation that is rpc/encoded or needs an abstract type, **Then** startup fails and
   names the reason.
2. **Given** an optional part that is `any`, **Then** the tool works without it and `validate` lists it.

### User Story 5 - Nothing changes for other configurations (Priority: P1)

1. **Given** a configuration without `api.soap`, **Then** its tools and requests are the same and the
   parser is not loaded for it.

The fixtures and the public services are in [plan.md](plan.md#fixtures-and-the-runs-by-hand).

## Requirements *(mandatory)*

- **FR-001**: SOAP operations MUST be a kind of their own, with an executor that sends one `POST` to
  `api.soap.url`. No address from a WSDL and no argument may change the destination.
- **FR-002**: `serve` and `validate` MUST read only the snapshot, whose SHA-256 is checked at load.
- **FR-003**: Imports MUST be downloaded only from the origin of `source` and from listed origins, under
  the existing address, redirect and size rules, and without a credential.
- **FR-004**: An operation MUST be a write unless its entry says `access: read`, and MUST be a tool only
  when it is a read or has `allowWrite: true`.
- **FR-005**: What a schema says and the input cannot express MUST be left out with a warning, or make the
  operation unusable. It MUST NOT be offered as something else. A limit on a value that is not checked
  before the call MUST be in the description.
- **FR-006**: Every element and attribute name in an envelope MUST come from the snapshot. A value MUST be
  escaped, and one XML cannot carry MUST be refused.
- **FR-007**: A `Fault` in the envelope's namespace MUST be an error whatever the status.
- **FR-008**: An element that may repeat MUST be an array in the result whatever the number.
- **FR-009**: A `DOCTYPE` MUST be refused in every XML read. Depth, size and number of files MUST be bounded.
- **FR-010**: Secrets MUST be redacted in faults and results, also in their XML-escaped form, and a header
  that carries a credential MUST NOT be offered to the agent.
- **FR-011**: The calls MUST ship with a how-to guide that shows a complete configuration.
- **FR-012**: A limit MUST be checked by a JSON Schema keyword only where the keyword applies to the type
  the input has. A range or a number of digits on a number held as text MUST be checked without rounding.
- **FR-013**: The input and the result MUST be objects whatever the body element's type.
- **FR-014**: Two parts of a schema MUST NOT share a field name or a name in `$defs`. A clash that the
  naming rule does not settle MUST be refused.

## Decisions for the reviewer

1. **Build it**, starting with two issues: the kind and the snapshot, then calls.
2. **A new kind, not a conversion to `http`.** `http` refuses `access: read` on a `POST`, does not know
   faults, and groups arguments by their place in a request. The conversion would need an exception for each.
3. **`api.soap.url` in place of `api.baseUrl`**, which the issue names. The rule is the issue's: the
   configuration decides, not the WSDL. But `baseUrl` drops a final `/` and refuses a query, and a
   SOAP address is used exactly as it is written. PayPal's ends in `/`. `api.graphql.url` is the precedent.
4. **One snapshot file with one hash**, not a folder of files.
5. **Imports from another origin only when listed.** The other choice, any public `https` host, is easier and
   lets a WSDL choose where `init` connects.
6. **`long`, `integer` and `decimal` are strings in the input**, so that nothing is rounded.
7. **Attributes have plain names in the input, and `@name` in the answer.** Some model APIs may refuse a
   property name with `@`; this was not tested. The cost is that input and answer differ.
8. **rpc/encoded is never supported.** The US weather service's forecast service (NDFD) uses it.
9. **Custom SOAP headers are not in the first version**, although four of the services tried need one.
