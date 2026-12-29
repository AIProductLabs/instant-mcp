// How `init --wsdl`, `operations --wsdl` and `refresh` read the files of a
// WSDL (specs/302-soap-snapshot): by download, from the origin of the WSDL and
// the origins the operator listed, or from the folder of a local WSDL. No
// credential is sent. A file that cannot be read is a gap, which the snapshot
// records; the WSDL itself must be read.
import { realpath } from "node:fs/promises";
import {
  basename,
  dirname,
  relative,
  isAbsolute,
  resolve,
  sep,
} from "node:path";
import type { HttpClient } from "../executor/index.js";
import { DescriptionFetchError, downloadDescription } from "../fetch/index.js";
import { readBoundedBytes } from "../openapi/parse.js";
import { OpenApiLoadError } from "../openapi/types.js";
import { decodeXml } from "../xml/decode.js";
import {
  displayAddress,
  MAX_WSDL_FILES,
  referencesOf,
  resolveLocation,
} from "./files.js";
import type { MissingFile, WsdlFile, WsdlFiles } from "./snapshot.js";
import { parseTree, XmlTreeError, type XmlNode } from "./tree.js";

/** Most downloads at one time. */
const MAX_DOWNLOADS = 4;

export class WsdlCollectError extends Error {
  override readonly name = "WsdlCollectError";
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** A file that was not read, and why, in words that do not change between runs. */
class Gap extends Error {
  constructor(
    readonly reason: string,
    readonly code: string,
  ) {
    super(reason);
  }
}

interface Read {
  readonly bytes: Uint8Array;
  readonly contentType: string;
  readonly base?: string;
}

/** Reads one address, at most `maxBytes`. Throws {@link Gap}. */
type Reader = (address: string, maxBytes: number) => Promise<Read>;

const tooLarge = (maxBytes: number) =>
  new WsdlCollectError(
    "too-large",
    `the files of the WSDL are more than ${maxBytes} bytes together; raise the limit with --max-document-bytes`,
  );

async function collect(
  first: string,
  read: Reader,
  maxBytes: number,
): Promise<WsdlFiles> {
  const files: WsdlFile[] = [];
  const missing: MissingFile[] = [];
  const seen = new Set([first]);
  let size = 0;
  let level = [first];
  while (level.length > 0) {
    const next: string[] = [];
    for (let at = 0; at < level.length; at += MAX_DOWNLOADS) {
      const batch = level.slice(at, at + MAX_DOWNLOADS);
      const left = maxBytes - size;
      // Settled together, then taken in the order they were named: the
      // snapshot does not depend on which answer came first.
      const results = await Promise.allSettled(
        batch.map((address) => read(address, left)),
      );
      for (const [i, result] of results.entries()) {
        const address = batch[i] ?? "";
        try {
          if (result.status === "rejected") throw result.reason;
          const { bytes, contentType, base } = result.value;
          size += bytes.byteLength;
          if (size > maxBytes) throw tooLarge(maxBytes);
          const { text, problem } = decodeXml(bytes, contentType);
          if (problem !== undefined)
            throw new Gap("its character set cannot be read", "parse-error");
          let root: XmlNode;
          try {
            root = parseTree(text);
          } catch (error) {
            if (!(error instanceof XmlTreeError)) throw error;
            throw new Gap(error.message, "parse-error");
          }
          files.push({ address, ...(base !== undefined && { base }), text });
          for (const { location, bases } of referencesOf(root)) {
            const resolved = resolveLocation(base ?? address, location, bases);
            if (seen.has(resolved.address)) continue;
            seen.add(resolved.address);
            if (seen.size > MAX_WSDL_FILES)
              throw new WsdlCollectError(
                "limit-exceeded",
                `the WSDL names more than ${MAX_WSDL_FILES} files`,
              );
            if ("refused" in resolved)
              missing.push({
                address: resolved.address,
                reason: resolved.refused,
              });
            else next.push(resolved.address);
          }
        } catch (error) {
          if (!(error instanceof Gap)) throw error;
          if (address === first)
            throw new WsdlCollectError(
              error.code,
              `cannot read the WSDL ${displayAddress(first)}: ${error.reason}`,
            );
          missing.push({ address, reason: error.reason });
        }
      }
    }
    level = next;
  }
  return { files, missing };
}

export interface DownloadWsdlOptions {
  /** Origins besides the WSDL's own that files may come from. */
  readonly importOrigins: readonly string[];
  readonly maxBytes: number;
  /** For each file. */
  readonly timeoutMs: number;
  readonly allowPrivateNetwork: boolean;
  readonly httpClient?: HttpClient;
}

/** What a failed download is called in the snapshot: no address, no numbers that vary. */
function gapReason(error: DescriptionFetchError): string {
  switch (error.code) {
    case "blocked-destination":
      return "it is at a private, loopback, link-local or reserved address";
    case "insecure-url":
      return "its address is not https";
    case "redirect-refused":
    case "too-many-redirects":
      return "it redirects to an address that is not allowed";
    case "http-status":
      return "the server did not answer with the file";
    case "timeout":
    case "network":
      return "it could not be downloaded";
    default:
      return "it cannot be downloaded";
  }
}

/** Download a WSDL and the files it names. Throws {@link WsdlCollectError}. */
export function downloadWsdl(
  url: string,
  options: DownloadWsdlOptions,
): Promise<WsdlFiles> {
  let first: URL;
  try {
    first = new URL(url);
  } catch {
    return Promise.reject(
      new WsdlCollectError("invalid-url", "the URL of the WSDL is not valid"),
    );
  }
  first.hash = "";
  const origins = new Set([first.origin, ...options.importOrigins]);
  return collect(
    first.href,
    async (address, maxBytes) => {
      const { origin } = new URL(address);
      if (!origins.has(origin))
        throw new Gap(
          `its origin ${origin} is not allowed; list it in api.soap.importOrigins (--import-origin) to read it`,
          "origin-not-allowed",
        );
      try {
        const { bytes, finalUrl, contentType } = await downloadDescription(
          address,
          {
            maxBytes,
            timeoutMs: options.timeoutMs,
            allowPrivateNetwork: options.allowPrivateNetwork,
            allowedOrigins: origins,
            ...(options.httpClient !== undefined && {
              httpClient: options.httpClient,
            }),
          },
        );
        return {
          bytes,
          contentType,
          ...(finalUrl.href !== address && { base: finalUrl.href }),
        };
      } catch (error) {
        if (!(error instanceof DescriptionFetchError)) throw error;
        if (error.code === "too-large") throw tooLarge(options.maxBytes);
        // The WSDL itself: the downloader's own words, which say what to do.
        throw new Gap(
          address === first.href ? error.message : gapReason(error),
          error.code,
        );
      }
    },
    options.maxBytes,
  );
}

/** Read a local WSDL and the files it names in its folder. Throws {@link WsdlCollectError}. */
export async function readWsdlFolder(
  path: string,
  maxBytes: number,
): Promise<WsdlFiles> {
  const file = resolve(path);
  const folder = dirname(file);
  const codeOf = (error: unknown) =>
    (error as NodeJS.ErrnoException).code === "ENOENT"
      ? new Gap("the file does not exist", "file-not-found")
      : new Gap("the file cannot be read", "file-not-found");
  let real: string;
  try {
    real = await realpath(folder);
  } catch (error) {
    throw new WsdlCollectError(
      "file-not-found",
      `cannot read the WSDL ${file}: ${codeOf(error).reason}`,
    );
  }
  return collect(
    basename(file),
    async (address, left) => {
      try {
        // A link out of the folder leaves it as `..` does. What is read is
        // the path that was checked, with its links already followed.
        const target = await realpath(resolve(folder, address));
        const inside = relative(real, target);
        if (
          address !== basename(file) &&
          (inside === ".." ||
            inside.startsWith(`..${sep}`) ||
            isAbsolute(inside))
        )
          throw new Gap(
            "its path leaves the folder of the WSDL",
            "file-not-found",
          );
        // Its kind and size are checked on the open file, not by its path.
        return { bytes: await readBoundedBytes(target, left), contentType: "" };
      } catch (error) {
        if (error instanceof Gap) throw error;
        if (!(error instanceof OpenApiLoadError)) throw codeOf(error);
        if (error.code === "too-large") throw tooLarge(maxBytes);
        throw error.code === "not-a-file"
          ? new Gap("it is not a file", "not-a-file")
          : new Gap("the file cannot be read", "file-not-found");
      }
    },
    maxBytes,
  );
}
