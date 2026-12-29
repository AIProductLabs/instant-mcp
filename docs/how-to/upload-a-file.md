# Upload a file

**Goal:** let the agent send a file to an API operation that takes `multipart/form-data`, or a file as
the whole body.

The example uses Swagger's public sandbox, which needs no key and keeps nothing of value. Do not
send it anything private.

## Steps

### 1. Allow the operation

An upload is a write, so its entry needs `allowWrite: true`. In an empty directory, download the
description:

```sh
curl -o openapi.json https://petstore.swagger.io/v2/swagger.json
```

Save this next to it as `instant-mcp.yaml`:

```yaml
version: 1

api:
  openapi: ./openapi.json
  baseUrl: https://petstore.swagger.io/v2

operations:
  uploadFile:
    allowWrite: true
```

### 2. Know what the agent sends

A file field is an object in the tool's `body`:

```json
{
  "petId": 1,
  "body": {
    "file": {
      "filename": "note.txt",
      "content": "hello",
      "encoding": "text",
      "contentType": "text/plain"
    }
  }
}
```

The agent passes the content itself, as text or as base64. A tool never takes a path: the server
does not read a file from its own machine. So the content passes through the model's context, and
a large file is slow and costly to send.

### 3. Set the size limit, if you need another one

A body over 1 MiB is refused. To change that:

```yaml
http:
  maxUploadBytes: 262144
```

## When the file is the whole body

Storage APIs often take the file itself, as `application/octet-stream` or `image/*`, with no form
around it. Such an operation is allowed in the same way, and the tool's `body` has no field and no
`filename`:

```json
{
  "body": {
    "content": "iVBORw0KGgo=",
    "encoding": "base64",
    "contentType": "image/png"
  }
}
```

`contentType` is there only when the description gives several types or a range. The size limit is the
same. For an API with no description, write
[`raw: true`](../configuration.md#a-text-or-binary-body) as the body of the call.

## Check it worked

Call the tool by hand:

```sh
npx @modelcontextprotocol/inspector --cli --method tools/call --tool-name uploadFile \
  --tool-arg petId=1 \
  --tool-arg 'body={"file":{"filename":"note.txt","content":"hello","encoding":"text"}}' \
  -- npx instant-mcp serve -c instant-mcp.yaml
```

The API answers with the name and the size it received:

```text
{"code":200,"type":"unknown","message":"additionalMetadata: null\nUploaded note.txt, 5 bytes"}
```

## Related

- [Multipart forms and files](../configuration.md#multipart-forms-and-files): every rule
- [One text or binary body](../configuration.md#one-text-or-binary-body)
- [Allow a write operation safely](allow-a-write.md)
- [Fix common errors](fix-common-errors.md)
