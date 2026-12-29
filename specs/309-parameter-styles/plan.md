# Implementation Plan: Cookie parameters and the remaining parameter styles

**Spec**: [spec.md](spec.md)

## Design

- **Reading** (`src/openapi/normalize.ts`): a table of styles for each place. The schema is cut to the
  kinds of value the style defines with `narrow`, the function form fields use.
- **Writing** (`src/executor/request.ts`): one function for each style. Values are percent-encoded by the
  function that was there; path values also pass the check for path changes, with the `.` that `label`
  adds in front.
- **Credential**: a fourth single value beside `bearer`, `header` and `query`. A provider gives `cookies`,
  which `exchange.ts` joins to those of the call for every attempt.

## Constitution check

- **II**: no new destination. A cookie follows a redirect only where every header does.
- **III**: the cookie's value is redacted as sent and percent-decoded, since servers read it decoded.
- **VI**: allowed and refused paths have tests.

No deviation.

## Decisions

- **A separator inside a value is refused** for `spaceDelimited`, `pipeDelimited` and `tsv`. It is sent
  encoded, so an encoded one inside a value would look the same.
- **A list or an object in a cookie needs `explode: false`.** Exploded, which is the default, the
  specification joins them with `&`, which separates no cookies.
- **`label` without `explode` joins with a comma**, as RFC 6570 and OpenAPI 3.0.4 and 3.1.1 do. The table
  of earlier versions shows a period, which was an error in it.
- **The credential's cookie is not encoded.** It is most often copied from where the API issued it. An
  argument is encoded, as the `form` style says.
- **A cookie is proposed last, after a key in the query.** What `init` and `serve --api` chose before
  stays, and a session of a browser ends.
- **The keys of an exploded query object may not name another declared parameter.** This was refused only
  in calls described by hand. It now holds for every operation, because the rule of the issue does.
