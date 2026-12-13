// The check of a live definition against the pin (specs/137-mcp-upstream,
// "The check against the live upstream", and specs/179-mcp-calls). The
// snapshot fixes what an agent is shown. This asks whether the MCP server
// still means the same thing by the name, before a call is sent to it.
import type { McpOperation, PinnedDefinition } from "../openapi/types.js";
import { definitionFingerprint, fieldFingerprint } from "./snapshot.js";
import {
  DEFINITION_FIELDS,
  UpstreamError,
  type UpstreamClient,
  type UpstreamToolDefinition,
} from "./types.js";

/** A listed tool whose definition is not the pinned one any more. */
export interface ChangedDefinition {
  /** The tool's name, as the MCP server writes it. */
  readonly name: string;
  /** The MCP server does not list the tool any more. */
  readonly gone: boolean;
  /** Which of the seven fields differ. Their names, never their text. */
  readonly fields: readonly string[];
}

export interface DefinitionCheckOptions {
  readonly client: Pick<UpstreamClient, "listTools">;
  /** The operations that can be called. One without a pin is never called. */
  readonly operations: readonly McpOperation[];
  /**
   * `api.mcp.verifySeconds`: how old a comparison may be when a call is
   * sent. 0 means one before every call.
   */
  readonly verifySeconds: number;
  /** Told once for each tool that is found changed or gone. */
  readonly onChanged?: (change: ChangedDefinition) => void;
  /** Default: `Date.now`. */
  readonly now?: () => number;
}

/** How many lists one call asks for before it gives up on a recent one. */
const MAX_COMPARISONS = 2;

/** Which fields of a live definition differ from the pinned ones. */
function changedFields(
  live: UpstreamToolDefinition,
  pinned: PinnedDefinition,
): string[] {
  try {
    if (definitionFingerprint(live) === pinned.fingerprint) return [];
  } catch {
    // Nested too deeply to hash: it is not what was pinned.
  }
  const fields = DEFINITION_FIELDS.filter((field) => {
    try {
      return fieldFingerprint(live, field) !== pinned.fields[field];
    } catch {
      return true;
    }
  });
  // Never empty for a definition that differs: a caller reads "no fields"
  // as "unchanged".
  return fields.length > 0 ? fields : ["definition"];
}

/**
 * Compares what the MCP server lists with what was pinned, when a call
 * needs it: one `tools/list` for all the calls that wait, and none while
 * the last comparison is recent enough. A tool that was found changed or
 * gone stays refused for the life of the process, whatever the MCP server
 * lists later: only a new pin and a restart serve it again.
 */
export class DefinitionCheck {
  readonly #client: Pick<UpstreamClient, "listTools">;
  readonly #pinned = new Map<string, PinnedDefinition>();
  readonly #maxAgeMs: number;
  readonly #onChanged: ((change: ChangedDefinition) => void) | undefined;
  readonly #now: () => number;
  readonly #refused = new Map<string, ChangedDefinition>();
  /** When the list of the last comparison was asked for. */
  #comparedAt: number | undefined;
  #running: Promise<void> | undefined;

  constructor(options: DefinitionCheckOptions) {
    this.#client = options.client;
    this.#maxAgeMs = options.verifySeconds * 1000;
    this.#onChanged = options.onChanged;
    this.#now = options.now ?? Date.now;
    for (const operation of options.operations)
      if (operation.pinned !== undefined)
        this.#pinned.set(operation.operationId, operation.pinned);
  }

  /** Whether the tool has a pin to compare with. Without one it is not called. */
  has(name: string): boolean {
    return this.#pinned.has(name);
  }

  /** What was found changed in the tool, when that is known already. */
  refusal(name: string): ChangedDefinition | undefined {
    return this.#refused.get(name);
  }

