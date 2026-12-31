// Tool catalog boundary (see docs/architecture.md). Turns normalized API
// operations plus the validated operation allowlist into MCP tool
// definitions. Only allowlisted operations that policy allows become tools;
// policy is checked again at invocation (see src/policy).
import type {
  ContinuesInSettings,
  OperationPolicy,
  ToolSettings,
} from "../config/index.js";
import { ownOperation, type LoginAddresses } from "../described/login.js";
import {
  isHttpOperation,
  operationKind,
  type ApiDescription,
  type GraphqlInputSchema,
  type GraphqlOperation,
  type SoapInputSchema,
  type SoapOperation,
  type HttpMethod,
  type JsonSchema,
  type McpInputSchema,
  type McpOperation,
  type NormalizedOperation,
  type NormalizedParameter,
  type Operation,
  type ParameterLocation,
} from "../openapi/types.js";
import { addressParameters } from "../openapi/address.js";
import { sameCookieName, sameQueryName } from "../openapi/query-name.js";
import { withoutSuppliedKeys } from "../openapi/supplied-keys.js";
import { hoistDefinitions } from "../openapi/definitions.js";
import { requestSchema } from "../openapi/request-schema.js";
import {
  MAX_DESCRIPTION_LENGTH,
  MAX_SUMMARY_LENGTH,
  quote,
  sanitizeLine,
  sanitizeText,
} from "../openapi/sanitize.js";
import {
  AllowlistPolicyProvider,
  type PolicyDenialReason,
  type PolicyProvider,
} from "../policy/index.js";
import {
  MAX_STRICT_TOOL_NAME_LENGTH,
  MAX_TOOL_NAME_LENGTH,
  TOOL_NAME_PATTERN,
} from "./tool-name.js";

export { MAX_TOOL_NAME_LENGTH, TOOL_NAME_PATTERN };

/**
 * Derive the MCP tool name for an operationId: every character outside
 * `[A-Za-z0-9_.-]` becomes `_` (one per code point), then the result is cut
 * to 128 characters. An operationId that is already a valid tool name is
 * returned unchanged. With `strict` (`tools.names: strict`) a dot becomes `_`
 * too, and the cut is at 64 characters.
 */
export function toolNameFor(
  operationId: string,
  names?: ToolSettings["names"],
): string {
  const strict = names === "strict";
  const kept = strict ? /^[A-Za-z0-9_-]$/ : /^[A-Za-z0-9_.-]$/;
  return Array.from(operationId, (ch) => (kept.test(ch) ? ch : "_"))
    .join("")
    .slice(0, strict ? MAX_STRICT_TOOL_NAME_LENGTH : MAX_TOOL_NAME_LENGTH);
}
/** Upper bound on a generated tool description, in characters. */
export const MAX_TOOL_DESCRIPTION_LENGTH = MAX_DESCRIPTION_LENGTH;
/** Argument that carries the JSON request body, when an operation has one. */
export const BODY_ARGUMENT = "body";

/** JSON Schema object for a tool's arguments, as MCP `tools/list` reports it. */
export interface ToolInputSchema {
  readonly type: "object";
  readonly properties: { readonly [argument: string]: JsonSchema };
  readonly required?: readonly string[];
  readonly additionalProperties: false;
  /** Schemas that contain themselves, by name. */
  readonly $defs?: { readonly [name: string]: JsonSchema };
}

/** MCP tool annotations. Descriptive hints only; never used to enforce anything. */
export interface ToolAnnotations {
  readonly title?: string;
  readonly readOnlyHint: boolean;
  readonly destructiveHint: boolean;
  readonly idempotentHint: boolean;
  readonly openWorldHint: boolean;
}

/** Where one tool argument goes in the upstream request. */
export type ArgumentBinding =
  | {
      readonly argument: string;
      readonly in: ParameterLocation;
      /** Parameter name as written in the API description. */
      readonly name: string;
    }
  | { readonly argument: string; readonly in: "body" };

