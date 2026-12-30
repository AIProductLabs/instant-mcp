// The commands for an MCP server as the upstream (specs/137-mcp-upstream and
// specs/178-mcp-snapshot-config): `init --mcp`, `operations --mcp`, and
// `refresh` for a configuration with `api.mcp`. They are the only commands
// that contact the MCP server, and they send it `tools/list` and nothing
// else. This module is loaded only when one of them runs.
import { readFile, rename, rm } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { toolNameFor } from "../catalog/index.js";
import {
  configSchemaUrl,
  DEFAULT_MAX_DOCUMENT_BYTES,
  DEFAULT_MAX_RESPONSE_BYTES,
  DEFAULT_TIMEOUT_MS,
  MAX_DOCUMENT_BYTES_LIMIT,
  setMcpSha256,
  type CredentialsRef,
  type HttpSettings,
  type McpApiSettings,
  type RuntimeConfig,
} from "../config/index.js";
import type { CredentialProvider } from "../executor/index.js";
import { renderMcpConfig, type McpToolLine } from "../init/index.js";
import {
  diffToolLists,
  parseSnapshot,
  parseUpstreamUrl,
  renderSnapshot,
  saysDestructive,
  saysReadOnly,
  snapshotOf,
  snapshotOperations,
  UpstreamError,
  UpstreamUrlError,
  type ChangedTool,
  type Snapshot,
  type ToolListDiff,
  type UnusableTool,
  type UpstreamToolDefinition,
  type UpstreamToolList,
} from "../mcp-upstream/index.js";
import {
  OpenApiLoadError,
  readBoundedBytes,
  sha256Hex,
} from "../openapi/index.js";
import {
  MAX_DESCRIPTION_LENGTH,
  MAX_SUMMARY_LENGTH,
  quote,
  sanitizeLine,
  sanitizeText,
} from "../openapi/sanitize.js";
import { StoreError } from "../store/index.js";
import { McpUpstreamClient } from "../transport/upstream/index.js";
import { withCredential } from "./account.js";
import { exists, replaceFile, stageFile } from "./fetch.js";
import {
  CONFIG_FILE_NAME,
  openapiReference,
  targetBlocker,
  writeFiles,
} from "./init.js";
import { listOperations, type ListedOperation } from "./operations.js";
import { CommandOutput } from "./output.js";
import type { CliDeps, CliIo } from "./run.js";
import { readVersion } from "./version.js";

/** What decides how the MCP server is reached by `init` and `operations`. */
export interface McpSourceArgs {
  /** The MCP server's address. */
  readonly url: string;
  readonly allowPrivateNetwork: boolean;
  /** Bound on the whole tool list. Default 5 MiB. */
  readonly maxDocumentBytes?: number;
  /** The variable a bearer token is read from. */
  readonly tokenEnv?: string;
  /** A keychain entry to read the bearer token from, in place of a variable. */
  readonly keychain?: string;
}

export interface InitMcpArgs extends McpSourceArgs {
  readonly out?: string;
  readonly force: boolean;
  readonly dryRun: boolean;
  readonly json: boolean;
  /** Tool names to select. Only one the server marks read-only is selected. */
  readonly operations: readonly string[];
}

export interface OperationsMcpArgs extends McpSourceArgs {
  readonly json: boolean;
}

export interface RefreshMcpArgs {
  readonly write: boolean;
  readonly allowPrivateNetwork: boolean;
  readonly maxDocumentBytes?: number;
}

type Fetched =
  | { readonly ok: true; readonly list: UpstreamToolList }
  | { readonly ok: false; readonly code: string; readonly message: string };

/**
 * Ask the MCP server for its tool list, once: the handshake, every page,
 * and the end of the session. The credential goes to `url` and nowhere
 * else, and is redacted from what comes back.
 */
async function fetchToolList(
  url: string,
  http: HttpSettings,
  credentials: CredentialsRef | undefined,
  maxListBytes: number,
  deps: CliDeps,
  /** The configuration `credentials` is from, and where a warning goes. */
  from?: { readonly config: RuntimeConfig; readonly io: CliIo },
): Promise<Fetched> {
  try {
    return await withCredential(
      credentials,
      from?.config,
      http,
      (line) => from?.io.stderr(`instant-mcp refresh: ${line}\n`),
      deps,
      (provider) => askForTools(url, http, provider, maxListBytes),
    );
  } catch (error) {
    if (!(error instanceof StoreError)) throw error;
    return {
      ok: false,
      code: "credential-unavailable",
      message: error.message,
    };
  }
}

