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
  /** Each `xml:base` around it, the outermost first. */
  readonly bases: readonly string[];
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
    : { kind, location, bases: node.bases };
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
      return location === undefined
        ? []
        : [{ kind: "wsdl", location, bases: child.bases }];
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
 * leaves the folder, or a URL named in a local file, is refused. `bases` are
 * the `xml:base` values around the name, the outermost first: each one moves
 * where the next starts, and none changes what may be read.
 */
export function resolveLocation(
  base: string,
  location: string,
  bases: readonly string[] = [],
): ResolvedAddress {
  const steps = [...bases, location].map((step) => step.trim());
  return isHttp(base) ? resolveUrl(base, steps) : resolvePath(base, steps);
}

// A refused address keeps the step that was refused, and what follows it, so
// that it is never the address of a file that is read.
function resolveUrl(base: string, steps: readonly string[]): ResolvedAddress {
  let from = base;
  for (const [i, step] of steps.entries())
    try {
      from = new URL(step, from).href;
    } catch {
      return {
        address: steps.slice(i).join(""),
        refused: `its ${i < steps.length - 1 ? "xml:base" : "address"} is not a valid URL`,
      };
    }
  const url = new URL(from);
  url.hash = "";
  return isHttp(url.href)
    ? { address: url.href }
    : { address: url.href, refused: "its address is not an https URL" };
}

function resolvePath(base: string, steps: readonly string[]): ResolvedAddress {
  let joined = base;
  for (const [i, step] of steps.entries()) {
    const isBase = i < steps.length - 1;
    const refuse = (why: string): ResolvedAddress => ({
      address: steps.slice(i).join(""),
      refused: `its ${isBase ? "xml:base" : "address"} is ${why}`,
    });
    if (/^[a-z][a-z0-9+.-]*:/i.test(step) || step.startsWith("//"))
      return refuse(
        "a URL, and the files of a local WSDL are read from its folder only; save it there and write its relative path",
      );
    let path: string;
    try {
      path = decodeURIComponent(step);
    } catch {
      return refuse("not a valid path");
    }
    // An empty base changes nothing.
    if (isBase && path === "") continue;
    // eslint-disable-next-line no-control-regex
    if (path === "" || path.startsWith("/") || /[\\\u0000]/.test(path))
      return refuse("not a relative path with '/'");
    // A base that ends in `.` or `..` is a folder, as in a URL.
    if (isBase && /(?:^|\/)\.\.?$/.test(path)) path += "/";
    // From the folder of what came before: all up to its last `/`.
    joined = posix.normalize(
      joined.slice(0, joined.lastIndexOf("/") + 1) + path,
    );
  }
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
