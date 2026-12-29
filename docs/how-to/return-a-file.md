# Return an image or a file

**Goal:** let the agent see an image, a PDF or another file that an API answers with.

Without this, a file is replaced with a line such as `(binary body of 8090 bytes omitted)`. A file
stays in the agent's context for the rest of the conversation, so you turn it on for one operation at
a time. In releases after 0.17.0.

## Steps

### 1. List the types

```yaml
version: 1
api:
  baseUrl: https://httpbin.org
operations:
  picture:
    description: A test picture.
    request:
      method: GET
      path: /image/png
    response:
      files:
        - image/png
```

This call is [described by hand](describe-an-api-by-hand.md). `response.files` works the same for an
operation of an OpenAPI document. An entry is one type (`application/pdf`) or a range (`image/*`).

### 2. Set the size, if you need to

A file over 1 MiB is not returned. The size is counted as base64, a third more than the file itself:

```yaml
    response:
      files:
        - application/pdf
      maxFileBytes: 4000000
```

`http.maxResponseBytes` (5 MiB) applies as well.

## Check it worked

Call the tool. The text of the result ends with a line about the file, and the file follows it:

```text
HTTP 200 OK
Content-Type: image/png

(file of 8090 bytes, image/png, attached)
```

A line with `not returned` says why: see
[Fix common errors](fix-common-errors.md#a-file-that-is-not-returned).

What the agent can do with a file depends on the client. PNG, JPEG, GIF and WebP are sent as images,
audio as audio, and everything else as an embedded resource, which some clients ignore.
[Clients](../clients.md#clients-and-files) says what has been checked.

## Files at Google

Some Google methods, such as Drive's `files.get`, answer with a file's metadata or with its content.
With `response.files` the tool has an argument `alt`, and the agent asks for the content with
`alt: media`:

```yaml
operations:
  drive.files.get:
    response:
      files:
        - image/*
        - application/pdf
```

The content of a text file is then returned as text, whatever `files` lists.

## Related

- [A file as the answer](../configuration.md#a-file-as-the-answer) in the configuration reference
- [Upload a file](upload-a-file.md)

The first example was run on 2026-12-28 against a build after 0.17.0. The Google example has not been
run with an account.
