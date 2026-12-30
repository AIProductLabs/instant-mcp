// The commands for a SOAP service as the upstream (specs/302-soap-snapshot):
// `init --wsdl`, `operations --wsdl`, and `refresh` for a configuration with
// `api.soap`. They read the WSDL and the files it loads, without a
// credential, and call no operation. This module and the reader of a WSDL are
// loaded only when one of them runs.
import { readFile, rename, rm } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { toolNameFor } from "../catalog/index.js";
import {
  configSchemaUrl,
  DEFAULT_MAX_DOCUMENT_BYTES,
  DEFAULT_TIMEOUT_MS,
  MAX_DOCUMENT_BYTES_LIMIT,
  setSoapSha256,
  soapUrlProblem,
  WSS_USERNAME_CREDENTIALS,
  type RuntimeConfig,
  type SoapApiSettings,
} from "../config/index.js";
import { renderSoapConfig } from "../init/index.js";
import {
  OpenApiLoadError,
  readBoundedBytes,
  sha256Hex,
} from "../openapi/index.js";
import { quote } from "../openapi/sanitize.js";
import {
  downloadWsdl,
  readWsdlFolder,
  WsdlCollectError,
} from "../soap/collect.js";
import {
  compareServices,
  type SoapChanges,
  type SoapOperationChange,
} from "../soap/diff.js";
import { displayAddress } from "../soap/files.js";
import {
  parseSnapshot,
  renderSnapshot,
  snapshotLimit,
  WsdlError,
  type WsdlFiles,
} from "../soap/snapshot.js";
import { soapOperation } from "../soap/source.js";
import { readWsdl, unusableMessage, type WsdlService } from "../soap/wsdl.js";
import { exists, pinUrl, replaceFile, stageFile } from "./fetch.js";
import {
  CONFIG_FILE_NAME,
  openapiReference,
  targetBlocker,
  URL_SCHEME,
  writeFiles,
} from "./init.js";
import { listOperations, type ListedOperation } from "./operations.js";
import { CommandOutput } from "./output.js";
import type { CliDeps, CliIo } from "./run.js";
import { readVersion } from "./version.js";

/** What decides which files `init` and `operations` read, and which port. */
export interface SoapSourceArgs {
  /** The URL of the WSDL, or a local file. */
  readonly wsdl: string;
  /** Normalized origins. */
  readonly importOrigins: readonly string[];
  readonly port?: string;
  readonly allowPrivateNetwork: boolean;
  /** Bound on the files together. Default 5 MiB. */
  readonly maxDocumentBytes?: number;
}

export interface InitSoapArgs extends SoapSourceArgs {
  /** `api.soap.url`, exactly as written, in place of the WSDL's address. */
  readonly url?: string;
  readonly tokenEnv?: string;
  readonly usernameEnv?: string;
  readonly keychain?: string;
  readonly out?: string;
  readonly force: boolean;
  readonly dryRun: boolean;
  readonly json: boolean;
}

export interface OperationsSoapArgs extends SoapSourceArgs {
  readonly json: boolean;
}

export interface RefreshSoapArgs {
  readonly write: boolean;
  readonly allowPrivateNetwork: boolean;
  readonly maxDocumentBytes?: number;
}

const isUrl = (wsdl: string) => URL_SCHEME.test(wsdl);

/** Why a command cannot go on. */
class Stop extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

interface Obtained {
  readonly files: WsdlFiles;
  readonly bytes: Uint8Array;
  readonly service: WsdlService;
}

/** The snapshot and what it says, read the way `serve` will read it. */
function readBack(
  files: WsdlFiles,
  port: string | undefined,
  maxBytes: number,
  raise: string,
): Obtained {
  const bytes = renderSnapshot(files);
  if (bytes.byteLength > snapshotLimit(maxBytes))
    throw new Stop(
      "too-large",
      `the snapshot is ${bytes.byteLength} bytes, which is more than a limit of ${maxBytes} allows, so nothing was written; ${raise}`,
    );
  try {
    return {
      files,
      bytes,
      service: readWsdl(parseSnapshot(bytes, maxBytes), port),
    };
  } catch (error) {
    if (!(error instanceof WsdlError)) throw error;
    throw new Stop(
      "invalid-document",
      `the WSDL cannot be used: ${error.message}`,
    );
  }
}

