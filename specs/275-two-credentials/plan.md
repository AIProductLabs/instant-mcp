# Implementation Plan: Send two secrets with one request

**Spec**: [spec.md](spec.md)

## Design

- **Configuration** (`src/config/schema.ts`): `credentials` is a union of the section and a list. A list is
  read as `{ type: "together", all }`, so code that looks at `type` keeps working. `credentialEntries`
  gives the credentials of either form with their path in the file. The loader reports the errors of the
  form that was written, not of both.
- **Provider** (`src/executor/together-credentials.ts`): one provider for each entry, the ones used alone.
  It joins what they give, or gives the first reason one is missing. After a 401 each is told of its own
  part, so one that has a newer value is recognized.
- **Arguments** (`src/catalog/index.ts`, `src/executor/request.ts`): a list of parameter names in place of
  one.
- **Choice** (`src/init/document.ts`): operations no single scheme meets are looked at after the choice
  that was there. The list is the union of what they need, because an entry an operation does not need
  does no harm at the same API.

## Constitution check

- **II**: no new destination.
- **III**: each secret has the redaction it has alone, tested for every pair.
- **VI**: allowed and refused paths have tests.

No deviation.

## Decisions

- **A list, not a second section.** It has no order or main entry to explain, and allows a third.
- **`init` writes a comment, not a live list.** `--token-env` names one variable and cannot say which scheme
  it is for. A guess would send a secret under the wrong name.
- **`serve --api` is not stopped.** Some descriptions name a header that is not a secret as a scheme; a
  start that worked goes on working.