async function askForTools(
  url: string,
  http: HttpSettings,
  credentialProvider: CredentialProvider | undefined,
  maxListBytes: number,
): Promise<Fetched> {
  let client: McpUpstreamClient;
  try {
    client = new McpUpstreamClient({
      url,
      http,
      maxListBytes,
      ...(credentialProvider !== undefined && { credentialProvider }),
    });
  } catch (error) {
    if (!(error instanceof UpstreamUrlError)) throw error;
    return { ok: false, code: "invalid-url", message: error.message };
  }
  try {
    return { ok: true, list: await client.listTools() };
  } catch (error) {
    if (!(error instanceof UpstreamError)) throw error;
    return {
      ok: false,
      code: error.code,
      message: `cannot read the tool list of the MCP server: ${error.message}`,
    };
  } finally {
    await client.close();
  }
}

/** The settings of a request made before there is a configuration. */
function httpFor(args: McpSourceArgs, deps: CliDeps): HttpSettings {
  return {
    timeoutMs: deps.downloadTimeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxResponseBytes: DEFAULT_MAX_RESPONSE_BYTES,
    allowPrivateNetwork: args.allowPrivateNetwork,
  };
}

function credentialFor(args: McpSourceArgs): CredentialsRef | undefined {
  if (args.keychain !== undefined)
    return { type: "bearer", keychain: args.keychain };
  if (args.tokenEnv !== undefined)
    return { type: "bearer", env: args.tokenEnv };
  return undefined;
}

/** The server's own name and version, as one clean line each. */
function serverFields(list: Pick<UpstreamToolList, "server">) {
  return {
    name: sanitizeLine(list.server.name, MAX_SUMMARY_LENGTH) ?? "",
    version: sanitizeLine(list.server.version, 64) ?? "",
  };
}

/** One line about a tool, from its own definition. Untrusted. */
function about(definition: UpstreamToolDefinition): string | undefined {
  if (typeof definition.title === "string" && definition.title.trim() !== "")
    return definition.title;
  return typeof definition.description === "string"
    ? definition.description
    : undefined;
}

/**
 * Every tool of a list as `operations --json` lists an operation, with the
 * class `init --mcp` would write for it: `read` only when the server's own
 * definition says `readOnlyHint: true`. A tool that cannot be listed is
 * there too, with the reason.
 */
function listedTools(snapshot: Pick<Snapshot, "tools">): {
  readonly tools: readonly ListedOperation[];
  readonly unusable: readonly UnusableTool[];
} {
  const proposed = new Map(
    snapshot.tools
      .filter(saysReadOnly)
      .map((tool) => [tool.name, { access: "read" as const }]),
  );
  const { operations, unusable } = snapshotOperations(snapshot, proposed);
  const usable = new Map(
    listOperations(operations).map((tool) => [tool.operationId, tool]),
  );
  const reasons = new Map(unusable.map((tool) => [tool.name, tool.rule]));
  return {
    unusable,
    tools: snapshot.tools.map(
      (definition): ListedOperation =>
        usable.get(definition.name) ?? {
          operationId: definition.name,
          toolName: toolNameFor(definition.name),
          kind: "mcp",
          tags: [],
          summary: null,
          access: saysReadOnly(definition) ? "read" : "write",
          exposable: false,
          reason: reasons.get(definition.name) ?? "",
          bytes: null,
          approxTokens: null,
        },
    ),
  };
}

function toolRows(tools: readonly ListedOperation[]): string[] {
  const nameWidth = Math.max(
    0,
    ...tools.map((tool) => quoteName(tool.operationId).length),
  );
  const tokenWidth = Math.max(
    0,
    ...tools.map((tool) => String(tool.approxTokens ?? "").length),
  );
  return tools.map((tool) => {
    const notes = [
      ...(tool.toolName === tool.operationId || !tool.exposable
        ? []
        : [`tool ${tool.toolName}`]),
      ...(tool.exposable ? [] : [`cannot be listed: ${tool.reason ?? ""}`]),
    ];
    return (
      `  ${quoteName(tool.operationId).padEnd(nameWidth)}  ${tool.access.padEnd(5)}  ` +
      `${String(tool.approxTokens ?? "").padStart(tokenWidth)}  ` +
      (tool.summary ?? "") +
      (notes.length > 0 ? `  (${notes.join("; ")})` : "")
    ).trimEnd();
  });
}

