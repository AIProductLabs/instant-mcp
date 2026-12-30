import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { extname } from "node:path";
import { Composer, Lexer, Parser, type CST, type Document } from "yaml";
import { sanitizeLine } from "./sanitize.js";
import { OpenApiLoadError } from "./types.js";
import type { Json } from "./refs.js";

export const DEFAULT_MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;
/** Hard ceiling for a configured document size limit. */
export const MAX_DOCUMENT_BYTES_LIMIT = 64 * 1024 * 1024;
const MAX_YAML_ALIASES = 100;
const MAX_PARSER_MESSAGE_LENGTH = 300;
/**
 * Deepest nesting accepted in a YAML document. The YAML composer recurses
 * once per level, and running out of stack there can end the process instead
 * of raising an error, so the depth is checked before it runs. Real
 * descriptions nest a few dozen levels; schemas are cut off at 64 anyway.
 */
export const MAX_YAML_DEPTH = 256;
/** `O_NONBLOCK` is not defined on Windows, where opening never blocks this way. */
const OPEN_FLAGS =
  constants.O_RDONLY | ((constants as { O_NONBLOCK?: number }).O_NONBLOCK ?? 0);

/** Not defined on Windows. A caller that must know there looks first. */
const NO_FOLLOW = (constants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;

/** Read a local file, refusing anything that is not a regular file or is over `maxBytes`. */
export async function readBoundedFile(
  path: string,
  maxBytes: number,
): Promise<string> {
  return decodeDocument(await readBoundedBytes(path, maxBytes));
}

/** Decode document bytes as UTF-8, refusing invalid sequences. */
export function decodeDocument(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new OpenApiLoadError(
      "parse-error",
      "OpenAPI document is not valid UTF-8",
    );
  }
}

/** Like {@link readBoundedFile}, but returns the bytes exactly as stored. */
export async function readBoundedBytes(
  path: string,
  maxBytes: number,
  options: {
    /** Refuse a path that is itself a link, where the system can say so. */
    readonly noFollow?: boolean;
  } = {},
): Promise<Uint8Array> {
  let handle;
  try {
    // Non-blocking, so that opening a FIFO with no writer returns at once.
    // What was opened is checked on the handle below, never by path: a check
    // before the open could be about a different file than the one opened.
    handle = await open(
      path,
      options.noFollow === true ? OPEN_FLAGS | NO_FOLLOW : OPEN_FLAGS,
    );
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // Where a directory cannot be opened for reading at all (Windows).
    if (code === "EISDIR")
      throw new OpenApiLoadError(
        "not-a-file",
        `OpenAPI document is not a regular file: ${path}`,
      );
    if (code === "ENOENT")
      throw new OpenApiLoadError(
        "file-not-found",
        `OpenAPI document not found: ${path}`,
      );
    throw new OpenApiLoadError(
      "file-not-found",
      `cannot open OpenAPI document ${path}: ${code ?? "error"}`,
    );
  }
  try {
    const stats = await handle.stat();
    if (!stats.isFile())
      throw new OpenApiLoadError(
        "not-a-file",
        `OpenAPI document is not a regular file: ${path}`,
      );
    if (stats.size > maxBytes) {
      throw new OpenApiLoadError(
        "too-large",
        `OpenAPI document is ${stats.size} bytes; the limit is ${maxBytes}`,
      );
    }
    // Size the buffer from stat rather than the limit, so a raised limit does
    // not allocate memory a small document never uses. One spare byte, and
    // growing up to maxBytes + 1, catches a file that grows after stat.
    let buffer = Buffer.alloc(stats.size + 1);
    let total = 0;
    for (;;) {
      if (total === buffer.length) {
        const grown = Buffer.alloc(Math.min(buffer.length * 2, maxBytes + 1));
        buffer.copy(grown, 0, 0, total);
        buffer = grown;
      }
      const { bytesRead } = await handle.read(
        buffer,
        total,
        buffer.length - total,
        total,
      );
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > maxBytes) {
        throw new OpenApiLoadError(
          "too-large",
          `OpenAPI document exceeds the ${maxBytes}-byte limit`,
        );
      }
    }
    return buffer.subarray(0, total);
  } finally {
    await handle.close();
  }
}

export type DocumentFormat = "json" | "yaml";

