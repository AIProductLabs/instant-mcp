# Keep secrets between restarts

**Goal:** give Instant MCP a place to keep the secrets it obtains while it runs, so that they are
still there after a restart and are never on disk in plain text.

A `bearer` or `header` credential is a value you put in an environment variable, and needs none of
this. The store is for what the server is handed at run time, such as a refresh token. It is one
local file. Each record in it is encrypted with a key that you keep in an environment variable.

Per-person sign-in (`credentials.type: person`) writes to the store: it keeps each person's
tokens there, and it requires a store. This guide sets the store up and shows the commands that
look after it. [Let each person call the API as themselves](call-the-api-as-each-person.md) sets
that mode up, and shows the `auth` commands, which look after the people in the store.

This guide uses the [weather setup](README.md#before-you-start).

## Steps

### 1. Make a key

```sh
npx instant-mcp store key
```

It prints 43 characters: 32 random bytes in base64url. Nothing is saved. Put the key where you
keep the server's other secrets, and set it in the environment of the server:

```sh
export INSTANT_MCP_STORE_KEY=<the key>
```

- **The key is not the store.** With the file and without the key, nothing can be read. With the
  key and without the file, there is nothing to read. Keep them apart: the key in a secret
  manager or the host's secret settings, the file on the server's disk.
- **If you lose the key, the records are lost.** The people they belong to sign in again.

### 2. Name the store in the configuration

```yaml
store:
  path: ./instant-mcp-store.db
  keyEnv: INSTANT_MCP_STORE_KEY
```

`path` is the file, and a relative path is from the directory of the configuration file. `keyEnv`
is the name of the variable, never the key: a key written in the file is rejected.

### 3. Start the server

```sh
npx instant-mcp serve --config instant-mcp.yaml
```

```text
instant-mcp serve: store /path/to/instant-mcp-store.db: 0 record(s)
instant-mcp serve: serving 3 tool(s) over stdio
```

The file is made now, readable and writable by you alone (`-rw-------`). One server uses a store
at a time, and `instant-mcp-store.db.lock` beside the file is how a process claims it:

- **Without per-person sign-in**, the server holds the lock for as long as it runs. A second
  server on the same store does not start, and `store rotate` and `store delete` are refused
  until the server is stopped.
- **With per-person sign-in** (`server.auth.type: upstream`), the server holds the lock for each
  change only, so the lock file comes and goes. The `auth` commands, `store rotate` and
  `store delete` then run beside the server. A second server is not refused, and does not work:
  [run one instance](call-the-api-as-each-person.md#one-instance).

`instant-mcp-store.db.change` stays beside the file in both cases. It holds a number that every
change to the store raises, and no secret.

The server does not start when

- the variable is not set, or does not hold a key;
- other users can read or write the file (`chmod 600` it);
- the file is not a store, or holds records that another key encrypted;
- another server has it open (without per-person sign-in).

Each message says which, and none quotes a key or a record. They are listed in
[Fix common errors](fix-common-errors.md#the-store).

### 4. See what is kept

```sh
npx instant-mcp store list --config instant-mcp.yaml
```

```text
Store /path/to/instant-mcp-store.db: 2 record(s)

KIND                 OWNER           NAME            KEY               CREATED               LAST USED             EXPIRES
oauth-client         (server)        "registration"  e5123b516c5cb4b4  2026-12-09T03:43:59Z  2026-12-09T03:43:59Z  never
oauth-refresh-token  "auth0|6650f1"  "upstream"      e5123b516c5cb4b4  2026-12-09T03:43:59Z  2026-12-09T03:43:59Z  2027-01-08T03:43:59Z
```

- **No value is shown**, and none can be: `list` needs no key, and works while the server runs.
- **OWNER** is the person a record belongs to, as the identity provider names them (the `sub` of
  their token). `(server)` is a record of the server itself.
- **KEY** is the id of the key that encrypted the record. It identifies the key and says nothing
  about it.
- Times are UTC.

### 5. Remove one person's records

Stop the server first, unless it uses per-person sign-in. There, prefer
`instant-mcp auth remove <subject>`, which takes the subject as the provider names it:
[Looking after it](call-the-api-as-each-person.md#looking-after-it). Then:

```sh
npx instant-mcp store delete --config instant-mcp.yaml --owner 'auth0|6650f1'
```

```text
Deleted 1 record(s) of owner "auth0|6650f1" from /path/to/instant-mcp-store.db
```

Give the owner as `list` prints it, without the quotes. `list` prints it in full as a JSON string: where it shows `\"`, `\\` or a `\uXXXX` escape, give the character it stands for. `--owner ""` is the server's own records.
This needs no key, so it also removes records whose key is lost.

### 6. Replace the key

Make a new key. Name its variable first, and keep the old one after it:

```yaml
store:
  path: ./instant-mcp-store.db
  keyEnv: [INSTANT_MCP_STORE_KEY, INSTANT_MCP_STORE_KEY_OLD]
```

Put the new key in `INSTANT_MCP_STORE_KEY` and the old one in `INSTANT_MCP_STORE_KEY_OLD`. The
first key encrypts what is written from now on, and both read.

A server reads its keys when it starts, and not again. So before the next command:

- **Without per-person sign-in**, stop the server.
- **With per-person sign-in**, restart the server with both variables set. `store rotate` then
  runs beside it. A server that still has only the old key cannot read a record once `rotate` has
  re-encrypted it, and refuses everyone until it is restarted.

Then, with both variables set:

```sh
npx instant-mcp store rotate --config instant-mcp.yaml
```

```text
Re-encrypted 2 record(s) with the key in INSTANT_MCP_STORE_KEY (key id 7b148990648b18b3); 0 already used it.
Every record in /path/to/instant-mcp-store.db now uses that key: any other variable can be removed from store.keyEnv.
```

Now remove `INSTANT_MCP_STORE_KEY_OLD` from the file and from the environment, and start the
server, or restart it if it was running. `rotate` changes every record or none: if one cannot be read, it says which and leaves the
file as it was.

## What is deleted without you

- A record past its own expiry.
- A record that nothing read or wrote for `store.deleteUnusedAfterDays` days (default 90).

Both stop being readable at that moment, and are removed from the file when the server starts and
once an hour while it runs.

## Check it worked

```sh
ls -l instant-mcp-store.db
```

```text
-rw------- 1 you you 69 Dec  9 03:43 instant-mcp-store.db
```

and `npx instant-mcp store list --config instant-mcp.yaml` prints the path and a record count.
Start the server without the variable to see the refusal:

```text
instant-mcp serve: store.keyEnv: environment variable INSTANT_MCP_STORE_KEY is not set; run `instant-mcp store key` to make a key
```

## Related

- [The encrypted store](../configuration.md#the-encrypted-store) in the configuration reference:
  what is encrypted and what is not, the file, and Windows
- [Let each person call the API as themselves](call-the-api-as-each-person.md): per-person
  sign-in, which writes to the store
- [Add an API key or token](add-credentials.md)
- [Let people sign in with OAuth](sign-in-with-oauth.md)

The commands in this guide were run against a build of this repository after `instant-mcp` 0.5.0,
on Linux. The records in step 4 were written by a script, because no credential type wrote to
the store then. With per-person sign-in the kinds, owners and names differ:
[What per-person sign-in keeps](../configuration.md#what-per-person-sign-in-keeps) lists them.
