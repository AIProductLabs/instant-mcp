# Feature Specification: Measure test coverage and hold a floor

**Feature Branch**: `fv/59-work` (issue AIProductLabs/instant-mcp#59)

**Created**: 2026-12-07

**Status**: Implemented.

**Input**: "There are more than 350 tests and no coverage measurement, so there is no way to see
which paths are untested or to notice coverage falling as features are added."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A change that lowers coverage fails CI (Priority: P1)

A contributor adds code without tests. CI prints the coverage table and fails, naming the figure
that fell below its floor, so the gap is closed before the change merges.

**Independent Test**: `npx vitest run --coverage --coverage.thresholds.lines=99` exits 1 and
prints `Coverage for lines (...) does not meet global threshold (99%)`. `npm run test:coverage`
exits 0 on `main`.

**Acceptance Scenarios**:

1. **Given** coverage at or above every floor, **When** CI runs, **Then** the log shows the
   coverage table and the step passes.
2. **Given** total coverage below a floor, **When** CI runs, **Then** the step fails and names
   the figure and the floor.
3. **Given** total coverage above its floors but `src/policy`, `src/executor` or `src/openapi`
   below its own, **When** CI runs, **Then** the step fails and names the directory.

### User Story 2 - The safety-critical modules are held higher (Priority: P1)

`src/policy` decides which operations may run, `src/executor` builds the request, checks the
destination address and redacts secrets, and `src/openapi` sanitizes an untrusted description and
resolves its references. Their floors are higher than the total's, and every branch in them that
guards a safety rule has a test that asserts the refusal.

**Independent Test**: the floors in `vitest.config.ts`; the tests listed in [plan.md](plan.md).

### User Story 3 - A contributor can see what is uncovered (Priority: P2)

The HTML report shows each file line by line. Locally it is `coverage/index.html`; in CI it is
the `coverage-report` artifact of the workflow run.

## Requirements *(mandatory)*

- **FR-001**: Coverage MUST be measured with Vitest's V8 provider over every file under `src/`,
  including files that no test imports.
- **FR-002**: CI MUST print the coverage table in the job log.
- **FR-003**: CI MUST fail when statements, branches, functions or lines fall below their floor.
- **FR-004**: The floors MUST be set from the measured baseline, not from a target chosen in
  advance, and the rule that derives them MUST be documented.
- **FR-005**: `src/policy`, `src/executor` and `src/openapi` MUST each have floors, and none of
  them may be below the total's floor for the same figure.
- **FR-006**: A branch in those modules that guards a safety rule MUST have a test that asserts
  the refusal (constitution, principle VI).
- **FR-007**: CI MUST upload the HTML report as a workflow artifact, also when the floors fail.
- **FR-008**: No third-party coverage service is used. Nothing leaves GitHub Actions.
- **FR-009**: `npm test` keeps running the tests without coverage.

## Out of scope

Per-file floors, a coverage badge, a coverage comment on the pull request, measuring the child
processes that the CLI tests start, and coverage of `scripts/`.
