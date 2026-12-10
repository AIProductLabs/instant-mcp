// What a command prints with --json: one JSON document on stdout, in one
// format for every command (see specs/128-json-output and
// docs/json-output.md). Without --json nothing here changes what a command
// prints. stderr is the same in both modes.
import { CatalogError } from "../catalog/index.js";
import { ConfigError } from "../config/index.js";
import type { ApiDescription } from "../openapi/index.js";
import type { CliIo } from "./run.js";

/** One entry of `errors` or `warnings`. `code` does not change between releases. */
export interface OutputIssue {
  readonly code: string;
  readonly message: string;
  /** More about this one issue, such as the operation a warning is about. */
  readonly [detail: string]: unknown;
}

/** Top-level fields every document has; a command's own fields never use them. */
const RESERVED = ["ok", "command", "warnings", "errors"] as const;

/** The document for a failure that is not a command's own, such as bad arguments. */
export function failureDocument(
  command: string | undefined,
  errors: readonly OutputIssue[],
): string {
  return render({
    ok: false,
    ...(command !== undefined && { command }),
    warnings: [],
    errors,
  });
}

function render(document: Record<string, unknown>): string {
  return `${JSON.stringify(document, null, 2)}\n`;
}

/**
 * Collects what one run of a command has to say. Text for a person is
 * written as it comes; with --json it is dropped, and one document is written
 * when the command ends.
 */
export class CommandOutput {
  private readonly errors: OutputIssue[] = [];
  private readonly warnings: OutputIssue[] = [];
  private fields: Record<string, unknown> = {};
  private ended = false;

  constructor(
    readonly command: string,
    private readonly io: CliIo,
    readonly json: boolean,
  ) {}

  /** Lines for a person, on stdout. Nothing with --json. */
  text(lines: readonly string[]): void {
    if (!this.json) this.io.stdout(`${lines.join("\n")}\n`);
  }

  /** Fields of the command's result. Later values replace earlier ones. */
  set(fields: Record<string, unknown>): void {
    for (const key of Object.keys(fields)) {
      if ((RESERVED as readonly string[]).includes(key))
        throw new Error(`${key} is not a result field`);
    }
    this.fields = { ...this.fields, ...fields };
  }

  /** A warning for the document. What stderr says is the caller's. */
  warn(issue: OutputIssue): void {
    this.warnings.push(issue);
  }

  /** The warnings of a description that loads. */
  warnLoad(description: Pick<ApiDescription, "warnings">): void {
    for (const warning of description.warnings)
      this.warn({
        code: warning.code,
        message: warning.message,
        ...(warning.operation !== undefined && {
          operation: warning.operation,
        }),
      });
  }

  /**
   * The command failed: the message goes to stderr as it does without --json,
   * the document is written, and the exit status is returned.
   */
  fail(
    code: string,
    message: string,
    detail: Record<string, unknown> = {},
  ): number {
    return this.failAll(message, [{ code, message, ...detail }]);
  }

  /** As {@link fail}, for one message on stderr that stands for several errors. */
  failAll(message: string, errors: readonly OutputIssue[]): number {
    this.io.stderr(`instant-mcp ${this.command}: ${message}\n`);
    this.errors.push(...errors);
    return this.end(1);
  }

  /** Write the document, once, and return the exit status. */
  end(status: number): number {
    if (this.json && !this.ended) {
      this.io.stdout(
        render({
          ok: this.errors.length === 0,
          command: this.command,
          ...this.fields,
          warnings: this.warnings,
          errors: this.errors,
        }),
      );
    }
    this.ended = true;
    return status;
  }
}

/** One error per problem in a configuration, each with the path of its field. */
export function configIssues(error: ConfigError): OutputIssue[] {
  return error.issues.map((issue) => ({
    code: "invalid-config",
    message:
      issue.path === "" ? issue.message : `${issue.path}: ${issue.message}`,
    path: issue.path,
  }));
}

/** One error per reason the tool catalog cannot be built. */
export function catalogIssues(error: CatalogError): OutputIssue[] {
  return error.issues.map((message) => ({ code: "invalid-catalog", message }));
}

/** The API a description is of, as every command reports it. */
export function apiFields(
  description: Pick<ApiDescription, "title" | "version" | "format">,
) {
  return {
    title: description.title,
    version: description.version,
    format: description.format,
  };
}
