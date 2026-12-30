// The `fetch` and `refresh` commands: the only places a description is
// downloaded. Both validate the download with the loader `validate` uses
// before anything is written.
import { randomBytes } from "node:crypto";
import { chmod, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import {
  ConfigError,
  DEFAULT_MAX_DOCUMENT_BYTES,
  DEFAULT_TIMEOUT_MS,
  LocalFileConfigProvider,
  MAX_DOCUMENT_BYTES_LIMIT,
  setSourceSha256,
  type RuntimeConfig,
} from "../config/index.js";
import {
  DescriptionFetchError,
  diffDescriptions,
  downloadDescription,
  type DescriptionDiff,
  type OperationRef,
} from "../fetch/index.js";
import {
  formatForPath,
  loadOpenApiBytes,
  OpenApiLoadError,
  readBoundedBytes,
  sha256Hex,
  type ApiDescription,
} from "../openapi/index.js";
import {
  discoveryFileName,
  savedDescriptionBytes,
} from "../discovery/index.js";
import { isCachedDescription } from "./description-cache.js";
import { apiFields, CommandOutput, configIssues } from "./output.js";
import type { CliDeps, CliIo } from "./run.js";

export interface FetchArgs {
  readonly url: string;
  readonly out?: string;
  readonly force: boolean;
  readonly allowPrivateNetwork: boolean;
  readonly maxDocumentBytes?: number;
  /** Print the result as one JSON document. */
  readonly json?: boolean;
}

export interface RefreshArgs {
  readonly config: string;
  readonly write: boolean;
  readonly allowPrivateNetwork: boolean;
  readonly maxDocumentBytes?: number;
  /** Print the result as one JSON document. */
  readonly json?: boolean;
}

/** `instant-mcp fetch <url>`: download, check that it loads, save, print the hash. */
export async function fetchCommand(
  args: FetchArgs,
  io: CliIo,
  deps: CliDeps,
): Promise<number> {
  const output = new CommandOutput("fetch", io, args.json ?? false);
  const fail = (code: string, message: string) => output.fail(code, message);
  const cwd = deps.cwd ?? process.cwd();
  const maxBytes = args.maxDocumentBytes ?? DEFAULT_MAX_DOCUMENT_BYTES;

  // Fail before downloading when the destination is already taken.
  if (args.out !== undefined && !args.force) {
    const target = resolve(cwd, args.out);
    let taken: boolean;
    try {
      taken = await exists(target);
    } catch (error) {
      // Such as a directory above it that cannot be entered.
      return fail(
        "write-failed",
        `cannot write ${target} (${(error as NodeJS.ErrnoException).code ?? "error"})`,
      );
    }
    if (taken) return fail("file-exists", alreadyExists(target));
  }

  let bytes: Uint8Array;
  try {
    ({ bytes } = await downloadDescription(args.url, {
      maxBytes,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      allowPrivateNetwork: args.allowPrivateNetwork,
    }));
  } catch (error) {
    if (error instanceof DescriptionFetchError)
      return fail(error.code, error.message);
    throw error;
  }
  // A Discovery document is saved and hashed in canonical form.
  bytes = savedDescriptionBytes(bytes);

  const out = resolve(cwd, args.out ?? defaultFileName(args.url, bytes));
  let description: ApiDescription;
  try {
    description = loadOpenApiBytes(bytes, formatForPath(out));
  } catch (error) {
    if (error instanceof OpenApiLoadError)
      return fail(
        error.code,
        `the downloaded document does not load, so nothing was saved: ${error.message}`,
      );
    throw error;
  }
  printWarnings("fetch", description, io);
  output.warnLoad(description);

  try {
    if (args.force) await replaceFile(out, bytes);
    else await writeFile(out, bytes, { flag: "wx" });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "EEXIST"
      ? fail("file-exists", alreadyExists(out))
      : fail("write-failed", `cannot write ${out} (${code ?? "error"})`);
  }

  const sha256 = sha256Hex(bytes);
  output.set({
    path: out,
    url: pinUrl(args.url),
    sha256,
    bytes: bytes.byteLength,
    api: apiFields(description),
    operations: description.operations.length,
  });
  output.text([
    `Saved: ${out} (${bytes.byteLength} bytes)`,
    `API: ${description.title} ${description.version}`,
    `Operations: ${description.operations.length}`,
    `SHA-256: ${sha256}`,
    "",
    'To pin it, add this under "api" in the configuration:',
    "  source:",
    // A JSON string is also a YAML string.
    `    url: ${JSON.stringify(pinUrl(args.url))}`,
    `    sha256: ${sha256}`,
  ]);
  return output.end(0);
}

/** `instant-mcp refresh`: download `api.source.url` again and report what changed. */
export async function refreshCommand(
  args: RefreshArgs,
  io: CliIo,
  deps: CliDeps,
): Promise<number> {
  const output = new CommandOutput("refresh", io, args.json ?? false);
  const fail = (code: string, message: string) => output.fail(code, message);

  let config: RuntimeConfig;
  try {
    config = await new LocalFileConfigProvider({
      path: args.config,
      ...(deps.env !== undefined && { env: deps.env }),
      ...(deps.cwd !== undefined && { cwd: deps.cwd }),
      // refresh never calls the upstream API, so it needs no credential.
      requireCredentialEnv: false,
    }).load();
  } catch (error) {
    if (error instanceof ConfigError)
      return output.failAll(error.message, configIssues(error));
    throw error;
  }
  // An MCP server as the upstream: its tool list is read again, with the
  // credential, and compared with the snapshot. The code for it is loaded
  // only here.
  // A GraphQL endpoint: its schema is obtained again, and each listed
  // operation of the document is checked against it.
  if (config.api.graphql !== undefined) {
    const { refreshGraphqlCommand } = await import("./graphql.js");
    return refreshGraphqlCommand(
      { ...config, api: config.api },
      args,
      output,
      io,
      deps,
    );
  }
  // A SOAP service: its WSDL and the files that loads are downloaded again.
  if (config.api.soap !== undefined) {
    const { refreshSoapCommand } = await import("./soap.js");
    return refreshSoapCommand(
      { ...config, api: config.api },
      args,
      output,
      io,
      deps,
    );
  }
  if (config.api.mcp !== undefined) {
    const { refreshMcpCommand } = await import("./mcp.js");
    return refreshMcpCommand(
      { ...config, api: config.api },
      args,
      output,
      io,
      deps,
    );
  }
  if (config.api.openapi === undefined)
    return fail(
      "nothing-to-download",
      `the operations of ${config.source} are described in the file itself, with request, so there is no description to download or pin. ` +
        "Change the file when the API changes, and check it with 'instant-mcp validate'.",
    );
  const pin = config.api.source;
  if (pin === undefined) {
    return fail(
      "no-source-url",
      `api.source.url is not set in ${config.source}, so there is nothing to download. ` +
        "Add api.source.url, or download a description with 'instant-mcp fetch <url>'.",
    );
  }
  const path = config.api.openapi;
  const format = formatForPath(path);
  // A document in the serve --api cache is pinned by its name and shared by
  // every start for that URL. Writing a new one over it would break them.
  if (args.write && (await isCachedDescription(path)))
    return fail(
      "cached-description",
      `api.openapi is a description in the 'serve --api' cache (${path}), which refresh does not rewrite. ` +
        "To download it again for 'serve --api', run it once with --refresh. " +
        "For a configuration file of your own, save the description next to it with 'instant-mcp init' or 'serve --api <url> --print-config'.",
    );

  let bytes: Uint8Array;
  try {
    ({ bytes } = await downloadDescription(pin.url, {
      maxBytes:
        args.maxDocumentBytes ??
        config.api.maxDocumentBytes ??
        DEFAULT_MAX_DOCUMENT_BYTES,
      timeoutMs: config.http.timeoutMs,
      allowPrivateNetwork: args.allowPrivateNetwork,
    }));
  } catch (error) {
    if (error instanceof DescriptionFetchError)
      return fail(error.code, error.message);
    throw error;
  }
  // In canonical form for a Discovery document, so that the same content in
  // another order is no change.
  bytes = savedDescriptionBytes(bytes);
  let next: ApiDescription;
  try {
    next = loadOpenApiBytes(bytes, format);
  } catch (error) {
    if (error instanceof OpenApiLoadError)
      return fail(
        error.code,
        `the downloaded document does not load, so nothing was changed: ${error.message}`,
      );
    throw error;
  }
  printWarnings("refresh", next, io);
  output.warnLoad(next);

  // The local file as it is now, whatever the pin says.
  let localBytes: Uint8Array | undefined;
  let local: ApiDescription | undefined;
  let localProblem: string | undefined;
  try {
    localBytes = await readBoundedBytes(path, MAX_DOCUMENT_BYTES_LIMIT);
    local = loadOpenApiBytes(localBytes, format);
  } catch (error) {
    if (!(error instanceof OpenApiLoadError)) throw error;
    localProblem = error.message;
  }

  const newHash = sha256Hex(bytes);
  const localHash =
    localBytes === undefined ? undefined : sha256Hex(localBytes);
  const lines = [`Source: ${pin.url}`, `Local:  ${path}`, ""];
  const documentChanged = localHash !== newHash;
  const pinChanged = pin.sha256 !== newHash;
  // Operations are compared only when the document changed and both load.
  const diff =
    documentChanged && local !== undefined
      ? diffDescriptions(local, next, config.operations.keys())
      : undefined;
  if (localProblem !== undefined)
    output.warn({
      code: localBytes === undefined ? "local-unreadable" : "local-invalid",
      message:
        localBytes === undefined
          ? `the local file cannot be read: ${localProblem}`
          : `the local file does not load, so operations cannot be compared: ${localProblem}`,
    });
  const operation = (op: OperationRef) => ({
    operationId: op.operationId,
    method: op.method,
    path: op.pathTemplate,
  });
  const endpoint = (op: OperationRef) => ({
    method: op.method,
    path: op.pathTemplate,
  });
  output.set({
    configuration: config.source,
    source: pin.url,
    local: path,
    changed: documentChanged,
    pinChanged,
    sha256: {
      old: localHash ?? null,
      new: newHash,
      pinned: pin.sha256 ?? null,
    },
    api: apiFields(next),
    operations: {
      before: local === undefined ? null : local.operations.length,
      after: next.operations.length,
    },
    compared: diff !== undefined,
    added: (diff?.added ?? []).map(operation),
    removed: (diff?.removed ?? []).map(operation),
    changedOperations: (diff?.changed ?? []).map((c) => ({
      operationId: c.operationId,
      before: endpoint(c.before),
      after: endpoint(c.after),
    })),
    affected: (diff?.affected ?? []).map((a) => ({
      operationId: a.operationId,
      effect: a.effect,
      ...(a.newOperationId !== undefined && {
        newOperationId: a.newOperationId,
      }),
    })),
    written: [] as string[],
  });

  if (!documentChanged) {
    lines.push(`No change: the local file matches the source.`);
    lines.push(`SHA-256: ${newHash}`);
    if (pinChanged) {
      lines.push(
        "",
        pin.sha256 === undefined
          ? "api.source.sha256 is not set."
          : `api.source.sha256 is ${pin.sha256}, which is not the hash of this document.`,
      );
    }
  } else {
    lines.push(
      localBytes === undefined
        ? `The local file cannot be read: ${localProblem ?? "unknown error"}`
        : "Changed: the source differs from the local file.",
      `SHA-256: ${localHash ?? "(none)"} -> ${newHash}`,
      `API: ${next.title} ${next.version}`,
    );
    if (local === undefined) {
      if (localBytes !== undefined) {
        lines.push(
          "",
          `The local file does not load, so operations cannot be compared: ${localProblem ?? "unknown error"}`,
        );
      }
      lines.push("", `Operations in the source: ${next.operations.length}`);
    } else {
      lines.push(
        `Operations: ${local.operations.length} -> ${next.operations.length}`,
        ...formatDiff(
          diff ?? diffDescriptions(local, next, config.operations.keys()),
        ),
      );
    }
  }

  if (!documentChanged && !pinChanged) {
    output.text(lines);
    return output.end(0);
  }
  if (!args.write) {
    lines.push(
      "",
      `Nothing was written. Run again with --write to save ${
        documentChanged ? "the document and its hash" : "the hash"
      }.`,
    );
    output.text(lines);
    return output.end(0);
  }

  // Work out the new configuration text before touching either file.
  let configText: string;
  try {
    configText = setSourceSha256(
      await readFile(config.source, "utf8"),
      extname(config.source).toLowerCase() === ".json" ? "json" : "yaml",
      newHash,
    );
  } catch (error) {
    output.text(lines);
    return fail(
      "pin-update-failed",
      `cannot update api.source.sha256 in ${config.source} (${(error as Error).message}); nothing was written`,
    );
  }
  // Stage both files before replacing either, so a destination that cannot
  // be written is found while the document and its pin still agree.
  const codeOf = (error: unknown) =>
    (error as NodeJS.ErrnoException).code ?? "error";
  const documentExisted = documentChanged && (await exists(path));
  let stagedDocument: string | undefined;
  let stagedConfig: string | undefined;
  try {
    if (documentChanged) stagedDocument = await stageFile(path, bytes);
    stagedConfig = await stageFile(
      config.source,
      Buffer.from(configText, "utf8"),
    );
    if (stagedDocument !== undefined) await rename(stagedDocument, path);
  } catch (error) {
    for (const staged of [stagedDocument, stagedConfig]) {
      if (staged !== undefined) await rm(staged, { force: true });
    }
    output.text(lines);
    return fail(
      "write-failed",
      `cannot write the refreshed files (${codeOf(error)}); nothing was changed`,
    );
  }
  try {
    await rename(stagedConfig, config.source);
  } catch (error) {
    await rm(stagedConfig, { force: true });
    // The document is already replaced: put the previous one back so it
    // still matches the hash that stays in the configuration.
    let restored = !documentChanged;
    if (documentChanged) {
      try {
        if (localBytes !== undefined) {
          await replaceFile(path, localBytes);
          restored = true;
        } else if (!documentExisted) {
          await rm(path, { force: true });
          restored = true;
        }
      } catch {
        // Reported below.
      }
    }
    output.text(lines);
    return fail(
      "write-failed",
      restored
        ? `cannot update ${config.source} (${codeOf(error)}); the previous document was put back and nothing was changed`
        : `cannot update ${config.source} (${codeOf(error)}), and the previous document could not be put back. ${path} now holds the new document; set api.source.sha256 to ${newHash} by hand`,
    );
  }
  lines.push("");
  if (documentChanged) lines.push(`Wrote ${path}`);
  lines.push(
    `Set api.source.sha256 in ${config.source}`,
    `Check the result with: instant-mcp validate --config ${config.source}`,
  );
  output.set({
    written: [...(documentChanged ? [path] : []), config.source],
  });
  output.text(lines);
  return output.end(0);
}

const describe = (op: OperationRef) => `${op.method} ${op.pathTemplate}`;

function formatDiff(diff: DescriptionDiff): string[] {
  const { added, removed, changed, affected } = diff;
  const lines: string[] = [];
  if (added.length + removed.length + changed.length === 0) {
    lines.push(
      "",
      "No operation was added or removed, and none changed method or path.",
    );
  }
  const section = (title: string, rows: readonly string[]) => {
    if (rows.length > 0) lines.push("", `${title} (${rows.length}):`, ...rows);
  };
  section(
    "Added",
    added.map((op) => `  ${op.operationId}  ${describe(op)}`),
  );
  section(
    "Removed",
    removed.map((op) => `  ${op.operationId}  ${describe(op)}`),
  );
  section(
    "Changed method or path",
    changed.map(
      (c) =>
        `  ${c.operationId}  ${describe(c.before)} -> ${describe(c.after)}`,
    ),
  );
  if (affected.length === 0) {
    lines.push("", "Allowlisted operations affected: none");
  } else {
    section(
      "Allowlisted operations affected",
      affected.map((a) =>
        a.change === undefined
          ? `  ${a.operationId}  removed`
          : `  ${a.operationId}  ${describe(a.change.before)} -> ${describe(a.change.after)}`,
      ),
    );
    for (const { operationId, newOperationId } of affected) {
      if (newOperationId === undefined) continue;
      const [from, to] = [operationId, newOperationId].map((id) =>
        JSON.stringify(id),
      );
      lines.push(
        `The description now has an operationId for the operation you list as ${from}, an id that was made: ${to}.`,
        `  Write ${to} in place of ${from} under 'operations', and in 'tools.direct' if it is there.`,
      );
    }
    lines.push(
      "Review these entries under 'operations' before serving the new document.",
    );
  }
  return lines;
}

function printWarnings(
  command: string,
  description: ApiDescription,
  io: CliIo,
): void {
  const count = description.warnings.length;
  if (count > 0) {
    io.stderr(
      `instant-mcp ${command}: the document loads with ${count} warning${count === 1 ? "" : "s"}; 'instant-mcp validate' lists them\n`,
    );
  }
}

/** The URL's file name when it has a known extension; otherwise by content. */
export function defaultFileName(rawUrl: string, bytes: Uint8Array): string {
  let name = "";
  try {
    name = basename(new URL(rawUrl).pathname);
  } catch {
    // downloadDescription already rejected an invalid URL.
  }
  if (/^[A-Za-z0-9][A-Za-z0-9._-]*\.(json|ya?ml)$/i.test(name)) return name;
  const discovery = discoveryFileName(bytes);
  if (discovery !== undefined) return discovery;
  // JSON documents start with "{", after an optional BOM and whitespace.
  let i = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) i = 3;
  while (i < bytes.length && [0x20, 0x09, 0x0a, 0x0d].includes(bytes[i] ?? 0))
    i++;
  return bytes[i] === 0x7b ? "openapi.json" : "openapi.yaml";
}

