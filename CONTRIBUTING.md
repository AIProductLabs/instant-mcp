# Contributing

Everyone who takes part in this project follows its [code of conduct](CODE_OF_CONDUCT.md).

Where to ask a question, and what to expect from the maintainers, is in [SUPPORT.md](SUPPORT.md).
For anything larger than a fix, open an issue before you write the code, so that the approach is
agreed first. A new issue offers three forms (bug report, an API description that does not load,
feature request); a new pull request starts from a template with a checklist for the spec, tests,
documentation, changelog and compatibility.

## Security

Do not report a suspected vulnerability in a public issue or pull request. Report it privately as
described in the [security policy](SECURITY.md).

## Specs

Feature work is spec-led with [Spec Kit](https://github.com/github/spec-kit).

- The project constitution is in [`.specify/memory/constitution.md`](.specify/memory/constitution.md).
- Feature specs live in [`specs/`](specs/), one directory per feature containing its `spec.md`,
  `plan.md`, and `tasks.md`.
- A feature's spec goes in the same pull request that implements it.

The agent-specific Spec Kit wrappers (`.claude/skills/speckit-*`, `.claude/commands/speckit*`) are
not committed. To generate them locally, run
`specify init --here --force --non-interactive --integration claude`; it keeps the existing
constitution.

## Documentation

- [`docs/getting-started.md`](docs/getting-started.md) is the tutorial: one path from install to a
  working agent.
- [`docs/configuration.md`](docs/configuration.md) is the reference: every field and rule.
- [`docs/how-to/`](docs/how-to/README.md) has one short guide per task. Each has a goal, the steps,
  and a "Check it worked" section.

A pull request that adds a user-facing feature (a command, a transport, a credential type) adds or
updates a how-to guide for it in the same pull request, and lists it in `docs/how-to/README.md`. Run
the guide's commands before you open the pull request and say in the description which version or
build you ran them against. New startup and tool error messages go in
[`docs/how-to/fix-common-errors.md`](docs/how-to/fix-common-errors.md).

### Documentation and the released version

The documentation on `main` describes the code on `main`. A feature and its guide merge together,
but the feature reaches npm only at the next release, so between the merge and the release a guide
can name a command that `npx instant-mcp` does not have yet. The rule that keeps this gap short:

- **Release promptly.** Once a `feat:` commit is on `main`, merge the
  [release pull request](#releasing) as soon as its checks pass. Do not hold it to collect more
  features.
- **Name the version, not the state.** For a feature that is not released yet, write "in releases
  after X.Y.Z", where X.Y.Z is the version in `package.json`. That is true before the release and
  after it. Do not write "in no release yet", "being built" or "before the next release": nobody
  comes back to change it. `test/docs-release-state.test.ts` fails on such words in the README,
  `docs/`, `examples/`, `deploy/`, `plugin/` and `presets/`.
- **Say which version the documentation describes.** The README section
  [Which version this page describes](README.md#which-version-this-page-describes) tells a reader
  that `main` may be ahead of npm and links to `docs/` at the tag of the last release. Release
  Please rewrites the version in that paragraph in the release pull request (`extra-files` in
  [`release-please-config.json`](release-please-config.json)). It finds the paragraph by the
  `x-release-please-start-version` and `x-release-please-end` comments around it and replaces the
  first version on each line, so keep the comments and keep one version to a line. The README published to npm with version X.Y.Z therefore links to the documentation
  tagged `vX.Y.Z`.

The other links from the README to `docs/` are relative. On GitHub they open the file on the branch
or tag being viewed. On the npm package page they open the file on `main`, whichever version the
page is for, which is why the README carries the tagged link as well.

## Checks

```sh
npm ci --ignore-scripts
npm audit --omit=dev --audit-level=high
npm run lint
npm run typecheck
npm run test:coverage
npm run smoke:pack
npm run smoke:extension
```

`npm test` runs the tests without measuring coverage, which is quicker while working on a change.

`npm run smoke:pack` builds, packs the package, installs the tarball into an empty temporary
directory, and runs the installed `instant-mcp`: `--help`, `--version`, `validate` against
`examples/nws`, then `serve` over HTTP (on a free loopback port) and over stdio, sending
`initialize` and `tools/list` to each and comparing the tool names. It then imports the package by
its name from that directory, as a library: the exported names, the tools of `examples/nws` from
`buildCatalog`, that `instant-mcp/dist/...` does not resolve, and `tools/list` from a server built
with `createHttpHandler`; and it type-checks a program that imports every exported type. Nothing
calls the upstream API.
It also fails if the tarball contains anything other than `dist/`, `README.md`, `LICENSE`,
`package.json`, the two schemas, `schema/instant-mcp.v1.schema.json` and
`schema/cli-output.v1.schema.json`, and each preset's `instant-mcp.yaml` and `README.md`. An
OpenAPI description under `presets/` fails it: see [Presets](#presets). CI runs the same checks. After a release,
`node scripts/published-smoke.mjs <version>` runs them against the version installed from npm.

`npm run smoke:extension` builds the [Claude Desktop extension](#claude-desktop-extension) from the
checkout, validates its manifest with the packaging tool, and starts the packed server. It
downloads the packaging tool from npm, and calls no API.

A change to the `Dockerfile`, to `examples/docker/` or to the image's smoke test also runs the
`Docker` workflow, which builds the image and starts it: see [Container image](#container-image).

A change to `src/keychain/`, to the `secret` command or to the credential providers also runs the
`Keychain` workflow: see [Keychain](#keychain).

A change to `src/lambda/`, to the HTTP transport, to `deploy/lambda/` or to the function's smoke
test also runs the `Lambda` workflow: see [The Lambda entry](#the-lambda-entry).

### Keychain

`credentials.keychain` reads the operating system's keychain through the platform's own command:
`/usr/bin/security`, Windows PowerShell, `secret-tool`. The tests give each implementation a
stand-in for its command, so they run anywhere and touch no real keychain. They check what the
command is started with, and that a secret is only ever on its standard input.

`npm run smoke:keychain` is the check that the commands themselves do what the code expects. It
builds, then runs the CLI against the keychain of the machine it is on: it stores a random value
under `instant-mcp-smoke/run-<random>`, starts `serve` over stdio with no credential variable and
calls a tool against an API on loopback, replaces the value, stores a private key in its place and
checks a token signed with it, and deletes it. The entry is deleted
whatever happens. On a machine with no keychain, `npm run smoke:keychain -- --unavailable` checks
that every command fails and names `credentials.env`.

The `Keychain` workflow runs it on macOS, Windows and Ubuntu, where it starts GNOME Keyring for
the job. It is not part of the required check `check`. Run the script on your own machine after a
change to an implementation, and say so in the pull request: a runner's keychain is an unlocked
one with no prompts, which a desktop's may not be.

### Platforms and Node.js versions

CI runs the tests, the build and `npm run smoke:pack` on Ubuntu, on three versions of Node.js:
22.12.0, the minimum that `engines` in `package.json` declares, pinned exactly; the current LTS
line; and the current release line. The audit, the release metadata check, lint, typecheck, the
coverage floors and `npm run smoke:extension` run once, on the current LTS.

The job `check` passes only when all of these passed. It is the CI status check the `main`
ruleset requires, so the matrix can change without a change to the ruleset.

macOS and Windows run on demand, in the `Other platforms` workflow, on the current LTS. Add the
`macos` or `windows` label to a pull request whose change could behave differently there (paths
and file modes, processes and signals, the network, the keychain, shells), or start the workflow
by hand to run both. It is not part of `check`. GitHub's hosted macOS runners often dropped jobs
before their first step, and neither platform has users asking for it yet; run both before a
release that changes any of those areas. The `Keychain` workflow still runs on all three for a
change to the keychain code.

Two things keep the code inside what Node.js 22.12 supports:

- **`@types/node` is held at 22.12**, so `npm run typecheck` fails on an API that a later Node.js
  added, and `lib` in `tsconfig.json` does the same for the language's built-in objects. Dependabot
  is told to leave `@types/node` there.
- **The tests run on Node.js 22.12.0**, which catches what the types cannot: an API whose behavior
  changed, or a development tool that no longer runs on it.

To raise the minimum, change `engines`, `@types/node`, the Dependabot rule, the version in
[`ci.yml`](.github/workflows/ci.yml) and the version the documentation states, in one pull request.

A test must not be skipped on a platform without an issue that explains why. Where a platform
cannot do what a test needs, check the rule another way, as the test for `127.0.0.2` in
`test/transport/http.test.ts` does: macOS has no such address, so there the test checks that the
refusal came from the system and not from the loopback rule.

A few tests need something the platform does not have, and say so where they are skipped:

- **A directory that cannot be written.** The tests make one with `chmod`, which root ignores and
  which on Windows leaves a directory writable. They run where
  [`CAN_DENY_ACCESS`](test/helpers/permissions.ts) finds that `chmod` works.
- **SIGTERM.** Windows has no signals: stopping a process there ends it at once, with no exit code.
  The end-to-end test of a tool call that finishes after SIGTERM does not run on Windows; the same
  shutdown, started without a signal, is tested on every platform in
  `test/transport/http.test.ts`.
- **File permission bits**, which Windows does not have.

[`.gitattributes`](.gitattributes) checks text files out with LF line endings on every platform,
Windows included, so the formatting check and the tests that compare committed files read the same
bytes everywhere.

## Coverage

`npm run test:coverage` runs the tests, prints a coverage table and fails when coverage is below
the floors in [`vitest.config.ts`](vitest.config.ts). CI runs it in place of `npm test` in one cell of the matrix (Ubuntu, current LTS), and
uploads the HTML report as the `coverage-report` artifact of the workflow run (kept 14 days).
Locally the report is `coverage/index.html`. Coverage is measured by V8 over every file under
`src/`, including files no test imports. No coverage service is used.

| Files | Statements | Branches | Functions | Lines |
| --- | --- | --- | --- | --- |
| All of `src/` | 93 | 87 | 95 | 94 |
| `src/policy` | 100 | 100 | 100 | 100 |
| `src/executor` | 96 | 91 | 99 | 97 |
| `src/openapi` | 97 | 94 | 98 | 97 |
| `src/discovery` | 94 | 88 | 99 | 97 |
| `src/described` | 97 | 96 | 99 | 98 |
| `src/postman` | 98 | 95 | 99 | 99 |
| `src/soap` | 94 | 87 | 98 | 96 |
| `src/curl` | 99 | 94 | 99 | 99 |
| `src/insomnia` | 98 | 95 | 99 | 98 |
| `src/bruno` | 97 | 92 | 99 | 98 |
| `src/har` | 98 | 94 | 99 | 99 |
| `src/mcp-upstream` | 96 | 94 | 99 | 98 |
| `src/transport/upstream` | 95 | 91 | 92 | 97 |
| `src/auth-server` | 95 | 91 | 99 | 98 |
| `src/store` | 95 | 88 | 96 | 97 |

- **The floors come from a measurement, not from a target.** Each is the figure measured when the
  floor was set, less half a point, rounded down to a whole percent. The margin is there because
  the figures can differ a little between Node.js versions. `src/policy` is small and fully
  covered, so it has no margin.
- **The safety-critical modules are held higher than the total**: `src/policy` (which operations
  may run), `src/executor` (request building, address checks, redaction), `src/openapi`
  (sanitizing, reference resolution), `src/discovery` (what keeps a Google Discovery document's
  paths to one segment per variable and its credential parameters out of the arguments), `src/described`
  (what a call written in the configuration may be), `src/postman` (what keeps a collection's secrets
  out of the document), `src/curl` (which words of a curl command are values), `src/insomnia`
  and `src/bruno` (where a collection keeps its values), `src/har` (which values a recorded session has, and
  that one origin of it is imported), `src/soap` (which files a WSDL may make a command read, and what of its schema can
  be a tool's input), and `src/mcp-upstream` with `src/transport/upstream` (the
  connection to an MCP server as the upstream: one destination, redirects, limits, redaction), and
  `src/store` with `src/auth-server` (the encryption of stored credentials, and what per-person
  sign-in keeps in it). The floor of a directory applies to its files taken
  together, not to each file.
- **When a floor fails**, add tests for what the change left uncovered. Lower a floor only when
  the uncovered code cannot reasonably be tested, and say why in the pull request.
- **Raise the floors** when coverage has risen by a point or more: measure, apply the same rule,
  and change the table above together with `vitest.config.ts`.
- **What the figures leave out.** The CLI entry point (`src/cli/main.ts`) and the stdio transport
  (`src/transport/stdio.ts`) are run by tests only in a child process, which is not measured, so
  they show as uncovered.
- A percentage says which lines ran, not that their results were checked. A branch that guards a
  safety rule needs a test that asserts the refusal, whatever the figure (constitution,
  principle VI).

## Property tests

The tests under [`test/property/`](test/property) state rules that must hold for every input, and
check them on generated input with [fast-check](https://fast-check.dev). They cover the three
places that take input an attacker can influence:

| File | What is generated | What must hold |
| --- | --- | --- |
| `request.property.test.ts` | An OpenAPI operation (path template, parameters) and tool arguments for it | The request URL has the configured origin, starts with the base path and has the path segments of the template; a path value with `/`, `\`, `..` or an encoded form of them is refused; no header value has a line break; the credential is in its header and nowhere else. |
| `loader.property.test.ts` | Whole documents, real documents with a subtree or some bytes changed, documents nested to any depth, rings of references, YAML anchors, prototype names as keys | Loading ends within 5 seconds with a description or an `OpenApiLoadError`, never another error; every name, summary, description, warning and tool description satisfies the sanitizer's rules; no schema is larger than the limits; `Object.prototype` is unchanged. |
| `address.property.test.ts` | Addresses in every private, loopback, link-local, metadata and reserved range, in IPv4, IPv6, IPv4-mapped, NAT64, decimal, octal and hexadecimal forms | The address is refused. A public address is allowed. |
| `multipart.property.test.ts` | File names, content types, field names and content for a multipart body, with line breaks, quotes and the boundary itself in them | The body has exactly the parts that were given, each with its own headers, or the call is refused; no body is over the limit. A file field that is offered, however its schema is composed, accepts a file, and an alternative of the body that cannot be sent changes nothing for the others. Around a file, in its field and in the body, whatever the description accepts is accepted, and rules for other fields stay. |
| `supplied-keys.property.test.ts` | The schema of a whole query, and arguments | Without the key that carries the credential, the schema accepts every argument that the description accepts with the key added. |
| `regressions.test.ts` | Nothing: fixed examples | One example for each failure the properties found. |

`npm test` and CI run them with the other tests: 200 cases of each property from a fixed seed, so
the same cases run every time and a failure comes from the change, not from the draw. They take
under ten seconds.

```sh
npm run test:property                                        # the property tests alone
PROPERTY_RUNS=5000 npm run test:property                     # more cases
PROPERTY_SEED=12345 PROPERTY_RUNS=5000 npm run test:property # other cases
```

- **A failure prints the case and how to repeat it**: the smallest input fast-check could reduce
  the failure to, and a line `Reproduce with: PROPERTY_SEED=... PROPERTY_RUNS=... npm run
  test:property`. The same seed and count generate the same cases on any machine.
- **The [`Property tests`](.github/workflows/property.yml) workflow** runs 5,000 cases of each
  property every night with a new seed, printed in the log and in the run summary. It can be
  started by hand with a seed and a count.
- **When a property fails, the code is wrong or the property is.** Fix the code, and add the
  failing input to `regressions.test.ts` with a line saying which property found it: the next
  draw will not generate it again. Do not narrow a generator to make a failure go away.
- **A new rule about untrusted input gets a property**, next to its example tests. The examples
  say what the rule means; the property checks nobody forgot a case.
- **The memory budget is checked by size, not by measurement**: what the loader emits is counted
  and compared with `maxSchemaNodes` and `maxTotalSchemaNodes`. Heap use differs between runs too
  much to assert on.

## Presets

A preset is a maintained configuration for a common API: `instant-mcp init <name>` writes it. Users
read about them in [Start from a preset](docs/how-to/start-from-a-preset.md). Each is a directory
under [`presets/`](presets), named as `init` takes it (lower-case letters, digits and `-`), with
exactly two files, which ship in the npm package:

- **`instant-mcp.yaml`.** Its first line is `# Preset: <one line>`, which `instant-mcp presets`
  prints. It has `api.source.url` and `api.source.sha256`, the description this preset was checked
  against; `api.openapi`, a file name next to the configuration (`./openapi.json`); `api.baseUrl`;
  the allowlist, with a comment on each operation saying what it requests; and, when the API needs
  one, a `credentials` section that names the conventional variable (`GITHUB_TOKEN`). `init` copies
  the file as it is, so write it for the person who will read it in their own directory.
- **`README.md`.** What the preset exposes; how to get a token and the least access it needs; and a
  line `Last verified: <date>, by <who>, against <API version>` that says what was run.

**The OpenAPI description is never committed or shipped.** `init <name>` downloads it from
`api.source.url`. `npm run smoke:pack` and a test fail if anything else is in a preset's directory.

The rules for a new preset, and for a change to one:

- **Read operations only.** A preset enables no write: a test fails on `allowWrite: true`. A
  write operation in a preset needs a stated reason and a maintainer's agreement in an issue first.
- **A small set.** Choose the operations an agent needs for the task the preset is for, and say in
  the README what the tool list costs in tokens (`validate` prints it). Leave out operations that
  return another account's data or secrets, even as reads.
- **The least credential.** The README names the narrowest token that covers the allowlist, and
  how to create it. The configuration never holds a value.
- **A real run, recorded in the pull request.** Run `init <name>` and `validate` from your build,
  connect a client or send the messages by hand, call each tool once against the real API, and
  paste what you ran and what came back (never a token) into the pull request. Say which calls you
  did not make, and why.
- **Tests need no outside network.** `test/presets.test.ts` checks every preset's file as it is,
  and runs `init <name>` against a local server. Add the new preset's name to the list there.

### Keeping presets current

`init <name>` works when the upstream description has changed since the preset was checked, as long
as every allowlisted operation is still in it and none became a write: it warns, and pins what it
downloaded. When one is gone, it stops. So a preset that is behind is a warning for users, and a
preset whose operation was removed is broken for them.

The [`Presets`](.github/workflows/presets.yml) workflow runs `npm run presets:check` every week:
`init <name>` for every preset against its real upstream. When a description changed or a preset
no longer works, it opens an issue (or updates the one already open) that says which, with the old
and new hash and the allowlisted operations. It is not part of the required check `check`, and it
is the only place the presets are run against the outside network.

To bring a preset up to date: run `npm run presets:check`, then `init <name>` from your build, call
each tool once, set `api.source.sha256` to the new hash and change the `Last verified` line, in one
pull request with the run recorded. The check is by operationId, method and read or write; it does
not compare parameters, because the description a preset was checked against is not kept. Read the
tool list `init` prints for what an agent now sees.

## The configuration's JSON Schema

[`schema/instant-mcp.v1.schema.json`](schema/instant-mcp.v1.schema.json) is generated from the Zod
definitions in [`src/config/schema.ts`](src/config/schema.ts), the ones the loader validates with.
Editors use it for completion (see [Get completion in your editor](docs/how-to/editor-completion.md)).
Do not edit it by hand. After changing a rule or a field in `schema.ts`, run:

```sh
npm run schema
```

and commit the result. `npm test` fails while the committed file differs from the generated one.

- **A description** is the `.describe()` text on the field. Every field needs one, and a row in the
  Fields table of [`docs/configuration.md`](docs/configuration.md); a test checks both.
- **A rule written as a function** (`.refine()`, `.transform()`) has no JSON Schema form and is left
  out of the schema unless you state it in JSON Schema keywords with `.meta()`, as `operations` does
  with `minProperties`. The schema may accept a document the loader rejects, never the reverse. Add
  the case to `test/config-json-schema.test.ts`: to "both reject" when the schema can state the
  rule, to "only the loader rejects" when it cannot.
- **The file name carries the configuration version**, not the package version. A configuration
  version 2 gets a new file next to this one.

## The library entry

[`src/index.ts`](src/index.ts) is what `import ... from "instant-mcp"` gives another program, and
the only module `exports` in `package.json` lets one reach. Users read about it in
[Use Instant MCP from another program](docs/library.md).

- **Every name it exports is a promise.** Removing or changing one is a breaking change. The
  values and the types are listed in [`test/library-exports.json`](test/library-exports.json);
  `npm test` fails when the list and the entry differ, and `npm run smoke:pack` checks the list
  against the packed tarball. To add a name: add it to the entry, to that file, and to
  `docs/library.md`, in one pull request, and say in the description why the entry needs it.
- **Keep it small.** A function a host needs goes in [`src/lib/`](src/lib); do not re-export a
  module's internals to save writing one. The provider interfaces (credentials, policy, HTTP
  client, cache) stay internal (constitution, principle IV).
- **No side effects on import, and no `process.env`.** A function that needs a secret or an
  override takes an `env` argument; nothing in `src/lib/` writes to stdout or stderr. The one
  exception is the package's other entry: see [The Lambda entry](#the-lambda-entry).
- **A token that authenticates a caller is redacted in two places:** the tool result and the
  log entry, because an argument is encoded into the logged path. A function in `src/lib/` that
  is given such a token, or reads one, passes it to `registerSecrets` in
  [`src/lib/server.ts`](src/lib/server.ts), and its test asserts that the token is in neither.
- **`@internal` in a doc comment** removes a member from the published declarations
  (`stripInternal` in `tsconfig.build.json`). `Runtime.catalog` and `Runtime.exposure` are marked
  so: the CLI uses them, a host does not.
- **The CLI uses the entry.** `validate` and `serve` load the configuration with `loadConfig` and
  build the runtime with `createRuntime`, imported from `src/index.ts`. Do not give the CLI a
  second way to do either.

### The Lambda entry

[`src/lambda/index.ts`](src/lambda/index.ts) is `instant-mcp/lambda`, the second entry in
`exports`: the handler of an AWS Lambda function. Users read about it in
[Deploy to AWS Lambda](deploy/lambda/README.md).

- **It exports `handler` and its types, and nothing else.** `test/lambda/entry.test.ts` and
  `npm run smoke:pack` check the list. It is the one module that reads `process.env` and writes
  to standard error when it is imported, because Lambda imports it to start the function.
- **The adapter is outside the core** (constitution, principle V). `src/lambda` converts events
  and reads the environment. Every check on a request is made by `McpRequestHandler` in
  `src/transport/http.ts`, once for both of its forms: do not add a check to `src/lambda` that
  the HTTP transport should also make.
- **A rule a function adds is a refusal to start**, tested in `test/lambda/handler.test.ts`: no
  inbound authentication, a description that would be downloaded, a missing hash.
- **`node scripts/lambda-smoke.mjs`** builds the function of `deploy/lambda/` from the checkout
  and runs it in Lambda's own Node.js image, against the pet store mock in the same container,
  with the events of a function URL and of an API Gateway HTTP API. It needs Docker and calls
  nothing outside the machine. The [`Lambda` workflow](.github/workflows/lambda.yml) runs it on
  pull requests that change those files, so it is not a required check. With `--measure <n>` it
  prints how long the function takes to initialize; the figures in `deploy/lambda/README.md` and
  the spec come from it.
- **The events in `test/fixtures/lambda/`** are the examples of the AWS documentation. Replace
  them with events recorded from a deployed function when someone has deployed one.
- **Not checked by a test:** AWS itself. The recipe's page states what was verified and when.

## Dependencies

Keep the runtime dependencies few. Everything under `dependencies` in `package.json` is installed
by every `npx instant-mcp`, so each one adds to what a user has to trust. A pull request that adds
a runtime dependency states the reason in its description: what it is needed for, and why the Node
standard library or a dependency already present will not do. Development tools go in
`devDependencies`.

| Check | What it does |
| --- | --- |
| `npm audit --omit=dev --audit-level=high` | Runs in CI and in the Release workflow's `verify` job. Fails on a known high-severity (or critical) vulnerability in a runtime dependency, so a release cannot ship one. |
| `dependency-review` job in CI | Runs on pull requests. Fails when the pull request adds a dependency, npm package or action, that has a known high-severity vulnerability or a license outside the allowlist in [`ci.yml`](.github/workflows/ci.yml). The allowlist holds licenses that can be combined with Apache-2.0. |
| [`.github/dependabot.yml`](.github/dependabot.yml) | Opens grouped update pull requests every Monday: one for runtime npm dependencies, one for minor and patch updates of development tools, one for GitHub Actions, and one for the digest of the container image's base in the `Dockerfile`. A major version of a development tool gets its own pull request. Security updates arrive separately, when an advisory is published. |

**Install scripts.** CI installs with `npm ci --ignore-scripts`, so no dependency runs code during
the install. No dependency needs its install script: the only package in `package-lock.json` that
has one is `fsevents`, an optional macOS file watcher that Vite (under the test runner) uses, which ships a
prebuilt binary. To list them again:

```sh
node -e 'for (const [k, v] of Object.entries(require("./package-lock.json").packages)) if (v.hasInstallScript) console.log(k)'
```

If an update adds a dependency that does need its install script, record it here and say so in the
pull request.

**Actions.** Every `uses:` line in `.github/workflows/` references a full commit SHA, followed by
the version in a comment (`actions/checkout@<sha> # v7.0.1`). A tag can be moved by the action's
owner; a commit SHA cannot. Dependabot updates the SHA and the comment together. To check:

```sh
grep -rhE '^\s*-?\s*uses:' .github/workflows/ | grep -vE '@[0-9a-f]{40} # v[0-9]'
```

prints nothing.

## Code scanning

[`codeql.yml`](.github/workflows/codeql.yml) runs [CodeQL](https://codeql.github.com/) on every
pull request, on every push to `main`, and every Monday. It analyzes two things with the
`security-extended` query suite: the TypeScript and JavaScript sources, and the workflows in
`.github/workflows/`. Nothing is built or installed, so the job runs no project code.

Results are in the repository's Security tab, under Code scanning. A pull request that introduces a
flagged pattern gets an annotation on the line, in the "Files changed" view. The weekly run exists
because new queries arrive with CodeQL releases: code that has not changed can get a new alert.

When an alert appears:

- **It is real.** Fix it in the pull request that introduced it. For an alert on `main`, fix it in
  a new pull request; if it is exploitable, follow the [security policy](SECURITY.md) and do not
  describe it in a public issue.
- **It is a false positive, or the flagged code is only used in tests.** Dismiss the alert in the
  Security tab with the matching reason and a comment that says why the flagged path cannot be
  reached or is safe. Do not dismiss without a comment: the comment is what the next person reads
  when the same pattern is flagged again.
- **Do not silence a query for the whole repository** to remove one alert. If a query is wrong for
  this codebase in general, say so in a pull request that excludes it in `codeql.yml`.

To list the open alerts on `main`:

```sh
gh api 'repos/AIProductLabs/instant-mcp/code-scanning/alerts?state=open&ref=refs/heads/main' \
  --jq '.[] | [.number, .rule.id, .rule.security_severity_level, .most_recent_instance.location.path] | @tsv'
```

## Releasing

A release is made by merging a pull request. Two workflows do the work:

- [`release-please.yml`](.github/workflows/release-please.yml) runs on every push to `main`. It keeps
  one **release pull request** open, which proposes the next version and the `CHANGELOG.md` section,
  worked out from the [conventional commits](https://www.conventionalcommits.org/) merged since the
  last release (see [Pull request titles](#pull-request-titles)). Merging that pull request creates the version tag and the GitHub Release.
- [`release.yml`](.github/workflows/release.yml) runs when a version tag is created. It publishes to
  npm, completes the release, publishes the container image, attaches the
  [Claude Desktop extension](#claude-desktop-extension), and lists a stable version in the
  [MCP Registry](#mcp-registry):

| Job | What it does |
| --- | --- |
| `verify` | Checks that the tag, `package.json`, `package-lock.json`, `server.json` and `CHANGELOG.md` agree and that the tagged commit is on `main`. Audits the runtime dependencies. Runs lint, typecheck, tests and the packed-tarball smoke test, then packs the tarball. |
| `publish` | Uploads that exact tarball to npm with a [provenance attestation](https://docs.npmjs.com/generating-provenance-statements). Waits for approval in the `npm` environment. Skipped if the version is already on npm. |
| `approval-notice` | While `publish` waits, comments on the merged release pull request with a link to the run and mentions the required reviewers (`scripts/release-approval-notice.mjs`). Posts nothing when the run is not waiting, and once for each run. It cannot fail the release. |
| `github-release` | Attaches the tarball to the GitHub Release. |
| `verify-published` | Waits, for up to 20 minutes, until npm lists the version and serves its tarball (`scripts/wait-for-npm.mjs`). Runs it with `npx`, then installs it into an empty directory and runs the packed-tarball smoke checks against it: the job fails if the published package cannot list its tools over stdio or HTTP. |
| `publish-image` | Builds the [container image](#container-image) from the version on npm, runs it (`scripts/docker-smoke.mjs`), then builds it for `linux/amd64` and `linux/arm64` and pushes it to `ghcr.io/aiproductlabs/instant-mcp` with build provenance and an SBOM. Skipped if the version's image tag already exists. |
| `publish-extension` | Builds the [Claude Desktop extension](#claude-desktop-extension) `instant-mcp.mcpb` from the version on npm, validates its manifest, starts the packed server (`scripts/build-extension.mjs`), and attaches the file to the GitHub Release. A re-run replaces the file. |
| `publish-registry` | Publishes [`server.json`](server.json) to the official [MCP Registry](#mcp-registry), so the listing shows the new version. Runs for a stable version only. Publishes nothing if the registry already lists the version. |

To release:

1. **Before a minor release (X.Y.0), go through the client table.** Open
   [`docs/clients.md`](docs/clients.md) and follow
   [Re-verify before a minor release](docs/clients.md#re-verify-before-a-minor-release): check each
   cell again with the current version of the client, or mark it `Stale`. A patch release does not
   need this. The change to `docs/clients.md` is an ordinary pull request, merged before the
   release pull request.
2. Open the release pull request (titled `chore(main): release X.Y.Z`). Check the version and read
   the changelog section; edit the section in the pull request if an entry is unclear. Check that
   its diff of `README.md` changes the link under "Which version this page describes" to
   `tree/vX.Y.Z/docs`, and that its diff of `server.json` changes both `version` fields to
   `X.Y.Z` (the CI job `check` fails if they differ from `package.json`).
3. Merge it. Release Please tags the merge commit as `vX.Y.Z`.
4. The Release workflow runs `verify` and then waits. Nothing is published until a required
   reviewer of the `npm` environment approves the `publish` job. A few minutes after the merge, a
   comment on the release pull request says that the run is waiting and links to it: open the
   link, choose "Review deployments", select `npm` and approve. See
   [Approving the publish](#approving-the-publish).
5. The workflow then runs `npx instant-mcp@X.Y.Z --version` and the smoke checks against npm,
   and ends by pushing the container image `ghcr.io/aiproductlabs/instant-mcp:X.Y.Z`, attaching
   `instant-mcp.mcpb` to the GitHub Release and, for a stable version, publishing the version to
   the MCP Registry.
6. Open the [npm package page](https://www.npmjs.com/package/instant-mcp) and check that it shows
   the new version's README and that the link to the documentation for version X.Y.Z opens.

Merge the release pull request soon after a `feat:` commit reaches `main`: until then the
documentation on `main` describes a command that npm does not have. See
[Documentation and the released version](#documentation-and-the-released-version).

A published version cannot be replaced. If a release is wrong, fix it and release the next patch
version.

### Approving the publish

Between the tag and the approval, the tag and the GitHub Release exist and the version is not on
npm: `npm install instant-mcp@X.Y.Z` fails. Approve soon after merging. GitHub cancels a run that
nobody approves within 30 days.

A required reviewer is told that the run is waiting in two ways:

- **The comment on the release pull request.** The `approval-notice` job posts it when the
  `publish` job starts to wait. It links to the run and mentions each required reviewer of the
  `npm` environment, so GitHub notifies them as for any mention. For a tag pushed by hand, the
  comment is on the pull request whose merge commit was tagged. If the job could not comment, its
  log and the run's summary show a warning with the same link, and the release is not affected.
- **GitHub's own request to review the deployment.** GitHub sends each required reviewer a
  notification when a job waits in an environment. Each reviewer checks once that they receive
  it: in [notification settings](https://github.com/settings/notifications), notifications for
  GitHub Actions must not be turned off, and the address they go to must be one that is read. In
  GitHub Mobile, turn on the push notification for requests to approve a deployment.

To see what is waiting without opening the Actions tab:

```sh
gh run list --repo AIProductLabs/instant-mcp --workflow release.yml --status waiting
```

### Protections

Five repository settings keep a release from happening by accident or without a person. They are
settings, not files, so only a repository admin can change them (Settings, under Rules and
Environments).

| Protection | What it enforces |
| --- | --- |
| `main` ruleset | Changes reach `main` only through a pull request, merged as a squash, and the pull request cannot be merged until the CI job `check` has passed. Direct pushes, force pushes and deleting the branch are rejected. Nobody is on the bypass list. |
| `code owner review` ruleset | A pull request that changes a path listed in [`.github/CODEOWNERS`](.github/CODEOWNERS) cannot be merged until a code owner has approved it, and a commit pushed after the approval dismisses it. Repository admins are on the bypass list, for pull requests only. |
| `release tags` ruleset | Only repository and organization admins, and the Release App, can create, move or delete a `v*` tag. A `v*` tag pushed by anyone else is rejected, so it cannot start the Release workflow. |
| `release-please` environment | Holds the Release App's private key, and can be used only by a run on `main`. A workflow run on any other branch cannot read the key. |
| `npm` environment | The `publish` job waits until a required reviewer approves it, and the environment can be used only by a run started from a `v*` tag. A workflow run on a branch cannot publish. |

To check the settings: `gh api repos/AIProductLabs/instant-mcp/rulesets` lists the three rulesets
with `"enforcement": "active"`, `gh api repos/AIProductLabs/instant-mcp/environments/npm` lists a
`required_reviewers` rule and a `branch_policy` rule, and
`gh api repos/AIProductLabs/instant-mcp/environments/release-please/deployment-branch-policies`
lists `main` and nothing else.

#### Review of workflows and release scripts

[`.github/CODEOWNERS`](.github/CODEOWNERS) lists the files that decide what runs in CI and what
gets published: the workflows, the release scripts, the `Dockerfile`, `server.json` and
`CODEOWNERS` itself. A change to any of them needs a maintainer, and that is enforced, not only
requested ([#83](https://github.com/AIProductLabs/instant-mcp/issues/83)):

- **A code owner must approve the pull request.** The `code owner review` ruleset blocks the merge
  until then. Other pull requests are not affected and still need no approval.
- **Admins can merge their own.** GitHub does not let the author of a pull request approve it, and
  the project has one code owner, so repository admins are on that ruleset's bypass list, for pull
  requests only. An admin's change to these files still goes through a pull request and still has
  to pass `check`, because the `main` ruleset has no bypass list.
- **The Release App's key is readable on `main` only.** It is a secret of the `release-please`
  environment, not of the repository. Without this, an account with write access could push a
  branch with a workflow that reads the key, with no pull request at all. The App can create `v*`
  tags, so its key is worth as much as the tag ruleset.

What this does not cover: GitHub treats a session that uses an admin's token as that admin. An
automated worker must therefore run under an account that has the write role, not the admin role,
with a token that cannot change workflows (a fine-grained token without the Workflows permission,
or a classic token without the `workflow` scope). A worker that runs with an admin's token is not
held back by any of the settings in this section.

A ruleset that restricts file paths, so that only admins can push changes to these files, was the
alternative. GitHub offers that rule for private and internal repositories only, and this
repository is public.

### Pull request titles

`main` accepts squash merges only, and the squash commit's first line is the pull request title.
Release Please reads that one line, so **the pull request title becomes the changelog entry** and
decides the next version. Write it for a user reading release notes. The commits inside the pull
request are not read.

The title must be a [conventional commit](https://www.conventionalcommits.org/):

```text
<type>(<optional scope>)<optional !>: <subject>
```

`feat: add an init command`, `fix(http): close the socket on SIGTERM`, `feat!: drop Node 20`.

| Title starts with | Changelog section | Version change (before 1.0) |
| --- | --- | --- |
| `feat:` | Added | minor (`0.1.0` to `0.2.0`) |
| `fix:` | Fixed | patch (`0.1.0` to `0.1.1`) |
| `perf:` | Performance | patch |
| `revert:` | Reverted | patch |
| `feat!:`, or any type with `!` | marked as breaking | minor |
| `docs:`, `chore:`, `ci:`, `test:`, `refactor:`, `build:`, `style:` | not listed | none |

- **The types** are the ones under `changelog-sections` in
  [`release-please-config.json`](release-please-config.json), in lower case. A title with any
  other type, or with no type, is left out of the changelog and does not change the version.
- **A breaking change** is marked with `!` before the colon: `feat!: ...`, `fix(config)!: ...`.
- **A revert** opened with GitHub's "Revert" button is titled `Revert "..."`. Change the title to
  `revert: <the original title>`.

The `pr-title` job in [`pr-title.yml`](.github/workflows/pr-title.yml) fails a pull request whose
title is not in this form. It runs [`scripts/pr-title-check.mjs`](scripts/pr-title-check.mjs), and
runs again when the title is edited, without a new push. To run it locally:

```sh
PR_TITLE="feat: add a thing" node scripts/pr-title-check.mjs
```

The release pull request (`chore(main): release X.Y.Z`) and Dependabot's pull requests
(`chore(deps): ...`, `ci(deps): ...`) pass.

### The changelog has no Unreleased section

`CHANGELOG.md` is written by Release Please. **A pull request does not edit it**, and the file has
no `## [Unreleased]` section to add an entry to:

- **The entry of a change is its pull request title**, as above. To word an entry better, edit the
  title before merging.
- **What is merged and not yet released** is the changelog section in the open release pull
  request (`chore(main): release X.Y.Z`). Release Please rewrites it after every merge to `main`.
  That pull request is the one place where a section is edited by hand, just before it is merged.
- **A hand-written `## [Unreleased]` section would be lost**: Release Please inserts each new
  version above the first section it finds, so the entries under the heading would stay below the
  release they belong to and appear in no release notes. The release metadata check
  (`scripts/release-check.mjs`, in the CI job `check`) fails when `CHANGELOG.md` has such a
  heading, and says where the entry goes instead.

### Compatibility

[`docs/compatibility.md`](docs/compatibility.md) is the promise to users: which changes to
configuration fields, CLI commands and flags, tool naming, the log format, the library entry and
the HTTP transport count as breaking before 1.0, and how one is announced. When a pull request
makes such a change:

1. **Mark the title with `!`** (`feat!: ...`, `fix(config)!: ...`). The entry is then listed under
   "⚠ BREAKING CHANGES" and the release is a minor version, never a patch.
2. **Say in the description what a user must change**, in one or two sentences the person who
   merges can type as the `BREAKING CHANGE:` footer (see the next section).
3. **Keep the old form working for one minor version when it can**: accept the old field or flag,
   and have `validate` and `serve` warn on stderr with the name of the replacement. When it
   cannot be kept, say why in the pull request.
4. **Update the documentation in the same pull request**, including the row in
   `docs/compatibility.md` if what is covered changes.

A fix that closes a safety gap may break a setup that relied on the gap, in a patch version; say
so in the title's subject and in the description.

### Footers are typed when merging

The pull request description is **not** copied into the squash commit, so a footer written there
is never seen by Release Please. When a footer is needed, the person who merges types it into the
commit message box of the "Squash and merge" dialog, below the title, after an empty line:

- `Release-As: X.Y.Z` forces the next version.
- `BREAKING CHANGE: <what changed and what to do>` adds an explanation to the changelog. The `!`
  in the title already marks the change as breaking; the footer is for the explanation.

### Releasing by hand

The tag-based path still works and is how pre-releases are made. In a pull request, set the version
with `npm version X.Y.Z --no-git-tag-version`, add a `## [X.Y.Z] - YYYY-MM-DD` section and a
`[X.Y.Z]: <url>` link line to `CHANGELOG.md`, update `.release-please-manifest.json` to the
same version, set both `version` fields in `server.json` to it, set the `instant-mcp` dependency in `deploy/lambda/function/package.json` to it, set `version` and the package version in the server's arguments in `plugin/.claude-plugin/plugin.json` to it, and change the version in the README paragraph under "Which version this page
describes" (once in the sentence, once in the link below it). Merge it, then an admin tags the merge commit and pushes the tag:

```sh
git switch main && git pull
git tag vX.Y.Z
git push origin vX.Y.Z
```

### Pre-releases

A version with a pre-release part, such as `1.3.0-rc.1`, is published under the npm dist-tag `next`
and its GitHub Release is marked as a pre-release. `npx instant-mcp` keeps resolving to the latest
stable version; `npx instant-mcp@next` runs the pre-release. The container image follows the same
rule: a pre-release is tagged with its version and `next`, and `latest` and the minor tag do not
move. A pre-release is not published to the MCP Registry: the `publish-registry` job is skipped,
and the listing keeps showing the latest stable version.

Releases are stable by default: the release pull request proposes a stable version (`0.3.0`, then
`0.3.1` or `0.4.0`). A pre-release is made only when a maintainer asks for one, by typing a
`Release-As: X.Y.Z-rc.N` footer into the squash message of a pull request when merging it (see
[Footers are typed when merging](#footers-are-typed-when-merging)); the open release pull request
is rewritten to that version. After a pre-release, the next release pull request proposes a
pre-release again, so merge a pull request with a `Release-As: X.Y.Z` footer with the stable
version to return to the stable track.

### If a release run fails

- **Before `publish`:** nothing was published. Fix the problem in a pull request. If the fix
  changes the tagged commit, an admin deletes the tag (`git push origin :vX.Y.Z`) and tags the new
  merge commit.
- **In `publish`:** nothing was published. After fixing the npm access problem, re-run the failed
  jobs from the run's page.
- **After `publish`:** the version is on npm. Re-running is safe: `publish` is skipped because the
  version exists, and an existing GitHub Release keeps its notes.
- **`verify-published` fails with `ETARGET` or `E404` just after publishing,** or its step "Wait
  for npm to serve the version" times out: npm has not finished propagating the version. The job
  waits up to 20 minutes for the registry to list the version and serve its tarball. If npm takes
  longer, wait, then re-run the failed jobs.
- **In `publish-image`:** the version is on npm and no image tag was moved unless the step "Build
  for both architectures and push" succeeded. Re-run the failed jobs. If the push is refused with
  `denied` or `403`, see "Container registry" under [One-time setup](#one-time-setup-maintainer).
- **In `publish-extension`:** the version is on npm, and the image and the registry listing are
  not affected. The release has no `instant-mcp.mcpb`, so the README's download link still gives
  the previous version's file. Read the failed step, then re-run the failed jobs.
  - _"Build and run the extension" fails with `is not the package that was pinned`:_ npm served a
    different `@anthropic-ai/mcpb` than the one pinned in `scripts/build-extension.mjs`. Do not
    re-run. Compare `MCPB_INTEGRITY` with `npm view @anthropic-ai/mcpb@<version> dist.integrity`.
  - _It fails on validation or when the packed server is started:_ fix `extension/` in a pull
    request. The file can then be built from that commit for the version that is already on npm,
    and attached by a maintainer:
    `node scripts/build-extension.mjs --package instant-mcp@X.Y.Z --out out` and
    `gh release upload vX.Y.Z out/instant-mcp.mcpb --clobber`.
- **In `publish-registry`:** the version is on npm and the image is not affected. Read the failed
  step, then re-run the failed jobs; a version the registry already lists is not published again.
  - _"Check whether the registry already lists this version" fails with a status other than 200
    or 404:_ the registry did not answer. Wait and re-run.
  - _"Download mcp-publisher" fails on the checksum:_ the archive is not the one that was pinned.
    Do not re-run. Compare `MCP_PUBLISHER_SHA256` in `release.yml` with the release's
    `registry_<version>_checksums.txt`, and fix either in a pull request.
  - _"Log in to the MCP Registry" fails with `invalid audience`:_ the pinned `mcp-publisher` is
    too old for the registry. Raise `MCP_PUBLISHER_VERSION` and `MCP_PUBLISHER_SHA256` in a pull
    request.
  - _"Publish server.json" fails on validation or with a package ownership error:_ the registry
    rejected the file, or the version on npm has no matching `mcpName`. A tag cannot be changed
    after its version is on npm, so fix `server.json` or `package.json` in a pull request and
    list the next release. The npm package and the image of this version are complete; only the
    registry listing stays at the previous version.

  A failure here never needs a rollback: nothing else depends on the listing.

### MCP Registry

Instant MCP is listed in the official [MCP Registry](https://registry.modelcontextprotocol.io) as
`io.github.AIProductLabs/instant-mcp`. The registry stores no code: it stores
[`server.json`](server.json), which says that the server is the npm package `instant-mcp`, run
with `npx` over stdio as `instant-mcp serve --api <url>`, and which arguments and environment
variable a user supplies. MCP clients and directories read the listing from the registry.

- **One description.** `description` in `server.json` is the `description` in `package.json`,
  which is the first sentence of the README with "Instant MCP turns" written as "Turn".
  `scripts/release-check.mjs` and `test/server-json.test.ts` fail when they differ. The registry
  allows at most 100 characters.
- **Only what is tested.** The listing describes `serve --api` over stdio, and
  `test/server-json.test.ts` builds that command line from `server.json` and starts the server
  with it. When an argument is added to `server.json`, add it to that test. Do not list the HTTP
  transport or the container image until a test covers the command line the listing would give.
- **Ownership.** The registry accepts the listing for two reasons, and neither needs an account,
  a token or a secret. The `publish-registry` job logs in with the GitHub OIDC token of its own
  run, which proves the run belongs to a repository of the `AIProductLabs` organization and
  grants the namespace `io.github.AIProductLabs/*`. And the registry reads `mcpName` from the
  version on npm, which must be the `name` in `server.json`; that is why the job runs after
  `verify-published`.
- **Versions.** Release Please sets both `version` fields in `server.json` in the release pull
  request (`extra-files` in [`release-please-config.json`](release-please-config.json)). A
  version in the registry cannot be changed or published twice.
- **Schema.** `server.json` names the schema it follows in `$schema`. A copy of that schema, as
  published, is in `test/fixtures/mcp-registry/`, and `npm test` validates `server.json` against
  it; `mcp-publisher publish` validates it again. To move to a newer schema, download it from
  `https://static.modelcontextprotocol.io/schemas/<date>/server.schema.json` into that directory,
  and change `$schema` in `server.json` and `SCHEMA_FILE` in the test together.
- **The publisher.** The job downloads the registry's `mcp-publisher` at the release named in
  `MCP_PUBLISHER_VERSION` and checks the archive against `MCP_PUBLISHER_SHA256`. Dependabot does
  not update these two values.

To check the file with the registry's own tool, [install `mcp-publisher`][mcp-publisher] and run
`mcp-publisher validate server.json`. To see the listing:

```sh
curl -s 'https://registry.modelcontextprotocol.io/v0.1/servers/io.github.AIProductLabs%2Finstant-mcp/versions/latest'
```

To withdraw a version from the listing, a maintainer runs
`mcp-publisher status --status deprecated --message "<why>" io.github.AIProductLabs/instant-mcp X.Y.Z`
(or `--status deleted`). That needs a login the Release workflow does not have: see
"MCP Registry" under [One-time setup](#one-time-setup-maintainer).

[mcp-publisher]: https://github.com/modelcontextprotocol/registry/blob/main/docs/reference/cli/commands.md

### Claude Desktop extension

`instant-mcp.mcpb` is an [MCP Bundle](https://github.com/modelcontextprotocol/mcpb) (MCPB, the
format of Claude Desktop extensions): a zip file with a manifest, a server entry and the
`instant-mcp` package with its runtime dependencies. Users read about it in
[Install the Claude Desktop extension](docs/how-to/install-in-claude-desktop.md).

- **[`extension/manifest.json`](extension/manifest.json)** declares the settings form (`user_config`:
  the API URL, an optional operations list, and an optional token marked `sensitive`, which the
  client keeps in the operating system's secure store) and how to start the server. Its
  `version` is `0.0.0` in the repository: the build writes the version of the package it
  installed, so the bundle's version is always the version inside. Release Please does not touch
  the file.
- **[`extension/server/`](extension/server)** is the server entry. The client puts each setting in
  an environment variable; `launch.js` turns them into `serve --api=<url>
  [--operations=<list>]` and `INSTANT_MCP_TOKEN`, and `index.js` runs the packed CLI with that.
  A setting left empty must be left out. The packaging tool's own substitution code leaves the
  placeholder (`${user_config.api_token}`) as written when it has no value, so the entry treats
  an empty value and an unfilled placeholder alike. This is why the manifest does not pass the
  settings to `instant-mcp` directly: the placeholder would be sent to the API as its token.
  `test/extension.test.ts` covers the mapping. When a setting is added, add it to the manifest,
  to `launch.js` and to that test.
- **One build path.** [`scripts/build-extension.mjs`](scripts/build-extension.mjs) installs the
  package into the bundle, from npm with `--package instant-mcp@X.Y.Z` (the Release workflow) or
  else from a tarball packed from the checkout (`npm run smoke:extension`, in CI). It validates
  the manifest with `mcpb validate`, packs with `mcpb pack`, unpacks the result and starts its
  server.
- **The packaging tool** is `@anthropic-ai/mcpb`, pinned in the script by version and by the
  integrity hash npm records for it (`MCPB_VERSION`, `MCPB_INTEGRITY`). It is installed into a
  temporary directory with `--ignore-scripts` and is not a dependency of this package, so
  Dependabot does not update the two values, and the tool's own dependencies are not pinned. To
  upgrade, change both; `npm view @anthropic-ai/mcpb@<version> dist.integrity` prints the hash.
- **The manifest format.** `manifest_version` is `0.3`, the current version in the format's
  specification (`MANIFEST.md` in the `mcpb` repository) when this was written. Read that file
  before changing the manifest; do not rely on a remembered format.
- **One file name.** The file is `instant-mcp.mcpb` in every release, so
  `https://github.com/AIProductLabs/instant-mcp/releases/latest/download/instant-mcp.mcpb`, which
  the README links, is the newest stable version. A pre-release also gets the file, on its own
  release page.
- **Not signed.** `mcpb sign` needs a code-signing certificate, which the project does not have.
- **Not checked by a test:** Claude Desktop itself. Installing the file by hand is recorded in
  [`docs/clients.md`](docs/clients.md#the-claude-desktop-extension).

### Claude Code plugin

This repository is a [Claude Code plugin marketplace](https://code.claude.com/docs/en/plugins)
with one plugin. Nothing is published anywhere: Claude Code clones the repository's default
branch when a user runs `claude plugin marketplace add AIProductLabs/instant-mcp`. Users read
about it in [Install the Claude Code plugin](docs/how-to/install-in-claude-code.md).

- **[`.claude-plugin/marketplace.json`](.claude-plugin/marketplace.json)** names the marketplace
  (`instant-mcp`) and lists the plugin with its directory, `./plugin`. The plugin is in a
  directory of its own because Claude Code copies the plugin's directory to its cache, and the
  repository root would copy everything.
- **[`plugin/.claude-plugin/plugin.json`](plugin/.claude-plugin/plugin.json)** declares four
  options (`userConfig`: the API URL, an optional operations list, an optional token marked
  `sensitive`, and an optional server name) and one server, `npx -y instant-mcp@X.Y.Z serve`,
  with the options in `INSTANT_MCP_API`, `INSTANT_MCP_OPERATIONS`, `INSTANT_MCP_TOKEN` and
  `INSTANT_MCP_NAME`. That is `serve`
  configured from the environment, so no file under `src/` belongs to the plugin.
- **Every variable `serve` reads is set.** The ones that are not an option are set to empty
  (`INSTANT_MCP_TRANSPORT` to `stdio`), because the server inherits the environment Claude Code
  was started in, and a variable there must not change what is exposed or where the token goes.
  The test compares the list with `ENV_ONLY_VARIABLES` and `ENV_OVERRIDES` (the base URL and the HTTP timeout and response limit, which the loader applies to any configuration): when `serve` learns a new variable, add
  it to `plugin.json`.
- **An option left empty** reaches the server as an empty string, which `serve` reads as not
  set. This was observed with Claude Code 2.1.341; its documentation does not say it. If a later
  version left the placeholder text in place instead, an API that declares a credential would be
  sent `${user_config.api_token}` as its token, which is not a secret but is wrong: check this
  when re-verifying ([`docs/clients.md`](docs/clients.md#the-claude-code-plugin)).
- **Versions.** The plugin's `version` and the package version in the server's arguments are the
  version in `package.json`. Release Please sets both in the release pull request (`extra-files`
  in [`release-please-config.json`](release-please-config.json)), and
  `test/claude-code-plugin.test.ts` fails when either differs. The release pull request is merged
  before the version is on npm, so for the few minutes the Release workflow takes, a new install
  from `main` names a version `npx` cannot find yet. The marketplace entry states no version:
  Claude Code uses the one in `plugin.json`.
- **One description.** The marketplace's and the plugin's `description` are the `description` in
  `package.json`; the test fails when they differ.
- **Check with the client.** `claude plugin validate . --strict` and
  `claude plugin validate plugin --strict` are Claude Code's own checks of the two files. Run
  them after changing either; CI does not, because Claude Code is not a dependency of this
  package. Read the current plugin documentation first: the format changes.
- **Not checked by a test:** Claude Code itself. What was checked by hand is recorded in
  [`docs/clients.md`](docs/clients.md#the-claude-code-plugin).

### Container image

The image is `ghcr.io/aiproductlabs/instant-mcp`; users read about it in
[Run with Docker](docs/how-to/run-with-docker.md).

- **One build path.** The [`Dockerfile`](Dockerfile) does not compile the source. It runs
  `npm install instant-mcp@<version>` in a first stage and copies the result onto the official
  Node.js LTS slim image, whose digest is pinned (Dependabot moves it). The build fails if the
  installed version is not the one asked for, so the label `org.opencontainers.image.version`
  always matches the package inside.
- **Two architectures, no emulation.** The install stage runs on the build machine's own
  architecture, and nothing runs in the final stage. This works because the package and its
  dependencies are plain JavaScript; the build fails if a dependency ships a compiled add-on
  (a `.node` file), which is the signal to install per architecture instead.
- **Tags.** `X.Y.Z` always. A stable version also moves `X.Y` and `latest`; a pre-release moves
  `next` only. A version's image is pushed once: if the tag `X.Y.Z` exists, a re-run pushes
  nothing, so re-running an old release cannot move `latest` back.
- **Attestations.** The push attaches BuildKit's build provenance (`mode=max`) and an SBOM to
  each architecture's image.

To test the image with code that is not released, pack it and build from the tarball, which is
what the [`Docker` workflow](.github/workflows/docker.yml) does on pull requests:

```sh
npm pack
docker build \
  --build-arg INSTANT_MCP_VERSION=X.Y.Z \
  --build-arg INSTANT_MCP_PACKAGE=/context/instant-mcp-X.Y.Z.tgz \
  -t instant-mcp:dev .
node scripts/docker-smoke.mjs instant-mcp:dev --version X.Y.Z
```

`X.Y.Z` is the version in `package.json`. [`.dockerignore`](.dockerignore) keeps everything but
that tarball out of the build. `scripts/docker-smoke.mjs` checks the version label and the
non-root user, that the container exits with the reason when the configuration has no
`server.auth`, that [`examples/docker/compose.yaml`](examples/docker/compose.yaml) comes up
healthy and answers `/healthz`, `tools/list` and a call to `listPets` (with the token, and `401`
without), and that `docker run -i` serves over stdio. It needs Docker with Compose and calls
nothing outside the machine. The `Docker` workflow runs only on pull requests that change one of
those files, so it is not a required check.

### One-time setup (maintainer)

**Release App.** Release Please needs a GitHub App, because pull requests and tags created with
the built-in workflow token do not start other workflows: CI would not run on the release pull
request, and the tag would not start the Release workflow.

1. Create a GitHub App owned by the organization, with repository permissions Contents (read and
   write), Pull requests (read and write) and Issues (read and write), no webhook, and installable
   only on this account. Install it on this repository only.
2. Store the App's client ID in the repository variable `RELEASE_APP_CLIENT_ID`.
3. Generate a private key for the App and store it as the secret `RELEASE_APP_PRIVATE_KEY` of the
   `release-please` environment (see below), not as a repository secret:
   `gh secret set RELEASE_APP_PRIVATE_KEY --env release-please < key.pem`. A repository secret with
   that name must not exist, because a workflow on any branch could read it:
   `gh secret list` must not print it.
4. Add the App to the bypass list of the `release tags` ruleset, so it can create `v*` tags.

Until the variable is set, `release-please.yml` does nothing.

**npm access.** The `publish` job works with either of these. Trusted publishing is preferred
because the repository then stores no npm credential.

- _Trusted publishing (OIDC)._ On npmjs.com, in the settings of the `instant-mcp` package, add a
  trusted publisher: GitHub Actions, organization or user `AIProductLabs`, repository
  `instant-mcp`, workflow filename `release.yml`, environment `npm`. Then delete the `NPM_TOKEN`
  secret if one exists.
- _Access token._ Store a granular npm access token in the `NPM_TOKEN` repository secret. It needs
  read and write access to `instant-mcp`, must be allowed to bypass two-factor authentication, and
  must not be restricted to IP addresses, because GitHub-hosted runners do not have fixed
  addresses. Set an expiry and replace the secret before it expires.

**Placeholder version on npm.** Setting up the package on npm published the placeholder version
`0.0.0-stage`. A version cannot be removed from npm after 72 hours, so it is deprecated instead:
npm then prints the message when someone installs it. A package owner runs this once, logged in to
npm:

```sh
npm deprecate instant-mcp@0.0.0-stage "Placeholder from setting up the package, not a release. Install instant-mcp@latest."
npm view instant-mcp@0.0.0-stage deprecated   # prints the message
```

**Container registry.** The `publish-image` job pushes with the workflow's own token
(`packages: write`); there is no secret to store.

1. The first release after the job was added creates the package `instant-mcp` under the
   organization's Packages. If that push is refused, check that the organization lets members
   create packages (organization Settings, Packages).
2. A new package is private. Make it public once: open the package, Package settings, Change
   visibility, Public. Until then `docker pull` needs a login.
3. On the same page, under "Manage Actions access", check that this repository has the Write
   role. The image's `org.opencontainers.image.source` label links the package to the repository,
   which normally grants it.

**MCP Registry.** The `publish-registry` job needs no account, token or secret: it logs in with
the GitHub OIDC token of its own run. Two things are for a person:

1. Before the first listing, read the registry's
   [terms of service](https://modelcontextprotocol.io/registry/terms-of-service) and
   [moderation policy](https://modelcontextprotocol.io/registry/moderation-policy). Publishing a
   listing is done on behalf of the organization; the workflow cannot accept terms for it.
2. Changing a published version's status (deprecating or deleting it) is done by hand, by an
   **Owner** of the `AIProductLabs` organization, with `mcp-publisher login github --token <PAT>`
   and a token that can read the organization's members (classic: `read:org`). The interactive
   `mcp-publisher login github` grants a personal namespace only.

The first version listed is the first release whose package on npm has `mcpName`. Earlier
versions cannot be listed, because the registry reads `mcpName` from the version on npm.

**Dependency graph.** The `dependency-review` job in CI reads the repository's dependency graph.
Turn it on in Settings, Advanced Security, Dependency graph. While it is off, the job fails with
`Forbidden` on every pull request. To make the job block a merge, add `dependency-review` to the
required status checks of the `main` ruleset.

**Code scanning merge protection.** The CodeQL workflow reports alerts but does not by itself
stop a merge. To make a new high-severity alert block one, edit the `main` ruleset and add the rule
"Require code scanning results": tool `CodeQL`, security alerts `High or higher`, alerts `Errors`.
A pull request then cannot be merged while it introduces such an alert, or while its CodeQL
analysis is missing. Do this once `main` has an analysis with no open high-severity alert,
otherwise every pull request is blocked. Leave "Default setup" for CodeQL off in Settings, Advanced
Security: it cannot run alongside the workflow.

**Pull request title check.** The `pr-title` job reports on every pull request, but it blocks a
merge only once it is a required status check of the `main` ruleset. An admin adds it with:

```sh
repo=AIProductLabs/instant-mcp
id=$(gh api "repos/$repo/rulesets" --jq '.[] | select(.name == "main") | .id')
# The ruleset's rules, with `pr-title` added to the required status checks.
# 15368 is the GitHub Actions app: only a workflow run can report the check.
gh api "repos/$repo/rulesets/$id" --jq '{rules: [.rules[]
  | if .type == "required_status_checks"
    then .parameters.required_status_checks |=
      (map(select(.context != "pr-title")) + [{context: "pr-title", integration_id: 15368}])
    else . end]}' > main-rules.json
gh api --method PUT "repos/$repo/rulesets/$id" --input main-rules.json
# Prints "check" and "pr-title".
gh api "repos/$repo/rulesets/$id" \
  --jq '.rules[] | select(.type == "required_status_checks") | .parameters.required_status_checks[].context'
```

Do this after the workflow is on `main`. A pull request opened before then has no `pr-title`
result until its title is edited or a commit is pushed to it.

**Rulesets and environments.** These are the settings described under
[Protections](#protections). To set them up again in the repository's Settings:

- _`main` ruleset_ (Rules, Rulesets; target: the default branch; enforcement: active). Rules:
  restrict deletions, block force pushes, require a pull request before merging with squash as the
  only allowed merge method, and require the status checks `check` and `pr-title`. Leave the bypass
  list empty.
- _`release tags` ruleset_ (target: tags matching `v*`; enforcement: active). Rules: restrict
  creations, restrict updates and restrict deletions. Bypass list: the repository admin role,
  organization admins and the Release App.
- _`npm` environment_ (Environments). Add at least one required reviewer. Under deployment
  branches and tags, choose selected branches and tags and add the tag rule `v*` only.
- _`release-please` environment_ (Environments). No required reviewers, because Release Please
  runs on every push to `main`. Under deployment branches and tags, choose selected branches and
  tags and add the branch rule `main` only. Add the secret `RELEASE_APP_PRIVATE_KEY`.
- _`code owner review` ruleset_ (target: the default branch; enforcement: active). One rule:
  require a pull request before merging, with "Require review from Code Owners" and "Dismiss stale
  pull request approvals when new commits are pushed" on, zero required approvals, and squash as
  the only allowed merge method. Bypass list: the repository admin role, "for pull requests only".
  It is a ruleset of its own so that the `main` ruleset keeps an empty bypass list. An admin
  creates it with:

  ```sh
  # Role 5 is the repository admin role.
  gh api --method POST repos/AIProductLabs/instant-mcp/rulesets --input - <<'JSON'
  {
    "name": "code owner review",
    "target": "branch",
    "enforcement": "active",
    "conditions": { "ref_name": { "include": ["~DEFAULT_BRANCH"], "exclude": [] } },
    "bypass_actors": [
      { "actor_id": 5, "actor_type": "RepositoryRole", "bypass_mode": "pull_request" }
    ],
    "rules": [
      {
        "type": "pull_request",
        "parameters": {
          "allowed_merge_methods": ["squash"],
          "dismiss_stale_reviews_on_push": true,
          "require_code_owner_review": true,
          "require_last_push_approval": false,
          "required_approving_review_count": 0,
          "required_review_thread_resolution": false
        }
      }
    ]
  }
  JSON
  ```

  To check it, open a pull request that edits `.github/workflows/release.yml` from an account
  with the write role. Once `check` has passed, `gh pr view <number> --json mergeStateStatus`
  must print `BLOCKED` until a code owner approves.
