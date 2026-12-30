// The commands for a GraphQL endpoint as the upstream (specs/228-graphql-kind):
// `init --graphql`, `operations --graphql`, and `refresh` for a configuration
// with `api.graphql`. They are the only commands that contact the endpoint,
// and they send it the introspection query and nothing else, or download a
// published schema without a credential. This module, and the GraphQL
// library, are loaded only when one of them runs.
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import type { GraphQLSchema } from "graphql";
import { toolNameFor } from "../catalog/index.js";
import {
  configSchemaUrl,
  DEFAULT_MAX_DOCUMENT_BYTES,
  DEFAULT_MAX_RESPONSE_BYTES,
  DEFAULT_TIMEOUT_MS,
  MAX_DOCUMENT_BYTES_LIMIT,
  setGraphqlSha256,
  type CredentialsRef,
  type GraphqlApiSettings,
  type HttpSettings,
  type RuntimeConfig,
} from "../config/index.js";
import { commandLine } from "../clients/shared.js";
import {
  compareOperations,
  countSchemaChanges,
  type OperationChange,
} from "../graphql/diff.js";
import {
  GraphqlDocumentError,
  readDocument,
  unusableMessage,
  type UnusableOperation,
} from "../graphql/documents.js";
import { fetchSchema, type FetchedSchema } from "../graphql/fetch.js";
import {
  GraphqlSchemaError,
  parseSchemaSnapshot,
  renderSchemaSnapshot,
} from "../graphql/snapshot.js";
import { graphqlOperation } from "../graphql/source.js";
import { renderGraphqlConfig, renderGraphqlDocument } from "../init/index.js";
import {
  OpenApiLoadError,
  readBoundedBytes,
  sha256Hex,
} from "../openapi/index.js";
import { StoreError } from "../store/index.js";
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

/** What decides how the endpoint is reached by `init` and `operations`. */
export interface GraphqlSourceArgs {
  /** The endpoint's address. */
  readonly url: string;
  /** A published schema to download in place of introspection. */
  readonly schemaUrl?: string;
  readonly allowPrivateNetwork: boolean;
  /** Bound on the schema, as answered or downloaded. Default 5 MiB. */
  readonly maxDocumentBytes?: number;
  /** The variable a bearer token is read from. */
  readonly tokenEnv?: string;
  /** A keychain entry to read the bearer token from, in place of a variable. */
  readonly keychain?: string;
}

export interface InitGraphqlArgs extends GraphqlSourceArgs {
  readonly out?: string;
  readonly force: boolean;
  readonly dryRun: boolean;
  readonly json: boolean;
}

export interface OperationsGraphqlArgs extends GraphqlSourceArgs {
  readonly json: boolean;
  /** A document of operations to check against the schema. */
  readonly documents?: string;
}

export interface RefreshGraphqlArgs {
  readonly write: boolean;
  readonly allowPrivateNetwork: boolean;
  readonly maxDocumentBytes?: number;
}

/**
 * The `operations` command that reaches the schema the way `init` did, to
 * paste. The credential is only for introspection, so with a published
 * schema the command does not name one.
 */
function operationsCommand(
  args: GraphqlSourceArgs,
  documentsPath: string,
  platform: NodeJS.Platform,
): string {
  const source =
    args.schemaUrl !== undefined
      ? ["--schema-url", args.schemaUrl]
      : args.keychain !== undefined
        ? ["--keychain", args.keychain]
        : args.tokenEnv !== undefined
          ? ["--token-env", args.tokenEnv]
          : [];
  return commandLine(
    [
      "instant-mcp",
      "operations",
      "--graphql",
      args.url,
      ...source,
      "--documents",
      documentsPath,
      ...(args.allowPrivateNetwork ? ["--allow-private-network"] : []),
      ...(args.maxDocumentBytes !== undefined
        ? ["--max-document-bytes", String(args.maxDocumentBytes)]
        : []),
    ],
    platform,
  );
}

/** The rule the configuration applies to `api.graphql.url`, before a request. */
export function graphqlUrlProblem(
  value: string,
  allowPrivateNetwork: boolean,
): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "--graphql must be an absolute https URL";
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    return "--graphql must be an https URL";
  if (url.protocol === "http:" && !allowPrivateNetwork)
    return "--graphql must use https; plain http is accepted only with --allow-private-network";
  if (url.username !== "" || url.password !== "")
    return "--graphql must not contain credentials; use --token-env or --keychain";
  if (value.includes("?")) return "--graphql must not contain a query";
  if (value.includes("#")) return "--graphql must not contain a fragment";
  return undefined;
}

