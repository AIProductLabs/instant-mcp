# Implementation Plan: `install` command

**Branch**: `fv/28-work` | **Date**: 2026-12-06 | **Spec**: [spec.md](spec.md)

## Summary

`src/install/` holds the pure parts: the client adapters (`clients.ts`), the edit of one entry in a
JSON document (`edit.ts`), and the command an entry runs (`entry.ts`). `src/cli/install.ts` reads
and writes files, runs `claude`, and prints. No dependency is added.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Not affected. The entry starts `serve` with the operator's configuration; `install` selects no operation. |
| II. Fixed, validated upstream destinations | Not affected. `install` makes no network request. |
| III. Secrets out of config, logs, output | Compliant. No credential value is written unless the operator passes `--copy-env`, and none is printed: the entry shown has a marker in place of the value, and the output of `claude` is redacted. An unparsable client file is never quoted in an error. |
| IV. Small internal interfaces | Compliant. Adapters are an internal table, not an extension point. The platform, home directory, clock, and command runner are injected through `CliDeps`. |
| V. Portable core | Not affected. The execution core does not import `src/install/`. |
| VI. Safety boundaries are tested | Compliant. Tests cover the credential rule both ways (not copied by default, copied on request, never printed) and every "changes nothing" path. |

No deviations.

## Design decisions

- **Two kinds of adapter.** A file client has a path, the name of its servers field, and an entry
  shape. A command client (Claude Code) has an executable and the arguments to add and remove.
  Claude Code keeps servers in a file it manages itself, per scope and project; `claude mcp add` is
  its supported interface, as the issue asks.
- **File locations.** Claude Desktop: `Claude/claude_desktop_config.json` under the user's
  application settings directory (`~/Library/Application Support`, `%APPDATA%`, or
  `$XDG_CONFIG_HOME` / `~/.config`). Cursor: `~/.cursor/mcp.json`. VS Code: `Code/User/mcp.json`
  under the same directory, with the field `servers` and `"type": "stdio"`. Only user-level files:
  a project-level file is shared through version control and should not get an absolute path.
- **`cmd /c npx` on Windows.** `npx` is a `.cmd` script there and a client cannot start it as a
  process. This is also what Claude Code's own documentation prescribes.
- **No argument with a `cmd` metacharacter.** Everything after `cmd /c` is read by `cmd`, and
  again by the `npx` and `instant-mcp` `.cmd` scripts. An argument array does not protect
  `& | < > ^ % !`: a client quotes an argument only when it has a space, a caret would be needed
  once per script the argument passes through, and `%NAME%` expands inside quotes. No encoding is
  right in every case, so `serveCommand` refuses such an argument (in practice the configuration
  path) and `install` asks for the file to be moved. The values in the entry's `env` are not
  arguments and are not restricted.
- **The version is pinned** (`instant-mcp@<running version>`), as the issue specifies: the client
  keeps running the version the configuration was checked with.
- **The edit is parse, change, serialize.** `JSON.parse`, a shallow copy with the one entry set or
  removed, `JSON.stringify` with the file's own indentation and final newline. Key order is kept,
  and a replaced entry keeps its position. Entries are set with `defineProperty` and looked up with
  `Object.hasOwn`, so a name such as `constructor` is data. A byte order mark is dropped.
- **An empty file is an empty configuration.** It has nothing to lose, and some clients create it
  empty. It is still backed up.
- **JSONC is refused.** VS Code allows comments in `mcp.json`. Re-serializing would delete them, so
  the file is left alone, as the issue requires for a file that is not valid JSON; the guide says
  so.
- **Backup, then atomic replace.** `copyFile` with `COPYFILE_EXCL` to `<file>.<UTC time>.bak`
  (`-1`, `-2`... if that exists), then the existing `replaceFile` (temporary file and rename, with
  the target's permission bits). A new file is first created empty with mode `0600`, so the
  replacement inherits it. A symbolic link is resolved first, so the link's target is replaced, not
  the link.
- **The configuration is validated first**, with `createRuntime`, which also gives the API's title
  for the default name. `requireCredentialEnv: false`, as for `refresh`: the placeholder case is
  exactly the one where the variable may be unset.
- **Claude Code and credentials.** An empty `-e NAME=` would register a server that cannot start
  and that the user would have to fix in a file they do not normally edit. Without `--copy-env`,
  `install claude-code` therefore prints the command with a marker for the value and runs nothing.
  With `--copy-env` the value is passed as an argument of `claude`, which other processes of the
  same user can see while it runs; the guide says so.
- **`claude` is found on `PATH` by `install` itself** and started with `execFile`, never through a
  shell, so no argument is interpreted. A Windows `.cmd` or `.bat` shim cannot be started that way;
  the command is printed instead.
- **`--force` for Claude Code** runs `claude mcp remove <name>` first and ignores its result.
- **Detection** (`--list`): the file exists, or its directory does; for Claude Code, `claude` is on
  `PATH`. `install` still writes for a client that was not detected, and says the directory was
  created.

## Not done here

- **`install <client> --api <url>`.** The entry would run `serve --api`, which does not exist until
  #26. Writing an entry that cannot start would break the "adds a working entry" rule. When #26
  lands: accept `--api` (and its flags) in place of `--config` and put them in the entry's
  arguments; `serveCommand` in `src/install/entry.ts` is the one place that builds them.
- **A run on real macOS and Windows machines.** The paths for the three systems are tested by
  injecting the platform; CI runs on Linux.
