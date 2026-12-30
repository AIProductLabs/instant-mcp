# Feature Specification: SOAP, the kind, the WSDL and its snapshot

**Feature Branch**: `fv/302-work` (issue AIProductLabs/instant-mcp#302)

**Created**: 2026-12-28

**Status**: Built. Calls are in [303-soap-calls](../303-soap-calls/spec.md).

**Input**: The first of the three steps in [271-soap-wsdl](../271-soap-wsdl/spec.md): the kind `soap`,
`api.soap`, the reader of a WSDL 1.1, one pinned snapshot, the input schema made from the XSD, and `init`,
`operations`, `refresh` and `validate`.

The design is that of [271-soap-wsdl](../271-soap-wsdl/spec.md), and this document does not repeat it. It
says what this step decides where the design was open, and what it leaves to the next.

## What this step decides

### The configuration

- `api.soap` has `url`, `wsdl` and `sha256`, and may have `source`, `port` and `importOrigins`.
- `port` may be `<service>/<port>`, for a WSDL where two services have a port of one name.
- Refused beside it: the other upstreams, `api.headers`, a `request`, `response.xmlToJson`,
  `response.files`, `response.headers`, `response.stream`,
  `credentials.type` `person` and `query`, `server.auth.type: upstream`, and `INSTANT_MCP_BASE_URL`, which
  would move the calls.

### The commands

- `init --wsdl <url or file>` takes `--import-origin` (repeated), `--soap-port`, and `--base-url` for the
  address calls go to. That address is kept exactly as written.
- `init` proposes the address in the WSDL. When it cannot be used (missing, or plain `http` without
  `--allow-private-network`), nothing is written and the message asks for `--base-url`.
- Every operation is a comment with an empty entry. An entry with neither `access: read` nor
  `allowWrite: true` is not a tool, and `validate` says to add one of them.
- `refresh` for a WSDL that was a local file has nothing to download, and says how to read the files again.

### The snapshot

- JSON: `format`, `version`, `files` and `missing`. A file has its `address`, its `lines`, and its `base`
  when a redirect moved it, since its own references start from there.
- An `xml:base` moves where a reference starts, by the same rules when the files are collected and when the
  snapshot is read. What it leads to has the same limits as any other address: a listed origin, or the folder.
- A file that was not read is in `missing`, with a reason in words that do not change between two runs, so
  that a refresh without a change gives the same bytes. An operation that needs it names the file and the
  reason.
- The size limit, `api.maxDocumentBytes`, is on the text of the files. The JSON file may be three times that.

### What the design did not name

| Construct | What happens |
| --- | --- |
| `union`, `QName`, `NOTATION` | A refused part |
| `override`, and XSD 1.1's `assert`, `alternative` and `openContent` | A refused part |
| A facet this reader does not know | The type is refused, since a limit would be lost in silence |
| A name defined twice | One definition when both mean the same, also by their namespaces and form defaults; otherwise refused |
| `anyAttribute` | Left out, with a warning |
| A repeated group with **one** element in it | That element, repeated |
| A `choice` with a branch that cannot be given | The branch is left out. The last one that is left is an ordinary element |
| A field of a branch that may be left out | Marked "(optional)" where the description names the branch |
| A least length on a type whose spaces XSD collapses | `minLength`, a line in the description, and a check of the length without those spaces |
| A group that may be left out and has required elements | The description says which fields come together |
| `key`, `keyref`, `unique` | The description says that the rule is not checked |
| `INF` and `NaN` | Cannot be given, and the description says so |

- **An operation is usable when every required part is.** A type that requires itself never ends, so an
  operation that needs it is not usable. A type that can leave itself out is, and so is one that can end with
  `null`.
- **A required `nillable` element whose fields cannot be given** takes only `null`, with a warning. An abstract
  type and one that is refused as a whole do not: whether `null` is valid there is not known.
- **`fixed` on an element with attributes fixes its text only.** The element is an object with its attributes
  and without `value`. It is not shown when the attributes leave nothing to decide.
- **Documentation gives way first.** The text of a field is cut at 300 characters. When an input schema is
  still over 256 KiB, that text is left out, with a warning. eBay's documentation made eleven of its 73
  operations too large before this. What the schema requires is never cut: rules that do
  not fit in 256 KiB make the operation unusable.
- **Bounds on the model**: 10,000 parts in one type and 64 types or groups made from one another. Groups that
  double at each step are refused at once.
- **Nothing is written out before its size is known.** A small file can use one long value, pattern or group
  many times. Making an input schema stops at 256 KiB, and what `refresh` compares is kept as a hash. An
  operation whose request or answer is still too large to compare is not usable, and the reason says so.

### What `refresh` compares

The element of the request and of the answer, with its types, names, namespaces, order, occurrence, limits
and defaults, and what each `key`, `keyref` and `unique` says. Not the words, not the names of types, and not the
prefixes. Nor the order of attributes, of allowed values and of the parts of an `xs:all`. A new required field is named by its
path, with `[]` after a list.

## What is left to the calls

- The envelope, the answer, faults, and their executor. `serve` refuses the kind until then, and a runtime
  refuses each call.
- Going through the arguments with `limitProblem` (`src/soap/simple.ts`), which checks one value against the
  limits no JSON Schema keyword can carry. It is built and tested here, and nothing calls it yet.
- The how-to guide (FR-011 of 271).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - See a SOAP service as tools (Priority: P1)

1. **Given** a WSDL with two imported schemas, one included and a cycle, **When** `init --wsdl` runs, **Then**
   one snapshot and a configuration that lists nothing are written.
2. **Given** an entry with `access: read`, **Then** `validate` lists a read; with `allowWrite: true`, a write;
   with neither, no tool, and it says what to add.
3. **Given** `serve` with such a configuration, **Then** it stops and says that calls are not built.

### User Story 2 - Only what was approved is read (Priority: P1)

1. **Given** an import or a redirect to an origin that is not listed, **Then** nothing is asked of it, and the
   message names it. **Given** the origin is listed, **Then** the file is read.
2. **Given** a local WSDL that names a file outside its folder, by a path or through a link, **Then** it is
   not read.
3. **Given** a snapshot that was changed, **Then** startup fails with `hash-mismatch`.
4. **Given** a `DOCTYPE`, too many bytes, too many files or too many levels, **Then** it is refused.

### User Story 3 - Nothing is guessed (Priority: P1)

1. **Given** a construct with no safe form in an optional part, **Then** the tool works without it and
   `validate` names it. **Given** it is required, **Then** the operation cannot be used and the message names it.
2. **Given** an operation called `GetEmployee`, **Then** it is a write until the operator says otherwise.

### User Story 4 - See what changed (Priority: P2)

1. **Given** a field that became required, **Then** `refresh` names it and writes nothing without `--write`.
2. **Given** only new documentation, **Then** no listed operation is reported.

### User Story 5 - Nothing changes for others (Priority: P1)

1. **Given** a configuration without `api.soap`, **Then** the reader of a WSDL and the XML parser are not
   loaded.

## Requirements

FR-002 to FR-005, FR-009 and FR-012 to FR-014 of [271-soap-wsdl](../271-soap-wsdl/spec.md#requirements-mandatory)
hold for this step, for the input. The others are about calls.
