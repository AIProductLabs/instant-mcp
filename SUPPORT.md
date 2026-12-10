# Support

Instant MCP is open source and maintained by a small team on a best-effort basis. There is no
paid support and no guaranteed response time. We read every issue.

## Where to go

| You have | Go to |
| --- | --- |
| An error message, or a server that does not start | [Fix common errors](docs/how-to/fix-common-errors.md), then [Read the logs](docs/how-to/read-the-logs.md) |
| A question about how to do something | The [how-to guides](docs/how-to/README.md) and the [configuration reference](docs/configuration.md). If the answer is not there, [open an issue](https://github.com/AIProductLabs/instant-mcp/issues/new/choose) and choose "Open a blank issue" (the `question` label is for these): a question the documentation does not answer is a gap in the documentation. |
| A bug | The "Bug report" form on the [new issue page](https://github.com/AIProductLabs/instant-mcp/issues/new/choose) |
| An OpenAPI or Swagger description that does not load | The form "An API description that does not load" on the same page |
| An idea | The "Feature request" form, after a look at the [roadmap](docs/roadmap.md) |
| A suspected vulnerability | The private form in the [security policy](SECURITY.md). Never a public issue. |
| A report about someone's conduct | The contact in the [code of conduct](CODE_OF_CONDUCT.md) |

GitHub Discussions is not turned on for this repository, so questions go to issues.

## What helps us answer

- The output of `instant-mcp --version`. Only the latest release is supported: check that the
  problem is still there in it (`npx instant-mcp@latest --version`).
- Your configuration and the log line, with tokens, internal host names and customer data
  removed. Issues are public.
- The smallest case that shows the problem: one operation, one command.

## What to expect

- Before 1.0, a fix is released in a new version. Earlier versions are not patched.
- What may change between versions, and how a change is announced, is in the
  [compatibility policy](docs/compatibility.md).
- A pull request is welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first, and for anything larger
  than a fix, open an issue before you write the code.
