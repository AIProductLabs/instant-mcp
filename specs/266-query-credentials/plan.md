# Implementation Plan: Send an API key in the query, as an explicit choice

**Spec**: [spec.md](spec.md)

## Design

- **Configuration** (`src/config`): one more type that is a single value, so its sources, the startup
  checks and the keychain are those of `bearer` and `header`.
- **Provider** (`src/executor/defaults.ts`): `AppliedCredential` gains `query` beside `headers`.
- **Sending** (`withCredentialQuery` in `src/executor/credential.ts`): called where `exchange` hands
  the request to the HTTP client, on a copy. Every redirect hop goes through it, and it leaves out a
  pair of the same name that a `Location` carried.
- **Arguments** (`src/catalog/index.ts`, `src/executor/request.ts`): the catalog drops the parameter, as
  it does for `api.headers`; the request builder refuses what an exploded object would add.
- **Redaction** (`encodedForms` in `src/executor/result.ts`): encoders differ in the punctuation they
  escape and in the case of the digits. The usual ones are listed, for every credential type.
- **Choice** (`src/init/document.ts`): ranked after tokens and HTTP Basic.

## Constitution check

- **II**: no new destination.
- **III**: the key is in a URL on the wire, by the operator's explicit choice, with a warning; it is in
  no log, error or result of Instant MCP.
- **VI**: allowed and refused paths have tests.

No deviation.

## Decisions

- **Refuse, not overwrite.** An argument that names the key's parameter is an error the agent sees, not
  a value that silently disappears.
- **Operations that take only the query do not decide for the others.** Their calls are refused by the
  API, as before; the alternative puts everybody's key in the URL.
- **A warning, not an acknowledgement field.** Writing `type: query` is the explicit choice.
