# Implementation Plan: Tool names that strict clients accept

**Spec**: [spec.md](spec.md)

## Design

- `toolNameFor` takes the setting as an optional argument; `buildToolCatalog` takes it as `names`.
  The runtime, the library's `buildCatalog` and presets pass `config.tools.names`. Everything
  after the catalog reads `tool.name`.
- The clash check in the catalog keys names by their lower case when the setting is on. The issue
  says names are compared without case today; they are compared with case, and changing that for
  everyone could stop a configuration that loads now.

## Not done

- `init` does not write the setting: that would change the names new users get, and
  `operations`, which has no configuration to read, would show other names than `init` serves.
- No environment variable, as for `tools.mode`.
