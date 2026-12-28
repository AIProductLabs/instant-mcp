// The catalog source for calls described by hand: the `request` sections of
// the configuration. It reads no file and makes no request.
import { CatalogError } from "../catalog/index.js";
import type { RuntimeConfig } from "../config/index.js";
import { quote } from "../openapi/sanitize.js";
import type {
  ApiDescription,
  ApiDescriptionSource,
  NormalizedOperation,
} from "../openapi/types.js";
import { describeOperation } from "./describe.js";

/** The operations of the entries that have a `request`. */
export function describeConfiguration(
  config: Pick<RuntimeConfig, "operations" | "credentials"> & {
    readonly api: { readonly baseUrl: string };
  },
): ApiDescription {
  const issues: string[] = [];
  const operations: NormalizedOperation[] = [];
  for (const [id, policy] of config.operations) {
    const { request } = policy;
    if (request === undefined) {
      issues.push(`operation ${quote(id)} has no request`);
      continue;
    }
    // The loader found every mistake already, with its place in the file. A
    // configuration that did not come from it is checked all the same.
    const described = describeOperation(
      id,
      { ...policy, request },
      config.credentials,
    );
    if (described.ok) operations.push(described.operation);
    else
      for (const { path, message } of described.issues)
        issues.push(`operation ${quote(id)}: ${path.join(".")}: ${message}`);
  }
  if (issues.length > 0) throw new CatalogError(issues);
  return {
    format: "Configuration",
    title: `HTTP API ${new URL(config.api.baseUrl).host}`,
    version: "",
    operations,
    warnings: [],
  };
}

/** Gives the operations a configuration describes itself. */
export class DescribedSource implements ApiDescriptionSource {
  constructor(
    private readonly config: Parameters<typeof describeConfiguration>[0],
  ) {}

  load(): Promise<ApiDescription> {
    return Promise.resolve().then(() => describeConfiguration(this.config));
  }
}
