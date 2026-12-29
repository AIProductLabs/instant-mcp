// An answer that arrives in pieces (specs/312-streamed-answers): server-sent
// events, or one JSON value per line. It is read up to a limit, and what
// arrived is given to the agent as one JSON list.
import {
  parseJsonExact,
  isRawJson,
  shapingNote,
  type ResponseOptions,
  type ResponseShaper,
} from "../response/index.js";
import { EventStreamReader, LineReader } from "./event-stream.js";
import { setOwn } from "./own.js";
import { REDACTED, redact } from "./result.js";
import {
  HttpClientError,
  type HttpClient,
  type HttpRequest,
  type HttpResponse,
  type StreamingHttpClient,
} from "./types.js";

export type StreamRule = NonNullable<ResponseOptions["stream"]>;

/** `response.stream.maxItems` when it is absent. */
export const DEFAULT_MAX_STREAM_ITEMS = 1000;

/** The `Accept` of an operation whose answer may be a stream. */
export const ACCEPT_STREAM =
  "text/event-stream, application/x-ndjson, application/jsonl";

/**
 * Why the reading of a stream ended: the API ended it (its close, or the
 * final event the operator named), a limit was reached, or the connection
 * failed.
 */
export type StreamEnd =
  "complete" | "max-items" | "max-ms" | "timeout" | "size" | "broken";

/** What was read of a stream. */
export interface StreamedItems {
  /** The text of each complete item, in order. */
  readonly items: readonly string[];
  readonly end: StreamEnd;
  /** Bytes of the body that were read. */
  readonly bytes: number;
}

const EVENTS_TYPE = /^text\/event-stream\s*(;|$)/i;
const LINES_TYPE =
  /^application\/(x-ndjson|ndjson|x-jsonlines|jsonlines|x-jsonl|jsonl|stream\+json)\s*(;|$)/i;

type Format = "events" | "lines";

function streamFormat(
  response: Pick<HttpResponse, "status" | "headers">,
): Format | undefined {
  // An error is an answer like any other, whatever its type.
  if (response.status < 200 || response.status >= 300) return undefined;
  const type = (response.headers["content-type"] ?? "").trim();
  if (EVENTS_TYPE.test(type)) return "events";
  return LINES_TYPE.test(type) ? "lines" : undefined;
}

/** Collects the items of one stream, until it says that it has enough. */
class ItemCollector {
  readonly items: string[] = [];
  end: StreamEnd | undefined;
  private readonly lines = new LineReader();
  private readonly events = new EventStreamReader();

  constructor(
    private readonly format: Format,
    private readonly rule: StreamRule,
  ) {}

  push(chunk: Uint8Array): void {
    const found =
      this.format === "events"
        ? this.events.events(chunk)
        : this.lines.push(chunk).map((data) => ({ event: "", data }));
    for (const { event, data } of found) {
      if (this.end !== undefined) return;
      this.add(event, data ?? "");
    }
  }

  /** The body ended: a last item without the line end after it is whole. */
  finish(): void {
    if (this.end !== undefined) return;
    this.push(new TextEncoder().encode("\n\n"));
    // Also when that item was the last one allowed: there is no other.
    this.end = "complete";
  }

  private add(event: string, data: string): void {
    const { endData, endEvent, maxItems } = this.rule;
    if (endData !== undefined && data.trim() === endData) {
      this.end = "complete";
      return;
    }
    // An empty line keeps a connection open. A space in an event can be one
    // word's distance from the next, so an event is empty only without data.
    if ((this.format === "lines" ? data.trim() : data) !== "")
      this.items.push(data);
    if (endEvent !== undefined && event === endEvent) this.end = "complete";
    else if (this.items.length >= (maxItems ?? DEFAULT_MAX_STREAM_ITEMS))
      this.end = "max-items";
  }
}

function canOpen(client: HttpClient): client is StreamingHttpClient {
  return typeof (client as Partial<StreamingHttpClient>).open === "function";
}

/**
 * `client`, for an operation whose answer may be a stream. A successful
 * answer in a stream's media type is read item by item, and the connection is
 * dropped at the first limit; the response then has `stream` and no body.
 * Any other answer is collected whole, as `client.send` does. It sends what
 * it is given once: a stream that breaks is not asked for again.
 *
 * A client that cannot hand over a body as it arrives gives the whole body or
 * an error, so with one the time limit ends the call without its items.
 */
