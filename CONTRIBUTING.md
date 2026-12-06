# Contributing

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

Releases are published to npm by [`.github/workflows/release.yml`](.github/workflows/release.yml)
when a version tag is pushed. The workflow has four jobs:

| Job | What it does |
| --- | --- |
| `verify` | Checks that the tag, `package.json`, `package-lock.json` and `CHANGELOG.md` agree and that the tagged commit is on `main`. Runs lint, typecheck, tests and the packed-tarball smoke test, then packs the tarball. |
| `publish` | Uploads that exact tarball to npm with a [provenance attestation](https://docs.npmjs.com/generating-provenance-statements). Skipped if the version is already on npm. |
| `github-release` | Creates the GitHub Release for the tag, with the version's `CHANGELOG.md` section as the notes and the tarball attached. |
| `verify-published` | Waits for the version to appear on npm, then runs it with `npx`. |

To release version `X.Y.Z`:

1. In a pull request, set the version with `npm version X.Y.Z --no-git-tag-version` (it updates
   `package.json` and `package-lock.json`). In `CHANGELOG.md`, put the entries under a
   `## [X.Y.Z] - YYYY-MM-DD` heading with the release date, and add the `[X.Y.Z]: <url>` link line
   at the bottom. Merge it. CI runs `node scripts/release-check.mjs` on every pull request, so a
   version without a changelog section fails there.
2. Tag the merge commit on `main` and push the tag:

   ```sh
   git switch main && git pull
   git tag vX.Y.Z
   git push origin vX.Y.Z
   ```

3. Watch the Release workflow. Nothing is published unless every check in `verify` passes.
4. The workflow ends by running `npx instant-mcp@X.Y.Z --version`. Check that the package page on
   npmjs.com shows the provenance attestation.

A published version cannot be replaced. If a release is wrong, fix it and release the next patch
version.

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
