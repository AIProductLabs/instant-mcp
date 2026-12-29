/**
 * Splits a UTF-8 text into lines as it arrives. A line ends with LF, CR or
 * CRLF. Each piece is searched once, so a long line that arrives in many
 * pieces costs no more than its length.
 */
export class LineReader {
  private readonly decoder = new TextDecoder("utf-8", { fatal: false });
  /** The start of a line whose end has not arrived. */
  private partial: string[] = [];
  private started = false;
  /** The last line ended with "\r": a "\n" that comes next belongs to it. */
  private afterCr = false;

  /** The lines that `chunk` completed, in order, without their ends. */
  push(chunk: Uint8Array): string[] {
    let text = this.decoder.decode(chunk, { stream: true });
    if (text === "") return [];
    if (!this.started) {
      this.started = true;
      if (text.startsWith("\ufeff")) text = text.slice(1);
    }
    // A "\r" ends its line at once, also at the very end of a piece: the
    // event it completes is not held back for a byte that may never come.
    // If it was the first half of a "\r\n", the "\n" is dropped here.
    if (this.afterCr && text !== "") {
      this.afterCr = false;
      if (text.startsWith("\n")) text = text.slice(1);
    }
    const lines: string[] = [];
    let start = 0;
    for (const end of text.matchAll(/\r\n|\r|\n/g)) {
      this.partial.push(text.slice(start, end.index));
      lines.push(this.partial.join(""));
      this.partial = [];
      start = end.index + end[0].length;
      this.afterCr = end[0] === "\r" && start === text.length;
    }
    if (start < text.length) this.partial.push(text.slice(start));
    return lines;
  }
}

/** One event of a `text/event-stream`. */
export interface StreamEvent {
  /** The event's name, or "" when it has none. */
  readonly event: string;
  /** Its `data` lines, joined. Absent when it has none, or only an empty one. */
  readonly data?: string;
}

/**
 * Reads a `text/event-stream` body as it arrives. Ids, retry times and
 * comments are read and dropped.
 */
export class EventStreamReader {
  private readonly lines = new LineReader();
  private data: string[] = [];
  private event = "";

  /** The events that `chunk` completed, in order, that have a name or data. */
  events(chunk: Uint8Array): StreamEvent[] {
    return this.lines
      .push(chunk)
      .map((line) => this.line(line))
      .filter((event) => event !== undefined);
  }

  /**
   * The data of the `message` events that `chunk` completed, in order: what
   * an MCP answer needs.
   */
  push(chunk: Uint8Array): string[] {
    return this.events(chunk).flatMap(({ event, data }) =>
      data === undefined || (event !== "" && event !== "message") ? [] : [data],
    );
  }

  private line(line: string): StreamEvent | undefined {
    if (line === "") {
      const { event } = this;
      const data = this.data.join("\n");
      this.data = [];
      this.event = "";
      // A comment or a bare id is no event.
      if (data === "" && event === "") return undefined;
      return { event, ...(data !== "" && { data }) };
    }
    if (line.startsWith(":")) return undefined;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "data") this.data.push(value);
    else if (field === "event") this.event = value;
    return undefined;
  }
}