export function streamReading(
  client: HttpClient,
  rule: StreamRule,
): HttpClient {
  return {
    send: async (request) => {
      if (canOpen(client)) return readOpened(client, request, rule);
      const response = await client.send(request);
      const format = streamFormat(response);
      if (format === undefined) return response;
      const collector = new ItemCollector(format, rule);
      collector.push(response.body);
      if (response.truncated) collector.end ??= "size";
      else collector.finish();
      return streamed(response, collector, response.body.byteLength);
    },
  };
}

async function readOpened(
  client: StreamingHttpClient,
  request: HttpRequest,
  rule: StreamRule,
): Promise<HttpResponse> {
  const response = await client.open(request);
  const format = streamFormat(response);
  const collector =
    format === undefined ? undefined : new ItemCollector(format, rule);
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  let late = false;
  const timer =
    collector === undefined || rule.maxMs === undefined
      ? undefined
      : setTimeout(() => {
          late = true;
          response.close();
        }, rule.maxMs);
  try {
    for await (const chunk of response.body) {
      bytes += chunk.byteLength;
      if (collector === undefined) chunks.push(chunk);
      else {
        collector.push(chunk);
        if (collector.end !== undefined) break;
      }
    }
    if (collector !== undefined && collector.end === undefined) {
      if (late) collector.end = "max-ms";
      else if (response.truncated) collector.end = "size";
      else collector.finish();
    }
  } catch (error) {
    if (
      collector === undefined ||
      !(error instanceof HttpClientError) ||
      error.code === "cancelled"
    )
      throw error;
    collector.end = error.code === "timeout" ? "timeout" : "broken";
  } finally {
    clearTimeout(timer);
    response.close();
  }
  if (collector !== undefined) return streamed(response, collector, bytes);
  return {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
    body: new Uint8Array(Buffer.concat(chunks, bytes)),
    truncated: response.truncated,
  };
}

function streamed(
  response: Pick<HttpResponse, "status" | "statusText" | "headers">,
  collector: ItemCollector,
  bytes: number,
): HttpResponse {
  const end = collector.end ?? "complete";
  return {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
    body: new Uint8Array(),
    truncated: end !== "complete",
    stream: { items: collector.items, end, bytes },
  };
}

/** Deeper than this, an item stays text: writing it back could overflow. */
const MAX_ITEM_DEPTH = 500;

/** A string or a number in an item, and how to replace it. */
interface Leaf {
  readonly text: string;
  readonly replace: (text: string) => void;
}

/** What was found at one place in the items, and the places below it. */
interface Place {
  readonly leaves: Leaf[];
  readonly below: Map<string, Place>;
}

const newPlace = (): Place => ({ leaves: [], below: new Map() });

/**
 * Adds the strings and numbers in `holder[key]` to `root`, each at its place
 * (a part of a secret can be all digits, which reads as a number). False when
 * the value is nested too deeply; nothing is added then.
 */
function addLeaves(
  root: Place,
  holder: Record<string, unknown>,
  key: string,
): boolean {
  const found: { place: Place; leaf: Leaf }[] = [];
  const open = [{ holder, key, place: root, depth: 0 }];
  for (let next = open.pop(); next !== undefined; next = open.pop()) {
    const { holder, key, place, depth } = next;
    const value = holder[key];
    if (
      typeof value === "string" ||
      typeof value === "number" ||
      isRawJson(value)
    ) {
      const text = typeof value === "string" ? value : JSON.stringify(value);
      const replace = (text: string) => setOwn(holder, key, text);
      found.push({ place, leaf: { text, replace } });
    } else if (typeof value === "object" && value !== null) {
      if (depth >= MAX_ITEM_DEPTH) return false;
      const inside = value as Record<string, unknown>;
      for (const name of Object.keys(inside)) {
        let below = place.below.get(name);
        if (below === undefined) place.below.set(name, (below = newPlace()));
        open.push({
          holder: inside,
          key: name,
          place: below,
          depth: depth + 1,
        });
      }
    }
  }
  for (const { place, leaf } of found) place.leaves.push(leaf);
  return true;
}

