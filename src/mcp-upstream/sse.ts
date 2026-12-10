/**
 * Reads a `text/event-stream` body as it arrives and gives the data of each
 * complete `message` event. Only what an MCP answer needs: `data` lines and
 * the event name. Ids, retry times and comments are read and dropped.
 */
export class EventStreamReader {
  private readonly decoder = new TextDecoder("utf-8", { fatal: false });
  private text = "";
  private data: string[] = [];
  private event = "";
  private started = false;

  /** The data of the events that `chunk` completed, in order. */
  push(chunk: Uint8Array): string[] {
    this.text += this.decoder.decode(chunk, { stream: true });
    if (!this.started && this.text !== "") {
      this.started = true;
      if (this.text.startsWith("﻿")) this.text = this.text.slice(1);
    }
    const events: string[] = [];
    for (;;) {
      const end = /\r\n|\n|\r/.exec(this.text);
      if (end === null) break;
      // A "\r" at the very end may be the first half of a "\r\n".
      if (end[0] === "\r" && end.index === this.text.length - 1) break;
      const line = this.text.slice(0, end.index);
      this.text = this.text.slice(end.index + end[0].length);
      const event = this.line(line);
      if (event !== undefined) events.push(event);
    }
    return events;
  }

  private line(line: string): string | undefined {
    if (line === "") {
      const { data, event } = this;
      this.data = [];
      this.event = "";
      // An event with no data (a comment, a bare id) carries no message.
      if (data.length === 0 || (event !== "" && event !== "message"))
        return undefined;
      const joined = data.join("\n");
      return joined === "" ? undefined : joined;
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