async function collected(read: Promise<WsdlFiles>): Promise<WsdlFiles> {
  try {
    return await read;
  } catch (error) {
    if (!(error instanceof WsdlCollectError)) throw error;
    throw new Stop(error.code, error.message);
  }
}

async function obtain(args: SoapSourceArgs, deps: CliDeps): Promise<Obtained> {
  const maxBytes = args.maxDocumentBytes ?? DEFAULT_MAX_DOCUMENT_BYTES;
  const files = await collected(
    isUrl(args.wsdl)
      ? downloadWsdl(args.wsdl, {
          importOrigins: args.importOrigins,
          maxBytes,
          timeoutMs: deps.downloadTimeoutMs ?? DEFAULT_TIMEOUT_MS,
          allowPrivateNetwork: args.allowPrivateNetwork,
        })
      : readWsdlFolder(resolve(deps.cwd ?? process.cwd(), args.wsdl), maxBytes),
  );
  return readBack(
    files,
    args.port,
    maxBytes,
    "pass --max-document-bytes to raise it",
  );
}

const gapsOf = ({ missing }: WsdlFiles) =>
  missing.map(({ address, reason }) => ({
    address: displayAddress(address),
    reason,
  }));

function warnGaps(files: WsdlFiles, out: CommandOutput, io: CliIo): void {
  for (const { address, reason } of gapsOf(files)) {
    const message = `${quote(address)} was not read: ${reason}. Operations that need it cannot be used`;
    out.warn({ code: "wsdl-file-not-read", message, address });
    io.stderr(`instant-mcp ${out.command}: warning: ${message}\n`);
  }
}

/** Each operation of the port, by name. A WSDL cannot say one is a read. */
function listService(service: WsdlService): ListedOperation[] {
  return [
    ...listOperations(
      service.operations.map((op) =>
        soapOperation(op, service.version, undefined),
      ),
    ),
    ...service.unusable.map((op): ListedOperation => ({
      operationId: op.name,
      toolName: toolNameFor(op.name),
      kind: "soap",
      tags: [],
      summary: null,
      access: "write",
      exposable: false,
      reason: op.rule,
      bytes: null,
      approxTokens: null,
    })),
  ].sort((a, b) =>
    a.operationId < b.operationId ? -1 : a.operationId > b.operationId ? 1 : 0,
  );
}

const serviceFields = (service: WsdlService) => ({
  name: service.title,
  port: service.port ?? null,
  soapVersion: service.version,
  address: service.address ?? null,
});

const serviceLine = (service: WsdlService) =>
  `SOAP service: ${quote(service.title)}${
    service.port === undefined ? "" : `, port ${quote(service.port)}`
  }, SOAP ${service.version}`;