interface CatalogToolBase {
  /**
   * MCP tool name: `operations.<id>.name` when the operator set one, else
   * derived from the operationId by {@link toolNameFor}.
   */
  readonly name: string;
  readonly title?: string;
  readonly description: string;
  readonly annotations: ToolAnnotations;
}

/** The tool of an API operation. */
export interface HttpCatalogTool extends CatalogToolBase {
  readonly inputSchema: ToolInputSchema;
  /** The operation this tool invokes. */
  readonly operation: NormalizedOperation;
  /** How each argument maps onto the request, in a stable order. */
  readonly bindings: readonly ArgumentBinding[];
}

/**
 * The tool of an operation of the `mcp` kind. Its arguments are sent as they
 * are, so it has no bindings, and its input schema is the operation's own.
 */
export interface McpCatalogTool extends CatalogToolBase {
  readonly inputSchema: McpInputSchema;
  /** The operation this tool invokes. */
  readonly operation: McpOperation;
}

/**
 * The tool of a GraphQL operation. Its arguments are the operation's
 * variables, sent as they are, so it has no bindings; its input schema is
 * made from the variables when the document is read.
 */
export interface GraphqlCatalogTool extends CatalogToolBase {
  readonly inputSchema: GraphqlInputSchema;
  /** The operation this tool invokes. */
  readonly operation: GraphqlOperation;
}

/**
 * The tool of an operation of a SOAP service. Its input schema is made from
 * the WSDL when the snapshot is read, and it has no bindings.
 */
export interface SoapCatalogTool extends CatalogToolBase {
  readonly inputSchema: SoapInputSchema;
  /** The operation this tool invokes. */
  readonly operation: SoapOperation;
}

/**
 * A tool of the catalog, for operations of kind `O`. The default is the tool
 * of an API operation, which is what a catalog built from an OpenAPI
 * description holds; `CatalogTool<Operation>` is a tool of any kind.
 */
export type CatalogTool<O extends Operation = NormalizedOperation> =
  O extends McpOperation
    ? McpCatalogTool
    : O extends GraphqlOperation
      ? GraphqlCatalogTool
      : O extends SoapOperation
        ? SoapCatalogTool
        : HttpCatalogTool;

/**
 * True for the tool of an API operation only: it has bindings, a method and
 * a path. A tool of any other kind, known or not, is not one.
 */
export function isHttpTool(
  tool: CatalogTool<Operation>,
): tool is HttpCatalogTool {
  return isHttpOperation(tool.operation);
}

/** What `tools/list` reports for a tool: a catalog tool, or one of the search tools. */
export type ListedTool = Pick<
  CatalogTool<Operation>,
  "name" | "title" | "description" | "inputSchema" | "annotations"
>;

/** An allowlisted operation that policy kept out of the catalog. */
export interface ExcludedOperation {
  readonly operationId: string;
  readonly reason: PolicyDenialReason;
}

export interface ToolCatalog<O extends Operation = NormalizedOperation> {
  /** Sorted by name. */
  readonly tools: readonly CatalogTool<O>[];
  /** Allowlisted operations policy denied (for example writes without `allowWrite`). */
  readonly excluded: readonly ExcludedOperation[];
  get(name: string): CatalogTool<O> | undefined;
}

/** The catalog cannot be built from this description and configuration. */
export class CatalogError extends Error {
  override readonly name = "CatalogError";
  /** The same for every catalog error; it does not change between releases. */
  readonly code = "invalid-catalog";
  constructor(readonly issues: readonly string[]) {
    super(
      `Cannot build the tool catalog:\n${issues.map((i) => `  - ${i}`).join("\n")}`,
    );
  }
}

export interface BuildToolCatalogOptions<
  O extends Operation = NormalizedOperation,
