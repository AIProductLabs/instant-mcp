# Instant MCP Constitution

## Core Principles

### I. Explicit, Allowlisted Exposure

- Only operations the operator has explicitly selected MAY become MCP tools. Nothing in an API
  description is exposed by default.
- Write (non-safe or non-idempotent) operations MUST be disabled unless the operator opts in per
  operation. Result caching MUST be disabled unless the operator opts in per read-only operation.
- Runtime policy is authoritative. MCP tool annotations and descriptions are hints and MUST NOT
  be relied on to enforce permissions.
- A builder workflow or any other automated proposal MUST NOT enable writes, change the active
  tool set, or persist configuration without passing the same validation and operator review as
  CLI-created configuration.

Rationale: agents act on whatever they can call; the operator, not the API description or the
agent, decides what is reachable.

### II. Fixed, Validated Upstream Destinations

- Requests MUST go only to the upstream origin fixed in validated configuration. Tool arguments
  MUST NOT alter the upstream host, port, or protocol, or supply a destination URL.
- Configured origins that resolve to private, loopback, link-local, or cloud metadata addresses
  MUST be rejected by default. Operators MAY allow legitimate private APIs only through a
  documented, explicit control.
- DNS resolution and redirects MUST be revalidated when importing descriptions and when calling
  upstream APIs.
- API descriptions and generated tool metadata are untrusted input and MUST be validated before
  they are added to a tool catalog.

Rationale: the runtime is a request proxy; without these rules it is a server-side request
forgery vector.

### III. Secrets Stay Out of Config, Logs, and Output

- Secrets MUST NOT be stored in ordinary configuration documents. They are resolved at invocation
  time through a credential provider (environment or operator-managed secret by default).
- Secrets, authorization headers, and raw credentials MUST NOT appear in logs, traces, cache keys,
  error messages, or tool output. Full request and response bodies MUST NOT be logged by default.
- MCP client authentication MUST stay separate from upstream API authentication. An MCP access
  token MUST NOT be forwarded upstream as an API credential.
- Cached authenticated responses MUST NOT be shared across credential identities unless the
  upstream response explicitly permits shared caching (RFC 9111).
- Credentials that Instant MCP obtains or creates while it runs (for example a person's upstream
  tokens, or a signing key) and keeps in storage of its own MUST be encrypted at rest with a key
  that is not kept with them. The key is resolved like any other secret: it MUST NOT be in the
  store or in an ordinary configuration document. A copy of the store without the key MUST NOT
  yield a credential.

Rationale: the tool output and logs reach agents and operators who must never see credentials, and
a store of credentials is copied, backed up and mounted by people and systems that must not gain
the accounts in it.

### IV. Small Internal Interfaces with Simple Defaults

- Boundaries that differ between environments (configuration, API descriptions, credentials,
  transport, outbound HTTP, authorization policy, cache, telemetry) MUST sit behind small internal
  interfaces wired by dependency injection.
- Each optional capability MUST have a working default that needs no external service (for
  example, a no-op cache and redacted local logs).
- Tool generation and invocation behavior MUST stay common across providers and transports.
- Public extension points, plugin systems, and runtime execution of arbitrary user code are out of
  scope until multiple real implementations prove a contract stable.

Rationale: operators need to adapt the runtime without the core growing a premature plugin
surface.

### V. Portable Core on the Official MCP SDK

- The runtime MUST be written in TypeScript on the official MCP TypeScript SDK.
- The execution core MUST remain independent of any cloud provider, UI, or documentation service.
  The same configuration schema MUST work for a local process, a local container, and a
  self-hosted OCI container.
- stdio is the local transport; Streamable HTTP is the container transport. HTTP handling SHOULD
  be stateless where practical so replicas can scale horizontally.
- Serverless or provider-specific adapters MAY be added only after protocol streaming,
  authentication, and platform limits are validated, and MUST live outside the core.

Rationale: one runtime and one schema keep local and self-hosted behavior identical.

### VI. Safety Boundaries Are Tested

- Every safety boundary in Principles I–III MUST have automated tests covering both the allowed and
  the rejected path: operation allowlisting, write and cache opt-in, origin pinning against tool
  arguments, private/loopback/metadata rejection, redirect and DNS revalidation, secret
  redaction, and the encryption of stored credentials.
- A change that touches a safety boundary MUST NOT merge without those tests passing in CI.
- Bug fixes in a safety boundary MUST add a regression test.

Rationale: these properties are invisible when they work and costly when they fail; only tests
keep them true across changes.

## Operational Constraints

- Configuration uses a versioned runtime schema; schema changes MUST be versioned and documented.
- Outbound calls MUST use bounded timeouts and response-size limits. Retries MUST be bounded and
  MUST NOT silently repeat non-idempotent writes.
- Cache entries MUST use a bounded TTL and be namespaced by API connection, credential identity
  (never raw), operation, normalized arguments, and relevant representation headers. Writes,
  errors, and authorization failures bypass the cache by default.
- The OCI container is the first self-hosting contract.

## Development Workflow

- Feature work is spec-led with Spec Kit. Each feature has a directory in `specs/` containing its
  spec, plan, and tasks, and that spec ships in the same pull request that implements it.
- Pull request review MUST check compliance with this constitution. Any deviation MUST be stated
  and justified in the plan's complexity or constitution-check section.
- CI MUST pass (lint, type check, tests) before merge.

## Governance

This constitution supersedes conflicting practices and guidance in the repository. The decision
records in `docs/architecture.md` and `docs/product-direction.md` provide supporting detail; where
they conflict with this document, amend one so they agree.

- Amendments are made by pull request that updates this file, states the reason, and notes any
  required migration of existing specs or code.
- Versioning follows semantic versioning: MAJOR for removing or redefining a principle, MINOR for
  adding a principle or section or materially expanding guidance, PATCH for clarifications.
- Plans produced with `/speckit-plan` MUST include a constitution check against the current version.

**Version**: 1.1.0 | **Ratified**: 2026-12-06 | **Last Amended**: 2026-12-10
