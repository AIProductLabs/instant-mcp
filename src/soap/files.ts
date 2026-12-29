// The other files a WSDL loads (specs/302-soap-snapshot): which ones a file
// names, and what address each has. The same rules are used when the files
// are collected and when the snapshot is read, so that a reference always
// finds the file that was collected for it.
import { posix } from "node:path";
import { childrenOf, type XmlNode } from "./tree.js";

export const WSDL_NS = "http://schemas.xmlsoap.org/wsdl/";
export const WSDL2_NS = "http://www.w3.org/ns/wsdl";
export const XSD_NS = "http://www.w3.org/2001/XMLSchema";

/** Most files of one description, the WSDL included. */
export const MAX_WSDL_FILES = 200;

export interface FileReference {
  readonly kind: "wsdl" | "import" | "include" | "redefine";
  /** As the file writes it. */
  readonly location: string;
}

/** The elements of a schema that load another file. */
const SCHEMA_REFERENCES: Readonly<Record<string, FileReference["kind"]>> = {
  import: "import",
  include: "include",
  redefine: "redefine",
  override: "redefine",
};

export function schemaReference(node: XmlNode): FileReference | undefined {
  const kind =
    node.ns === XSD_NS && Object.hasOwn(SCHEMA_REFERENCES, node.local)
      ? SCHEMA_REFERENCES[node.local]
      : undefined;
  const location = node.attributes.get("schemaLocation");
  return kind === undefined || location === undefined
    ? undefined
    : { kind, location };
}

/** Every file a file names, in the order it names them. */
export function referencesOf(root: XmlNode): FileReference[] {
  if (root.ns === XSD_NS && root.local === "schema")
    return root.children.flatMap((child) => schemaReference(child) ?? []);
  if (root.ns !== WSDL_NS || root.local !== "definitions") return [];
  return root.children.flatMap((child): FileReference[] => {
    if (child.ns !== WSDL_NS) return [];
    if (child.local === "import") {
      const location = child.attributes.get("location");
      return location === undefined ? [] : [{ kind: "wsdl", location }];
    }
    return child.local === "types"
      ? childrenOf(child, XSD_NS, "schema").flatMap(referencesOf)
      : [];
  });
}

const isHttp = (address: string) => /^https?:\/\//i.test(address);

export type ResolvedAddress =
  | { readonly address: string }
  /** Never read. `address` stands for it in the snapshot. */
  | { readonly address: string; readonly refused: string };

/**
 * The address of a file named in the file at `base`: a URL when `base` is
 * one, otherwise a path from the folder of the WSDL, with `/`. A path that
 * leaves the folder, or a URL named in a local file, is refused.
 */
export function resolveLocation(
  base: string,
  location: string,
): ResolvedAddress {
  const written = location.trim();
  if (isHttp(base)) {
    let url: URL;
    try {
      url = new URL(written, base);
    } catch {
      return { address: written, refused: "its address is not a valid URL" };
    }
    url.hash = "";
    return isHttp(url.href)
      ? { address: url.href }
      : { address: url.href, refused: "its address is not an https URL" };
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(written) || written.startsWith("//"))
    return {
      address: written,
      refused:
        "its address is a URL, and the files of a local WSDL are read from its folder only; save it there and write its relative path",
    };
  let path: string;
  try {
    path = decodeURIComponent(written);
  } catch {
    return { address: written, refused: "its address is not a valid path" };
  }
  // eslint-disable-next-line no-control-regex
  if (path === "" || path.startsWith("/") || /[\\\u0000]/.test(path))
    return {
      address: written,
      refused: "its address is not a relative path with '/'",
    };
  const joined = posix.normalize(posix.join(posix.dirname(base), path));
  return joined === ".." || joined.startsWith("../")
    ? { address: joined, refused: "its path leaves the folder of the WSDL" }
    : { address: joined };
}

/** An address as a message shows it: a query string may carry a token. */
export function displayAddress(address: string): string {
  if (!isHttp(address)) return address;
  try {
    const url = new URL(address);
    return `${url.origin}${url.pathname}`;
  } catch {
    return address.split("?")[0] ?? "";
  }
}
