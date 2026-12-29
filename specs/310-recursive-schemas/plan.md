# Implementation Plan: Request schemas that contain themselves

**Spec**: [spec.md](spec.md)

## What was tested first: who accepts a recursive input schema

A test MCP server listed two tools on 2026-12-29. Both take a tree of folders; one has the first level
written out, the other has only a `$ref` in its place.

| Client or API | Result | How it is known |
| --- | --- | --- |
| Claude Code 2.1.358, with Haiku and with Opus | Both tools were listed and called with a correct tree of four levels | Run |
| Claude API, strict tools and structured outputs | Refused: recursive schemas are not supported there. Tools are not strict unless the client asks | Its documentation |
| OpenAI, strict functions | Accepted, by the documentation of Azure OpenAI, which has the same subset. Users report problems with chains of references and with recursion inside `anyOf` | Documentation and forum posts, not run |
| Gemini | Not clear. Several client libraries inline references to a fixed depth themselves, or refuse recursion | Libraries' source, not run |

The `graphql` kind already gives such schemas, and the `mcp` kind passes them on.

## Decisions

- **`$defs`, not expansion to a fixed depth.** Expansion multiplies: a filter with ten recursive fields is
  a thousand times larger at three levels. It would also refuse a deeper value that the API accepts. A
  client that needs a fixed depth can expand `$defs`; the reverse is not possible.
- **The first level is written out.** It costs one copy of one type, and a client or model that ignores
  `$ref` still sees the names of the fields.
- **Only recursive schemas become definitions**, so no tool that existed changes.
- **A count besides the depth.** A schema that refers to itself in two parts of an `allOf` doubles the work
  at each level: 64 levels would never end. The count is a keyword added to the definitions when they are
  compiled for validation; the agent never sees it.

## Design

- `src/openapi/definitions.ts`: the graph of references of a document, read once and without recursing
  (Tarjan's algorithm). It answers whether a schema contains itself, and whether it does so without
  describing a value inside it, which is refused. Also the names, and moving definitions to the root.
- `src/openapi/refs.ts`: `inlineSchema` writes a `$ref` for a recursive schema below the levels that its
  caller reads: none for a JSON body, one for a parameter, two for a form. So the code that reads the
  fields of a form never meets a reference.
- `src/catalog`, `src/executor/arguments.ts`: definitions move to the root of both input schemas.

## Constitution check

- **II**: descriptions stay untrusted: loading ends, sizes are bounded, names are restricted.
- **VI**: allowed and refused paths have tests.

No deviation.
