# The README's terminal recording

`nws.gif` is the recording near the top of the [README](../../README.md): the National Weather
Service example from the quick start, from an empty directory to an agent's answer. Nothing in it
is written by hand. `record.sh` runs the commands and records what they print.

| File             | What it is                                                                  |
| ---------------- | --------------------------------------------------------------------------- |
| `record.sh`      | Prepares a directory, records the session, and writes the three files below |
| `session.sh`     | The commands in the recording, in order                                     |
| `transcript.mjs` | Turns the recording into plain text                                         |
| `nws.cast`       | The recording, in [asciinema](https://asciinema.org)'s format               |
| `nws.gif`        | The recording as an image, made from `nws.cast`                             |
| `nws.txt`        | The recording as text, made from `nws.cast`                                 |

## Record it again

Record it again when the output of `validate` or `install` changes, or when the quick start does.

```sh
docs/demo/record.sh
```

Then copy `nws.txt` into the README, under "The recording as text", and look at `nws.gif` before
you commit it.

You need:

- Node.js 22.12 or later, and `curl`.
- [Claude Code](https://claude.com/claude-code) (`claude`), signed in. The last command asks it one
  question, which uses your account.
- [asciinema](https://docs.asciinema.org/manual/cli/installation/) (2.4 or 3) and
  [agg](https://docs.asciinema.org/manual/agg/installation/) on your `PATH`. The committed
  recording was made with asciinema 2.4.0 and agg 1.9.0.

## What the script does

- It runs the version of `instant-mcp` that is on npm (`npx instant-mcp@latest`), not the code in
  this checkout, and downloads it before the recording starts so that npm's install notice is not
  in the picture.
- It works in `/tmp/instant-mcp-demo/weather`, which it deletes and creates again. The path is
  printed in the recording, which is why it is not a directory under your home. Set `DEMO_DIR` to
  use another one.
- `install claude-code` adds a server named `weather` to Claude Code for that directory only. The
  script removes it when it ends, including when it fails.
- Pauses longer than 2.5 seconds, such as the wait for the agent's answer, are shortened to 2.5
  seconds in `nws.gif`. `nws.cast` keeps the real timing.

## What changes between recordings

The commands and their order come from `session.sh`, so they are the same each time. The forecast,
the alerts and the agent's wording are live, so they are not. The output of `validate` changes only
when the package or the NWS description does.

## Size

`nws.gif` is about 0.5 MB. If a new recording is much larger than 1 MB, shorten the session or
attach the file to a release and link to it from the README instead of committing it.
