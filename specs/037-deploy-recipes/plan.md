# Implementation Plan: Deploy recipes for quick-start hosts (Fly.io first)

**Branch**: `fv/37-work` | **Date**: 2026-12-08 | **Spec**: [spec.md](spec.md)

## Summary

A `fly.toml` and its README under `deploy/fly/`, a host-independent page `docs/deploy.md`, a test
of what the file promises, and links from the pages a reader arrives at. No file under `src/`
changes.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Compliant. The recipe names three read operations; variables cannot enable a write. Both pages say that whoever can change the variables controls what is exposed. |
| II. Fixed, validated upstream destinations | Compliant. The API is a public address; `INSTANT_MCP_ALLOW_PRIVATE_NETWORK` is not set. The recipe has a step for pinning the description hash. |
| III. Secrets out of config, logs, output | Compliant. The token and the API credential are set with `fly secrets set`; a test fails if `fly.toml` names either. |
| IV. Small internal interfaces | Not affected. |
| V. Portable core | The same image and the same variables on a host. `docs/deploy.md` has a table that translates the recipe to any container host. |
| VI. Safety boundaries are tested | The refusal to listen without inbound authentication was observed in the image with the recipe's variables, and is the first row of the recipe's troubleshooting table. |

No deviations.

## Design decisions

- **Environment only, no mounted file.** Fly.io can write a file into a Machine, but variables are
  what issue #35 added for hosts, and the same recipe then translates to hosts that cannot mount
  a file. A write operation needs a file; the pages say so and link to the Docker guide.
- **`[processes] app = "serve"`** replaces the image's default command, which names
  `/config/instant-mcp.yaml`. The entry point stays `instant-mcp`.
- **No `app` line.** App names are shared by all of Fly.io, so a committed name would be taken.
  The commands pass `--app "$APP"`, and the file is used unchanged.
- **`fly apps create` and `fly deploy`, not `fly launch`.** `launch` asks questions and may
  rewrite `fly.toml`; the two commands do one thing each, and a secret set between them is kept
  for the first deploy, so the first Machine starts with authentication.
- **`PORT = "3000"` is written out** although it is the default, so that it sits next to
  `internal_port` and a test can compare them.
- **The hash is not committed.** The weather API republishes its description from time to time; a
  committed hash would make a clean deploy fail on a day the recipe's author cannot predict. The
  line is in the file as a comment, and step 5 fills it from the reader's own log.
- **The image version is not moved by Release Please.** The recipe states the version it was
  verified with. Moving it automatically would state a verification that did not happen
  (FR-007).
- **One Machine, the smallest.** `shared-cpu-1x` with 256 MB; the server used about 55 MB at idle
  under Docker. `--ha=false` because a second Machine adds nothing for a quick start.
- **A test without a TOML dependency.** `test/deploy.test.ts` reads the subset of TOML the file
  uses and fails on a line it cannot read. It passes the `[env]` table through `readServeEnv`,
  the function `serve` uses, and compares the allowlist with `examples/nws`.

## Not done here

- **A second recipe.** The issue says to add only what the author has deployed and tested. No
  host was available to this change, so none is added; `docs/deploy.md` has the table to
  translate the recipe and names the candidates.

## Not verified here

- **Nothing was run on Fly.io.** The worker had no Fly.io account and no `flyctl`. The issue lists
  this under "Needs the maintainer". The three acceptance lines of the issue are therefore open
  until someone follows `deploy/fly/README.md` and records the date in it and in `docs/deploy.md`.
- **What was checked instead**, on 2026-12-08:
  - `ghcr.io/aiproductlabs/instant-mcp:0.5.0` with the command `serve` and the variables of
    `fly.toml`, under Docker: `/healthz` answered `{"status":"ok","version":"0.5.0","tools":3}`,
    `/mcp` answered `401` without the token, and `tools/call alerts_active_area` returned a result
    from the live weather API. Without the token variable the container exited with the refusal.
    With `INSTANT_MCP_API_SHA256` set, the log said the description matches. The log lines quoted
    in the README are from these runs.
  - The `fly.toml` keys, the `flyctl` commands and flags, and the prices were read in Fly.io's
    documentation (`docs.fly.io`: configuration reference, autostop, `deploy`, `apps create`,
    `secrets set`, pricing).
- **From knowledge of `flyctl`, not from its documentation or a run:** that the `[processes]`
  command is given to the image's entry point as its arguments; that Fly.io runs the image as its
  `USER` with a writable root file system (the description cache is written under the user's
  home); `fly logs --no-tail`, `fly secrets unset --stage` and `fly apps destroy`; and that
  `fly deploy --app` works with no `app` line in the file. These are the places to look first if
  the verification run fails.
- The cost at idle is arithmetic from the published prices and the image's size, not an invoice.
