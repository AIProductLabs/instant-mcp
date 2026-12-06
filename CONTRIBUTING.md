# Contributing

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

## Checks

```sh
npm ci
npm run lint
npm run typecheck
npm test
npm run smoke:pack
```

`npm run smoke:pack` builds, packs the package, installs the tarball into an empty temporary
directory, and runs the installed `instant-mcp` (`--help`, `--version`, and `validate` against
`examples/nws`). It also fails if the tarball contains anything other than `dist/`, `README.md`,
`LICENSE`, and `package.json`. CI runs the same checks.

## Releasing

A release is made by merging a pull request. Two workflows do the work:

- [`release-please.yml`](.github/workflows/release-please.yml) runs on every push to `main`. It keeps
  one **release pull request** open, which proposes the next version and the `CHANGELOG.md` section,
  worked out from the [conventional commits](https://www.conventionalcommits.org/) merged since the
  last release. Merging that pull request creates the version tag and the GitHub Release.
- [`release.yml`](.github/workflows/release.yml) runs when a version tag is created. It publishes to
  npm and completes the release:

| Job | What it does |
| --- | --- |
| `verify` | Checks that the tag, `package.json`, `package-lock.json` and `CHANGELOG.md` agree and that the tagged commit is on `main`. Runs lint, typecheck, tests and the packed-tarball smoke test, then packs the tarball. |
| `publish` | Uploads that exact tarball to npm with a [provenance attestation](https://docs.npmjs.com/generating-provenance-statements). Waits for approval in the `npm` environment. Skipped if the version is already on npm. |
| `github-release` | Attaches the tarball to the GitHub Release. |
| `verify-published` | Waits for the version to appear on npm, then runs it with `npx`. |

To release:

1. Open the release pull request (titled `chore(main): release X.Y.Z`). Check the version and read
   the changelog section; edit the section in the pull request if an entry is unclear.
2. Merge it. Release Please tags the merge commit as `vX.Y.Z`.
3. Approve the `publish` job when the Release workflow asks (Actions, the run, "Review deployments").
4. The workflow ends by running `npx instant-mcp@X.Y.Z --version`.

A published version cannot be replaced. If a release is wrong, fix it and release the next patch
version.

### How commits become a version

Commit messages decide the next version and what the changelog says, so write the subject for a
user reading release notes.

| Commit type | Changelog section | Version change (before 1.0) |
| --- | --- | --- |
| `feat:` | Added | minor (`0.1.0` to `0.2.0`) |
| `fix:` | Fixed | patch (`0.1.0` to `0.1.1`) |
| `perf:` | Performance | patch |
| `feat!:` or a `BREAKING CHANGE:` footer | marked as breaking | minor |
| `docs:`, `chore:`, `ci:`, `test:`, `refactor:`, `build:` | not listed | none |

To force a version, add a `Release-As: X.Y.Z` footer to a commit on `main`.

### Releasing by hand

The tag-based path still works and is how pre-releases are made. In a pull request, set the version
with `npm version X.Y.Z --no-git-tag-version`, add a `## [X.Y.Z] - YYYY-MM-DD` section and a
`[X.Y.Z]: <url>` link line to `CHANGELOG.md`, and update `.release-please-manifest.json` to the
same version. Merge it, then an admin tags the merge commit and pushes the tag:

```sh
git switch main && git pull
git tag vX.Y.Z
git push origin vX.Y.Z
```

### Pre-releases

A version with a pre-release part, such as `1.3.0-rc.1`, is published under the npm dist-tag `next`
and its GitHub Release is marked as a pre-release. `npx instant-mcp` keeps resolving to the latest
stable version; `npx instant-mcp@next` runs the pre-release.

### If a release run fails

- **Before `publish`:** nothing was published. Fix the problem in a pull request. If the fix
  changes the tagged commit, delete the tag (`git push origin :vX.Y.Z`), then tag the new merge
  commit.
- **In `publish`:** nothing was published. After fixing the npm access problem, re-run the failed
  jobs from the run's page.
- **After `publish`:** the version is on npm. Re-running is safe: `publish` is skipped because the
  version exists, and an existing GitHub Release is left unchanged.

### One-time setup (maintainer)

**Release App.** Release Please needs a GitHub App, because pull requests and tags created with
the built-in workflow token do not start other workflows: CI would not run on the release pull
request, and the tag would not start the Release workflow.

1. Create a GitHub App owned by the organization, with repository permissions Contents (read and
   write), Pull requests (read and write) and Issues (read and write), no webhook, and installable
   only on this account. Install it on this repository only.
2. Store the App's client ID in the repository variable `RELEASE_APP_CLIENT_ID` and a generated
   private key in the repository secret `RELEASE_APP_PRIVATE_KEY`.
3. Add the App to the bypass list of the `release tags` ruleset, so it can create `v*` tags.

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

**Approval before publishing (optional).** The `publish` job runs in the `npm` environment. To
require a person to approve each publish, add required reviewers to that environment in the
repository's Settings, under Environments.
