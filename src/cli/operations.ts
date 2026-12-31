// The `operations` command: every operation of an API, so that a person or a
// program can choose which to expose before anything is written (see
// specs/128-json-output). It loads the description exactly as `init` does,
// through the same code, and writes no file.
import { resolve } from "node:path";
import { toolForOperation, toolNameFor } from "../catalog/index.js";
import { DEFAULT_TIMEOUT_MS } from "../config/index.js";
import {
  chooseCredentialScheme,
  readSecuritySchemes,
  type SecurityScheme,
} from "../init/index.js";
import {
  isHttpOperation,
  isMcpOperation,
  operationKind,
  sha256Hex,
  type Operation,
} from "../openapi/index.js";
import { MAX_SUMMARY_LENGTH, sanitizeLine } from "../openapi/sanitize.js";
import { toolListSize } from "../transport/index.js";
import {
  locateByUrl,
  locateFile,
  resolveBaseUrl,
  URL_SCHEME,
  type Located,
} from "./init.js";
import { apiFields, CommandOutput } from "./output.js";
import type { CliDeps, CliIo } from "./run.js";

export interface OperationsArgs {
  /** A local file, the URL of an OpenAPI document, or an API base URL. */
  readonly source: string;
  readonly allowPrivateNetwork: boolean;
  readonly maxDocumentBytes?: number;
  /** Already normalized. */
  readonly baseUrl?: string;
  /** Print the result as one JSON document. */
  readonly json: boolean;
}

/** One operation, as `operations --json` lists it. */
export interface ListedOperation {
  readonly operationId: string;
  /** Present when the description gives no operationId and this one was made. */
  readonly madeId?: true;
  /** The MCP tool name the operation gets when it is exposed. */
  readonly toolName: string;
  /**
   * `mcp` for a tool of an MCP server, `graphql` for a GraphQL operation,
   * `soap` for an operation of a SOAP service.
   * Absent for an API operation.
   */
  readonly kind?: "mcp" | "graphql" | "soap" | "unknown";
  /** Absent with a `kind`: such an operation has no method and no path. */
  readonly method?: string;
  readonly path?: string;
  readonly tags: readonly string[];
  readonly summary: string | null;
  readonly access: "read" | "write";
  /** False when no tool can be made from the operation. */
  readonly exposable: boolean;
  /** Why not, when `exposable` is false. */
  readonly reason?: string;
  /** Other operationIds that get the same tool name: only one can be exposed. */
  readonly toolNameSharedWith?: readonly string[];
  /** Size of the tool's entry in the tool list; null when there is no tool. */
  readonly bytes: number | null;
  readonly approxTokens: number | null;
}

/** Every operation of a description, in its order (path, then method). */
export function listOperations(
  operations: readonly Operation[],
): ListedOperation[] {
  const byName = new Map<string, string[]>();
  for (const op of operations) {
    const name = toolNameFor(op.operationId);
    const ids = byName.get(name);
    if (ids === undefined) byName.set(name, [op.operationId]);
    else ids.push(op.operationId);
  }
  return operations.map((op) => {
    const toolName = toolNameFor(op.operationId);
    const built = toolForOperation(op);
    const size = "tool" in built ? toolListSize([built.tool]) : undefined;
    const shared = (byName.get(toolName) ?? []).filter(
      (id) => id !== op.operationId,
    );
    return {
      operationId: op.operationId,
      ...(isHttpOperation(op) && op.madeId === true && { madeId: true }),
      toolName,
      ...(isHttpOperation(op)
        ? { method: op.method, path: op.pathTemplate }
        : {
            kind: (operationKind(op) ?? "unknown") as Exclude<
              ListedOperation["kind"],
              undefined
            >,
          }),
      tags: isHttpOperation(op) ? (op.tags ?? []) : [],
      // The line the tool's title would be: sanitized the same way.
      summary:
        sanitizeLine(
          isHttpOperation(op)
            ? op.summary
            : isMcpOperation(op)
              ? op.title
              : op.description,
          MAX_SUMMARY_LENGTH,
        ) ?? null,
      access: op.isWrite ? "write" : "read",
      exposable: "tool" in built,
      ...("issues" in built && { reason: built.issues.join("; ") }),
      ...(shared.length > 0 && { toolNameSharedWith: shared }),
      bytes: size?.bytes ?? null,
      approxTokens: size?.approxTokens ?? null,
    };
  });
}

/**
 * How the API takes a credential, as far as the document says: the scheme
 * the read operations can share when there is one, else the first one
 * instant-mcp can send. A type and a header name; there is no value to give.
 */
function credentialFields(located: Located): Record<string, unknown> | null {
  const reads = located.description.operations.filter((op) => !op.isWrite);
  const choice = chooseCredentialScheme(located.document, reads);
  const scheme: SecurityScheme | undefined = choice.ok
    ? choice.scheme
    : readSecuritySchemes(located.document).find(
        (s) => s.proposal !== undefined,
      );
  if (scheme?.proposal === undefined) return null;
  return {
    scheme: scheme.name,
    kind: scheme.kind,
    type: scheme.proposal.type,
    ...(scheme.proposal.type === "header" && {
      header: scheme.proposal.header,
    }),
    ...(scheme.proposal.type === "query" && {
      parameter: scheme.proposal.parameter,
    }),
    ...(scheme.proposal.type === "cookie" && {
      cookie: scheme.proposal.cookie,
    }),
    // Only when it is the token endpoint of the scheme the read operations
    // name, which the choice decides; not any scheme that has one.
    ...(choice.ok &&
      choice.clientCredentials !== undefined && {
        clientCredentials: { tokenUrl: choice.clientCredentials.tokenUrl },
      }),
    ...(choice.ok &&
      choice.authorizationCode !== undefined && {
        authorizationCode: {
          authorizationUrl: choice.authorizationCode.authorizationUrl,
          tokenUrl: choice.authorizationCode.tokenUrl,
        },
      }),
    // Known only when one scheme serves every read operation.
    required: choice.ok ? choice.required : null,
    // A read operation asks for several in one request.
    ...(choice.together !== undefined && {
      together: choice.together.schemes.map((s) => ({
        scheme: s.name,
        kind: s.kind,
      })),
    }),
  };
}