/** A tool's name as a terminal may show it: plain when it is, quoted when not. */
function quoteName(name: string): string {
  return /^[A-Za-z0-9_.\-/:]+$/.test(name) ? name : quote(name);
}

function warnUnusable(
  command: string,
  unusable: readonly UnusableTool[],
  out: CommandOutput,
  io: CliIo,
): void {
  for (const tool of unusable) {
    const message = `the tool ${quote(tool.name)} cannot be listed: ${tool.rule}`;
    out.warn({ code: "unusable-tool", message });
    io.stderr(`instant-mcp ${command}: warning: ${message}\n`);
  }
}

/** The snapshot of a list and its bytes, or why it cannot be written. */
function snapshotBytes(
  url: string,
  list: UpstreamToolList,
  /** What validate and serve will read at most: the file must fit. */
  maxBytes: number,
  /** How the operator raises that limit, for the message. */
  raise: string,
):
  | { readonly snapshot: Snapshot; readonly bytes: Uint8Array }
  | { readonly code: string; readonly message: string } {
  try {
    const snapshot = snapshotOf(url, list);
    const bytes = renderSnapshot(snapshot);
    // The snapshot is indented, so it is larger than the answer it was made
    // from: an answer under the limit can give a file over it, which no
    // command would then load.
    if (bytes.byteLength > maxBytes)
      return {
        code: "too-large",
        message: `the snapshot of the MCP server's tools is ${bytes.byteLength} bytes, which is more than the limit of ${maxBytes}, so nothing was written; ${raise}`,
      };
    return { snapshot, bytes };
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return {
      code: "limit-exceeded",
      message:
        "a tool definition of the MCP server is nested too deeply to keep, so nothing was written",
    };
  }
}

/** The file name of the snapshot `init --mcp` writes, from the server's host. */
function snapshotFileName(url: string): string {
  const host = new URL(url).hostname.replace(/[^A-Za-z0-9.-]+/g, "-");
  return `${host === "" ? "mcp" : host}.tools.json`;
}

/** `instant-mcp operations --mcp <url>`. */
export async function operationsMcpCommand(
  args: OperationsMcpArgs,
  io: CliIo,
  deps: CliDeps,
): Promise<number> {
  const out = new CommandOutput("operations", io, args.json);
  const fetched = await fetchToolList(
    args.url,
    httpFor(args, deps),
    credentialFor(args),
    args.maxDocumentBytes ?? DEFAULT_MAX_DOCUMENT_BYTES,
    deps,
  );
  if (!fetched.ok) return out.fail(fetched.code, fetched.message);
  // Nothing is written here, so the size of the file is reported and not
  // held to a limit: init is where it must fit.
  const made = snapshotBytes(
    args.url,
    fetched.list,
    Number.POSITIVE_INFINITY,
    "",
  );
  if ("message" in made) return out.fail(made.code, made.message);
  const { tools, unusable } = listedTools(made.snapshot);
  warnUnusable("operations", unusable, out, io);
  const server = serverFields(fetched.list);
  const reads = tools.filter((tool) => tool.access === "read").length;
  const sha256 = sha256Hex(made.bytes);
  out.set({
    mcp: {
      url: args.url,
      server,
      protocolVersion: fetched.list.protocolVersion,
    },
    snapshot: { sha256, bytes: made.bytes.byteLength },
    counts: {
      operations: tools.length,
      read: reads,
      write: tools.length - reads,
      unusable: unusable.length,
    },
    operations: tools,
  });
  out.text([
    `MCP server: ${server.name} ${server.version}`.trimEnd(),
    `Address: ${args.url}`,
    `Protocol revision: ${fetched.list.protocolVersion}`,
    "",
    `Tools (${tools.length}: ${reads} the server marks read-only, ${tools.length - reads} it does not):`,
    ...toolRows(tools),
    ...(tools.length > 0
      ? [
          "",
          "read: the server's own definition says readOnlyHint: true, so init --mcp would write access: read for it. Everything else is a write.",
          "The figure is the approximate number of tokens the tool takes in an agent's context.",
        ]
      : []),
    "Nothing was written.",
  ]);
  return out.end(0);
}

