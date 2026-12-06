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