/** `instant-mcp operations --wsdl <url or file>`. */
export async function operationsSoapCommand(
  args: OperationsSoapArgs,
  io: CliIo,
  deps: CliDeps,
): Promise<number> {
  const out = new CommandOutput("operations", io, args.json);
  let obtained: Obtained;
  try {
    obtained = await obtain(args, deps);
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    return out.fail(error.code, error.message);
  }
  const { files, bytes, service } = obtained;
  warnGaps(files, out, io);
  for (const operation of service.unusable)
    out.warn({
      code: "unusable-soap-operation",
      message: unusableMessage(operation),
    });
  const operations = listService(service);
  out.set({
    soap: serviceFields(service),
    snapshot: {
      sha256: sha256Hex(bytes),
      bytes: bytes.byteLength,
      files: files.files.length,
      missing: gapsOf(files),
    },
    counts: {
      operations: operations.length,
      unusable: service.unusable.length,
    },
    operations,
  });
  const nameWidth = Math.max(
    0,
    ...operations.map((op) => op.operationId.length),
  );
  const tokenWidth = Math.max(
    0,
    ...operations.map((op) => String(op.approxTokens ?? "").length),
  );
  out.text([
    serviceLine(service),
    `Address in the WSDL: ${quote(service.address ?? "(none)")}`,
    `Files: ${files.files.length}`,
    "",
    `Operations (${operations.length}):`,
    ...operations.map((op) =>
      op.exposable
        ? `  ${op.operationId.padEnd(nameWidth)}  ${String(op.approxTokens ?? "").padStart(tokenWidth)}  ${op.summary ?? ""}`.trimEnd()
        : `  ${quote(op.operationId)}: cannot be listed: ${op.reason ?? ""}`,
    ),
    "",
    "The figure is the approximate number of tokens the tool takes in an agent's context.",
    "A WSDL does not say which operations only read. Each is a write, which needs",
    "allowWrite: true, unless you give its entry access: read.",
    "Nothing was written.",
  ]);
  return out.end(0);
}

/** The snapshot's file name, from the last part of the WSDL's address. */
function snapshotName(wsdl: string): string {
  let name = basename(wsdl);
  if (isUrl(wsdl)) {
    const url = new URL(wsdl);
    name = url.pathname.split("/").filter(Boolean).pop() ?? url.hostname;
  }
  const base = name
    .replace(/\.(?:wsdl|xml|asmx|wso|svc|php|aspx|jws)$/i, "")
    .replace(/[^A-Za-z0-9.-]+/g, "-")
    .replace(/^[.-]+/, "");
  return `${base === "" ? "service" : base}.wsdl.json`;
}

/** The address calls will go to, by the rules of `api.soap.url`. */
function callAddress(args: InitSoapArgs, service: WsdlService): string {
  const url = args.url ?? service.address;
  const problem =
    url === undefined
      ? "is missing"
      : (soapUrlProblem(url) ??
        (new URL(url).protocol === "https:" || args.allowPrivateNetwork
          ? undefined
          : "must use https; plain http is accepted only with --allow-private-network"));
  if (url !== undefined && problem === undefined) return url;
  throw new Stop(
    args.url === undefined ? "base-url-unknown" : "invalid-url",
    args.url === undefined
      ? `the WSDL's address for the service cannot be used (${quote(url ?? "none")}: it ${problem ?? ""}); pass --base-url <url> with the address calls go to`
      : `--base-url ${problem ?? ""}`,
  );
}

