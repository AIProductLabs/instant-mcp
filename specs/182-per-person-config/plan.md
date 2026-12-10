# Implementation Plan: Configuration for per-person sign-in

**Spec**: [spec.md](spec.md)

## What changes

| Place | Change |
| --- | --- |
| `src/config/schema.ts` | `UPSTREAM_AUTH`, `PERSON_CREDENTIALS`. A third member of the `server.auth` union with `provider`, `allow`, `clients`, `tokens`; a fourth member of the `credentials` union. The rules that are functions (one identity source, issuer or endpoints, https, reserved parameters, redirect URIs, `anyone` alone). `UpstreamAuthRef`, `UpstreamProvider`, `UpstreamAllow`, `RegisteredClient`, `PersonCredentialsRef`. |
| `src/config/loader.ts` | The rules across sections: the two types name each other, `server.transport: http`, a `store` section. A `__proto__` key under `allow.claims` and `provider.authorizationParams` is an error, as it is under `operations`: Zod's record parser drops it without one. |
| `schema/instant-mcp.v1.schema.json` | Generated (`npm run schema`). |
| `src/transport/inbound.ts` | `resolveInboundAuth` checks the client secret's variable (`requireUpstreamSecrets`) and then refuses the mode. One place closes `serve`, `createHttpHandler`, `createWebHandler` and Lambda. |
| `src/executor/defaults.ts` | `credentialProviderFor` answers `person` with a provider that has no credential. |
| `src/cli/run.ts` | `serve --transport stdio` refused with a `person` credential; `validate` warns (`auth-mode-not-served`); `validate --check-credentials` has a line for `person`; the `connect` hint says `--auth oauth`. |
| `src/cli/serve-env.ts` | `env` refuses the mode. |
| `src/cli/connect.ts`, `src/cli/preset.ts` | The address from `publicUrl`; the mode described as OAuth; a line for a `person` credential. |
| `docs/` | `configuration.md` (rows, "Per-person sign-in"), `how-to/fix-common-errors.md`, `how-to/configure-from-environment.md`, `json-output.md`, `roadmap.md`. No how-to guide: nothing can be followed to a working server yet, and the guide is #186. |

## Where each check runs

| Check | Where | Seen by |
| --- | --- | --- |
| Shape, bounds, one-of rules | Zod schema; most also in the JSON Schema | `validate`, `serve`, the library, an editor |
| https, reserved parameters, redirect URIs, `anyone` alone, issuer with `idToken` | Zod schema, as functions | `validate`, `serve`, the library |
| The two types together, http, a store | `parseConfig` | `validate`, `serve`, the library |
| The client secret's variable has a value | `resolveInboundAuth` | `serve`, the library's handlers. Not `validate`, as for `server.auth.env`. |
| `--transport stdio` | `serve` | `serve` |

The client secret is checked when a server would start and not when the file is read, as the
inbound bearer token is: `validate` on a machine without the deployment's secrets still checks the
file. `credentials` variables are read at load because every command that loads calls the API with
them; nothing but the server uses the client secret.

## Decisions

- **One refusal, in `resolveInboundAuth`.** Every way of serving over HTTP goes through it. A
  refusal in `serve` alone would leave the library's handler starting with no check on callers.
- **`validate` succeeds and warns.** The file is right; refusing it would make the configuration
  impossible to prepare. The warning is on stderr and in `--json` (`warnings`), so a script sees it.
- **`ServerAuthRef` and `CredentialsRef` gain a member.** A library user who switches on `type`
  with no default sees a new case at compile time. The new member types are not added to the
  library's exported names in this change: the mode cannot be served, and the names can still
  change until it can.
- **`anyone` is `true` or absent.** `false` would be a second way to write "not everyone" that
  says nothing; refusing it keeps one spelling.

## Constitution Check

| Principle | Result |
| --- | --- |
| I. Explicit, allowlisted exposure | Unchanged. Signing in grants no operation. |
| II. Fixed, validated upstream destinations | Holds. The provider's URLs are fixed in validated configuration and must be https. Nothing is requested by this change. |
| III. Secrets out of config, logs, output | Holds. The client secret and the store key are named by variable; an inline secret is an unknown field; no message quotes a value, with tests for a URL that carries credentials and for the client secret. |
| IV. Small internal interfaces | Holds. No new interface. |
| V. Portable core | Unchanged. The schema version stays 1; two fields gain a value. |
| VI. Safety boundaries are tested | The accepted and the refused path for: `allow` (missing, empty, `anyone`), the pairing of the two types, stdio, https, reserved parameters, and that nothing starts. |

## Checks

- `npm run lint`, `npm run typecheck`, `npm test`, `npm run test:coverage`, `npm run smoke:pack`.