> {
  readonly description: ApiDescription<O>;
  /** The validated allowlist (`RuntimeConfig.operations`). */
  readonly operations: ReadonlyMap<string, OperationPolicy>;
  /**
   * `api.headers`: what the server sends by itself with every request. A
   * header parameter of the same name is not an argument of any tool.
   */
  readonly fixedHeaders?: Readonly<Record<string, string>>;
  /**
   * The headers a signature of the request sets. Like a fixed header, one is
   * not an argument of any tool.
   */
  readonly signerHeaders?: readonly string[];
  /**
   * The query parameters that carry credentials. A query parameter of the
   * same name is not an argument of any tool.
   */
  readonly credentialParameters?: readonly string[];
  /**
   * The cookies that carry credentials. A cookie parameter of the same name
   * is not an argument of any tool.
   */
  readonly credentialCookies?: readonly string[];
  /**
   * The login and the logout of `credentials.type: login`, and the address
   * they are under. An operation that is one of them is refused.
   */
  readonly login?: {
    readonly addresses: LoginAddresses;
    readonly baseUrl: string;
  };
  /**
   * `tools.names`: how a name is derived from an operationId. With `strict`,
   * names are also compared without case.
   */
  readonly names?: ToolSettings["names"];
  /** Defaults to an `AllowlistPolicyProvider` over `operations`. */
  readonly policy?: PolicyProvider;
}

/**
 * Build the tool catalog. Throws `CatalogError` when an allowlisted
 * operationId is not in the description, two allowlisted operations have the
 * same tool name, or an allowlisted operation cannot be turned into a
 * tool.
 */
