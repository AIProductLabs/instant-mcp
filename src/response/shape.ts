import { parsePath, type PathStep } from "./path.js";

/** The `response` section of one operation, as validated configuration. */
export interface ResponseOptions {
  /** Keep only these paths. */
  readonly select?: readonly string[];
  /** Drop these paths. Applied after `select`. */
  readonly omit?: readonly string[];
  /** Cut the returned body to this many bytes. */
  readonly maxBytes?: number;
  /** Turn an XML answer into JSON first. For operations of kind `http`. */
  readonly xmlToJson?: boolean;
  /**
   * Return an answer of these media types as a file. Ranges such as
   * `image/*` are allowed. For operations of kind `http`.
   */
  readonly files?: readonly string[];
  /** The largest file, counted as base64. Only with `files`. */
  readonly maxFileBytes?: number;
  /** Response headers to return, by name. For operations of kind `http`. */
  readonly headers?: readonly string[];
  /**
   * Read an answer that arrives as a stream, server-sent events or one JSON
   * value per line, and return its items as a JSON list. Every limit is one
   * at which the items so far are returned. For operations of kind `http`.
   */
  readonly stream?: {
    /** Stop after this many items. Default 1000. */
    readonly maxItems?: number | undefined;
    /** Stop this long after the answer began. `http.timeoutMs` still holds. */
    readonly maxMs?: number | undefined;
    /** The name of the event that is the last one. Its data is an item. */
    readonly endEvent?: string | undefined;
    /** The text of the item that marks the end. It is not returned. */
    readonly endData?: string | undefined;
  };
}

/** What {@link ResponseShaper.shape} did to one JSON body. */
export interface ShapedBody {
  readonly text: string;
  /** UTF-8 size of `text`. */
  readonly bytes: number;
  /** `select` or `omit` was applied. */
  readonly filtered: boolean;
  /** `select` or `omit` is configured and the body did not parse as JSON. */
  readonly notJson: boolean;
  /** The body was longer than `maxBytes` and was cut. */
  readonly cut: boolean;
}

/** A set of paths, as a tree. `all` marks the end of a path. */
interface PathNode {
  all: boolean;
  readonly keys: Map<string, PathNode>;
  elements?: PathNode;
}

function newNode(): PathNode {
  return { all: false, keys: new Map() };
}

function buildTree(paths: readonly string[]): PathNode {
  const root = newNode();
  for (const text of paths) {
    const parsed = parsePath(text);
    // Configuration validation rejects a malformed path before this runs.
    if (!parsed.ok) throw new Error(`response path ${parsed.problem}`);
    let node = root;
    for (const step of parsed.steps) node = child(node, step);
    node.all = true;
  }
  return root;
}

function child(node: PathNode, step: PathStep): PathNode {
  if (step.kind === "elements") {
    node.elements ??= newNode();
    return node.elements;
  }
  let next = node.keys.get(step.key);
  if (next === undefined) {
    next = newNode();
    node.keys.set(step.key, next);
  }
  return next;
}

// `JSON.rawJSON` and the reviver's source text (Node.js 22) are not in the
// ES2022 library types.
interface RawJson {
  rawJSON(text: string): unknown;
  isRawJSON(value: unknown): boolean;
}
const rawJson = JSON as unknown as Partial<RawJson>;
const hasRawJson =
  typeof rawJson.rawJSON === "function" &&
  typeof rawJson.isRawJSON === "function";

/**
 * Parse JSON so that writing it back gives every number as the upstream
 * wrote it. A number a double cannot hold exactly (a 64-bit id, `1.0`) is
 * kept as its source text instead of being rounded.
 */
export function parseJsonExact(text: string): unknown {
  if (!hasRawJson) return JSON.parse(text) as unknown;
  const reviver = (
    _key: string,
    value: unknown,
    context?: { source?: string },
  ): unknown =>
    typeof value === "number" &&
    context?.source !== undefined &&
    String(value) !== context.source
      ? rawJson.rawJSON?.(context.source)
      : value;
  return JSON.parse(
    text,
    reviver as (key: string, value: unknown) => unknown,
  ) as unknown;
}

/** A number {@link parseJsonExact} kept as its source text. */
export function isRawJson(value: unknown): boolean {
  return hasRawJson && rawJson.isRawJSON?.(value) === true;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !(hasRawJson && rawJson.isRawJSON?.(value) === true)
  );
}