/**
 * Redacts each secret in a text that is given in parts, also one that starts
 * in one part and ends in another: the first of them says so, and the rest of
 * the secret is taken out of the others.
 */
function redactParts(leaves: readonly Leaf[], secrets: readonly string[]) {
  const whole = leaves.map(({ text }) => text).join("");
  const found: { start: number; end: number }[] = [];
  for (const secret of secrets) {
    if (secret === "") continue;
    let at = whole.indexOf(secret);
    while (at !== -1) {
      found.push({ start: at, end: at + secret.length });
      at = whole.indexOf(secret, at + secret.length);
    }
  }
  if (found.length === 0) return;
  found.sort((a, b) => a.start - b.start);
  // Secrets that overlap are replaced as one.
  const ranges: { start: number; end: number }[] = [];
  for (const range of found) {
    const last = ranges.at(-1);
    if (last !== undefined && range.start < last.end)
      last.end = Math.max(last.end, range.end);
    else ranges.push(range);
  }
  let from = 0;
  let next = 0;
  for (const { text, replace } of leaves) {
    const to = from + text.length;
    let out = "";
    let done = from;
    for (;;) {
      const range = ranges[next];
      if (range === undefined || range.start >= to) break;
      if (range.start >= from) out += whole.slice(done, range.start) + REDACTED;
      done = Math.min(range.end, to);
      // The rest of this one is in the parts that follow.
      if (range.end > to) break;
      next += 1;
    }
    out += whole.slice(done, to);
    if (out !== text) replace(out);
    from = to;
  }
}

/**
 * The items as JSON values; one that is not JSON is its text. A secret is
 * redacted also where the API sent it in pieces, a part in each of several
 * items: what is at the same place in the items is read as one text.
 */
function itemValues(
  items: readonly string[],
  secrets: readonly string[],
): unknown[] {
  const root = newPlace();
  const values = items.map((text) => {
    let value: unknown;
    try {
      value = parseJsonExact(text);
    } catch {
      value = text;
    }
    const holder: { value: unknown } = { value };
    if (!addLeaves(root, holder, "value")) {
      holder.value = text;
      addLeaves(root, holder, "value");
    }
    return holder;
  });
  if (secrets.length > 0) {
    const places = [root];
    for (let place = places.pop(); place; place = places.pop()) {
      if (place.leaves.length > 0) redactParts(place.leaves, secrets);
      for (const below of place.below.values()) places.push(below);
    }
  }
  return values.map(({ value }) => value);
}

const STOPPED: Readonly<Record<Exclude<StreamEnd, "complete">, string>> = {
  "max-items": "stopped at response.stream.maxItems",
  "max-ms": "stopped at response.stream.maxMs",
  timeout: "stopped at http.timeoutMs",
  size: "stopped at http.maxResponseBytes",
  broken:
    "broke: the connection failed before its end, and the request was not sent again",
};

export interface RenderedStream {
  /** The items as a JSON list, shaped and redacted. */
  readonly text: string;
  /** Why there may be more, and what the shaping left out. */
  readonly note: string | undefined;
  /** Size of `text`, when `shaper` applied to it. */
  readonly returnedBytes?: number;
}

/** The items of a stream as the JSON list that the agent is given. */
export function renderStream(
  { items, end }: StreamedItems,
  secrets: readonly string[],
  shaper: ResponseShaper | undefined,
): RenderedStream {
  const clean = (text: string) => redact(text, secrets);
  const json = clean(JSON.stringify(itemValues(items, secrets)));
  const notes: string[] = [];
  if (end !== "complete")
    notes.push(
      `[stream ${STOPPED[end]}; ${items.length} complete ${items.length === 1 ? "item" : "items"} read, and there may be more]`,
    );
  if (shaper === undefined) return { text: json, note: notes[0] };
  const shaped = shaper.shape(json, clean);
  const size = new TextEncoder().encode(json).byteLength;
  const shaping = shapingNote(shaped, size, shaper.maxBytes);
  if (shaping !== undefined) notes.push(shaping);
  return {
    text: shaped.text,
    note: notes.length === 0 ? undefined : notes.join("\n"),
    returnedBytes: shaped.bytes,
  };
}