export function buildToolCatalog<O extends Operation = NormalizedOperation>(
  options: BuildToolCatalogOptions<O>,
): ToolCatalog<O> {
  const { description, operations } = options;
  const policy = options.policy ?? new AllowlistPolicyProvider(operations);
  const issues: string[] = [];
  const fixed = new Set(
    [
      ...Object.keys(options.fixedHeaders ?? {}),
      ...(options.signerHeaders ?? []),
    ].map((name) => name.toLowerCase()),
  );

  const byId = new Map<string, O>();
  for (const operation of description.operations) {
    if (byId.has(operation.operationId)) {
      if (operations.has(operation.operationId))
        issues.push(
          `operationId ${quote(operation.operationId)} appears more than once in the API description`,
        );
      continue;
    }
    byId.set(operation.operationId, operation);
  }

  const missing = [...operations.keys()].filter((id) => !byId.has(id)).sort();
  for (const id of missing) {
    issues.push(
      `allowlisted operationId ${quote(id)} is not in the API description (or was skipped while loading it)`,
    );
  }

  // Two allowlisted operations with the same tool name, derived or set by the
  // operator, are a configuration error. Checked before policy, so the outcome never depends
  // on allowWrite, and never resolved with a suffix, so names stay stable as
  // the API description grows.
  const strict = options.names === "strict";
  const nameOf = (id: string) =>
    operations.get(id)?.name ?? toolNameFor(id, options.names);
  const byName = new Map<string, string[]>();
  for (const id of [...operations.keys()].sort()) {
    if (!byId.has(id)) continue;
    const name = nameOf(id);
    const key = strict ? name.toLowerCase() : name;
    const ids = byName.get(key);
    if (ids === undefined) byName.set(key, [id]);
    else ids.push(id);
  }
  for (const ids of byName.values()) {
    if (ids.length < 2) continue;
    const distinct = [...new Set(ids.map(nameOf))];
    // Names that differ in case are each printed as they are, beside their id.
    const clash =
      distinct.length === 1
        ? `${ids.map((id) => quote(id)).join(", ")} all map to tool name ${distinct.map((name) => quote(name)).join("")}`
        : `${ids.map((id) => `${quote(id)} (tool name ${quote(nameOf(id))})`).join(", ")} have tool names that differ only in case`;
    issues.push(
      `allowlisted operationIds ${clash}${strict ? " (tools.names: strict, compared without case)" : ""}; allowlist only one of them, or give one another name with operations.<id>.name`,
    );
  }

  const tools: CatalogTool<O>[] = [];
  const excluded: ExcludedOperation[] = [];
  for (const id of [...operations.keys()].sort()) {
    const found = byId.get(id);
    if (found === undefined) continue;
    const own =
      options.login === undefined
        ? undefined
        : ownOperation(options.login.addresses, found, options.login.baseUrl);
    if (own !== undefined) {
      issues.push(
        `allowlisted operationId ${quote(id)} is ${
          own === "login"
            ? "the login that credentials.request makes, which is not a tool: its answer has the token"
            : "the logout that credentials.logout makes, which is not a tool: it would end the session of every caller"
        }. Remove it from operations`,
      );
      continue;
    }
    const operation = withAccess(found, operations.get(id), issues);
    const wait = operations.get(id)?.wait;
    // Before policy, so that it is said also without `allowWrite`.
    if (wait !== undefined && operation.isWrite !== false) {
      issues.push(
        `operations.${id}.wait is only used on a read: a write is never sent again. Put it on the operation that says how the work stands`,
      );
      continue;
    }
    const decision = policy.evaluate(operation);
    if (!decision.allowed) {
      excluded.push({ operationId: id, reason: decision.reason });
      continue;
    }
    // A tool is of the kind of its operation, which `O` names.
    const tool = buildTool(
      withoutOwnParameters(
        operations.get(id)?.response?.files === undefined
          ? operation
          : withMediaDownload(operation),
        fixed,
        options.credentialParameters ?? [],
        options.credentialCookies ?? [],
      ),
      nameOf(id),
      issues,
    ) as CatalogTool<O> | undefined;
    if (tool === undefined) continue;
    // The operator's own text for the tool, in place of the upstream's. It
    // was cleaned when the configuration was read.
    const described = operations.get(id)?.description;
    const waits =
      wait === undefined
        ? ""
        : `\n\nWaits up to ${wait.maxSeconds} second${wait.maxSeconds === 1 ? "" : "s"} for the work to finish.`;
    tools.push(
      described === undefined
        ? waits === ""
          ? tool
          : (Object.freeze({
              ...(tool as object),
              description: tool.description + waits,
            }) as CatalogTool<O>)
        : (Object.freeze({
            ...(tool as object),
            description: described + waits,
            // The operation's too: search mode indexes and summarizes that,
            // and the text that was replaced must not come back there.
            operation: Object.freeze({
              ...(tool.operation as object),
              description: described,
            }),
          }) as CatalogTool<O>),
    );
  }

  for (const [id, { continuesIn }] of operations) {
    const start = byId.get(id);
    if (continuesIn === undefined || start === undefined) continue;
    const target = byId.get(continuesIn.operation);
    if (target === undefined) continue;
    const at = `operations.${id}.continuesIn`;
    // Also without `allowWrite`: what is wrong does not depend on it.
    if (
      withAccess(target, operations.get(continuesIn.operation), []).isWrite !==
      false
    ) {
      issues.push(
        `${at}.operation must be a read: ${quote(continuesIn.operation)} is a write. Name the operation that says how the work stands`,
      );
      continue;
    }
    const toolOf = (operationId: string) =>
      tools.find((tool) => tool.operation.operationId === operationId) as
        CatalogTool<Operation> | undefined;
    const next = toolOf(continuesIn.operation);
    if (next !== undefined && isHttpTool(next))
      issues.push(...continuesInIssues(at, continuesIn, next, toolOf(id)));
  }

  if (issues.length > 0) throw new CatalogError(issues);

  tools.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const index = new Map(tools.map((t) => [t.name, t]));
  return Object.freeze({
    tools: Object.freeze(tools),
    excluded: Object.freeze(excluded),
    get: (name: string) => index.get(name),
  });
}

