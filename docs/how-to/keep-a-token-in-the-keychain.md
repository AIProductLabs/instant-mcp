# Keep an API token in the keychain

**Goal:** have Instant MCP read an API token from your operating system's keychain, so that the
token is not written in the configuration of your MCP client or in any other file.

With [`credentials.env`](add-credentials.md) the token ends up in the client's configuration, in
plain text: `"env": { "MY_API_TOKEN": "..." }`. Anything that can read that file can read the
token, and it is easy to paste into a screenshot or a commit. With `credentials.keychain` the
configuration names an entry of the macOS Keychain, Windows Credential Manager or, on Linux, the
Secret Service (GNOME Keyring, KWallet), and the client's entry holds no secret.

This is for a server that runs on your own machine. A container, a CI job and a server without a
desktop session have no keychain: use `credentials.env` there.

This guide uses the [pet store setup](README.md#before-you-start), whose token is `example-token`.

## Before you start

- **macOS and Windows** need nothing.
- **Linux** needs the `secret-tool` command and a running keyring, which a GNOME or KDE desktop
  session has:

  ```sh
  sudo apt install libsecret-tools   # Debian, Ubuntu
  sudo dnf install libsecret         # Fedora
  ```

## Steps

### 1. Store the token

Choose a name of two parts, `<service>/<account>`: letters, digits, `.`, `_` and `-`. The keychain
files the entry under them.

```sh
npx instant-mcp secret set instant-mcp/petstore
```

```text
Value for instant-mcp/petstore (what you type is not shown):
Stored instant-mcp/petstore in the macOS Keychain.
To send it to the API, name it in the configuration in place of env:

  credentials:
    type: bearer
    keychain: instant-mcp/petstore
```

Type or paste the token (`example-token` for the pet store) and press Enter. Nothing is shown
while you type.

- **The token is never an argument.** A shell keeps its commands in a history file, and every
  program on the machine can read another's arguments. To store a token from a file or another
  command, give it on standard input: `npx instant-mcp secret set instant-mcp/petstore < token.txt`.
- **A value is printable ASCII**, without a space at either end and at most 2048 characters: what
  an HTTP header can carry. Store only the token, without a `Bearer` prefix.
- **A private key** that signs tokens is stored with `--key <file>`: see
  [Keep the key in the keychain](sign-in-with-a-private-key.md#keep-the-key-in-the-keychain).
- The last line names the keychain that was used: `the macOS Keychain`,
  `Windows Credential Manager`, or `the Secret Service keyring`.

### 2. Name the entry in the configuration

In `instant-mcp.yaml`, give `keychain` where `env` would be:

```yaml
credentials:
  type: bearer
  keychain: instant-mcp/petstore
```

For a key in a header of its own, `type: header` and `header: X-API-Key` work as they do with
`env`. A section has `env` or `keychain`, never both.

A new configuration can be written this way from the start:

```sh
npx instant-mcp init http://127.0.0.1:4010/v1 --allow-private-network --keychain instant-mcp/petstore
```

### 3. Add the server to your client, with no token

```sh
npx instant-mcp install cursor --config instant-mcp.yaml
```

```text
Added "petstore" to Cursor: /home/you/.cursor/mcp.json
The configuration reads its credential from the keychain entry instant-mcp/petstore, so the entry holds no token. If you have not stored it yet, run: instant-mcp secret set instant-mcp/petstore
Restart Cursor, or open its MCP settings and refresh, to load the change.
```

The same works for `claude-desktop`, `claude-code` and `vscode`. The entry `install` writes has no
`env`:

```json
{
  "mcpServers": {
    "petstore": {
      "command": "npx",
      "args": ["-y", "instant-mcp@0.5.0", "serve", "--config", "/path/to/instant-mcp.yaml"]
    }
  }
}
```

If you wrote the entry yourself with the token in `env`, take the `env` out and delete the token
from the file.

### 4. Replace or remove the token

- **Replace it:** run `secret set` again with the same name. A running server uses the new value
  within 30 seconds, without a restart; a call the API refuses with `401` reads it again at once.
- **Remove it:** `npx instant-mcp secret delete instant-mcp/petstore`.
- **See what is stored:** `npx instant-mcp secret list` prints the names, never a value.

The entry is also in the keychain's own application: Keychain Access on macOS (kind
`instant-mcp secret`), Credential Manager on Windows under Windows Credentials, and Passwords and
Keys (Seahorse) on GNOME.

## Check it worked

`validate` looks for the entry, and reads no variable:

```sh
npx instant-mcp validate --config instant-mcp.yaml
```

Without the entry it stops with:

```text
instant-mcp validate: Invalid configuration in /path/to/instant-mcp.yaml:
  - credentials.keychain: the macOS Keychain has no entry named instant-mcp/petstore. Store the secret with: instant-mcp secret set instant-mcp/petstore
```

Where there is no keychain, it stops with a message that names the alternative. This is Linux
without `secret-tool`:

```text
instant-mcp validate: Invalid configuration in /path/to/instant-mcp.yaml:
  - credentials.keychain: the Secret Service keyring cannot be used: the secret-tool command was not found. Where there is no keychain (a container, CI, a server without a desktop session), keep the secret in an environment variable and name it with credentials.env
```

To confirm that the API accepts the token, run one read by hand as described in
[Check a configuration](check-a-configuration.md#3-run-a-tool-call-by-hand), with no token
variable set. A result that starts with `HTTP 200` means the token from the keychain was sent and
accepted. If the API repeats the token in a response, the tool result shows `[REDACTED]` in its
place.

## What the keychain does and does not protect

- **It keeps the token out of files**: the client's configuration, your shell history, a
  dotfiles repository, a backup of your home directory in plain text. The operating system
  keeps the keychain encrypted on disk, under your login.
- **It does not hide the token from your own account.** A program that runs as you can ask the
  keychain for the entry, as it could read a file of yours. On macOS the entry is made by the
  system's `security` command, and anything that runs that command as you can read it, as a
  rule without a prompt.
- **The agent never sees it**, with a keychain or a variable: it is sent to the API only, and
  replaced in results and logs.

## Related

- [The operating system's keychain](../configuration.md#the-operating-systems-keychain): every
  rule, and the `secret` command
- [Add an API key or token](add-credentials.md): the same credential from an environment
  variable, for a server, a container or CI
- [Fix common errors](fix-common-errors.md)