  /** The tools found changed or gone so far. */
  get refused(): readonly ChangedDefinition[] {
    return [...this.#refused.values()];
  }

  /**
   * Resolves once the tool's live definition has been compared with its
   * pin recently enough for a call to be sent: with undefined when they
   * are equal, and with what changed when they are not. The age of the
   * comparison is looked at when the wait for it ends, not only before: one
   * that is already too old then is made again, once, and after that the
   * call fails with `timeout` and nothing is sent. Rejects with the
   * {@link UpstreamError} of the list when it cannot be fetched, and with
   * `cancelled` when `signal` aborts first; the comparison then goes on for
   * the other calls that wait for it.
   */
  async ensure(
    name: string,
    signal?: AbortSignal,
  ): Promise<ChangedDefinition | undefined> {
    for (let comparisons = 0; ; comparisons++) {
      const refused = this.#refused.get(name);
      if (refused !== undefined) return refused;
      if (this.#fresh()) return undefined;
      // A list that took longer to arrive than a comparison may be old says
      // nothing recent enough, however often it is asked for.
      if (comparisons >= MAX_COMPARISONS)
        throw new UpstreamError(
          "timeout",
          "the tool list of the upstream MCP server took longer to arrive than api.mcp.verifySeconds allows a comparison to be old, so the tool was not called",
        );
      await waitFor(this.compare(), signal);
      // With 0 there is no age to be within: a comparison that ended while
      // the call waited is the one made before it.
      if (this.#maxAgeMs === 0) return this.#refused.get(name);
      // Otherwise its age is looked at again. The list may have been asked
      // for long before this call joined the wait, or have been slow.
    }
  }

  /**
   * Whether a call to the tool may be sent at this moment: it is not
   * refused, and the comparison {@link ensure} waited for is still recent
   * enough. Asked again where the request leaves, because a call can wait
   * between the two (for the handshake, for the credential) for longer
   * than a comparison may be old. With `verifySeconds: 0` there is no age
   * to be within, and the comparison made for the call holds for it.
   */
  allows(name: string): boolean {
    if (!this.#pinned.has(name) || this.#refused.has(name)) return false;
    return this.#maxAgeMs === 0
      ? this.#comparedAt !== undefined
      : this.#fresh();
  }

  /**
   * One comparison of every pinned tool, shared by whoever asks while it
   * runs. Rejects with the {@link UpstreamError} of the list.
   */
  compare(): Promise<void> {
    if (this.#running !== undefined) return this.#running;
    const running = this.#compare().finally(() => {
      if (this.#running === running) this.#running = undefined;
    });
    this.#running = running;
    return running;
  }

  #fresh(): boolean {
    return (
      this.#comparedAt !== undefined &&
      this.#maxAgeMs > 0 &&
      this.#now() - this.#comparedAt <= this.#maxAgeMs
    );
  }

  async #compare(): Promise<void> {
    // The age of a comparison is counted from before the list was asked
    // for: what it says may be that old.
    const asked = this.#now();
    const list = await this.#client.listTools();
    const live = new Map(list.tools.map((tool) => [tool.name, tool]));
    for (const [name, pinned] of this.#pinned) {
      if (this.#refused.has(name)) continue;
      const definition = live.get(name);
      const fields =
        definition === undefined ? [] : changedFields(definition, pinned);
      if (definition !== undefined && fields.length === 0) continue;
      const change = { name, gone: definition === undefined, fields };
      this.#refused.set(name, change);
      this.#onChanged?.(change);
    }
    this.#comparedAt = asked;
  }
}

/** Waits for `pending`, for no longer than until `signal` aborts. */
function waitFor(pending: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (signal === undefined) return pending;
  return new Promise<void>((resolve, reject) => {
    const onAbort = () =>
      reject(new UpstreamError("cancelled", "the request was cancelled"));
    const done = () => signal.removeEventListener("abort", onAbort);
    // Attached in every case, so that a comparison that fails is never a
    // rejection nobody handles.
    pending.then(
      () => {
        done();
        resolve();
      },
      (error: unknown) => {
        done();
        reject(error as Error);
      },
    );
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