/**
 * What is wrong with the arguments of a `continuesIn` section. `start` is
 * absent for a write without `allowWrite`: its own arguments are not checked.
 */
function continuesInIssues(
  at: string,
  rule: ContinuesInSettings,
  next: HttpCatalogTool,
  start: CatalogTool<Operation> | undefined,
): string[] {
  const issues: string[] = [];
  const known = new Set(next.bindings.map((b) => b.argument));
  for (const [name, from] of rule.arguments) {
    if (!known.has(name))
      issues.push(
        `${at}.arguments: ${quote(name)} is not an argument of ${next.name}`,
      );
    if (
      from.argument !== undefined &&
      start !== undefined &&
      !Object.hasOwn(start.inputSchema.properties ?? {}, from.argument)
    )
      issues.push(
        `${at}.arguments: ${quote(from.argument)} is not an argument of ${start.name}`,
      );
  }
  const read =
    rule.address === undefined
      ? new Set<NormalizedParameter>()
      : addressParameters(next.operation);
  if (rule.address !== undefined && read.size === 0)
    issues.push(
      `${at}.address: no argument of ${next.name} can be read out of an address. Use arguments`,
    );
  const inAddress = new Set(
    next.bindings.flatMap((b) =>
      [...read].some(
        (p) => p.in === b.in && p.name === ("name" in b ? b.name : ""),
      )
        ? [b.argument]
        : [],
    ),
  );
  for (const name of next.inputSchema.required ?? [])
    if (!rule.arguments.has(name) && !inAddress.has(name))
      issues.push(
        `${at}: nothing says where ${quote(name)} is, a required argument of ${next.name}. Add it to arguments`,
      );
  return issues;
}

/**
 * An operation of an API description with the entry's `access` applied. Only
 * one of `additionalOperations` can have it: nothing else says what its
 * method does. Calling a POST a read would let it be sent twice, so `access`
 * is an error there. The other kinds have applied theirs already.
 */
function withAccess<O extends Operation>(
  operation: O,
  entry: OperationPolicy | undefined,
  issues: string[],
): O {
  const access = entry?.access;
  if (
    access === undefined ||
    !isHttpOperation(operation) ||
    operation.described !== undefined
  )
    return operation;
  if (operation.additionalMethod === true)
    return { ...operation, isWrite: access !== "read" };
  issues.push(
    `operations.${operation.operationId}.access is not used for ${operation.method}: the HTTP method decides what is a write, except for a method from additionalOperations`,
  );
  return operation;
}

/**
 * A Google method that can answer with a file's content, with the argument
 * that asks for it. Without `response.files` it is not offered: an operation
 * selected for a file's metadata must not begin to give its content.
 */
function withMediaDownload(operation: Operation): Operation {
  if (
    !isHttpOperation(operation) ||
    operation.mediaDownload !== true ||
    operation.parameters.some((p) => p.in === "query" && p.name === "alt")
  )
    return operation;
  const alt: NormalizedParameter = {
    name: "alt",
    in: "query",
    required: false,
    description:
      "media answers with the content of the file; json, the default, with its metadata.",
    style: "form",
    explode: true,
    schema: { type: "string", enum: ["json", "media"] },
  };
  return { ...operation, parameters: [...operation.parameters, alt] };
}

/**
 * The operation without the header parameters whose value is fixed and the
 * query and cookie parameters that carry credentials. The tool keeps this operation,
 * so neither its schema nor the check of its arguments knows them, also when
 * the description says they are required.
 */
