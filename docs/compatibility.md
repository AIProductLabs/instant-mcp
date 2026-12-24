# Compatibility: what may change between versions

Instant MCP follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html). Before 1.0 that means: a **patch** version (0.6.0 to 0.6.1) only fixes, and a **minor** version (0.6.0 to 0.7.0) may contain a breaking change. This page says what counts as one, and how you find out before it reaches you.

## What you can rely on

A change to any of these, such that something that worked stops working or means something else, is a breaking change. It is made only in a minor version and is announced as described [below](#how-a-breaking-change-is-announced).

| Surface | What is covered | What is not |
| --- | --- | --- |
| **Configuration fields** | Every field in the [configuration reference](configuration.md) and in [`schema/instant-mcp.v1.schema.json`](../schema/instant-mcp.v1.schema.json): its name, its type, its default and its meaning. A configuration that loads keeps loading and exposes the same tools. The same holds for the `INSTANT_MCP_*` environment variables. | A new optional field or variable. The wording of an error. |
| **CLI commands and flags** | The name of each command and flag, what it does, its default, and the exit status: 0 for success, 1 for a failure, 2 for wrong arguments. With `--json`, the document described in [JSON output](json-output.md) and in [`schema/cli-output.v1.schema.json`](../schema/cli-output.v1.schema.json), including every error and warning `code`. | The text a command prints for a person, which may change in any release. A new command, flag, field or `code`. |
| **Tool naming** | How an operationId becomes a tool name (see [the rule](configuration.md)), the id made for an operation that has none (see [the rule](configuration.md#operations-without-an-operationid)): the same method and path give the same id in every version, and the names of the three tools of `tools.mode: search`. Clients save permissions and agents save instructions by tool name, so a renamed tool is a broken setup. | A made id when the API description changes the operation's path or gives it an operationId of its own. A tool's description and the order of the list. The input schema follows the API description: when the API changes, so does the tool. |
| **Log format** | The JSON line `serve` writes for each tool call (see [Read the logs](how-to/read-the-logs.md)): the name, type and meaning of each field. `instant-mcp stats` and your own log processing read it. | A new field: read the line as JSON and ignore fields you do not know. The start line and the warnings, which are text for a person. |
| **Library entry** | The names exported by `import ... from "instant-mcp"`, listed in [Use Instant MCP from another program](library.md). | Any path inside the package. None resolves. |
| **HTTP transport** | The paths `/mcp` and `/healthz`, and the status codes the [configuration reference](configuration.md) states for them. | Headers and body text not stated there. |
| **Platform** | The minimum Node.js version in `engines` of `package.json`. Raising it is a breaking change. | Support for a Node.js version that has reached its end of life is dropped in a minor version, announced the same way. |

Two exceptions:

- **A security fix may break a setup that depended on the unsafe behavior**, in a patch version. A request that should have been refused is refused from then on. The release notes say so.
- **What is marked "Preview"** in the table [What works today and what is planned](../README.md#what-works-today-and-what-is-planned) may change in any version until the mark is removed.

The MCP protocol itself is implemented by the official SDK. Which protocol revisions a version speaks can widen in any release; dropping one is a breaking change.

## How a breaking change is announced

- **In the changelog and the release notes.** The section of the version in [`CHANGELOG.md`](../CHANGELOG.md), which is also the text of the [GitHub Release](https://github.com/AIProductLabs/instant-mcp/releases), begins with a list headed "⚠ BREAKING CHANGES". Each entry says what changed and what to do.
- **In the version number.** Before 1.0 a breaking change raises the minor version and never arrives in a patch version, apart from the security exception above. From 1.0 on it will raise the major version.
- **With a warning first, when the old form can keep working.** A renamed field or flag is accepted under its old name for at least one minor version, and `validate` and `serve` print a warning on stderr that names the replacement. When the old form cannot be kept (the two meanings conflict, or keeping it would be unsafe), the change is made at once and the changelog says why.
- **At startup, not in the middle of a call.** A configuration that a new version no longer accepts stops `validate` and `serve` with an error that names the field. It is not loaded with a guessed meaning.

## How to protect a deployment

- **Pin the version** wherever a client or a host starts the server: `npx instant-mcp@0.6.0`, not `npx instant-mcp`, which takes the latest release each time its cache is empty. For the container image, use the version tag, not `latest`.
- **In `package.json`, `^0.6.0` already means patch versions only** while the major version is 0, so a breaking change does not arrive with `npm update`.
- **Before you raise the minor version**, read the "⚠ BREAKING CHANGES" of every version in between, then run `instant-mcp validate` with the new version in CI or by hand: it loads everything `serve` would load and calls nothing.

## After 1.0

From 1.0 on, a breaking change to anything in the table needs a new major version, and the configuration format changes only with a new `version` number in the file, with its own schema file next to the present one.

For maintainers: how a pull request is marked as breaking is in [CONTRIBUTING.md](../CONTRIBUTING.md#compatibility).
