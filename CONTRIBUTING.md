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
when a version tag is pushed. The workflow authenticates with
[npm trusted publishing](https://docs.npmjs.com/trusted-publishers) (OIDC), so the repository
stores no npm token, and the package is published with a provenance attestation.

To release version `X.Y.Z`:

1. In a pull request, set the version with `npm version X.Y.Z --no-git-tag-version` (it updates
   `package.json` and `package-lock.json`), and in `CHANGELOG.md` move the entries under a
   `## [X.Y.Z] - YYYY-MM-DD` heading with the release date. Merge it.
2. Tag the merge commit on `main` and push the tag:

   ```sh
   git switch main && git pull
   git tag vX.Y.Z
   git push origin vX.Y.Z
   ```

3. Watch the Release workflow. It fails before publishing if the tag is not `v` followed by the
   version in `package.json`, or if lint, typecheck, tests, the build, or the packed-tarball smoke
   test fail.
4. Check that `npx instant-mcp@X.Y.Z --version` prints `X.Y.Z` and that the package page on
   npmjs.com shows the provenance attestation.

A published version cannot be replaced. If a release is wrong, fix it and release the next patch
version.

### One-time setup (maintainer)

The trusted publisher is configured on npmjs.com, in the settings of the `instant-mcp` package, by
an owner of the package:

- Publisher: GitHub Actions
- Organization or user: `AIProductLabs`
- Repository: `instant-mcp`
- Workflow filename: `release.yml`
- Environment: leave empty

At the time of writing, npm lets you add a trusted publisher only to a package that already
exists, so the name has to be published once by hand before the workflow can publish. Check the
[npm documentation](https://docs.npmjs.com/trusted-publishers) for the current procedure. If the
first version is published by hand, it has no provenance attestation; the first version published
by the workflow does.