// `out[key] = v` would invoke the prototype setter for a key of `__proto__`.
function setOwn(out: Record<string, unknown>, key: string, value: unknown) {
  Object.defineProperty(out, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

const NOTHING = Symbol("nothing");

/** The part of `value` the paths in `node` name, or {@link NOTHING}. */
function select(value: unknown, node: PathNode): unknown {
  if (node.all) return value;
  if (Array.isArray(value)) {
    const elements = node.elements;
    if (elements === undefined) return NOTHING;
    return value
      .map((item) => select(item, elements))
      .filter((item) => item !== NOTHING);
  }
  if (isObject(value)) {
    if (node.keys.size === 0) return NOTHING;
    const out: Record<string, unknown> = {};
    // The order of the response is kept, not the order of the paths.
    for (const key of Object.keys(value)) {
      const next = node.keys.get(key);
      if (next === undefined) continue;
      const kept = select(value[key], next);
      if (kept !== NOTHING) setOwn(out, key, kept);
    }
    return out;
  }
  return NOTHING;
}

/** `value` without the parts the paths in `node` name. */
function omit(value: unknown, node: PathNode): unknown {
  if (Array.isArray(value)) {
    const elements = node.elements;
    if (elements === undefined) return value;
    if (elements.all) return [];
    return value.map((item) => omit(item, elements));
  }
  if (isObject(value)) {
    if (node.keys.size === 0) return value;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      const next = node.keys.get(key);
      if (next === undefined) setOwn(out, key, value[key]);
      else if (!next.all) setOwn(out, key, omit(value[key], next));
    }
    return out;
  }
  return value;
}

const encoder = new TextEncoder();

/** The longest prefix of `text` that is at most `maxBytes` of UTF-8. */
function cutToBytes(text: string, maxBytes: number): string | undefined {
  const bytes = encoder.encode(text);
  if (bytes.byteLength <= maxBytes) return undefined;
  let end = maxBytes;
  // Do not end inside a multi-byte character: back up over continuation bytes.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return new TextDecoder().decode(bytes.subarray(0, end));
}

/** Shapes the JSON results of one operation as its `response` section says. */
export class ResponseShaper {
  readonly #select: PathNode | undefined;
  readonly #omit: PathNode | undefined;
  readonly #maxBytes: number | undefined;
  /** Whether an XML answer is turned into JSON before it is shaped. */
  readonly xmlToJson: boolean;

  constructor(options: ResponseOptions) {
    if (options.select !== undefined && options.select.length > 0)
      this.#select = buildTree(options.select);
    if (options.omit !== undefined && options.omit.length > 0)
      this.#omit = buildTree(options.omit);
    this.#maxBytes = options.maxBytes;
    this.xmlToJson = options.xmlToJson === true;
  }

  get maxBytes(): number | undefined {
    return this.#maxBytes;
  }

  /** False when the options change nothing, so no shaper is needed. */
  get active(): boolean {
    return (
      this.#select !== undefined ||
      this.#omit !== undefined ||
      this.#maxBytes !== undefined ||
      this.xmlToJson
    );
  }

  /**
   * Whether a path names the value at `path` (object keys from the root)
   * with `[]`, which says that it is a list. XML does not say that of an
   * element there is one of.
   */
  isList(path: readonly string[]): boolean {
    let nodes = [this.#select, this.#omit].filter((node) => node !== undefined);
    for (const key of path)
      nodes = nodes
        .flatMap((node) => [node.keys.get(key), node.elements?.keys.get(key)])
        .filter((node) => node !== undefined);
    return nodes.some((node) => node.elements !== undefined);
  }

  /**
   * Shape a JSON body. A body that does not parse (for example one cut off
   * by the response size limit) keeps its text; `maxBytes` still applies.
   *
   * `redact` is applied to the text once it has been written back, before
   * `maxBytes` and before the size is measured. Writing JSON back can change
   * what a redaction finds (an escaped character becomes the character), so
   * the byte limit and the reported size have to be those of the redacted
   * text, which is what the agent is given.
   */
  shape(
    body: string,
    redact: (text: string) => string = (text) => text,
  ): ShapedBody {
    let text = body;
    let filtered = false;
    let notJson = false;
    if (this.#select !== undefined || this.#omit !== undefined) {
      let value: unknown = NOTHING;
      try {
        value = parseJsonExact(body);
      } catch {
        notJson = true;
      }
      if (!notJson) {
        if (this.#select !== undefined) {
          value = select(value, this.#select);
          // No path applies to a response of this type: nothing is kept.
          if (value === NOTHING) value = {};
        }
        if (this.#omit !== undefined) value = omit(value, this.#omit);
        text = redact(JSON.stringify(value));
        filtered = true;
      }
    }
    return this.#limited(text, filtered, notJson);
  }

  /** Apply `maxBytes` alone, to a text that is not JSON. */
  cut(text: string): ShapedBody {
    return this.#limited(text, false, false);
  }

  #limited(body: string, filtered: boolean, notJson: boolean): ShapedBody {
    let text = body;
    const shortened =
      this.#maxBytes === undefined
        ? undefined
        : cutToBytes(text, this.#maxBytes);
    if (shortened !== undefined) text = shortened;
    return {
      text,
      bytes: encoder.encode(text).byteLength,
      filtered,
      notJson,
      cut: shortened !== undefined,
    };
  }
}

/**
 * The line a tool result carries after a shaped body, so the agent knows the
 * result is not the whole response. Undefined when nothing was changed.
 */
export function shapingNote(
  shaped: ShapedBody,
  originalBytes: number,
  maxBytes: number | undefined,
): string | undefined {
  const sizes = `${shaped.bytes} of ${originalBytes} bytes returned`;
  const cut = `the result was cut to its first ${maxBytes ?? shaped.bytes} bytes`;
  if (shaped.filtered)
    return `[response shaped by the server configuration: fields were left out${shaped.cut ? ` and ${cut}` : ""}; ${sizes}]`;
  if (shaped.notJson)
    return `[response not shaped: the body is not valid JSON, so no fields were left out${shaped.cut ? `; ${cut}; ${sizes}` : ""}]`;
  if (shaped.cut)
    return `[response shaped by the server configuration: ${cut}; ${sizes}]`;
  return undefined;
}
