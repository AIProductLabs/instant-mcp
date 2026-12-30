# Implementation Plan: Import Insomnia, Bruno, HAR and curl requests

**Spec**: [spec.md](spec.md)

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Compliant. The command writes a description; it exposes nothing. |
| II. Fixed, validated upstream destinations | Compliant. The host is printed, never used or written as a server. |
| III. Secrets out of config, logs, output | Compliant. Every value of the command is looked for in what is written; an error quotes nothing. |
| IV. Small internal interfaces | Compliant. A format gives the converter a collection, and adds no other path to the document. |
| V. Portable core on the official SDK | Compliant. No new dependency; the runtime reads none of these files. |
| VI. Safety boundaries are tested | Compliant. A fixture and a property test plant secrets and look for them in the result. |

No deviations.

## Design

- `src/curl/words.ts` splits the command into words as bash does, and refuses what needs a shell.
- `src/curl/options.ts` lists the options of curl and which take a value or a credential.
- `src/curl/parse.ts` turns the options into a collection with one request, for `convertCollection`.
- `src/insomnia/parse.ts` turns an export of either version into such a collection.
- `src/insomnia/values.ts` lists every value of the export for the search for secrets.
- `src/insomnia/template.ts` writes Insomnia's templates as Postman's `{{name}}`.
- `src/bruno/bru.ts` reads the Bru language, and `src/bruno/folder.ts` a collection's folder, into the
  form of the file that Bruno exports.
- `src/bruno/parse.ts` turns that into a Postman collection, and `src/bruno/values.ts` lists its values.
- `src/har/parse.ts` turns the requests to one origin into a Postman collection, and
  `src/har/values.ts` lists the values of the whole session and says which parts of a path are values.
  `convertCollection` takes that as `recorded`: it calls a request by its method and path, and joins
  those that are alike.
- `src/cli/import.ts` has a table of formats: how one is read, and its words in the summary.

## Order

curl, Insomnia, Bruno, HAR: a pull request each, merged in that order.
