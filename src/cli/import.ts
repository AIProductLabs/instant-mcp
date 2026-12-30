// The `import` command: a file of another format, written once as an OpenAPI
// document for a person to review (see specs/270-import-postman and
// specs/319-more-imports). Nothing is downloaded or run, and no value from the
// file is printed.
import { stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { stringify } from "yaml";
import { DEFAULT_MAX_DOCUMENT_BYTES } from "../config/index.js";
import {
  BrunoImportError,
  convertBruno,
  parseBruno,
  plainVariables,
  readBrunoFolder,
} from "../bruno/index.js";
import { CurlImportError, parseCurl } from "../curl/index.js";
import { HarImportError, parseHar } from "../har/index.js";
import {
  InsomniaImportError,
  parseInsomnia,
  plainTemplate,
} from "../insomnia/index.js";
import {
  formatForPath,
  loadOpenApiBytes,
  OpenApiLoadError,
  readBoundedBytes,
  type ApiDescription,
} from "../openapi/index.js";
import type { JsonObject } from "../openapi/refs.js";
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

export const IMPORT_FORMATS = [
  "postman",
  "curl",
  "insomnia",
  "bruno",
  "har",
] as const;
export type ImportFormat = (typeof IMPORT_FORMATS)[number];
export const isImportFormat = (name: unknown): name is ImportFormat =>
  (IMPORT_FORMATS as readonly unknown[]).includes(name);
export const DEFAULT_IMPORT_FILE = "openapi.yaml";

const convertedBruno = (
  collection: JsonObject,
  hosts: readonly string[] | undefined,
): ConvertedCollection =>
  convertCollection(collection, {
    source: "a Bruno collection",
    ...(hosts !== undefined && { hosts: hosts.map(plainVariables) }),
  });

/** What differs between the formats: how one is read, and its words. */
const FORMATS: Readonly<
  Record<
    ImportFormat,
    {
      readonly input: string;
      readonly convert: (
        text: string,
        hosts: readonly string[] | undefined,
        /** Of a HAR file, which has requests to many sites. */
        origin: string,
      ) => ConvertedCollection;
      /** Of a format that can be a folder. */
      readonly convertFolder?: (
        path: string,
        maxBytes: number,
        hosts: readonly string[] | undefined,
      ) => Promise<{
        readonly converted: ConvertedCollection;
        /** The files that were read. */
        readonly files: readonly string[];
      }>;
      readonly auth: string;
      readonly values: string;
      readonly goTo: string;
    }
  >
> = {
  postman: {
    input: "the collection",
    convert: (text, hosts) =>
      convertCollection(
        parseCollection(text),
        hosts === undefined ? {} : { hosts },
      ),
    auth: "auth block(s)",
    values: "saved values, example values and example responses",
    goTo: "The requests go to",
  },
  curl: {
    input: "the curl command",
    convert: (text) =>
      convertCollection(parseCurl(text), {
        source: "a curl command",
        unnamed: "the curl command",
      }),
    auth: "sign-in option(s) (--user, --oauth2-bearer)",
    values: "the values in the command",
    goTo: "The request goes to",
  },
  insomnia: {
    input: "the export",
    convert: (text, hosts) =>
      convertCollection(parseInsomnia(text), {
        source: "an Insomnia export",
        // `{{ _.base_url }}` as Insomnia writes it is `{{base_url}}` here.
        ...(hosts !== undefined && { hosts: hosts.map(plainTemplate) }),
      }),
    auth: "authentication block(s)",
    values: "environments, cookies, example values and saved examples",
    goTo: "The requests go to",
  },
  bruno: {
    input: "the collection",
    convert: (text, hosts) => convertedBruno(parseBruno(text), hosts),
    convertFolder: async (path, maxBytes, hosts) => {
      const folder = await readBrunoFolder(path, maxBytes);
      return {
        converted: convertedBruno(convertBruno(folder), hosts),
        files: folder.files,
      };
    },
    auth: "auth block(s)",
    values: "environments, variables, example values and saved examples",
    goTo: "The requests go to",
  },
  har: {
    input: "the HAR file",
    convert: (text, _hosts, origin) => {
      const { collection, recorded } = parseHar(text, origin);
      return convertCollection(collection, { source: "a HAR file", recorded });
    },
    auth: "auth block(s)",
    values:
      "requests to other origins, and those for pages, scripts, styles, images and fonts\n  - cookies, the values that were sent, and the answers",
    goTo: "The requests go to",
  },
};

export interface ImportArgs {
  readonly format: ImportFormat;
  /** A path, or "-" for standard input. */
  readonly file: string;
  readonly out?: string;
  readonly force: boolean;
  /** Import only the requests to these hosts. */
  readonly hosts?: readonly string[];
  /** For a HAR file: import only the requests to this origin. */
  readonly origin?: string;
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

/** False when it is not there too: reading it says so. */
const isDirectory = async (path: string): Promise<boolean> => {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
};

/** All of standard input, with the limit a file has. */
async function readInput(
  input: AsyncIterable<Uint8Array | string>,
  maxBytes: number,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of input) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > maxBytes)
      throw new OpenApiLoadError(
        "too-large",
        `standard input is larger than ${maxBytes} bytes`,
      );
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}