function httpFor(args: GraphqlSourceArgs, deps: CliDeps): HttpSettings {
  return {
    timeoutMs: deps.downloadTimeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxResponseBytes: DEFAULT_MAX_RESPONSE_BYTES,
    allowPrivateNetwork: args.allowPrivateNetwork,
  };
}

function credentialFor(args: GraphqlSourceArgs): CredentialsRef | undefined {
  if (args.keychain !== undefined)
    return { type: "bearer", keychain: args.keychain };
  if (args.tokenEnv !== undefined)
    return { type: "bearer", env: args.tokenEnv };
  return undefined;
}

/**
 * Obtain the schema once. The credential is used for introspection only,
 * and goes to `url` and nowhere else.
 */
async function obtain(
  url: string,
  schemaUrl: string | undefined,
  http: HttpSettings,
  credentials: CredentialsRef | undefined,
  maxBytes: number,
  deps: CliDeps,
  /** The configuration `credentials` is from, and where a warning goes. */
  from?: { readonly config: RuntimeConfig; readonly io: CliIo },
): Promise<FetchedSchema> {
  try {
    return await withCredential(
      schemaUrl === undefined ? credentials : undefined,
      from?.config,
      http,
      (line) => from?.io.stderr(`instant-mcp refresh: ${line}\n`),
      deps,
      (credentialProvider) =>
        fetchSchema({
          url,
          ...(schemaUrl !== undefined && { schemaUrl }),
          http,
          maxBytes,
          ...(credentialProvider !== undefined && { credentialProvider }),
        }),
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

/** The file names `init --graphql` writes, from the endpoint's host. */
function fileNames(url: string): { schema: string; documents: string } {
  const host = new URL(url).hostname.replace(/[^A-Za-z0-9.-]+/g, "-");
  const base = host === "" ? "graphql" : host;
  return {
    schema: `${base}.schema.graphql`,
    documents: `${base}.graphql`,
  };
}

/** The names of a root type's fields, sorted. */
function rootFieldNames(
  schema: GraphQLSchema,
  root: "query" | "mutation",
): string[] {
  const type =
    root === "query" ? schema.getQueryType() : schema.getMutationType();
  return type == null ? [] : Object.keys(type.getFields()).sort();
}

function schemaCounts(schema: GraphQLSchema) {
  return {
    types: Object.keys(schema.getTypeMap()).filter(
      (name) => !name.startsWith("__"),
    ).length,
    queryFields: rootFieldNames(schema, "query").length,
    mutationFields: rootFieldNames(schema, "mutation").length,
  };
}

/** Every operation of a document as `operations --json` lists one. */
function listedDocument(
  text: string,
  schema: GraphQLSchema,
): {
  readonly operations: readonly ListedOperation[];
  readonly unusable: readonly UnusableOperation[];
} {
  const read = readDocument(text, schema);
  const usable = listOperations(
    read.operations.map((op) => graphqlOperation(op, undefined)),
  );
  return {
    unusable: read.unusable,
    operations: [
      ...usable,
      ...read.unusable.map((op): ListedOperation => ({
        operationId: op.name,
        toolName: toolNameFor(op.name),
        kind: "graphql",
        tags: [],
        summary: null,
        access: "write",
        exposable: false,
        reason: op.rule,
        bytes: null,
        approxTokens: null,
      })),
    ].sort((a, b) =>
      a.operationId < b.operationId
        ? -1
        : a.operationId > b.operationId
          ? 1
          : 0,
    ),
  };
}

function operationRows(operations: readonly ListedOperation[]): string[] {
  const nameWidth = Math.max(
    0,
    ...operations.map((op) => op.operationId.length),
  );
  const tokenWidth = Math.max(
    0,
    ...operations.map((op) => String(op.approxTokens ?? "").length),
  );
  return operations.map((op) =>
    (
      `  ${op.operationId.padEnd(nameWidth)}  ${op.access.padEnd(5)}  ` +
      `${String(op.approxTokens ?? "").padStart(tokenWidth)}  ` +
      (op.exposable ? "" : `(cannot be listed: ${op.reason ?? ""})`)
    ).trimEnd(),
  );
}

function warnUnusable(
  command: string,
  unusable: readonly UnusableOperation[],
  out: CommandOutput,
  io: CliIo,
): void {
  for (const operation of unusable) {
    const message = unusableMessage(operation);
    out.warn({ code: "invalid-graphql-operation", message });
    io.stderr(`instant-mcp ${command}: warning: ${message}\n`);
  }
}

/** `instant-mcp operations --graphql <url>`. */
export async function operationsGraphqlCommand(
  args: OperationsGraphqlArgs,
  io: CliIo,
  deps: CliDeps,
): Promise<number> {
  const out = new CommandOutput("operations", io, args.json);
  const problem = graphqlUrlProblem(args.url, args.allowPrivateNetwork);
  if (problem !== undefined) return out.fail("invalid-url", problem);
  const maxBytes = args.maxDocumentBytes ?? DEFAULT_MAX_DOCUMENT_BYTES;
  // The document is read before any request: a mistake in its path costs
  // nothing at the endpoint.
  let text: string | undefined;
  const documentsPath =
    args.documents === undefined
      ? undefined
      : resolve(deps.cwd ?? process.cwd(), args.documents);
  if (documentsPath !== undefined) {
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(
        await readBoundedBytes(documentsPath, maxBytes),
      );
    } catch (error) {
      if (error instanceof OpenApiLoadError)
        return out.fail(
          error.code,
          error.message.replace("OpenAPI document", "GraphQL document"),
        );
      if (error instanceof TypeError)
        return out.fail(
          "parse-error",
          `${documentsPath} is not a GraphQL document: it is not UTF-8 text`,
        );
      throw error;
    }
  }
  const fetched = await obtain(
    args.url,
    args.schemaUrl,
    httpFor(args, deps),
    credentialFor(args),
    maxBytes,
    deps,
  );
  if (!fetched.ok) return out.fail(fetched.code, fetched.message);
  const { schema } = fetched;
  const bytes = renderSchemaSnapshot(schema);
  let listed:
    | {
        readonly operations: readonly ListedOperation[];
        readonly unusable: readonly UnusableOperation[];
      }
    | undefined;
  if (text !== undefined) {
    try {
      listed = listedDocument(text, schema);
    } catch (error) {
      if (!(error instanceof GraphqlDocumentError)) throw error;
      return out.fail(
        "parse-error",
        `${documentsPath ?? ""} cannot be used: ${error.message}`,
      );
    }
    warnUnusable("operations", listed.unusable, out, io);
  }
  const operations = listed?.operations ?? [];
  const reads = operations.filter((op) => op.access === "read").length;
  const counts = schemaCounts(schema);
  const queryFields = rootFieldNames(schema, "query");
  const mutationFields = rootFieldNames(schema, "mutation");
  out.set({
    graphql: {
      url: args.url,
      ...(args.schemaUrl !== undefined && { schemaUrl: args.schemaUrl }),
    },
    snapshot: { sha256: sha256Hex(bytes), bytes: bytes.byteLength },
    schema: { ...counts, queryFields, mutationFields },
    ...(documentsPath !== undefined && { documents: documentsPath }),
    counts: {
      operations: operations.length,
      read: reads,
      write: operations.length - reads,
      unusable: listed?.unusable.length ?? 0,
    },
    operations,
  });
  const lines = [
    `GraphQL endpoint: ${args.url}`,
    ...(args.schemaUrl !== undefined
      ? [`Schema: downloaded from ${args.schemaUrl}`]
      : ["Schema: by introspection"]),
    `Types: ${counts.types}; query fields: ${counts.queryFields}; mutation fields: ${counts.mutationFields}`,
  ];
  if (documentsPath === undefined)
    lines.push(
      "",
      `Query fields: ${queryFields.join(", ")}`,
      ...(mutationFields.length > 0
        ? [`Mutation fields: ${mutationFields.join(", ")}`]
        : []),
      "",
      "Write named queries and mutations that use them in a document, and list them",
      "with --documents <file> to see what each would be as a tool.",
    );
  else
    lines.push(
      "",
      `Operations in ${documentsPath} (${operations.length}: ${reads} queries, ${operations.length - reads} mutations):`,
      ...operationRows(operations),
      ...(operations.length > 0
        ? [
            "",
            "read: a query. write: a mutation, which needs allowWrite: true.",
            "The figure is the approximate number of tokens the tool takes in an agent's context.",
          ]
        : []),
    );
  lines.push("Nothing was written.");
  out.text(lines);
  return out.end(0);
}

/** `instant-mcp init --graphql <url>`. */
export async function initGraphqlCommand(
  args: InitGraphqlArgs,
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
  const problem = graphqlUrlProblem(args.url, args.allowPrivateNetwork);
  if (problem !== undefined) return fail("invalid-url", problem);
  const names = fileNames(args.url);
  const schemaPath = join(outDir, names.schema);
  const documentsPath = join(outDir, names.documents);
  const blocked = await targetBlocker(outDir, configPath, args.force);
  if (blocked !== undefined) return fail(blocked.code, blocked.message);
  if (!args.force && (await exists(schemaPath)))
    return fail(
      "file-exists",
      `${schemaPath} already exists; pass --force to replace it, or choose another directory with --out`,
    );

  const maxBytes = args.maxDocumentBytes ?? DEFAULT_MAX_DOCUMENT_BYTES;
  const fetched = await obtain(
    args.url,
    args.schemaUrl,
    httpFor(args, deps),
    credentialFor(args),
    maxBytes,
    deps,
  );
  if (!fetched.ok) return fail(fetched.code, fetched.message);
  const bytes = renderSchemaSnapshot(fetched.schema);
  // SDL can be larger than the answer it was made from only by little, but
  // the file must fit what validate and serve will read.
  if (bytes.byteLength > maxBytes)
    return fail(
      "too-large",
      `the schema snapshot is ${bytes.byteLength} bytes, which is more than the limit of ${maxBytes}, so nothing was written; pass --max-document-bytes to raise it`,
    );
  const sha256 = sha256Hex(bytes);
  // The document is the operator's: an existing one is kept, even with
  // --force.
  const keepDocuments = await exists(documentsPath);
  const text = renderGraphqlConfig({
    url: args.url,
    ...(args.schemaUrl !== undefined && { schemaUrl: args.schemaUrl }),
    schema: openapiReference(outDir, schemaPath),
    sha256,
    documents: openapiReference(outDir, documentsPath),
    ...(maxBytes > DEFAULT_MAX_DOCUMENT_BYTES && {
      maxDocumentBytes: maxBytes,
    }),
    ...(args.keychain !== undefined
      ? { credential: { keychain: args.keychain } }
      : args.tokenEnv !== undefined
        ? { credential: { env: args.tokenEnv } }
        : {}),
    allowPrivateNetwork: args.allowPrivateNetwork,
    schemaUrlOfConfig: configSchemaUrl(`v${readVersion()}`),
  });
  const counts = schemaCounts(fetched.schema);
  const written = !dryRun;
  out.set({
    graphql: {
      url: args.url,
      ...(args.schemaUrl !== undefined && { schemaUrl: args.schemaUrl }),
    },
    snapshot: { path: schemaPath, sha256, bytes: bytes.byteLength },
    schema: counts,
    credential:
      args.keychain !== undefined
        ? { state: "written", type: "bearer", keychain: args.keychain }
        : args.tokenEnv !== undefined
          ? { state: "written", type: "bearer", env: args.tokenEnv }
          : { state: "none" },
    files: [
      { kind: "snapshot", path: schemaPath, written },
      {
        kind: "documents",
        path: documentsPath,
        written: written && !keepDocuments,
      },
      { kind: "configuration", path: configPath, written },
    ],
    configuration: text,
  });

  const failure = await writeFiles({
    outDir,
    configPath,
    configBytes: Buffer.from(text, "utf8"),
    document: { path: schemaPath, bytes },
    force: args.force,
    dryRun,
  });
  if (failure !== undefined) {
    out.set({ files: [] });
    return fail(failure.code, failure.message);
  }
  if (!dryRun && !keepDocuments) {
    try {
      await writeFile(documentsPath, renderGraphqlDocument(), { flag: "wx" });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "error";
      if (code !== "EEXIST")
        return fail("write-failed", `cannot write ${documentsPath} (${code})`);
    }
  }

  const credentialLine =
    args.keychain !== undefined
      ? `Credential: a bearer token from the keychain entry ${args.keychain}, sent to this address only`
      : args.tokenEnv !== undefined
        ? `Credential: a bearer token from ${args.tokenEnv}, sent to this address only`
        : "Credential: none";
  out.text([
    `GraphQL endpoint: ${args.url}`,
    credentialLine,
    `Schema: ${counts.types} types, ${counts.queryFields} query fields, ${counts.mutationFields} mutation fields${
      args.schemaUrl !== undefined
        ? `, downloaded from ${args.schemaUrl}`
        : ", by introspection"
    }`,
    `Snapshot: ${dryRun ? "would be saved" : "saved"} to ${schemaPath} (SHA-256 ${sha256})`,
    keepDocuments
      ? `Documents: ${documentsPath} already exists and was kept as it is`
      : `Documents: ${dryRun ? "would write" : "wrote"} ${documentsPath}, with one commented example`,
    `${dryRun ? "Would write" : "Wrote"}: ${configPath}`,
    "",
    `No operation is listed yet. Write named queries in ${documentsPath}, list their names under operations in ${configPath}, then run: instant-mcp validate --config ${configPath}`,
    `To see what each would be as a tool first: ${operationsCommand(args, documentsPath, deps.platform ?? process.platform)}`,
    "A query is a read. A mutation is a write, and is exposed only with allowWrite: true.",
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

function changeLines(change: OperationChange): string[] {
  if (!change.validates)
    return [
      `  ${change.operationId}: does not validate: ${change.problem ?? ""}`,
    ];
  const lines = [`  ${change.operationId}:`];
  if (change.variables.length > 0)
    lines.push(
      `    variables whose type changed: ${change.variables.map((v) => `$${v}`).join(", ")}`,
    );
  for (const field of change.fields)
    lines.push(
      field.change === "deprecated"
        ? `    ${field.field} is now deprecated`
        : `    ${field.field} changed type: ${field.from ?? ""} -> ${field.to ?? ""}`,
    );
  return lines;
}

/** `instant-mcp refresh` for a configuration with `api.graphql`. */
export async function refreshGraphqlCommand(
  config: RuntimeConfig & { readonly api: GraphqlApiSettings },
  args: RefreshGraphqlArgs,
  output: CommandOutput,
  io: CliIo,
  deps: CliDeps,
): Promise<number> {
  const fail = (code: string, message: string) => output.fail(code, message);
  const { graphql } = config.api;
  const path = graphql.schema;
  const limit = config.api.maxDocumentBytes ?? DEFAULT_MAX_DOCUMENT_BYTES;
  const fetched = await obtain(
    graphql.url,
    graphql.schemaUrl,
    {
      ...config.http,
      allowPrivateNetwork:
        config.http.allowPrivateNetwork || args.allowPrivateNetwork,
    },
    config.credentials,
    args.maxDocumentBytes ?? limit,
    deps,
    { config, io },
  );
  if (!fetched.ok) return fail(fetched.code, fetched.message);
  const next = fetched.schema;
  const bytes = renderSchemaSnapshot(next);
  if (bytes.byteLength > limit)
    return fail(
      "too-large",
      `the schema snapshot is ${bytes.byteLength} bytes, which is more than the limit of ${limit}, so nothing was written; set api.maxDocumentBytes to raise it`,
    );

  // The local file as it is now, whatever the pin says.
  let localBytes: Uint8Array | undefined;
  let local: GraphQLSchema | undefined;
  let localProblem: string | undefined;
  try {
    localBytes = await readBoundedBytes(path, MAX_DOCUMENT_BYTES_LIMIT);
    local = parseSchemaSnapshot(localBytes);
  } catch (error) {
    if (error instanceof OpenApiLoadError)
      localProblem = error.message.replace("OpenAPI document", "snapshot");
    else if (error instanceof GraphqlSchemaError) localProblem = error.message;
    else throw error;
  }
  if (localProblem !== undefined)
    output.warn({
      code: localBytes === undefined ? "local-unreadable" : "local-invalid",
      message:
        localBytes === undefined
          ? `the local snapshot cannot be read: ${localProblem}`
          : `the local snapshot does not load, so the schemas cannot be compared: ${localProblem}`,
    });

  // The operator's document, read against the new schema.
  let changes: readonly OperationChange[] = [];
  let documentProblem: string | undefined;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(
      await readBoundedBytes(graphql.documents, limit),
    );
    changes = compareOperations(
      local,
      next,
      text,
      new Set(config.operations.keys()),
    );
  } catch (error) {
    if (error instanceof OpenApiLoadError)
      documentProblem = error.message.replace(
        "OpenAPI document",
        "GraphQL document",
      );
    else if (error instanceof GraphqlDocumentError)
      documentProblem = error.message;
    else if (error instanceof TypeError)
      documentProblem = "it is not UTF-8 text";
    else throw error;
  }
  if (documentProblem !== undefined)
    output.warn({
      code: "documents-unreadable",
      message: `the GraphQL document cannot be read, so its operations cannot be checked: ${documentProblem}`,
    });

  const newHash = sha256Hex(bytes);
  const localHash =
    localBytes === undefined ? undefined : sha256Hex(localBytes);
  const documentChanged = localHash !== newHash;
  const pinChanged = graphql.sha256 !== newHash;
  const other =
    documentChanged && local !== undefined
      ? countSchemaChanges(local, next)
      : undefined;
  output.set({
    configuration: config.source,
    graphql: {
      url: graphql.url,
      ...(graphql.schemaUrl !== undefined && { schemaUrl: graphql.schemaUrl }),
    },
    local: path,
    documents: graphql.documents,
    changed: documentChanged,
    pinChanged,
    sha256: { old: localHash ?? null, new: newHash, pinned: graphql.sha256 },
    compared: local !== undefined,
    operations: changes,
    affected: changes.map((change) => change.operationId),
    otherChanges: other ?? null,
    written: [] as string[],
  });

  const lines = [
    `GraphQL endpoint: ${graphql.url}`,
    ...(graphql.schemaUrl !== undefined
      ? [`Schema: downloaded from ${graphql.schemaUrl}`]
      : []),
    `Local:   ${path}`,
    "",
  ];
  if (!documentChanged) {
    lines.push(
      "No change: the local snapshot is the schema the endpoint has now.",
      `SHA-256: ${newHash}`,
    );
    if (pinChanged)
      lines.push(
        "",
        `api.graphql.sha256 is ${graphql.sha256}, which is not the hash of this snapshot.`,
      );
  } else {
    lines.push(
      localBytes === undefined
        ? `The local snapshot cannot be read: ${localProblem ?? "unknown error"}`
        : "Changed: the schema is not the one the local snapshot holds.",
      `SHA-256: ${localHash ?? "(none)"} -> ${newHash}`,
    );
    if (local === undefined && localBytes !== undefined)
      lines.push(
        "",
        `The local snapshot does not load, so the schemas cannot be compared: ${localProblem ?? "unknown error"}`,
      );
    if (other !== undefined)
      lines.push(
        `Other changes: ${other.breaking} that can break a client, ${other.dangerous} that may change what one gets`,
      );
  }
  if (changes.length > 0)
    lines.push(
      "",
      "Listed operations affected:",
      ...changes.flatMap(changeLines),
      "",
      "Review these operations in your document before serving the new schema.",
    );
  else if (documentChanged && documentProblem === undefined)
    lines.push("", "Listed operations affected: none");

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
    configText = setGraphqlSha256(
      await readFile(config.source, "utf8"),
      extname(config.source).toLowerCase() === ".json" ? "json" : "yaml",
      newHash,
    );
  } catch (error) {
    output.text(lines);
    return fail(
      "pin-update-failed",
      `cannot update api.graphql.sha256 in ${config.source} (${(error as Error).message}); nothing was written`,
    );
  }
  // Both files are staged before either is replaced. The snapshot goes
  // first, then the pin: each one atomically. The document is never written.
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
        : `cannot update ${config.source} (${codeOf(error)}), and the previous snapshot could not be put back. ${path} now holds the new snapshot; set api.graphql.sha256 to ${newHash} by hand`,
    );
  }
  lines.push("");
  if (documentChanged) lines.push(`Wrote ${path}`);
  lines.push(
    `Set api.graphql.sha256 in ${config.source}`,
    "Nothing under 'operations', and nothing in your document, was changed.",
    `Check the result with: instant-mcp validate --config ${config.source}`,
  );
  output.set({ written: [...(documentChanged ? [path] : []), config.source] });
  output.text(lines);
  return output.end(0);
}