/** `instant-mcp operations <url-or-file>`. */
export async function operationsCommand(
  args: OperationsArgs,
  io: CliIo,
  deps: CliDeps,
): Promise<number> {
  const out = new CommandOutput("operations", io, args.json);
  const cwd = deps.cwd ?? process.cwd();
  const isUrl = URL_SCHEME.test(args.source);
  const located = isUrl
    ? await locateByUrl(
        args.source,
        args,
        deps.downloadTimeoutMs ?? DEFAULT_TIMEOUT_MS,
        "instant-mcp operations",
      )
    : await locateFile(resolve(cwd, args.source), args);
  if (!located.ok) return out.fail(located.code ?? "failed", located.message);
  const { bytes, description, document, download, file } = located.value;

  for (const warning of description.warnings) {
    const where =
      warning.operation === undefined ||
      warning.message.includes(warning.operation)
        ? ""
        : ` (${warning.operation})`;
    io.stderr(`instant-mcp operations: warning: ${warning.message}${where}\n`);
  }
  out.warnLoad(description);

  // Listing does not need to know where the API is served, so an unknown
  // base URL is a warning here and an error only in init.
  const base = resolveBaseUrl(located.value, args);
  if (!base.ok) {
    io.stderr(`instant-mcp operations: warning: ${base.message}\n`);
    out.warn({ code: base.code ?? "base-url-unknown", message: base.message });
  }

  const operations = listOperations(description.operations);
  const schemes = readSecuritySchemes(document);
  const credential = credentialFields(located.value);
  const sha256 = sha256Hex(bytes);
  const reads = operations.filter((op) => op.access === "read").length;
  out.set({
    api: apiFields(description),
    document: {
      ...(download !== undefined && { url: download.url }),
      ...(file !== undefined && { path: file }),
      sha256,
      bytes: bytes.byteLength,
    },
    baseUrl: base.ok ? base.value.baseUrl : null,
    baseUrlFrom: base.ok ? base.value.baseUrlFrom : null,
    credential,
    securitySchemes: schemes.map((s) => ({
      name: s.name,
      kind: s.kind,
      supported: s.proposal !== undefined,
    })),
    counts: {
      operations: operations.length,
      read: reads,
      write: operations.length - reads,
    },
    operations,
  });

  const lines = [
    `API: ${description.title} ${description.version}`,
    `Description format: ${description.format}`,
    `Document: ${download?.url ?? file ?? ""} (SHA-256 ${sha256})`,
    `Base URL: ${base.ok ? base.value.baseUrl : "unknown"}`,
    credential === null
      ? schemes.length > 0
        ? `Credential: ${schemes.map((s) => `${s.name} (${s.kind})`).join(", ")}, which this command cannot set up`
        : "Credential: none (the document declares no security scheme)"
      : `Credential: ${
          credential["type"] === "bearer"
            ? "bearer token"
            : credential["type"] === "basic"
              ? "username and password (HTTP Basic)"
              : credential["type"] === "query"
                ? `${String(credential["parameter"])} query parameter (in the URL, which can end up in logs)`
                : credential["type"] === "cookie"
                  ? `${String(credential["cookie"])} cookie`
                  : `${String(credential["header"])} header`
        } (scheme ${String(credential["scheme"])})`,
    ...(Array.isArray(credential?.["together"])
      ? [
          `  Some operations need several in one request: ${(credential["together"] as { scheme: string; kind: string }[]).map((s) => `${s.scheme} (${s.kind})`).join(" and ")}`,
        ]
      : []),
    "",
    `Operations (${operations.length}: ${reads} read, ${operations.length - reads} write):`,
  ];
  const idWidth = Math.max(0, ...operations.map((op) => op.operationId.length));
  const tokenWidth = Math.max(
    0,
    ...operations.map((op) => String(op.approxTokens ?? "").length),
  );
  for (const op of operations) {
    const notes = [
      ...(op.madeId === true ? ["made id"] : []),
      ...(op.toolName === op.operationId ? [] : [`tool ${op.toolName}`]),
      ...(op.exposable ? [] : [`cannot be exposed: ${op.reason ?? ""}`]),
    ];
    lines.push(
      (
        `  ${op.operationId.padEnd(idWidth)}  ${op.access.padEnd(5)}  ` +
        `${String(op.approxTokens ?? "").padStart(tokenWidth)}  ` +
        (op.kind !== undefined ? "" : `${op.method ?? ""} ${op.path ?? ""}`) +
        (notes.length > 0 ? `  (${notes.join("; ")})` : "")
      ).trimEnd(),
    );
  }
  if (operations.length > 0)
    lines.push(
      "",
      "The figure is the approximate number of tokens the operation's tool takes in an agent's context.",
    );
  if (operations.some((op) => op.madeId === true))
    lines.push(
      '"made id": the description gives the operation no operationId, so this one was made from its method and path. Use it like any other.',
    );
  lines.push("Nothing was written.");
  out.text(lines);
  return out.end(0);
}