function withoutOwnParameters(
  operation: Operation,
  fixed: ReadonlySet<string>,
  credentialParameters: readonly string[],
  credentialCookies: readonly string[],
): Operation {
  if (!isHttpOperation(operation)) return operation;
  let changed = false;
  const kept = operation.parameters.filter((p) => {
    // An input of a call described by hand is the operator's own, and wins
    // over the same header in `api.headers`.
    if (p.in === "header")
      return (
        operation.described !== undefined || !fixed.has(p.name.toLowerCase())
      );
    if (p.in === "cookie")
      return !credentialCookies.some((name) => sameCookieName(p.name, name));
    return (
      p.in !== "query" ||
      // Its name is not sent, and its keys are left out below.
      p.wholeQuery === true ||
      !credentialParameters.some((name) => sameQueryName(p.name, name))
    );
  });
  const parameters = kept.map((p) => {
    if (p.wholeQuery !== true) return p;
    const schema = withoutSuppliedKeys(p.schema, credentialParameters);
    if (schema === p.schema) return p;
    changed = true;
    return { ...p, schema };
  });
  return !changed && kept.length === operation.parameters.length
    ? operation
    : { ...operation, parameters };
}

/**
 * The tool one operation would be if it were allowlisted, or why it cannot be
 * a tool. Policy is not consulted: this says what an operation would cost and
 * whether it can be offered, not whether it is exposed.
 */
export function toolForOperation<O extends Operation>(
  operation: O,
): { readonly tool: CatalogTool<O> } | { readonly issues: readonly string[] } {
  const issues: string[] = [];
  const tool = buildTool(
    operation,
    toolNameFor(operation.operationId),
    issues,
  ) as CatalogTool<O> | undefined;
  return tool === undefined ? { issues } : { tool };
}

function buildTool(
  operation: Operation,
  name: string,
  issues: string[],
): CatalogTool<Operation> | undefined {
  if (!TOOL_NAME_PATTERN.test(name)) {
    issues.push(
      `operationId ${quote(operation.operationId)} does not yield a valid MCP tool name`,
    );
    return undefined;
  }
  switch (operationKind(operation)) {
    case "mcp":
      return buildMcpTool(operation as McpOperation, name, issues);
    case "graphql":
      return buildGraphqlTool(operation as GraphqlOperation, name, issues);
    case "soap":
      return buildSoapTool(operation as SoapOperation, name);
    case "http":
      return buildHttpTool(operation as NormalizedOperation, name, issues);
    default:
      // Never taken for an API operation: that would send a request.
      issues.push(
        `operation ${quote(operation.operationId)} is of a kind this server does not know`,
      );
      return undefined;
  }
}

function buildHttpTool(
  operation: NormalizedOperation,
  name: string,
  issues: string[],
): HttpCatalogTool | undefined {
  const bindings = bindArguments(operation, issues);
  if (bindings === undefined) return undefined;

  const title = sanitizeLine(operation.summary, MAX_SUMMARY_LENGTH);
  return Object.freeze({
    name,
    ...(title === undefined ? {} : { title }),
    description: toolDescription(operation, title),
    inputSchema: inputSchema(operation, bindings),
    annotations: annotations(operation.method, operation.isWrite, title),
    operation,
    bindings: Object.freeze(bindings),
  });
}

/**
 * The tool of an `mcp` operation. Nothing is bound and nothing is derived
 * from a method: the input schema is the operation's, and the hints come
 * from its class.
 */
function buildMcpTool(
  operation: McpOperation,
  name: string,
  issues: string[],
): McpCatalogTool | undefined {
  const schema: unknown = operation.inputSchema;
  if (
    typeof schema !== "object" ||
    schema === null ||
    Array.isArray(schema) ||
    (schema as { type?: unknown }).type !== "object"
  ) {
    issues.push(
      `operation ${quote(operation.operationId)} does not have an object as its input schema`,
    );
    return undefined;
  }
  const title = sanitizeLine(operation.title, MAX_SUMMARY_LENGTH);
  const { isWrite } = operation;
  return Object.freeze({
    name,
    ...(title === undefined ? {} : { title }),
    description:
      sanitizeText(operation.description, MAX_TOOL_DESCRIPTION_LENGTH) ??
      title ??
      name,
    // A copy, so that the tool list does not alias the operation's schema.
    inputSchema: deepFreeze(structuredClone(operation.inputSchema)),
    annotations: Object.freeze({
      ...(title === undefined ? {} : { title }),
      readOnlyHint: !isWrite,
      destructiveHint: isWrite && operation.destructive !== false,
      idempotentHint: !isWrite || operation.idempotent === true,
      openWorldHint: true,
    }),
    operation,
  });
}

