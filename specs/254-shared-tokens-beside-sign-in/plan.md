# Implementation Plan: Shared tokens beside sign-in

**Spec**: [spec.md](spec.md)

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Compliant. The catalog is unchanged. A shared token gets less than a scope would give unless the operator writes `allowWrite`. |
| II. Fixed, validated upstream destinations | Compliant. The issuer is fetched as before; attempts after startup are bounded by the existing one-a-minute rule. |
| III. Secrets out of config, logs, output | Compliant. The file names variables. The tokens join the list that is redacted. |
| IV. Small internal interfaces | Compliant. One more `InboundAuthenticator`, made of two that exist. |
| V. Portable core on the official SDK | Compliant. Nothing outside the HTTP transport and the configuration changes. |
| VI. Safety boundaries are tested | Compliant. Accepted and refused paths are tested for each rule. |

No deviations.

## Design

- `SharedTokenOrSignInAuth` checks the shared tokens with `BearerTokenAuth` and hands everything
  else to the other check, whose challenges and metadata it keeps. The order is what makes a
  shared token work while the provider is down.
- The write rule uses what [091-write-scope](../091-write-scope/plan.md) built: the decision for a
  shared token carries a `writeChallenge`.
- `OAuthTokenAuth.startOrWait` separates "cannot be reached" from "is wrong". A network failure, a
  timeout, `429` and `5xx` are the first; `404`, another issuer, a document that is not JSON and a
  blocked address are the second and still stop startup, so a wrong issuer is not hidden behind a
  warning.
- The keys are fetched again when an access token arrives, by the refresh that already exists for
  rotations. There is no timer. stderr says when they are loaded, or that the reason changed.
- An access token that cannot be checked yet is answered 401, as the issue asks ("refused"), with
  its own `error_description`.
- With `type: upstream`, `tokens` already held the lifetimes; `env` joins them. A shared token has
  no subject, and the person credential gives nothing without one.