/** `instant-mcp init --wsdl <url or file>`. */
export async function initSoapCommand(
  args: InitSoapArgs,
  io: CliIo,
  deps: CliDeps,
): Promise<number> {
  const out = new CommandOutput("init", io, args.json);
  const { dryRun } = args;
  out.set({ dryRun });
  const outDir = resolve(deps.cwd ?? process.cwd(), args.out ?? ".");
  const configPath = join(outDir, CONFIG_FILE_NAME);
  const fromUrl = isUrl(args.wsdl);
  if (fromUrl && !URL.canParse(args.wsdl))
    return out.fail("invalid-url", "--wsdl is not a valid URL");
  const snapshotPath = join(outDir, snapshotName(args.wsdl));

  // Before any request: whether the result can be written.
  const blocked = await targetBlocker(outDir, configPath, args.force);
  if (blocked !== undefined) return out.fail(blocked.code, blocked.message);
  if (!args.force && (await exists(snapshotPath)))
    return out.fail(
      "file-exists",
      `${snapshotPath} already exists; pass --force to replace it, or choose another directory with --out`,
    );

  let obtained: Obtained;
  let url: string;
  try {
    obtained = await obtain(args, deps);
    url = callAddress(args, obtained.service);
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    return out.fail(error.code, error.message);
  }
  const { files, bytes, service } = obtained;
  const sha256 = sha256Hex(bytes);
  const source = fromUrl ? pinUrl(args.wsdl) : undefined;
  const { maxDocumentBytes } = args;
  const secret =
    args.keychain !== undefined
      ? { keychain: args.keychain }
      : args.tokenEnv !== undefined
        ? { env: args.tokenEnv }
        : undefined;
  const text = renderSoapConfig({
    url,
    wsdl: openapiReference(outDir, snapshotPath),
    sha256,
    ...(source !== undefined && { source }),
    ...(args.port !== undefined && { port: args.port }),
    importOrigins: args.importOrigins,
    ...(maxDocumentBytes !== undefined &&
      maxDocumentBytes > DEFAULT_MAX_DOCUMENT_BYTES && { maxDocumentBytes }),
    operations: service.operations.map(({ name, doc }) => ({
      name,
      ...(doc !== undefined && { about: doc }),
    })),
    unusable: service.unusable,
    ...(secret !== undefined && {
      credential: {
        secret,
        ...(args.usernameEnv !== undefined && {
          usernameEnv: args.usernameEnv,
        }),
      },
    }),
    allowPrivateNetwork: args.allowPrivateNetwork,
    schemaUrl: configSchemaUrl(`v${readVersion()}`),
  });

  const written = !dryRun;
  const type = args.usernameEnv === undefined ? "bearer" : "basic";
  out.set({
    soap: {
      ...serviceFields(service),
      url,
      ...(source !== undefined && { source }),
    },
    snapshot: {
      path: snapshotPath,
      sha256,
      bytes: bytes.byteLength,
      files: files.files.length,
      missing: gapsOf(files),
    },
    counts: {
      operations: service.operations.length + service.unusable.length,
      unusable: service.unusable.length,
    },
    credential:
      secret === undefined
        ? { state: "none" }
        : {
            state: "written",
            type,
            ...secret,
            ...(args.usernameEnv !== undefined && {
              usernameEnv: args.usernameEnv,
            }),
          },
    files: [
      { kind: "snapshot", path: snapshotPath, written },
      { kind: "configuration", path: configPath, written },
    ],
    configuration: text,
  });
  warnGaps(files, out, io);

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
    return out.fail(failure.code, failure.message);
  }

  const lines = [
    serviceLine(service),
    `Calls go to: ${url} (from ${args.url === undefined ? "the WSDL" : "--base-url"})`,
  ];
  if (
    args.url === undefined &&
    source !== undefined &&
    new URL(url).origin !== new URL(source).origin
  ) {
    lines.push(
      "  This is a different origin from the URL you gave. Check it before adding a credential.",
    );
    out.warn({
      code: "base-url-other-origin",
      message: `the WSDL's address ${url} is a different origin from the URL given; check it before adding a credential`,
    });
  }
  lines.push(
    secret === undefined
      ? "Credential: none"
      : `Credential: ${type === "basic" ? "HTTP Basic, with the password" : "a bearer token"} from ${
          "env" in secret ? secret.env : `the keychain entry ${secret.keychain}`
        }, for this address only`,
    `Snapshot: ${files.files.length} file(s), ${dryRun ? "would be saved" : "saved"} to ${snapshotPath} (SHA-256 ${sha256})`,
    `Operations: ${service.operations.length} that can be listed, ${service.unusable.length} that cannot`,
    `${dryRun ? "Would write" : "Wrote"}: ${configPath}`,
    "",
    `No operation is listed yet. Each is a comment in ${configPath}: list the ones you want, with access: read or allowWrite: true, then run: instant-mcp validate --config ${configPath}`,
    ...(dryRun
      ? [
          "",
          "Nothing was written (--dry-run). The configuration would be:",
          "",
          text.trimEnd(),
        ]
      : []),
  );
  out.text(lines);
  return out.end(0);
}