/**
 * The tool of a `graphql` operation. Its input schema is made from the
 * operation's variables, and whether it is a write comes from the word the
 * operator wrote (`query` or `mutation`) and the entry's `access`.
 */
function buildGraphqlTool(
  operation: GraphqlOperation,
  name: string,
  issues: string[],
): GraphqlCatalogTool | undefined {
  const schema: unknown = operation.inputSchema;
  if (
    typeof schema !== "object" ||
    schema === null ||
    (schema as { type?: unknown }).type !== "object"
  ) {
    issues.push(
      `operation ${quote(operation.operationId)} does not have an object as its input schema`,
    );
    return undefined;
  }
  const { isWrite } = operation;
  const fallback = `GraphQL ${operation.operationType} ${operation.operationId}: ${operation.rootFields.join(", ")}`;
  return Object.freeze({
    name,
    description:
      sanitizeText(operation.description, MAX_TOOL_DESCRIPTION_LENGTH) ??
      sanitizeText(fallback, MAX_TOOL_DESCRIPTION_LENGTH) ??
      name,
    inputSchema: deepFreeze(structuredClone(operation.inputSchema)),
    annotations: Object.freeze({
      readOnlyHint: !isWrite,
      destructiveHint: isWrite,
      idempotentHint: !isWrite,
      openWorldHint: true,
    }),
    operation,
  });
}

/**
 * The tool of a `soap` operation. Its input schema is made from the WSDL,
 * and only its entry's `access` says that it is a read.
 */
function buildSoapTool(
  operation: SoapOperation,
  name: string,
): SoapCatalogTool {
  const { isWrite } = operation;
  return Object.freeze({
    name,
    description:
      sanitizeText(operation.description, MAX_TOOL_DESCRIPTION_LENGTH) ??
      sanitizeText(
        `SOAP operation ${operation.operationId}`,
        MAX_TOOL_DESCRIPTION_LENGTH,
      ) ??
      name,
    inputSchema: deepFreeze(structuredClone(operation.inputSchema)),
    annotations: Object.freeze({
      readOnlyHint: !isWrite,
      destructiveHint: isWrite,
      idempotentHint: !isWrite,
      openWorldHint: true,
    }),
    operation,
  });
}

/**
 * Parameters keep their own name as the argument name. When two locations
 * share a name (or a parameter is called `body` and there is a request body),
 * each clashing parameter is qualified as `<in>.<name>`.
 */
function bindArguments(
  operation: NormalizedOperation,
  issues: string[],
): ArgumentBinding[] | undefined {
  const counts = new Map<string, number>();
  const bump = (n: string) => counts.set(n, (counts.get(n) ?? 0) + 1);
  for (const p of operation.parameters) bump(p.name);
  if (operation.requestBody !== undefined) bump(BODY_ARGUMENT);

  const bindings: ArgumentBinding[] = operation.parameters.map((p) => ({
    argument: (counts.get(p.name) ?? 0) > 1 ? `${p.in}.${p.name}` : p.name,
    in: p.in,
    name: p.name,
  }));
  if (operation.requestBody !== undefined)
    bindings.push({ argument: BODY_ARGUMENT, in: "body" });

  const seen = new Set<string>();
  for (const b of bindings) {
    if (seen.has(b.argument)) {
      issues.push(
        `operation ${quote(operation.operationId)} has more than one argument named ${quote(b.argument)}`,
      );
      return undefined;
    }
    seen.add(b.argument);
  }
  return bindings;
}

