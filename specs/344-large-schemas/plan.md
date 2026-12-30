# Implementation Plan: Operations with a very large request schema

**Spec**: [spec.md](spec.md)

## What was found first

Notion's public description, 2026-12-29. "Inlined" and "once" are values in the schema; tokens are the
bytes of the input schema divided by 4, as `validate` estimates.

| Operation | Inlined | Each type once | Tokens, each type once |
| --- | --- | --- | --- |
| `POST /v1/pages` | 3,994,877 | 3,580 | 15,900 |
| `PATCH /v1/blocks/{block_id}/children` | 1,996,714 | 2,926 | 13,100 |
| `POST /v1/data_sources/{data_source_id}/query` | 33,222 | 1,047 | 4,500 |
| `POST /v1/views` | 40,890 | 2,650 | 13,100 |
| `PATCH /v1/views/{view_id}` | 40,770 | 2,513 | 12,100 |

The cause is the same in all five: types copied in many places, multiplied by nesting. A block with one level
of children has 131,803 values and is used 14 times; a property filter has 4,327 and is used in nested
`and` and `or` lists. Neither the depth nor the number of alternatives is a problem by itself.

Old and new build on public descriptions, the same day:

| Description | Operations before | After | Schemas changed | Tokens of the new ones |
| --- | --- | --- | --- | --- |
| Notion | 65 | 70 | 0 | 4,500 to 15,900 |
| Google Docs, Sheets | 2, 15 | 3, 17 | 0 | 33,500 to 47,100 |
| OpenAI | 426 | 429 | 0 | 36,800 to 49,600 |
| Cloudflare | 4,153 | 4,157 | 0 | 24,500 to 24,600 |
| GitHub, Stripe, Google Compute Engine, Google Slides | 1,307, 578, 1,018, 5 | The same | 0 | |

None of them needed a part to be simplified. How well a model fills in these schemas was not measured.
Which clients follow `$ref` is in [the plan of #310](../310-recursive-schemas/plan.md).

## Decisions

- **Only when the limit is passed.** Writing each type once would make many other tools smaller too, but it
  would change tools that work, and some clients handle references less well.
- **Cut by level, not by size.** The upper levels are what an agent needs to form a call. Taking out the
  largest part first could remove the one the operation is about.
- **A type shorter than a reference is repeated.**
- **Never stricter.** Of two `oneOf` alternatives that accept more, a value can match both, so `oneOf`
  becomes `anyOf`. Inside `not`, `if`, `contains` and `propertyNames`, accepting more can mean refusing more,
  so a schema with a reference there is refused, not simplified.

## Design

- `src/openapi/refs.ts`: `inlineSchema` tries as before, then with each type once, then simplifies.
- `src/openapi/simplify.ts`: finds the most levels that fit, by bisection. A definition belongs to the least
  deep place that uses it. A reference always stays, and the definition is simplified in its place, so a
  schema with more levels is never smaller; a property test checks that. A type that only refers to another
  one is passed over when every type is written once.

## Constitution check

- **II**: descriptions stay untrusted: work and size are bounded, and names in a warning are quoted.
- **VI**: allowed and refused paths have tests, and a property test covers FR-004.

No deviation.