function changeLines(change: SoapOperationChange): string[] {
  const { operationId } = change;
  if (!change.usable)
    return [`  ${operationId}: cannot be used: ${change.problem ?? ""}`];
  return [
    change.wasUsable === false
      ? `  ${operationId}: can be used now, and could not before; all of it is new`
      : `  ${operationId}: ${[
          ...(change.inputChanged ? ["its input changed"] : []),
          ...(change.answerChanged ? ["its answer changed"] : []),
          ...(change.actionChanged ? ["its SOAP action changed"] : []),
          ...(change.headersChanged
            ? ["the SOAP headers it asks for changed"]
            : []),
        ].join(", ")}`,
    ...(change.newRequired.length > 0
      ? [`    now required: ${change.newRequired.join(", ")}`]
      : []),
    ...(change.newHeaders.length > 0
      ? [
          `    asks for the headers, which are not sent: ${change.newHeaders.map((name) => quote(name)).join(", ")}`,
        ]
      : []),
  ];
}

/** What changed for the whole service, and what is only good to know. */
function serviceChangeLines(changes: SoapChanges, url: string): string[] {
  const { address, policies, newSubstitutes } = changes;
  const shown = (value: string | null) =>
    value === null ? "(none)" : quote(value);
  const asked = (list: readonly string[]) =>
    list.length === 0 ? "nothing" : list.join(", ");
  return [
    ...(address === null
      ? []
      : [
          `The address in the WSDL changed: ${shown(address.old)} -> ${shown(address.new)}`,
          `  Calls still go to ${url} (api.soap.url).`,
        ]),
    ...(policies === null
      ? []
      : [
          asked(policies.old) === asked(policies.new)
            ? "The policies of the service changed. What they ask for that is not supported did not: " +
              asked(policies.new)
            : `The policies of the service changed. They ask for, which is not supported: ${asked(policies.old)} -> ${asked(policies.new)}`,
        ]),
    ...newSubstitutes.map(
      ({ operationId, names }) =>
        `${operationId}: the schema has new types or elements, which are not offered: ${names.map((name) => quote(name)).join(", ")}`,
    ),
  ];
}

