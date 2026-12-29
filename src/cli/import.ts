// The `import` command: a file of another format, written once as an OpenAPI
// document for a person to review (see specs/270-import-postman). Nothing is
// downloaded, and no value from the collection is printed.
import { stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { stringify } from "yaml";
import { DEFAULT_MAX_DOCUMENT_BYTES } from "../config/index.js";
import {
  formatForPath,
  loadOpenApiBytes,
  OpenApiLoadError,
  readBoundedBytes,
  type ApiDescription,
} from "../openapi/index.js";
import {
  convertCollection,
  parseCollection,
  PostmanImportError,
  type ConvertedCollection,
  type LeftOut,
} from "../postman/index.js";
import { alreadyExists, exists, replaceFile } from "./fetch.js";
import { apiFields, CommandOutput } from "./output.js";
import type { CliDeps, CliIo } from "./run.js";

export const IMPORT_FORMATS = ["postman"] as const;
export const DEFAULT_IMPORT_FILE = "openapi.yaml";

export interface ImportArgs {
  readonly file: string;
  readonly out?: string;
  readonly force: boolean;
  /** Import only the requests to these hosts. */
  readonly hosts?: readonly string[];
  readonly maxDocumentBytes?: number;
  readonly json?: boolean;
}

/** One line per different reason, with the requests it is about. */
function grouped(entries: readonly LeftOut[]): string[] {
  const requests = new Map<string, Set<string>>();
  for (const { request, reason } of entries) {
    const names = requests.get(reason);
    if (names === undefined) requests.set(reason, new Set([request]));
    else names.add(request);
  }
  return [...requests].map(
    ([reason, names]) => `  - ${[...names].join(", ")}: ${reason}`,
  );
}

function section(title: string, lines: readonly string[]): string[] {
  return lines.length === 0 ? [] : ["", title, ...lines];
}

/**
 * True when both paths lead to one file, whatever they are called: through a
 * linked directory, a link, or another case where the system ignores it.
 */
async function sameFile(a: string, b: string): Promise<boolean> {
  try {
    const [one, other] = await Promise.all(
      [a, b].map((path) => stat(path, { bigint: true })),
    );
    return one?.ino === other?.ino && one?.dev === other?.dev;
  } catch {
    // One is not there, or cannot be reached: reading or writing says so.
    return false;
  }
}

/** `instant-mcp import postman <file>`. */
export async function importPostmanCommand(
  args: ImportArgs,
  io: CliIo,
  deps: CliDeps,
): Promise<number> {
  const output = new CommandOutput("import", io, args.json ?? false);
  const fail = (code: string, message: string) => output.fail(code, message);
  const cwd = deps.cwd ?? process.cwd();
  const source = resolve(cwd, args.file);
  const out = resolve(cwd, args.out ?? DEFAULT_IMPORT_FILE);
  if (out === source || (await sameFile(out, source)))
    return fail(
      "output-is-input",
      "--out is the collection itself; name another file",
    );
  const cannotWrite = (error: unknown) =>
    fail(
      "write-failed",
      `cannot write ${out} (${(error as NodeJS.ErrnoException).code ?? "error"})`,
    );
  try {
    if (!args.force && (await exists(out)))
      return fail("file-exists", alreadyExists(out));
  } catch (error) {
    return cannotWrite(error);
  }

  const maxBytes = args.maxDocumentBytes ?? DEFAULT_MAX_DOCUMENT_BYTES;
  let converted: ConvertedCollection;
  try {
    const bytes = await readBoundedBytes(source, maxBytes);
    converted = convertCollection(
      parseCollection(new TextDecoder().decode(bytes)),
      args.hosts === undefined ? {} : { hosts: args.hosts },
    );
  } catch (error) {
    if (error instanceof PostmanImportError) {
      const { hosts, leftOut } = error.detail;
      if (leftOut !== undefined) output.set({ leftOut });
      return output.fail(
        error.code,
        error.message,
        hosts === undefined ? {} : { hosts },
      );
    }
    if (error instanceof OpenApiLoadError)
      return fail(
        error.code,
        error.code === "too-large"
          ? `the collection is larger than ${maxBytes} bytes; raise the limit with --max-document-bytes`
          : `cannot read ${source}`,
      );
    throw error;
  }

  const format = formatForPath(out);
  const bytes = new TextEncoder().encode(
    format === "json"
      ? `${JSON.stringify(converted.document, null, 2)}\n`
      : stringify(converted.document, {
          aliasDuplicateObjects: false,
          lineWidth: 0,
        }),
  );
  // What is written is what the loader accepts, or nothing is.
  let description: ApiDescription;
  try {
    description = loadOpenApiBytes(bytes, format);
  } catch (error) {
    if (error instanceof OpenApiLoadError)
      return fail(
        "converted-document-invalid",
        `the converted document does not load, so nothing was written: ${error.message}`,
      );
    throw error;
  }
  output.warnLoad(description);
  try {
    if (args.force) await replaceFile(out, bytes);
    else await writeFile(out, bytes, { flag: "wx" });
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EEXIST"
      ? fail("file-exists", alreadyExists(out))
      : cannotWrite(error);
  }

  const { leftOut, dropped, check, scripts, authBlocks, hosts } = converted;
  output.set({
    path: out,
    api: apiFields(description),
    operations: description.operations.length,
    hosts: converted.hostRequests,
    leftOut,
    dropped,
    check,
    scripts,
    authBlocks,
  });
  const never = [
    ...(scripts > 0 ? [`  - ${scripts} script(s): none was run`] : []),
    ...(authBlocks > 0
      ? [
          `  - ${authBlocks} auth block(s): give the credential to init with --token-env`,
        ]
      : []),
  ];
  output.text([
    `Wrote: ${out}`,
    `API: ${description.title} ${description.version}`,
    `Operations: ${description.operations.length}`,
    ...section(`Requests left out (${leftOut.length}):`, grouped(leftOut)),
    ...section("Left out of the operations:", [
      ...grouped(dropped),
      ...never,
      "  - saved values, example values and example responses",
    ]),
    ...section(
      "Warnings when the document is loaded:",
      description.warnings.map(({ message }) => `  - ${message}`),
    ),
    ...section("Check in the file:", [
      ...grouped(check),
      "  - the types of parameters and bodies: they are guessed, and marked x-inferred",
      "  - what is required: only path parameters are marked so",
      "  - names, descriptions and paths: remove anything private that is left",
    ]),
    "",
    `The requests go to ${hosts.join(", ")}. The file does not say so: give the base URL yourself.`,
    `Next: instant-mcp init ${args.out ?? DEFAULT_IMPORT_FILE} --base-url <url>`,
  ]);
  return output.end(0);
}
