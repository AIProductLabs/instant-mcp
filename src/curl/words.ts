// A command as a shell reads it, without a shell: quotes, escapes and line
// breaks. Nothing is run and nothing is looked up. A `$NAME` becomes the
// placeholder `{{NAME}}`; what only a shell could work out is refused.

/** Why a curl command cannot be read. The message never quotes it. */
export class CurlImportError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "CurlImportError";
  }
}

const unsupported = (what: string) =>
  new CurlImportError("unsupported-syntax", what);

const ESCAPES: Readonly<Record<string, string>> = {
  a: "\x07",
  b: "\b",
  e: "\x1b",
  E: "\x1b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
  v: "\v",
};
/** An escape of `$'...'`, as the copied command of a browser has them. */
const ESCAPE =
  /\\(?:x([0-9a-fA-F]{1,2})|u([0-9a-fA-F]{1,4})|U([0-9a-fA-F]{1,8})|([0-7]{1,3})|([^]))/g;

function unescaped(text: string): string {
  return text.replace(
    ESCAPE,
    (_, x?: string, u?: string, U?: string, octal?: string, other?: string) => {
      const hex = x ?? u ?? U;
      if (hex === undefined && octal === undefined)
        return ESCAPES[other ?? ""] ?? other ?? "";
      const code = parseInt(hex ?? octal ?? "", hex === undefined ? 8 : 16);
      return code > 0x10ffff ? "\ufffd" : String.fromCodePoint(code);
    },
  );
}

/**
 * Half of a surrogate pair cannot be encoded; it becomes U+FFFD. A byte order
 * mark at the start of a word is a part of it, and stays.
 */
const wellFormed = (value: string): string =>
  new TextDecoder("utf-8", { ignoreBOM: true }).decode(
    new TextEncoder().encode(value),
  );

const VARIABLE = /\$(?:([A-Za-z_][A-Za-z0-9_]*|[0-9])|\{(\w+)\}|([({]))?/y;
const PLAIN = /[^\s\\'"$`|&;<>^#]+/y;
const IN_QUOTES = /[^\\"$`]+/y;
const ANSI = /\$'((?:[^'\\]|\\[^])*)'/y;

/**
 * The words of the first command. What it is piped into and where its output
 * goes say nothing about the request, and are left out. A second command is
 * refused: it would be ignored without a word.
 */
export function shellWords(source: string): string[] {
  const text = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const words: string[] = [];
  let word: string | undefined;
  /** What the words go into: the command, a pipe after it, or nothing more. */
  let state: "command" | "pipe" | "over" = "command";
  /** A `|` that no word follows yet: the command goes on in the next line. */
  let piped = false;
  /** The next word is a file the output goes to. */
  let target = false;
  let i = 0;

  const match = (pattern: RegExp): RegExpExecArray | null => {
    pattern.lastIndex = i;
    const found = pattern.exec(text);
    if (found !== null) i = pattern.lastIndex;
    return found;
  };
  const add = (part: string): void => {
    if (state === "over")
      throw new CurlImportError(
        "several-commands",
        "there is more than one command: give one curl command alone, and put a URL that has & or ; in quotes",
      );
    piped = false;
    word = (word ?? "") + part;
  };
  const end = (): void => {
    if (word === undefined) return;
    if (target) target = false;
    else if (state === "command") words.push(wellFormed(word));
    word = undefined;
  };
  const variable = (): void => {
    const found = match(VARIABLE);
    if (found?.[3] !== undefined)
      throw unsupported(
        "the command has $(...) or a ${...} that is not a plain name, which only a shell can work out: write a value or a $NAME in its place",
      );
    const name = found?.[1] ?? found?.[2];
    add(name === undefined ? "$" : `{{${name}}}`);
  };
  const backtick = () =>
    unsupported(
      "the command has a backtick, which runs a command in bash and continues a line in PowerShell: write it for bash, without one",
    );

  while (i < text.length) {
    const char = text[i] ?? "";
    const next = text[i + 1];
    if (char === "\\") {
      // A line that goes on, or one character as it is.
      if (next !== "\n") add(next ?? "");
      i += 2;
    } else if (char === "'") {
      const close = text.indexOf("'", i + 1);
      if (close === -1) throw unsupported("a quote is not closed");
      add(text.slice(i + 1, close));
      i = close + 1;
    } else if (char === '"' || (char === "$" && next === '"')) {
      i += char === '"' ? 1 : 2;
      add("");
      while (text[i] !== '"') {
        const plain = match(IN_QUOTES);
        if (plain !== null) add(plain[0]);
        else if (i >= text.length) throw unsupported("a quote is not closed");
        else if (text[i] === "$") variable();
        else if (text[i] === "`") throw backtick();
        else {
          const escaped = text[i + 1] ?? "";
          if (escaped !== "\n")
            add(/["\\$`]/.test(escaped) ? escaped : `\\${escaped}`);
          i += 2;
        }
      }
      i++;
    } else if (char === "$" && next === "'") {
      const quoted = match(ANSI);
      if (quoted === null) throw unsupported("a quote is not closed");
      add(unescaped(quoted[1] ?? ""));
    } else if (char === "$") variable();
    else if (char === "`") throw backtick();
    else if (char === "^" && (next === '"' || next === "\n"))
      throw unsupported(
        "the command is written for the Windows command prompt: copy it for bash",
      );
    else if (char === "<")
      throw unsupported(
        "the command has a < outside quotes: put a URL or value that has one in quotes, and a body in place of the file it is read from",
      );
    else if (char === ">" || (char === "&" && next === ">")) {
      // `2>`: the number is part of it.
      if (/^[0-9]$/.test(word ?? "")) word = undefined;
      end();
      i += /^&?>[>&|]?/.exec(text.slice(i, i + 3))?.[0].length ?? 1;
      target = true;
    } else if (/[\n;&|]/.test(char)) {
      const pending: boolean = word !== undefined;
      end();
      if (char === "|" && next !== "|") {
        if (state === "command") state = "pipe";
        piped = true;
      } else if (char !== "\n" || (!piped && (words.length > 0 || pending)))
        state = "over";
      i++;
    } else if (/\s/.test(char)) {
      end();
      i++;
    } else if (char === "#" && word === undefined) {
      const line = text.indexOf("\n", i);
      i = line === -1 ? text.length : line;
    } else {
      const plain = match(PLAIN);
      // A `#` or `^` inside a word is only a character.
      add(plain?.[0] ?? char);
      if (plain === null) i++;
    }
  }
  end();
  return words;
}