/** `instant-mcp init --mcp <url>`. */
export async function initMcpCommand(
  args: InitMcpArgs,
  io: CliIo,
  deps: CliDeps,
): Promise<number> {
  const out = new CommandOutput("init", io, args.json);
  const { dryRun } = args;
  out.set({ dryRun });
  const fail = (code: string, message: string) => out.fail(code, message);
  const cwd = deps.cwd ?? process.cwd();
  const outDir = resolve(cwd, args.out ?? ".");
  const configPath = join(outDir, CONFIG_FILE_NAME);

  // Before any request: the address, and whether the result can be written.
  try {
    parseUpstreamUrl(args.url, {
      allowPrivateNetwork: args.allowPrivateNetwork,
    });
  } catch (error) {
    if (!(error instanceof UpstreamUrlError)) throw error;
    return fail("invalid-url", error.message);
  }
  const snapshotPath = join(outDir, snapshotFileName(args.url));
  const blocked = await targetBlocker(outDir, configPath, args.force);
  if (blocked !== undefined) return fail(blocked.code, blocked.message);
  if (!args.force && (await exists(snapshotPath)))
    return fail(
      "file-exists",
      `${snapshotPath} already exists; pass --force to replace it, or choose another directory with --out`,
    );

  const maxListBytes = args.maxDocumentBytes ?? DEFAULT_MAX_DOCUMENT_BYTES;
  const fetched = await fetchToolList(
    args.url,
    httpFor(args, deps),
    credentialFor(args),
    maxListBytes,
    deps,
  );
  if (!fetched.ok) return fail(fetched.code, fetched.message);
  const made = snapshotBytes(
    args.url,
    fetched.list,
    maxListBytes,
    "pass --max-document-bytes to raise it",
  );
  if ("message" in made) return fail(made.code, made.message);
  const { snapshot, bytes } = made;
  const { tools, unusable } = listedTools(snapshot);
  warnUnusable("init", unusable, out, io);

  // Only a tool the server itself marks read-only is selected, and only by
  // name: init never turns a write on.
  const usable = new Map(
    tools
      .filter((tool) => tool.exposable)
      .map((tool) => [tool.operationId, tool]),
  );
  const unknown = args.operations.filter((name) => !usable.has(name));
  if (unknown.length > 0)
    return fail(
      "unknown-operation",
      `--operations names ${unknown.length === 1 ? "a tool" : "tools"} the MCP server does not list, or that cannot be listed: ${unknown.map((name) => quote(name)).join(", ")}`,
    );
  const notReads = args.operations.filter(
    (name) => usable.get(name)?.access !== "read",
  );
  const selected = new Set(
    args.operations.filter((name) => usable.get(name)?.access === "read"),
  );
  // Two names can give one tool name ("a:b" and "a_b"). The catalog refuses
  // that, so it is refused here, before a file is written that validate
  // would not accept.
  const named = new Map<string, string>();
  for (const name of selected) {
    const other = named.get(toolNameFor(name));
    if (other !== undefined)
      return fail(
        "invalid-catalog",
        `--operations names ${quote(other)} and ${quote(name)}, which would both be the tool ${quote(toolNameFor(name))}; select one of them`,
      );
    named.set(toolNameFor(name), name);
  }

  const definitions = new Map(snapshot.tools.map((tool) => [tool.name, tool]));
  const lines: McpToolLine[] = [...usable.values()].map((tool) => {
    const line = about(definitions.get(tool.operationId) ?? { name: "" });
    return {
      name: tool.operationId,
      saysReadOnly: tool.access === "read",
      ...(line !== undefined && { about: line }),
    };
  });
  const sha256 = sha256Hex(bytes);
  const server = serverFields(fetched.list);
  const text = renderMcpConfig({
    server,
    url: args.url,
    tools: openapiReference(outDir, snapshotPath),
    sha256,
    ...(maxListBytes > DEFAULT_MAX_DOCUMENT_BYTES && {
      maxDocumentBytes: maxListBytes,
    }),
    lines,
    selected,
    unusable: unusable.length,
    ...(args.keychain !== undefined
      ? { credential: { keychain: args.keychain } }
      : args.tokenEnv !== undefined
        ? { credential: { env: args.tokenEnv } }
        : {}),
    allowPrivateNetwork: args.allowPrivateNetwork,
    schemaUrl: configSchemaUrl(`v${readVersion()}`),
  });

  const reads = tools.filter((tool) => tool.access === "read").length;
  const written = !dryRun;
  out.set({
    mcp: {
      url: args.url,
      server,
      protocolVersion: fetched.list.protocolVersion,
    },
    snapshot: { path: snapshotPath, sha256, bytes: bytes.byteLength },
    credential:
      args.keychain !== undefined
        ? { state: "written", type: "bearer", keychain: args.keychain }
        : args.tokenEnv !== undefined
          ? { state: "written", type: "bearer", env: args.tokenEnv }
          : { state: "none" },
    counts: {
      operations: tools.length,
      read: reads,
      write: tools.length - reads,
      unusable: unusable.length,
    },
    selected: [...selected].map((name) => ({
      operationId: name,
      toolName: toolNameFor(name),
      kind: "mcp",
      access: "read",
    })),
    notSelected: tools
      .filter((tool) => !selected.has(tool.operationId))
      .map((tool) => ({
        operationId: tool.operationId,
        kind: "mcp",
        reason: !tool.exposable
          ? "unusable"
          : tool.access === "write"
            ? "write"
            : "not-chosen",
      })),
    files: [
      { kind: "snapshot", path: snapshotPath, written },
      { kind: "configuration", path: configPath, written },
    ],
    configuration: text,
  });

  const failure = await writeFiles({
    outDir,
    configPath,
    configBytes: Buffer.from(text, "utf8"),
    document: { path: snapshotPath, bytes },
    force: args.force,
    dryRun,
  });
  if (failure !== undefined) {
    out.set({ files: [] });
    return fail(failure.code, failure.message);
  }

  for (const name of notReads) {
    const message = `the tool ${quote(name)} is not marked read-only by the MCP server, so it was not selected; it is in the file as a comment`;
    out.warn({ code: "write-not-selected", message });
    io.stderr(`instant-mcp init: warning: ${message}\n`);
  }
  const credentialLine =
    args.keychain !== undefined
      ? `Credential: a bearer token from the keychain entry ${args.keychain}, sent to this address only`
      : args.tokenEnv !== undefined
        ? `Credential: a bearer token from ${args.tokenEnv}, sent to this address only`
        : "Credential: none";
  out.text([
    `MCP server: ${server.name} ${server.version}`.trimEnd(),
    `Address: ${args.url}`,
    credentialLine,
    `Snapshot: ${dryRun ? "would be saved" : "saved"} to ${snapshotPath} (SHA-256 ${sha256})`,
    `${dryRun ? "Would write" : "Wrote"}: ${configPath}`,
    "",
    `Tools (${tools.length}: ${reads} the server marks read-only, ${tools.length - reads} it does not):`,
    ...toolRows(tools),
    "",
    selected.size === 0
      ? `No tool is selected yet. Every tool is in ${configPath} as a comment: remove the "# " in front of the ones an agent may use, then run: instant-mcp validate --config ${configPath}`
      : `Selected ${selected.size} tool${selected.size === 1 ? "" : "s"}; the others are in ${configPath} as comments. Check it with: instant-mcp validate --config ${configPath}`,
    "A tool is a write unless its entry says access: read, and a write needs allowWrite: true. What the server says of its own tools is a hint: read each description before you select it.",
    ...(dryRun
      ? [
          "",
          "Nothing was written (--dry-run). The configuration would be:",
          "",
          text.trimEnd(),
        ]
      : []),
  ]);
  return out.end(0);
}