/** `instant-mcp import <format> <file>`. */
export async function importCommand(
  args: ImportArgs,
  io: CliIo,
  deps: CliDeps,
): Promise<number> {
  const output = new CommandOutput("import", io, args.json ?? false);
  const fail = (code: string, message: string) => output.fail(code, message);
  const cwd = deps.cwd ?? process.cwd();
  const format = FORMATS[args.format];
  const fromInput = args.file === "-";
  const source = resolve(cwd, args.file);
  const out = resolve(cwd, args.out ?? DEFAULT_IMPORT_FILE);
  if (!fromInput && (out === source || (await sameFile(out, source))))
    return fail(
      "output-is-input",
      `--out is ${format.input} itself; name another file`,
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
    if (
      format.convertFolder !== undefined &&
      !fromInput &&
      (await isDirectory(source))
    ) {
      const folder = await format.convertFolder(source, maxBytes, args.hosts);
      // Only an output that exists can be one of them.
      if (await exists(out))
        for (const file of folder.files)
          if (await sameFile(out, file))
            return fail(
              "output-is-input",
              `--out is a file of ${format.input}; name another file`,
            );
      converted = folder.converted;
    } else {
      const bytes = fromInput
        ? await readInput(deps.stdin ?? process.stdin, maxBytes)
        : await readBoundedBytes(source, maxBytes);
      converted = format.convert(
        new TextDecoder().decode(bytes),
        args.hosts,
        args.origin ?? "",
      );
    }
  } catch (error) {
    if (
      error instanceof BrunoImportError ||
      error instanceof CurlImportError ||
      error instanceof HarImportError ||
      error instanceof InsomniaImportError
    )
      return fail(error.code, error.message);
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
          ? `${format.input} is larger than ${maxBytes} bytes; raise the limit with --max-document-bytes`
          : `cannot read ${source}`,
      );
    throw error;
  }

  const written = formatForPath(out);
  const bytes = new TextEncoder().encode(
    written === "json"
      ? `${JSON.stringify(converted.document, null, 2)}\n`
      : stringify(converted.document, {
          aliasDuplicateObjects: false,
          lineWidth: 0,
        }),
  );
  // What is written is what the loader accepts, or nothing is.
  let description: ApiDescription;
  try {
    description = loadOpenApiBytes(bytes, written);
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
          `  - ${authBlocks} ${format.auth}: give the credential to init with --token-env`,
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
      `  - ${format.values}`,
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
    `${format.goTo} ${hosts.join(", ")}. The file does not say so: give the base URL yourself.`,
    `Next: instant-mcp init ${args.out ?? DEFAULT_IMPORT_FILE} --base-url ${args.origin ?? "<url>"}`,
  ]);
  return output.end(0);
}
