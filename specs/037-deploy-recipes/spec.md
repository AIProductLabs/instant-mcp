# Feature Specification: Deploy recipes for quick-start hosts (Fly.io first)

**Feature Branch**: `fv/37-work` (issue AIProductLabs/instant-mcp#37)

**Created**: 2026-12-08

**Status**: Written and checked without the host. **The recipe has not been run on Fly.io**, so
the issue's acceptance run is open: it needs a Fly.io account, which is the maintainer's (see
"Not verified here" in [plan.md](plan.md)).

**Input**: "With an image (#36) and environment-only configuration (#35), deploying should be a
few commands that a reader can copy. This issue adds tested recipes, starting with one host and
adding others on demand."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Deploy to Fly.io from a clean machine (Priority: P1)

An operator with a Fly.io account copies the commands of `deploy/fly/README.md` and gets a public
HTTPS URL that serves three read operations of the weather API to callers who hold a token.

**Independent Test**: follow `deploy/fly/README.md`, steps 1 to 6.

**Acceptance Scenarios**:

1. **Given** a Fly.io account and `deploy/fly/fly.toml`, **When** the operator creates the app,
   sets `INSTANT_MCP_SERVER_TOKEN` as a secret and deploys, **Then** `https://<name>.fly.dev/healthz`
   answers `200` and a caller with the token can call `alerts_active_area`.
2. **Given** the deployed app, **When** `/mcp` is called without the token, **Then** the answer is
   `401`.
3. **Given** the app deployed before the secret is set, **When** the Machine starts, **Then** it
   exits and the log says that inbound authentication is missing.
4. **Given** the hash from the log set as `INSTANT_MCP_API_SHA256`, **When** the API later
   publishes another description, **Then** the Machine does not start and the log shows both
   hashes.

### User Story 2 - Know what any deployment needs (Priority: P1)

An operator on another host reads `docs/deploy.md` and knows what to set: HTTPS in front, inbound
authentication, the upstream credential as a secret, the description hash, a version tag, and
where the logs are.

### User Story 3 - Use OAuth on the host (Priority: P2)

An operator whose clients cannot send a shared token replaces it with the two OAuth variables and
knows that the audience is the public URL with `/mcp`.

### User Story 4 - Trust what a recipe says about itself (Priority: P1)

A reader can tell, from the recipe, which Instant MCP version it uses, when it was last verified
and how, and roughly what it costs at idle. A recipe that has not been run on its host says so.

## Requirements *(mandatory)*

- **FR-001**: `deploy/fly/fly.toml` MUST run the published image by version, never `latest`.
- **FR-002**: The file MUST configure the server from environment variables only, with the
  variables of issue #35, and MUST hold no secret and no OAuth setting.
- **FR-003**: The file MUST define the HTTP service with HTTPS forced, a `GET /healthz` check on
  the port the server listens on, and scale-to-zero settings.
- **FR-004**: `deploy/fly/README.md` MUST give the whole sequence: create the app, set the
  secrets (the callers' token; the API's credential when there is one), set the API variables,
  deploy, pin the description, check, and connect a client.
- **FR-005**: The recipe MUST show the bearer-token form first, and link to the OAuth guide with
  the URL to use as the audience.
- **FR-006**: `docs/deploy.md` MUST state what every deployment needs, independent of host, then
  have one section per recipe.
- **FR-007**: Each recipe MUST state the date it was last verified, the Instant MCP version, and
  the rough monthly cost at idle. It MUST NOT state a verification that did not happen.
- **FR-008**: A recipe for a second host is added only when its author has deployed and tested
  it.
- **FR-009**: No runtime behavior changes. No file under `src/` changes.

## Out of scope

One-click deploy buttons that need a hosted template service (issue #29), serverless functions
(issue #38), and managing the host account, billing, or custom domains.
