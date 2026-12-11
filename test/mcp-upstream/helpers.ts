import type { HttpSettings } from "../../src/config/index.js";
import type {
  AppliedCredential,
  CredentialProvider,
  CredentialUnavailable,
  RefusedCredentialRequest,
} from "../../src/executor/index.js";
import { UpstreamError } from "../../src/mcp-upstream/index.js";
import {
  McpUpstreamClient,
  type McpUpstreamClientOptions,
} from "../../src/transport/upstream/index.js";
import type { TestUpstream } from "../helpers/mcp-upstream.js";

export const httpSettings = (
  more: Partial<HttpSettings> = {},
): HttpSettings => ({
  timeoutMs: 3_000,
  maxResponseBytes: 16 * 1024,
  allowPrivateNetwork: true,
  ...more,
});

export function clientFor(
  upstream: Pick<TestUpstream, "url">,
  more: Partial<McpUpstreamClientOptions> = {},
): McpUpstreamClient {
  return new McpUpstreamClient({
    url: upstream.url,
    http: httpSettings(),
    ...more,
  });
}

/** A bearer credential that can be replaced, as a renewed token is. */
export function bearer(
  token: string,
  more: { renewTo?: string; unavailable?: CredentialUnavailable } = {},
): CredentialProvider & {
  resolved: number;
  invalidated: number;
  /** The credential each `invalidate` was told was refused. */
  refused: (AppliedCredential | undefined)[];
} {
  let current = token;
  const provider = {
    resolved: 0,
    invalidated: 0,
    refused: [] as (AppliedCredential | undefined)[],
    resolve() {
      provider.resolved++;
      return Promise.resolve(
        more.unavailable ?? { headers: { Authorization: `Bearer ${current}` } },
      );
    },
    invalidate(context: RefusedCredentialRequest) {
      provider.invalidated++;
      provider.refused.push(context.refused);
      if (more.renewTo === undefined || current === more.renewTo)
        return Promise.resolve(false);
      current = more.renewTo;
      return Promise.resolve(true);
    },
    secrets: () => [],
  };
  return provider;
}

/** The error a request failed with: it must be an UpstreamError. */
export async function failure(
  promise: Promise<unknown>,
): Promise<UpstreamError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof UpstreamError) return error;
    throw new Error(`not an UpstreamError: ${String(error)}`, { cause: error });
  }
  throw new Error("the request did not fail");
}

export const read = (name: string, args: Record<string, unknown> = {}) => ({
  name,
  arguments: args,
  isWrite: false,
});

export const write = (name: string, args: Record<string, unknown> = {}) => ({
  name,
  arguments: args,
  isWrite: true,
});

/** The text of a result's first block. */
export function textOf(result: { content: readonly unknown[] }): string {
  return (result.content[0] as { text?: string }).text ?? "";
}
