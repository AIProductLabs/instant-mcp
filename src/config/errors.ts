/** One problem with a configuration, qualified by its location in the document. */
export interface ConfigIssue {
  /** Dotted path in the document (e.g. `api.baseUrl`), an env var name, or `""` for the whole file. */
  readonly path: string;
  readonly message: string;
}

/**
 * Raised when configuration cannot be loaded or validated. Messages name
 * paths and rules only; they never contain configuration or secret values.
 */
export class ConfigError extends Error {
  override readonly name = "ConfigError";
  readonly source: string;
  readonly issues: readonly ConfigIssue[];

  constructor(source: string, issues: readonly ConfigIssue[]) {
    const lines = issues.map((i) =>
      i.path === "" ? `  - ${i.message}` : `  - ${i.path}: ${i.message}`,
    );
    super(`Invalid configuration in ${source}:\n${lines.join("\n")}`);
    this.source = source;
    this.issues = issues;
  }
}