/** Untrusted text of several lines, as a terminal may show it, indented. */
function shown(value: unknown): string[] {
  if (value === undefined) return ["      (none)"];
  if (typeof value !== "string") return ["      (not text)"];
  const text = sanitizeText(value, MAX_DESCRIPTION_LENGTH);
  return text === undefined
    ? ["      (empty)"]
    : text.split("\n").map((line) => `      ${line}`);
}

/** The text of a field that changed, before and after, for a listed tool. */
function textChange(change: ChangedTool, field: "title" | "description") {
  const before = change.before[field];
  const after = change.after[field];
  const clean = (value: unknown) =>
    typeof value === "string"
      ? (sanitizeText(value, MAX_DESCRIPTION_LENGTH) ?? "")
      : null;
  return {
    old: clean(before),
    new: clean(after),
    // The same once cleaned: the difference is in characters that are not
    // shown, which is itself worth knowing.
    hiddenOnly: clean(before) === clean(after),
  };
}

function refreshLines(
  compared: ToolListDiff | undefined,
  config: RuntimeConfig,
  unusableNow: ReadonlyMap<string, string>,
): { readonly lines: string[]; readonly affected: Record<string, unknown>[] } {
  const lines: string[] = [];
  const affected: Record<string, unknown>[] = [];
  const { added, removed, changed } = compared ?? {
    added: [],
    removed: [],
    changed: [],
  };
  if (
    compared !== undefined &&
    added.length + removed.length + changed.length === 0
  )
    lines.push("", "No tool was added, removed or changed.");
  const section = (title: string, rows: readonly string[]) => {
    if (rows.length > 0) lines.push("", `${title} (${rows.length}):`, ...rows);
  };
  section(
    "Added",
    added.map((name) => `  ${quoteName(name)}`),
  );
  section(
    "Removed",
    removed.map((name) => `  ${quoteName(name)}`),
  );
  section(
    "Changed",
    changed.map(
      (change) => `  ${quoteName(change.name)}  ${change.fields.join(", ")}`,
    ),
  );

  for (const name of removed) {
    if (!config.operations.has(name)) continue;
    affected.push({ operationId: name, effect: "removed" });
  }
  for (const change of changed) {
    const entry = config.operations.get(change.name);
    if (entry === undefined) continue;
    const title = change.fields.includes("title")
      ? textChange(change, "title")
      : undefined;
    const description = change.fields.includes("description")
      ? textChange(change, "description")
      : undefined;
    const schemaChanged = change.fields.includes("inputSchema");
    // The entry decides the class, so the server cannot change it. What it
    // can change is what it says of the tool, which the operator went by.
    const hintWas = saysReadOnly(change.before);
    const hintIs = saysReadOnly(change.after);
    const destructiveNow =
      saysDestructive(change.after) && !saysDestructive(change.before);
    affected.push({
      operationId: change.name,
      effect: "changed",
      fields: change.fields,
      ...(title !== undefined && { title }),
      ...(description !== undefined && { description }),
      inputSchemaChanged: schemaChanged,
      access: entry.access ?? "write",
      readOnlyHint: { old: hintWas, new: hintIs },
    });
    lines.push("", `Listed tool ${quoteName(change.name)} changed:`);
    for (const [label, text, field] of [
      ["title", title, "title"],
      ["description", description, "description"],
    ] as const) {
      if (text === undefined) continue;
      lines.push(
        `  ${label}, before:`,
        ...shown(change.before[field]),
        `  ${label}, now:`,
        ...shown(change.after[field]),
      );
      if (text.hiddenOnly)
        lines.push(
          `  The two differ only in characters that are not shown (control, bidi, zero-width or tag characters, or white space).`,
        );
    }
    if (schemaChanged)
      lines.push(
        "  Its input schema changed: the arguments an agent may send are not what they were.",
      );
    if (hintWas !== hintIs)
      lines.push(
        `  The server ${hintIs ? "now marks it read-only" : "no longer marks it read-only"} (readOnlyHint). Its entry says ${
          entry.access === "read" ? "access: read" : "it is a write"
        }, and that is what decides${
          entry.access === "read" && !hintIs
            ? ": check that it still only reads"
            : ""
        }.`,
      );
    if (destructiveNow && entry.access === "read")
      lines.push(
        "  The server now says destructiveHint: true, and its entry says access: read: check that it still only reads.",
      );
    for (const field of change.fields) {
      if (
        ["title", "description", "inputSchema", "annotations"].includes(field)
      )
        continue;
      lines.push(`  Its ${field} changed.`);
    }
    if (
      change.fields.includes("annotations") &&
      hintWas === hintIs &&
      !destructiveNow
    )
      lines.push("  Its annotations changed.");
  }
  for (const [name, rule] of unusableNow) {
    if (!config.operations.has(name)) continue;
    affected.push({ operationId: name, effect: "unusable", reason: rule });
  }

  const gone = affected.filter((a) => a["effect"] === "removed");
  const unusable = affected.filter((a) => a["effect"] === "unusable");
  if (gone.length + unusable.length > 0) {
    lines.push("", "Listed tools that can no longer be served:");
    for (const a of gone)
      lines.push(
        `  ${quoteName(String(a["operationId"]))}: the server no longer lists it; remove its entry`,
      );
    for (const a of unusable)
      lines.push(
        `  ${quoteName(String(a["operationId"]))}: ${String(a["reason"])}; remove its entry`,
      );
  }
  if (affected.length === 0) {
    if (compared !== undefined) lines.push("", "Listed tools affected: none");
  } else
    lines.push(
      "",
      "Review these entries under 'operations' before serving the new definitions.",
    );
  return { lines, affected };
}

