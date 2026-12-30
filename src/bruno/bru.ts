// The Bru language: a file of blocks, each `name { ... }`. A block holds pairs
// (`name: value`, one on a line), or text that is indented by two spaces.
// Read as Bruno's own grammar does (packages/bruno-lang), without running
// anything, and in time proportional to the length of the file.

/** One `name: value`. A `~` before the name switches it off. */
export interface BruPair {
  readonly name: string;
  readonly value: string;
  readonly disabled: boolean;
  /** Of an `@description('...')` on the line before. */
  readonly description?: string;
}

export interface BruBlock {
  readonly name: string;
  readonly pairs: readonly BruPair[];
  /** Of a block that holds text, "" for another. */
  readonly text: string;
}

/** The file is not in the Bru language. */
export class BruSyntaxError extends Error {}

/** Blocks whose content is text, and not pairs. */
const TEXT_BLOCK =
  /^(?:body(?::(?:json|text|xml|sparql|graphql|graphql:vars))?|script:.*|tests|docs|example)$/;

const outdent = (text: string, spaces: number): string =>
  text
    .split(/\r\n|\r|\n/)
    .map((line) => line.slice(Math.min(spaces, line.search(/[^ ]|$/))))
    .join("\n");

class Reader {
  private at = 0;

  constructor(private readonly text: string) {}

  /** What `pattern`, which is sticky, matches here; the reader moves past it. */
  private take(pattern: RegExp): RegExpExecArray | undefined {
    pattern.lastIndex = this.at;
    const match = pattern.exec(this.text);
    if (match === null) return undefined;
    this.at = pattern.lastIndex;
    return match;
  }

  /** The text up to `end`, which the reader moves past. */
  private until(end: string): string | undefined {
    const found = this.text.indexOf(end, this.at);
    if (found === -1) return undefined;
    const text = this.text.slice(this.at, found);
    this.at = found + end.length;
    return text;
  }

  blocks(): BruBlock[] {
    const blocks: BruBlock[] = [];
    for (;;) {
      this.take(/\s*/y);
      if (this.at === this.text.length) return blocks;
      // Of an environment file: `extends: base`, `color: #fff`.
      if (this.take(/(?:extends|color)[ \t]*:.*/y) !== undefined) continue;
      const name = this.take(/([A-Za-z][^\s{[]*)[ \t]*(?=[{[])/y)?.[1];
      if (name === undefined) throw new BruSyntaxError();
      if (this.take(/\[/y) !== undefined) {
        // `vars:secret [a, b]`: names, whose values Bruno does not write down.
        if (this.until("]") === undefined) throw new BruSyntaxError();
        blocks.push({ name, pairs: [], text: "" });
        continue;
      }
      this.at++;
      if (this.take(/[ \t]*\}/y) !== undefined)
        blocks.push({ name, pairs: [], text: "" });
      else if (TEXT_BLOCK.test(name))
        blocks.push({ name, pairs: [], text: this.textBlock() });
      else blocks.push({ name, pairs: this.pairs(), text: "" });
    }
  }

  /** Up to the first line that starts with the closing brace. */
  private textBlock(): string {
    const text = this.until("\n}");
    if (text === undefined) throw new BruSyntaxError();
    return outdent(text.replace(/^[ \t]*(?:\r?\n)*/, ""), 2).trimEnd();
  }

  private pairs(): BruPair[] {
    const pairs: BruPair[] = [];
    for (;;) {
      this.take(/\s*/y);
      if (this.take(/\}/y) !== undefined) return pairs;
      const description = this.annotations();
      this.take(/\s*/y);
      const quoted = this.take(/(~?)"((?:\\"|[^"\r\n])*)"[ \t]*:/y);
      const key = quoted ?? this.take(/(~?)([^\r\n:]*):/y);
      if (key === undefined) throw new BruSyntaxError();
      const [, off = "", name = ""] = key;
      pairs.push({
        name: quoted ? name.replaceAll('\\"', '"') : name.trimEnd(),
        value: this.value(),
        disabled: off !== "",
        ...(description !== undefined && { description }),
      });
    }
  }

  /** `@name` or `@name(argument)`, each on a line before a pair. */
  private annotations(): string | undefined {
    let description: string | undefined;
    for (;;) {
      this.take(/\s*/y);
      // `@name: value` is a pair, whose name starts so.
      const name = this.take(/@([^()\s:]+)(?=\(|[ \t]*\r?\n)/y)?.[1];
      if (name === undefined) return description;
      if (this.take(/\(/y) === undefined) continue;
      const argument = this.argument();
      if (name === "description") description = argument;
    }
  }

  private argument(): string {
    const quote = this.take(/'''|'|"/y)?.[0];
    let argument: string | undefined;
    if (quote === '"')
      argument = this.take(/((?:\\[^]|[^"\\])*)"/y)?.[1]?.replace(
        /\\(["\\nrt])/g,
        (_, char: string) => ({ n: "\n", r: "\r", t: "\t" })[char] ?? char,
      );
    else if (quote !== undefined) argument = this.until(quote);
    if (quote === undefined) argument = this.until(")");
    else if (this.take(/\)/y) === undefined) throw new BruSyntaxError();
    if (argument === undefined) throw new BruSyntaxError();
    return quote === "'''" ? outdent(argument, 64).trim() : argument;
  }

  /** On the line; or in `'''`, or a list in brackets, on several. */
  private value(): string {
    this.take(/[ \t]*/y);
    if (this.text.startsWith("'''", this.at)) {
      const start = this.at;
      this.at += 3;
      const text = this.until("'''");
      if (text !== undefined) {
        this.take(/.*/y); // An `@contentType(...)`.
        return outdent(text.replace(/^\r?\n/, ""), 4).trimEnd();
      }
      this.at = start;
    }
    if (this.take(/\[[ \t]*\r?\n/y) !== undefined) {
      const items: string[] = [];
      while (this.take(/\s*\]/y) === undefined) {
        const item = this.take(/\s*([^\s\]]+)[ \t]*(?=\r?\n)/y)?.[1];
        if (item === undefined) throw new BruSyntaxError();
        items.push(item);
      }
      return items.join(" ");
    }
    return (this.take(/.*/y)?.[0] ?? "").trim();
  }
}

/** The blocks of a file, in their order. */
export const parseBru = (text: string): BruBlock[] => new Reader(text).blocks();
