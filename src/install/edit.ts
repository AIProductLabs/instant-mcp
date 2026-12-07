// Changing one server entry in a client's JSON configuration file, and
// nothing else in it. Pure text in, text out: the caller reads and writes.

/** The file cannot be changed safely. `reason` never contains file content. */
export class ClientConfigError extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = "ClientConfigError";
  }
}

/** A client configuration file, parsed, with what is needed to write it back. */
export interface ClientDocument {
  readonly root: Record<string, unknown>;
  readonly indent: string;
  readonly finalNewline: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Parse the text of a client configuration file. `undefined` (no file) and
 * an empty file are an empty configuration. Anything that is not a JSON
 * object throws: the file is then left alone.
 */
export function parseClientDocument(text: string | undefined): ClientDocument {
  // A byte order mark is not part of the JSON.
  const raw = text ?? "";
  const body = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  if (body.trim() === "") return { root: {}, indent: "  ", finalNewline: true };
  let root: unknown;
  try {
    root = JSON.parse(body);
  } catch {
    // The parser's message can quote the file, which may hold secrets.
    throw new ClientConfigError("is not valid JSON");
  }
  if (!isPlainObject(root))
    throw new ClientConfigError("does not contain a JSON object");
  return {
    root,
    indent: /^([ \t]+)\S/m.exec(body)?.[1] ?? "  ",
    finalNewline: /\n\s*$/.test(body),
  };
}

function servers(
  doc: ClientDocument,
  key: string,
): Record<string, unknown> | undefined {
  if (!Object.hasOwn(doc.root, key)) return undefined;
  const value = doc.root[key];
  if (!isPlainObject(value))
    throw new ClientConfigError(`has a "${key}" field that is not an object`);
  return value;
}

/** Whether the file has a server entry with this name. */
export function hasEntry(
  doc: ClientDocument,
  key: string,
  name: string,
): boolean {
  const all = servers(doc, key);
  return all !== undefined && Object.hasOwn(all, name);
}

// defineProperty, not assignment: a name such as "constructor" must become
// an own field of the JSON object, whatever the name is.
function setOwn(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/**
 * The file's text with the entry added or replaced. Every other field keeps
 * its value and its position; a replaced entry keeps its position too.
 */
export function withEntry(
  doc: ClientDocument,
  key: string,
  name: string,
  entry: Record<string, unknown>,
): string {
  const all = { ...(servers(doc, key) ?? {}) };
  setOwn(all, name, entry);
  const root = { ...doc.root };
  setOwn(root, key, all);
  return render(doc, root);
}

/** The file's text without the entry. The entry must exist. */
export function withoutEntry(
  doc: ClientDocument,
  key: string,
  name: string,
): string {
  const all = Object.fromEntries(
    Object.entries(servers(doc, key) ?? {}).filter(([other]) => other !== name),
  );
  const root = { ...doc.root };
  setOwn(root, key, all);
  return render(doc, root);
}

function render(doc: ClientDocument, root: Record<string, unknown>): string {
  return (
    JSON.stringify(root, null, doc.indent) + (doc.finalNewline ? "\n" : "")
  );
}
