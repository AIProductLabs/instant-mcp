# Implementation Plan: Keep an API token in the operating system's keychain

**Branch**: `fv/49-work` | **Date**: 2026-12-08 | **Spec**: [spec.md](spec.md)

## Summary

`src/keychain/` holds a four-method `Keychain` interface and one implementation per platform,
each over an injectable function that starts the platform's tool. The configuration's
`credentials` section takes `keychain` in place of `env`. `KeychainCredentialProvider` is a third
implementation of `CredentialProvider`. `validate` and `serve` look for the entry before they
start. The `secret` command stores, deletes and lists. `init` takes `--keychain`, and `install`
writes an entry with no `env`. No dependency is added.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Not affected. |
| II. Fixed, validated upstream destinations | Not affected. A keychain makes no request. |
| III. Secrets out of config, logs, output | This feature. The file names an entry, never the value. The value is read through a credential provider at invocation time, is in no argument, and is redacted from results and logs. |
| IV. Small internal interfaces with simple defaults | `Keychain` is `get`, `set`, `delete`, `list`. The default is none: nothing reaches for the operating system unless a configuration names an entry. |
| V. Portable core | Node.js built-ins only. The section is for a local process; a container and a host keep `env`, and say so when given `keychain`. |
| VI. Safety boundaries are tested | The arguments of every tool invocation, the refusal without a keychain, the refusal of both sources, and redaction each have a test. The real tools run in the `Keychain` workflow. |

No deviations. The configuration schema stays version 1: `keychain` is a new optional field, and
every file that loaded before loads the same way.

## Design decisions

- **Names are `<service>/<account>`**, each part 1 to 64 of letters, digits, `.`, `_`, `-`,
  starting with a letter or digit. Every keychain files an item under a service and an account,
  so the entry is found in the keychain's own application. The pattern leaves no character that a
  command line, a PowerShell string or the line syntax of `security -i` reads as anything but
  text, so a name needs no quoting anywhere.
- **Values are printable ASCII, no space at either end, at most 2048 characters.** That is what
  an HTTP header carries. It is also what every tool returns unchanged: `security` prints a
  password with any other byte as hexadecimal, and a Windows credential holds 2560 bytes.
- **macOS: `security -i` to store.** `add-generic-password -w <value>` would put the value in
  the arguments. In interactive mode `security` reads the command from standard input. The value
  is written in double quotes with `"` and `\` escaped by a backslash, which is all that mode's
  line syntax treats specially. A line is at most 4095 bytes, so a longer one is refused before
  the tool starts. Reading (`find-generic-password -w`) and deleting take names only.
- **Windows: PowerShell 5.1 with `Add-Type`.** No command of Windows both reads and writes a
  generic credential without the value in an argument (`cmdkey` writes only, with `/pass:`). The
  script is passed with `-EncodedCommand` and calls `CredReadW`, `CredWriteW`, `CredDeleteW` and
  `CredEnumerateW`. The value crosses standard input and output as base64 of its UTF-8 bytes.
  The script never mentions `$input`, which would make the host read standard input itself.
  `powershell.exe` is started by its full path under `%SystemRoot%`.
- **Linux: `secret-tool`.** `store` reads standard input, `lookup` writes standard output.
  Entries carry the attributes `service`, `account` and `application`.
- **`list` needs a marker**, because a keychain holds other programs' items: the kind on macOS,
  the comment on Windows, the `application` attribute on Linux, all `instant-mcp secret`. On
  macOS `dump-keychain` prints attributes without passwords. On Linux `secret-tool search`
  prints each match's value on standard output and its attributes on standard error; only the
  attributes are read.
- **Reads are cached for 30 seconds**, since each starts a process (about a second on Windows,
  where the helper is compiled). One read at a time is shared by the calls waiting for it. After
  a `401`, `invalidate` reads again unless the last read is under 5 seconds old, and answers true
  only for a different value, so a refused token is not fetched again on every call and a
  replaced one is used at once.
- **Two failure codes.** `unavailable`: no tool, no service, no session, a platform without a
  keychain. `failed`: anything else. Every command adds the same sentence about `credentials.env`
  to both, so the alternative is always named.
- **A tool's error output is quoted in CLI messages only**: its first line, without control
  characters, cut at 200 characters, and with the secret removed. Tool results get the fixed
  text of `credential-unavailable`.
- **The startup check is in the CLI, not the loader.** The loader stays synchronous about the
  environment and starts no process; `load()` in `run.ts` reads the entry for `validate` and
  `serve` and reports a problem as a configuration issue under `credentials.keychain`.
- **The library takes a `keychain` option** and exports `systemKeychain()`. Without the option a
  configuration that names an entry has no credential, as one that names a variable has none
  without `env`.
- **`secret set` reads the value back** before it says "Stored", so the message is about what
  the keychain now returns, whatever a tool's exit status means.
- **Redaction of encoded forms.** The smoke test stores a value with a quote and a backslash.
  The API in it repeats the token inside JSON, where those are escaped, and the result was not
  redacted. The executor now redacts the JSON-escaped and percent-encoded forms of a credential
  in a result, as the transport already does for inbound tokens. This held for `env` too.

## Verification

- Unit tests with a stand-in for each tool: `test/keychain/`, `test/executor/keychain-credential.test.ts`,
  `test/keychain-cli.test.ts`.
- `npm run smoke:keychain` runs the built CLI against the real keychain: store, list, validate,
  a tool call over stdio against an API on loopback, replace, delete. The `Keychain` workflow
  runs it on `macos-latest`, `windows-latest` and `ubuntu-latest` (GNOME Keyring under
  `dbus-run-session`), and `--unavailable` on Linux with no session bus.
