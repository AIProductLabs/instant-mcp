# Implementation Plan: Official container image, published on release

**Branch**: `fv/36-work` | **Date**: 2026-12-06 | **Spec**: [spec.md](spec.md)

## Summary

A `Dockerfile`, a Compose example, a smoke-test script, one new workflow, one new job in the
Release workflow, and documentation. No file under `src/` changes.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Not affected. The image runs the same CLI with a mounted configuration. |
| II. Fixed, validated upstream destinations | Compliant. The example sets `allowPrivateNetwork: true` because its API is another container, and says so; nothing is relaxed by default. |
| III. Secrets out of config, logs, output | Compliant. Tokens are passed as environment variables. The smoke test checks that the server token is not in the container logs. |
| IV. Small internal interfaces | Not affected. |
| V. Portable core | This is the "self-hosted OCI container" form of the same runtime and the same configuration schema. |
| VI. Safety boundaries are tested | The refusal to listen without inbound authentication is tested in the container, as well as in the unit tests that already cover it. |

No deviations.

## Design decisions

- **Install, do not build.** A first stage runs `npm install instant-mcp@<version>` with
  `--omit=dev --ignore-scripts`; the final stage is the base image plus those files. The build
  argument `INSTANT_MCP_VERSION` is required. `INSTANT_MCP_PACKAGE` (default
  `instant-mcp@<version>`) lets CI install a tarball made by `npm pack` from the build context,
  which is still the npm package, not a second build path. `.dockerignore` lets only that tarball
  into the context.
- **The version label cannot be wrong.** The install stage compares the installed
  `package.json` version with `INSTANT_MCP_VERSION` and fails if they differ.
- **Both architectures without emulation.** The install stage runs on `$BUILDPLATFORM`, and the
  final stage has no `RUN`. That is only correct while every installed file is plain JavaScript,
  so the build fails if `node_modules` contains a `.node` file.
- **Base image.** `node:24-slim`, the version the Release workflow tests and packs with, pinned by
  digest. Dependabot's `docker` ecosystem moves the digest. npm stays in the image because
  removing it needs a `RUN` in the final stage; the issue asks for nothing beyond the base, not
  for less.
- **User.** `USER 1000:1000`, the base image's `node` user, by number so that a platform that
  requires a non-root image can check it.
- **Entry point.** `ENTRYPOINT ["instant-mcp"]` (the package's bin, on `PATH`), so Node.js is
  process 1 and receives SIGTERM directly; `serve` already stops cleanly on it. `WORKDIR /config`
  so relative `--config` paths work.
- **Health check.** `node -e "fetch(...)"` against `127.0.0.1:${PORT:-3000}/healthz`. It follows
  `PORT`, not `server.port` in the file, which the guide says. `--start-interval=1s` makes the
  container healthy about a second after start on engines that support it.
- **Publishing with the Docker CLI.** `docker buildx build --push` with
  `--provenance=mode=max --sbom=true`, after `docker/setup-buildx-action` and
  `docker/login-action` (both pinned to commit SHAs). The floating tag is the npm dist-tag that
  `release-check.mjs` already computes (`latest` or `next`); a stable version also gets its minor
  tag. The job first builds for the runner's architecture, loads the image and runs
  `scripts/docker-smoke.mjs`; the push reuses those layers.
- **Pushed once.** If `<image>:<version>` exists the job pushes nothing. Without this, re-running
  an old release would move `latest` back. The last step checks that both architectures are in
  the registry and that a pre-release did not become `latest`.
- **One smoke test for pull requests and releases.** `scripts/docker-smoke.mjs <image>` checks
  the label and the user, the exit without `server.auth`, the Compose example (health,
  `/healthz`, `401` without the token, `tools/list`, `tools/call listPets`, no token in the
  logs), and stdio. It reuses the JSON-RPC helpers of `scripts/smoke-lib.mjs`. Host port `0`
  lets Docker choose a free port.
- **The Compose example is the tool-call test.** `examples/docker/compose.yaml` runs the image
  beside `examples/petstore/mock-api.mjs` in a Node.js container. The mock gained a `HOST`
  variable (default `127.0.0.1`, unchanged) so that it can listen inside a container. The API has
  no published port.
- **The `Docker` workflow has a path filter**, so it cannot be a required check; the `check` job
  stays the gate. `test/examples.test.ts` validates the example configuration in every run.

## Not done here

- **Starting with no configuration file.** The issue's "works without one" and its acceptance
  line "`docker run` with only environment variables" depend on issue #35, which is open. The
  default command names `/config/instant-mcp.yaml`; #35 will need to change the default command
  when `--config` becomes optional. The guide says a configuration is required and links #35.
- **Making the GHCR package public and confirming the image name** are the maintainer's, as the
  issue says. The steps are under "One-time setup" in `CONTRIBUTING.md`.

## Not verified here

- The `publish-image` job runs only on a version tag. Its build commands were run locally without
  `--push`: the two-architecture build with provenance and an SBOM succeeds and yields a
  `linux/amd64` and a `linux/arm64` image, and the registry check's `jq` filters were run against
  a public multi-architecture image. The push, the login and the tag logic in the workflow first
  run on the next release.
- The `linux/arm64` image was built but not run: the machine has no arm64 emulation.
- The image built from npm (`instant-mcp@0.3.0`) was built and reports its version; the smoke
  test ran against the image built from this branch's tarball.