/** `instant-mcp refresh` for a configuration with `api.mcp`. */
export async function refreshMcpCommand(
  config: RuntimeConfig & { readonly api: McpApiSettings },
  args: RefreshMcpArgs,
  output: CommandOutput,
  io: CliIo,
  deps: CliDeps,
): Promise<number> {
  const fail = (code: string, message: string) => output.fail(code, message);
  const { mcp } = config.api;
  const path = mcp.tools;
  const fetched = await fetchToolList(
    mcp.url,
    {
      ...config.http,
      allowPrivateNetwork:
        config.http.allowPrivateNetwork || args.allowPrivateNetwork,
    },
    config.credentials,
    args.maxDocumentBytes ??
      config.api.maxDocumentBytes ??
      DEFAULT_MAX_DOCUMENT_BYTES,
    deps,
    { config, io },
  );
  if (!fetched.ok) return fail(fetched.code, fetched.message);
  // Not the option's value: --max-document-bytes raises what this run reads
  // from the server, and the file is read later under the configuration's.
  const made = snapshotBytes(
    mcp.url,
    fetched.list,
    config.api.maxDocumentBytes ?? DEFAULT_MAX_DOCUMENT_BYTES,
    "set api.maxDocumentBytes to raise it",
  );
  if ("message" in made) return fail(made.code, made.message);
  const { snapshot: next, bytes } = made;

  // The local file as it is now, whatever the pin says.
  let localBytes: Uint8Array | undefined;
  let local: Snapshot | undefined;
  let localProblem: string | undefined;
  try {
    localBytes = await readBoundedBytes(path, MAX_DOCUMENT_BYTES_LIMIT);
    local = parseSnapshot(localBytes);
  } catch (error) {
    if (!(error instanceof OpenApiLoadError)) throw error;
    localProblem = error.message.replace("OpenAPI document", "snapshot");
  }
  if (localProblem !== undefined)
    output.warn({
      code: localBytes === undefined ? "local-unreadable" : "local-invalid",
      message:
        localBytes === undefined
          ? `the local snapshot cannot be read: ${localProblem}`
          : `the local snapshot does not load, so tools cannot be compared: ${localProblem}`,
    });

  const newHash = sha256Hex(bytes);
  const localHash =
    localBytes === undefined ? undefined : sha256Hex(localBytes);
  const documentChanged = localHash !== newHash;
  const pinChanged = mcp.sha256 !== newHash;
  const { unusable } = snapshotOperations(next, config.operations);
  const unusableNow = new Map(unusable.map((tool) => [tool.name, tool.rule]));
  const diff =
    documentChanged && local !== undefined
      ? diffToolLists(local.tools, next.tools)
      : undefined;
  // A listed tool that cannot be served is said whether or not the local
  // file can be compared.
  const report = refreshLines(diff, config, unusableNow);
  const server = serverFields(fetched.list);
  output.set({
    configuration: config.source,
    mcp: {
      url: mcp.url,
      server,
      protocolVersion: fetched.list.protocolVersion,
    },
    local: path,
    changed: documentChanged,
    pinChanged,
    sha256: { old: localHash ?? null, new: newHash, pinned: mcp.sha256 },
    tools: {
      before: local === undefined ? null : local.tools.length,
      after: next.tools.length,
    },
    compared: diff !== undefined,
    added: diff?.added ?? [],
    removed: diff?.removed ?? [],
    changedTools: (diff?.changed ?? []).map((change) => ({
      operationId: change.name,
      fields: change.fields,
      listed: config.operations.has(change.name),
    })),
    affected: report.affected,
    written: [] as string[],
  });

  const lines = [
    `MCP server: ${server.name} ${server.version}`.trimEnd(),
    `Address: ${mcp.url}`,
    `Local:   ${path}`,
    "",
  ];
  if (!documentChanged) {
    lines.push(
      "No change: the local snapshot is what the MCP server lists.",
      `SHA-256: ${newHash}`,
    );
    if (pinChanged)
      lines.push(
        "",
        `api.mcp.sha256 is ${mcp.sha256}, which is not the hash of this snapshot.`,
      );
  } else {
    lines.push(
      localBytes === undefined
        ? `The local snapshot cannot be read: ${localProblem ?? "unknown error"}`
        : "Changed: the MCP server does not list what the local snapshot holds.",
      `SHA-256: ${localHash ?? "(none)"} -> ${newHash}`,
    );
    if (local === undefined) {
      if (localBytes !== undefined)
        lines.push(
          "",
          `The local snapshot does not load, so tools cannot be compared: ${localProblem ?? "unknown error"}`,
        );
      lines.push("", `Tools the server lists: ${next.tools.length}`);
    } else {
      lines.push(`Tools: ${local.tools.length} -> ${next.tools.length}`);
    }
    if (diff !== undefined || report.affected.length > 0)
      lines.push(...report.lines);
  }
  if (!documentChanged && report.affected.length > 0)
    lines.push(...report.lines);

  if (!documentChanged && !pinChanged) {
    output.text(lines);
    return output.end(0);
  }
  if (!args.write) {
    lines.push(
      "",
      `Nothing was written. Run again with --write to save ${
        documentChanged ? "the snapshot and its hash" : "the hash"
      }.`,
    );
    output.text(lines);
    return output.end(0);
  }

  // The new configuration text is worked out before either file is touched.
  let configText: string;
  try {
    configText = setMcpSha256(
      await readFile(config.source, "utf8"),
      extname(config.source).toLowerCase() === ".json" ? "json" : "yaml",
      newHash,
    );
  } catch (error) {
    output.text(lines);
    return fail(
      "pin-update-failed",
      `cannot update api.mcp.sha256 in ${config.source} (${(error as Error).message}); nothing was written`,
    );
  }
  // Both files are staged before either is replaced. The snapshot goes
  // first, then the pin: each one atomically.
  const codeOf = (error: unknown) =>
    (error as NodeJS.ErrnoException).code ?? "error";
  const snapshotExisted = documentChanged && (await exists(path));
  let stagedSnapshot: string | undefined;
  let stagedConfig: string | undefined;
  try {
    if (documentChanged) stagedSnapshot = await stageFile(path, bytes);
    stagedConfig = await stageFile(
      config.source,
      Buffer.from(configText, "utf8"),
    );
    if (stagedSnapshot !== undefined) await rename(stagedSnapshot, path);
  } catch (error) {
    for (const staged of [stagedSnapshot, stagedConfig])
      if (staged !== undefined) await rm(staged, { force: true });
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
    // The snapshot is already replaced: the previous one goes back, so that
    // it still has the hash that stays in the configuration.
    let restored = !documentChanged;
    if (documentChanged) {
      try {
        if (localBytes !== undefined) {
          await replaceFile(path, localBytes);
          restored = true;
        } else if (!snapshotExisted) {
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
        ? `cannot update ${config.source} (${codeOf(error)}); the previous snapshot was put back and nothing was changed`
        : `cannot update ${config.source} (${codeOf(error)}), and the previous snapshot could not be put back. ${path} now holds the new snapshot; set api.mcp.sha256 to ${newHash} by hand`,
    );
  }
  lines.push("");
  if (documentChanged) lines.push(`Wrote ${path}`);
  lines.push(
    `Set api.mcp.sha256 in ${config.source}`,
    "Nothing under 'operations' was changed.",
    `Check the result with: instant-mcp validate --config ${config.source}`,
  );
  output.set({ written: [...(documentChanged ? [path] : []), config.source] });
  output.text(lines);
  return output.end(0);
}
