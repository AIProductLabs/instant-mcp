// The snapshot of a WSDL (specs/302-soap-snapshot): one JSON file with every
// file of the description, as text, in import order. It holds the files and
// not a model of them: the model is made at load. The pin is the SHA-256 of
// its bytes.
import { z } from "zod";

const FORMAT = "instant-mcp-wsdl";
const VERSION = 1;

/** One file, exactly as it was read. */
export interface WsdlFile {
  /** The URL it was asked for at, or its path from the folder of the WSDL. */
  readonly address: string;
  /** Where it came from after a redirect: what its own references start from. */
  readonly base?: string;
  readonly text: string;
}

/** A file that is named and was not read. */
export interface MissingFile {
  readonly address: string;
  readonly reason: string;
}

export interface WsdlFiles {
  /** The WSDL first. */
  readonly files: readonly WsdlFile[];
  readonly missing: readonly MissingFile[];
}

/** A snapshot that cannot be used. Says why, once. */
export class WsdlError extends Error {
  override readonly name = "WsdlError";
}

const snapshotSchema = z.strictObject({
  format: z.literal(FORMAT),
  version: z.literal(VERSION),
  files: z
    .array(
      z.strictObject({
        address: z.string(),
        base: z.string().optional(),
        lines: z.array(z.string()),
      }),
    )
    .min(1),
  missing: z.array(z.strictObject({ address: z.string(), reason: z.string() })),
});

/**
 * The largest snapshot file for a limit on the files' text: as JSON the same
 * text is longer, by its quotes and by what stands around each line.
 */
export const snapshotLimit = (maxBytes: number): number => maxBytes * 3;

/** The bytes of a snapshot. A line of a file is a line of the snapshot. */
export function renderSnapshot({ files, missing }: WsdlFiles): Uint8Array {
  return new TextEncoder().encode(
    `${JSON.stringify(
      {
        format: FORMAT,
        version: VERSION,
        files: files.map(({ address, base, text }) => ({
          address,
          ...(base !== undefined && { base }),
          lines: text.split("\n"),
        })),
        missing: missing.map(({ address, reason }) => ({ address, reason })),
      },
      null,
      1,
    )}\n`,
  );
}

/** Read a snapshot back. Throws {@link WsdlError}. */
export function parseSnapshot(bytes: Uint8Array, maxBytes: number): WsdlFiles {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new WsdlError("it is not JSON");
  }
  const parsed = snapshotSchema.safeParse(value);
  if (!parsed.success)
    throw new WsdlError(
      `it is not a snapshot written by init --wsdl (format ${FORMAT}, version ${VERSION})`,
    );
  const files = parsed.data.files.map(({ address, base, lines }) => ({
    address,
    ...(base !== undefined && { base }),
    text: lines.join("\n"),
  }));
  let size = 0;
  for (const { text } of files) size += Buffer.byteLength(text);
  if (size > maxBytes)
    throw new WsdlError(
      `its files are ${size} bytes together, more than the limit of ${maxBytes}; set api.maxDocumentBytes to raise it`,
    );
  return { files, missing: parsed.data.missing };
}