/**
 * The URL as `api.source.url` accepts it: normalized, and without a fragment
 * (a fragment is never sent to the server, and the configuration rejects it).
 */
export function pinUrl(rawUrl: string): string {
  const url = new URL(rawUrl);
  url.hash = "";
  return url.href;
}

export function alreadyExists(path: string): string {
  return `${path} already exists; pass --force to replace it, or choose another file with --out`;
}

export async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/**
 * Write the new content to a temporary file next to the target; returns its
 * path. When the target exists, the temporary file gets its permission bits,
 * so renaming it into place does not make a private file readable by others.
 */
export async function stageFile(
  path: string,
  bytes: Uint8Array,
): Promise<string> {
  const temp = join(
    dirname(path),
    `.${basename(path)}.${randomBytes(6).toString("hex")}.tmp`,
  );
  let mode: number | undefined;
  try {
    mode = (await stat(path)).mode & 0o7777;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  try {
    if (mode === undefined) {
      await writeFile(temp, bytes, { flag: "wx" });
    } else {
      // Owner-only until the target's bits are applied: the content is never
      // more readable than the file it replaces. chmod ignores the umask.
      await writeFile(temp, bytes, { flag: "wx", mode: 0o600 });
      await chmod(temp, mode);
    }
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
  return temp;
}

/** Write next to the target, then rename, so a reader never sees half a file. */
export async function replaceFile(
  path: string,
  bytes: Uint8Array,
): Promise<void> {
  const temp = await stageFile(path, bytes);
  try {
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}
