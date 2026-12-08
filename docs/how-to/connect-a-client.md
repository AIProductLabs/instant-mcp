# Add the server to an MCP client

**Goal:** Claude Desktop, Claude Code, Cursor, or VS Code starts your configuration as an MCP
server, without you writing the client's JSON by hand.

`instant-mcp install` writes one server entry into the client's own configuration file. It uses the
absolute path of your configuration, changes nothing else in the file, and copies the previous file
beside it first. The command is in releases after 0.3.0.

You need a configuration that passes `npx instant-mcp validate --config instant-mcp.yaml`. The
examples use the **Weather** setup from [Before you start](README.md#before-you-start).

## Steps

### 1. See which clients were found

```sh
npx instant-mcp install --list
```

```text
claude-desktop  detected
                /home/you/.config/Claude/claude_desktop_config.json
claude-code     detected
                /home/you/.local/bin/claude
cursor          not detected
                /home/you/.cursor/mcp.json
vscode          detected (no configuration file yet)
                /home/you/.config/Code/User/mcp.json
```

The second line of each client is the file `install` would change. For `claude-code` it is the
`claude` command, because Claude Code is changed through `claude mcp add`.

| Client           | File                                                                                                                                                                         |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `claude-desktop` | macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`. Windows: `%APPDATA%\Claude\claude_desktop_config.json`. Linux: `~/.config/Claude/claude_desktop_config.json`. |
| `cursor`         | `~/.cursor/mcp.json` (all your projects).                                                                                                                                    |
| `vscode`         | The user `mcp.json`. macOS: `~/Library/Application Support/Code/User/mcp.json`. Windows: `%APPDATA%\Code\User\mcp.json`. Linux: `~/.config/Code/User/mcp.json`.               |
| `claude-code`    | None: `claude mcp add` is run, with its default scope (the current project, for you only).                                                                                   |

### 2. Look at what would be written

```sh
npx instant-mcp install claude-desktop --config instant-mcp.yaml --name weather --dry-run
```

```text
--dry-run: nothing was written. This entry would be added under "mcpServers" in /home/you/.config/Claude/claude_desktop_config.json:

{
  "weather": {
    "command": "npx",
    "args": [
      "-y",
      "instant-mcp@X.Y.Z",
      "serve",
      "--config",
      "/home/you/weather/instant-mcp.yaml"
    ]
  }
}
```

The entry names the version of `instant-mcp` that wrote it, so the client keeps running the version
you checked the configuration with. On Windows the command is `cmd /c npx ...`, because a client
cannot start `npx` there directly.

Without `--name`, the name comes from the API's title in the OpenAPI description.

### 3. Write it

```sh
npx instant-mcp install claude-desktop --config instant-mcp.yaml --name weather
```

```text
Added "weather" to Claude Desktop: /home/you/.config/Claude/claude_desktop_config.json
Backup of the previous file: /home/you/.config/Claude/claude_desktop_config.json.20261206T102030Z.bak
Quit Claude Desktop completely and open it again to load the change.
```

The last line says what the client needs: Claude Desktop must be restarted, Claude Code
needs a new session, and VS Code needs no restart.

For Claude Code, `install claude-code` runs `claude mcp add weather -- npx ...` when the `claude`
command is on your `PATH`, and prints that command when it is not.

### 4. Fill in the credential, if the API needs one

The value of a credential is not copied. If the configuration has `credentials.env: MY_API_TOKEN`,
the entry gets the variable with an empty value, and `install` says where it is:

```json
"env": { "MY_API_TOKEN": "" }
```

Put the token there. A client does not pass your shell's environment to the servers it starts, so
the server cannot start until you do. Or let `install` copy the value the variable has now:

```sh
npx instant-mcp install claude-desktop --config instant-mcp.yaml --name weather --copy-env --force
```

`--copy-env` is a choice you make each time, because a client's configuration file is plain text:
anyone who can read the file can read the token. The value is written to the file and is never
printed.

For `claude-code`, an empty value is not written: without `--copy-env`, `install` prints the
`claude mcp add` command with a place for the value and runs nothing. With `--copy-env` the value
is passed to `claude` as a command argument.

## Check it worked

Restart the client if `install` said so, and ask the agent which tools it has. The client lists the
tools that `npx instant-mcp validate --config instant-mcp.yaml` lists.

## Remove it

```sh
npx instant-mcp uninstall claude-desktop --name weather
```

Only that entry is removed, after the same backup. For `claude-code` this runs
`claude mcp remove weather`.

## If something goes wrong

| Message                                    | Meaning                                                                                                                                                              |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `already has a server named "weather"`     | Nothing was changed. Choose another `--name`, or pass `--force` to replace that entry.                                                                               |
| `is not valid JSON; nothing was changed`   | The client's file could not be parsed, so it was left alone. A comment or a trailing comma is enough (VS Code allows them; `install` does not). Fix the file, or add the entry from step 2 by hand. |
| `has a "mcpServers" field that is not an object` | The file has an unexpected shape and was left alone.                                                                                                           |
| `--copy-env: environment variable ... is not set` | There is no value to copy. Set the variable in this terminal, or leave `--copy-env` out and fill the value in by hand.                                         |
| `contains '&', which the Windows command interpreter does not pass on as written` | On Windows the entry starts `cmd /c npx ...`, and `cmd` gives `&`, `\|`, `<`, `>`, `^`, `%` and `!` a meaning of their own, so a path with one of them would start the wrong command. Nothing was changed. Move or rename the configuration (or its directory) and run `install` again. |

A backup is a copy of the file as it was before the change. To undo a change, copy the backup over
the file. Backups are not deleted; remove the ones you do not need, and remember that a backup of a
file that held a token still holds it.

## Do it by hand, or connect to a server by URL

`install` writes an entry that starts the server over stdio. For everything else, `connect` prints
the steps and changes nothing:

```sh
npx instant-mcp connect --config instant-mcp.yaml                  # every client
npx instant-mcp connect --config instant-mcp.yaml --client cursor  # one client
npx instant-mcp connect --url https://mcp.example.com/mcp --auth oauth
```

It prints the command, the entry and the file it goes in, or the settings screen and the values to
enter. It covers the clients above and the ones that only connect to a server by URL (Claude on the
web, ChatGPT), which need the HTTP transport at a public `https` address. `install` and `connect`
read the same description of each client, so the entry `connect` prints is the entry `install`
writes.

[Clients](../clients.md) has the details, and a table of which client has been checked with which
transport and authentication.