function inputSchema(
  operation: NormalizedOperation,
  bindings: readonly ArgumentBinding[],
): ToolInputSchema {
  const entries: [string, JsonSchema][] = [];
  const required: string[] = [];
  operation.parameters.forEach((parameter, i) => {
    const argument = bindings[i]?.argument ?? parameter.name;
    entries.push([argument, parameterSchema(parameter)]);
    if (parameter.required || parameter.in === "path") required.push(argument);
  });
  const body = operation.requestBody;
  if (body !== undefined) {
    // The request-context view, which is what the executor validates against:
    // a `readOnly` property is required only in responses.
    entries.push([
      BODY_ARGUMENT,
      withMeta(requestSchema(body.schema), body.description, undefined),
    ]);
    if (body.required) required.push(BODY_ARGUMENT);
  }
  const hoisted = hoistDefinitions(entries);
  // Object.fromEntries defines own data properties, so a parameter named
  // `__proto__` stays an ordinary property.
  return deepFreeze({
    type: "object",
    properties: Object.fromEntries(hoisted.entries),
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
    ...(hoisted.$defs !== undefined && { $defs: hoisted.$defs }),
  });
}

function parameterSchema(parameter: NormalizedParameter): JsonSchema {
  return withMeta(
    parameter.schema,
    parameter.description,
    parameter.deprecated,
  );
}

/** Copy a schema, adding a description and deprecation flag the schema lacks. */
function withMeta(
  schema: JsonSchema,
  description: string | undefined,
  deprecated: boolean | undefined,
): JsonSchema {
  if (schema === false) return false;
  const copy: Record<string, unknown> =
    schema === true ? {} : structuredClone(schema as Record<string, unknown>);
  const text = sanitizeText(description, MAX_DESCRIPTION_LENGTH);
  if (text !== undefined && !Object.hasOwn(copy, "description"))
    copy["description"] = text;
  if (deprecated === true) copy["deprecated"] = true;
  return copy;
}

function toolDescription(
  operation: NormalizedOperation,
  summary: string | undefined,
): string {
  const detail = sanitizeText(operation.description, MAX_DESCRIPTION_LENGTH);
  const parts: string[] = [];
  if (operation.deprecated === true) parts.push("Deprecated.");
  if (summary !== undefined) parts.push(summary);
  if (detail !== undefined && detail !== summary) parts.push(detail);
  if (summary === undefined && detail === undefined)
    parts.push(`${operation.method} ${operation.pathTemplate}`);
  return (
    sanitizeText(parts.join("\n\n"), MAX_TOOL_DESCRIPTION_LENGTH) ??
    `${operation.method} ${operation.pathTemplate}`
  );
}

/**
 * Every other method may destroy something: also a read that the operator said
 * is a write (`access: write`), such as `GET /delete?id=1`, and one from
 * `additionalOperations`, of which nothing is known.
 */
const NOT_DESTRUCTIVE_METHODS: ReadonlySet<HttpMethod> = new Set<HttpMethod>([
  "POST",
  "OPTIONS",
  "TRACE",
]);
const IDEMPOTENT_WRITE_METHODS: ReadonlySet<HttpMethod> = new Set<HttpMethod>([
  "PUT",
  "DELETE",
]);

/** Hints derived from the HTTP method. Policy, not these, decides what runs. */
function annotations(
  method: HttpMethod,
  isWrite: boolean,
  title: string | undefined,
): ToolAnnotations {
  return Object.freeze({
    ...(title === undefined ? {} : { title }),
    readOnlyHint: !isWrite,
    destructiveHint: isWrite && !NOT_DESTRUCTIVE_METHODS.has(method),
    idempotentHint: !isWrite || IDEMPOTENT_WRITE_METHODS.has(method),
    openWorldHint: true,
  });
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Reflect.ownKeys(value))
      deepFreeze((value as Record<PropertyKey, unknown>)[key]);
  }
  return value;
}
