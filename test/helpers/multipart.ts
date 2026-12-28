// A strict reader of `multipart/form-data`, written from RFC 2046 and
// RFC 7578 and not from the encoder: any deviation throws.

export interface ReadPart {
  readonly name: string;
  readonly filename?: string;
  readonly contentType?: string;
  readonly data: Buffer;
}

export function readMultipart(contentType: string, body: Uint8Array) {
  const boundary = /^multipart\/form-data; boundary=([0-9a-z-]{1,70})$/.exec(
    contentType,
  )?.[1];
  if (boundary === undefined) throw new Error(`content type: ${contentType}`);
  const bytes = Buffer.concat([Buffer.from("\r\n"), body]);
  const delimiter = Buffer.from(`\r\n--${boundary}`);
  const parts: ReadPart[] = [];
  let at = bytes.indexOf(delimiter);
  if (at !== 0) throw new Error("does not start with the boundary");
  for (;;) {
    const start = at + delimiter.length;
    const mark = bytes.toString("latin1", start, start + 2);
    if (mark === "--") {
      if (bytes.toString("latin1", start + 2) !== "\r\n")
        throw new Error("something follows the last boundary");
      return { boundary, parts };
    }
    if (mark !== "\r\n") throw new Error("a boundary inside a line");
    const next = bytes.indexOf(delimiter, start);
    const blank = bytes.indexOf("\r\n\r\n", start);
    if (next < 0 || blank < 0 || blank > next) throw new Error("no headers");
    const headers = bytes.toString("utf8", start + 2, blank).split("\r\n");
    const disposition =
      /^Content-Disposition: form-data; name="([^"\r\n]+)"(?:; filename="([^"\r\n]+)")?$/.exec(
        headers[0] ?? "",
      );
    const type = /^Content-Type: ([^\r\n]+)$/.exec(headers[1] ?? "");
    if (disposition === null || headers.length !== (type === null ? 1 : 2))
      throw new Error(`headers: ${JSON.stringify(headers)}`);
    parts.push({
      name: disposition[1] ?? "",
      ...(disposition[2] !== undefined && { filename: disposition[2] }),
      ...(type?.[1] !== undefined && { contentType: type[1] }),
      data: bytes.subarray(blank + 4, next),
    });
    at = next;
  }
}