/** `.json` files parse as JSON; everything else as YAML (a superset of JSON). */
export function formatForPath(path: string): DocumentFormat {
  return extname(path).toLowerCase() === ".json" ? "json" : "yaml";
}

/**
 * A parser's message for an error report. Parsers quote the text they could
 * not read, and that text is the untrusted document: keep it to one bounded
 * line with nothing that can hide or reorder what the operator sees.
 */
function parserMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  return (
    sanitizeLine(message.split("\n")[0], MAX_PARSER_MESSAGE_LENGTH) ??
    "the document could not be parsed"
  );
}

export function parseDocumentText(text: string, format: DocumentFormat): Json {
  if (format === "json") {
    try {
      return JSON.parse(text) as Json;
    } catch (error) {
      throw new OpenApiLoadError(
        "parse-error",
        `invalid JSON: ${parserMessage(error)}`,
      );
    }
  }
  try {
    const doc = composeYaml(text);
    const problem = doc.errors[0] ?? doc.warnings[0];
    if (problem) throw problem;
    return doc.toJS({ maxAliasCount: MAX_YAML_ALIASES }) as Json;
  } catch (error) {
    throw new OpenApiLoadError(
      "parse-error",
      `invalid YAML: ${parserMessage(error)}`,
    );
  }
}

/** A value nested inside a YAML token: a collection's keys and values, a document's content. */
function nestedTokens(token: CST.Token): CST.Token[] {
  const out: CST.Token[] = [];
  if (token.type === "document") {
    if (token.value) out.push(token.value);
  } else if ("items" in token) {
    for (const item of token.items) {
      if ("key" in item && item.key) out.push(item.key);
      if (item.value) out.push(item.value);
    }
  }
  return out;
}

/** True when anything in `token` is nested more than `max` levels. Does not recurse. */
function nestsDeeperThan(token: CST.Token, max: number): boolean {
  const pending = [{ token, depth: 0 }];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (next.depth > max) return true;
    for (const nested of nestedTokens(next.token))
      pending.push({ token: nested, depth: next.depth + 1 });
  }
  return false;
}

/** Raised for a YAML document nested deeper than {@link MAX_YAML_DEPTH}. */
function tooDeep(): Error {
  return new Error(`the document nests deeper than ${MAX_YAML_DEPTH} levels`);
}

/**
 * The tokens of `text`, one top-level token at a time, as the consumer asks
 * for them, and never one nested past the limit.
 *
 * The depth is checked twice. While a token is being read, the tokenizer
 * keeps the tokens still open on a stack, each one inside the one before it,
 * starting with the document: a stack longer than the limit plus that
 * document means a token deeper than the limit, and reading stops there, so
 * the work on a deeply nested document is proportional to the limit, not to
 * the size of the text. A finished token is walked once more before it is
 * handed on, since closing a token can move it one level down. The tokenizer
 * keeps its own stack, so it reads any depth without recursing.
 */
function* shallowTokens(text: string): Generator<CST.Token> {
  const parser = new Parser();
  function* checked(tokens: Iterable<CST.Token>): Generator<CST.Token> {
    for (const token of tokens) {
      if (nestsDeeperThan(token, MAX_YAML_DEPTH)) throw tooDeep();
      yield token;
    }
  }
  for (const lexeme of new Lexer().lex(text)) {
    yield* checked(parser.next(lexeme));
    if (parser.stack.length > MAX_YAML_DEPTH + 1) throw tooDeep();
  }
  yield* checked(parser.end());
}

/**
 * What `parseDocument` of the yaml package does, with one step added: the
 * tokens are checked for depth before they are composed. Tokens are read and
 * composed one document at a time, and reading stops when a second document
 * appears. The composer reads one document ahead, so a file of many
 * documents costs no more than its first three.
 */
function composeYaml(text: string): Document.Parsed {
  const composer = new Composer({
    uniqueKeys: true,
    merge: false,
    strict: true,
    prettyErrors: false,
    stringKeys: true,
  });
  let first: Document.Parsed | undefined;
  for (const doc of composer.compose(shallowTokens(text), true, text.length)) {
    if (first !== undefined) {
      throw new Error("the file holds more than one YAML document");
    }
    first = doc;
  }
  // The composer always yields a document, an empty one for empty text.
  if (first === undefined) throw new Error("the document is empty");
  return first;
}