/** `instant-mcp refresh` for a configuration with `api.soap`. */
export async function refreshSoapCommand(
  config: RuntimeConfig & { readonly api: SoapApiSettings },
  args: RefreshSoapArgs,
  output: CommandOutput,
  io: CliIo,
  deps: CliDeps,
): Promise<number> {
  const fail = (code: string, message: string) => output.fail(code, message);
  const { soap } = config.api;
  const path = soap.wsdl;
  if (soap.source === undefined)
    return fail(
      "no-source-url",
      `api.soap.source is not set in ${config.source}, because the WSDL was a local file, so there is nothing to download. ` +
        "Save the service's files again, and run 'instant-mcp init --wsdl <file>' in another directory to get the new snapshot and its hash.",
    );
  const limit = config.api.maxDocumentBytes ?? DEFAULT_MAX_DOCUMENT_BYTES;
  let next: Obtained;
  try {
    next = readBack(
      await collected(
        downloadWsdl(soap.source, {
          importOrigins: soap.importOrigins ?? [],
          maxBytes: args.maxDocumentBytes ?? limit,
          timeoutMs: deps.downloadTimeoutMs ?? config.http.timeoutMs,
          allowPrivateNetwork:
            config.http.allowPrivateNetwork || args.allowPrivateNetwork,
        }),
      ),
      soap.port,
      limit,
      "set api.maxDocumentBytes to raise it",
    );
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    return fail(error.code, error.message);
  }
  warnGaps(next.files, output, io);

  // The local file as it is now, whatever the pin says.
  let localBytes: Uint8Array | undefined;
  let local: WsdlService | undefined;
  let localProblem: string | undefined;
  try {
    localBytes = await readBoundedBytes(
      path,
      snapshotLimit(MAX_DOCUMENT_BYTES_LIMIT),
    );
    local = readWsdl(
      parseSnapshot(localBytes, MAX_DOCUMENT_BYTES_LIMIT),
      soap.port,
    );
  } catch (error) {
    if (error instanceof OpenApiLoadError)
      localProblem = error.message.replace("OpenAPI document", "snapshot");
    else if (error instanceof WsdlError) localProblem = error.message;
    else throw error;
  }
  if (localProblem !== undefined) {
    const message =
      localBytes === undefined
        ? `the local snapshot cannot be read: ${localProblem}`
        : `the local snapshot does not load, so the two cannot be compared: ${localProblem}`;
    output.warn({
      code: localBytes === undefined ? "local-unreadable" : "local-invalid",
      message,
    });
    io.stderr(`instant-mcp refresh: warning: ${message}\n`);
  }

  const changes = compareServices(
    local,
    next.service,
    new Set(config.operations.keys()),
    config.credentials?.type === WSS_USERNAME_CREDENTIALS,
  );
  const newHash = sha256Hex(next.bytes);
  const localHash =
    localBytes === undefined ? undefined : sha256Hex(localBytes);
  const documentChanged = localHash !== newHash;
  const pinChanged = soap.sha256 !== newHash;
  output.set({
    configuration: config.source,
    soap: {
      ...serviceFields(next.service),
      url: soap.url,
      source: soap.source,
    },
    local: path,
    changed: documentChanged,
    pinChanged,
    sha256: { old: localHash ?? null, new: newHash, pinned: soap.sha256 },
    compared: local !== undefined,
    missing: gapsOf(next.files),
    operations: changes.operations,
    affected: changes.operations.map((change) => change.operationId),
    otherChanges: local === undefined ? null : changes.other,
    addressChange: changes.address,
    policiesChange: changes.policies,
    newSubstitutes: changes.newSubstitutes,
    written: [] as string[],
  });

  const lines = [
    `WSDL:  ${displayAddress(soap.source)} (${next.files.files.length} file(s))`,
    `Local: ${path}`,
    "",
  ];
  if (!documentChanged) {
    lines.push(
      "No change: the local snapshot is what the service publishes now.",
      `SHA-256: ${newHash}`,
    );
    if (pinChanged)
      lines.push(
        "",
        `api.soap.sha256 is ${soap.sha256}, which is not the hash of this snapshot.`,
      );
  } else {
    lines.push(
      localBytes === undefined
        ? "The local snapshot cannot be read."
        : "Changed: the files are not the ones the local snapshot holds.",
      `SHA-256: ${localHash ?? "(none)"} -> ${newHash}`,
    );
    if (local !== undefined) {
      const { added, removed, changed } = changes.other;
      lines.push(
        `Operations you do not list: ${added} added, ${removed} removed, ${changed} changed`,
      );
      if (local.version !== next.service.version)
        lines.push(
          `The version of SOAP changed: ${local.version} -> ${next.service.version}`,
        );
      lines.push(...serviceChangeLines(changes, soap.url));
    }
  }
  if (changes.operations.length > 0)
    lines.push(
      "",
      "Listed operations affected:",
      ...changes.operations.flatMap(changeLines),
      "",
      "Review these operations before serving the new snapshot.",
    );
  else if (documentChanged)
    lines.push(
      "",
      local === undefined
        ? "Listed operations: all can still be used"
        : "Listed operations affected: none",
    );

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
    configText = setSoapSha256(
      await readFile(config.source, "utf8"),
      extname(config.source).toLowerCase() === ".json" ? "json" : "yaml",
      newHash,
    );
  } catch (error) {
    output.text(lines);
    return fail(
      "pin-update-failed",
      `cannot update api.soap.sha256 in ${config.source} (${(error as Error).message}); nothing was written`,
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
    if (documentChanged) stagedSnapshot = await stageFile(path, next.bytes);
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
        : `cannot update ${config.source} (${codeOf(error)}), and the previous snapshot could not be put back. ${path} now holds the new snapshot; set api.soap.sha256 to ${newHash} by hand`,
    );
  }
  lines.push("");
  if (documentChanged) lines.push(`Wrote ${path}`);
  lines.push(
    `Set api.soap.sha256 in ${config.source}`,
    "Nothing under 'operations' was changed.",
    `Check the result with: instant-mcp validate --config ${config.source}`,
  );
  output.set({ written: [...(documentChanged ? [path] : []), config.source] });
  output.text(lines);
  return output.end(0);
}
