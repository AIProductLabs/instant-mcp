import {
  formatSecretName,
  KeychainError,
  type Keychain,
  type SecretName,
  type ToolOptions,
  type ToolResult,
  type ToolRunner,
} from "../../src/keychain/index.js";

/** A keychain in memory, which counts how often it was read. */
export class MemoryKeychain implements Keychain {
  readonly label = "the test keychain";
  readonly entries = new Map<string, string>();
  reads = 0;
  /** When set, every call rejects with it. */
  failure: KeychainError | undefined;

  constructor(entries: Readonly<Record<string, string>> = {}) {
    for (const [name, value] of Object.entries(entries))
      this.entries.set(name, value);
  }

  #check(): void {
    if (this.failure !== undefined) throw this.failure;
  }

  get(name: SecretName): Promise<string | undefined> {
    this.reads++;
    try {
      this.#check();
    } catch (error) {
      return Promise.reject(error as Error);
    }
    return Promise.resolve(this.entries.get(formatSecretName(name)));
  }

  async set(name: SecretName, value: string): Promise<void> {
    await Promise.resolve();
    this.#check();
    this.entries.set(formatSecretName(name), value);
  }

  async delete(name: SecretName): Promise<boolean> {
    await Promise.resolve();
    this.#check();
    return this.entries.delete(formatSecretName(name));
  }

  async list(): Promise<readonly string[]> {
    await Promise.resolve();
    this.#check();
    return [...this.entries.keys()].sort();
  }
}

export interface ToolCall {
  readonly file: string;
  readonly args: readonly string[];
  readonly options: ToolOptions;
}

export function result(more: Partial<ToolResult> = {}): ToolResult {
  return {
    code: 0,
    stdout: "",
    stderr: "",
    missing: false,
    timedOut: false,
    ...more,
  };
}

/** A tool that answers from a list, and records what it was started with. */
export function fakeTool(...answers: Partial<ToolResult>[]): {
  run: ToolRunner;
  calls: ToolCall[];
} {
  const calls: ToolCall[] = [];
  const queue = [...answers];
  return {
    calls,
    run: (file, args, options) => {
      calls.push({ file, args, options });
      return Promise.resolve(result(queue.shift() ?? {}));
    },
  };
}
