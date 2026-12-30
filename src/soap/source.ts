// The catalog source for a SOAP service (specs/302-soap-snapshot): the
// snapshot of its WSDL, checked against its pin, and the operations of one
// port. It reads one local file and makes no request.
import { CatalogError } from "../catalog/index.js";
import type { OperationPolicy, SoapUpstreamSettings } from "../config/index.js";
import {
  DEFAULT_MAX_DOCUMENT_BYTES,
  readBoundedBytes,
} from "../openapi/parse.js";
import { quote } from "../openapi/sanitize.js";
import { sha256Hex } from "../openapi/source.js";
import {
  OpenApiLoadError,
  type ApiDescription,
  type ApiDescriptionSource,
  type LoadWarning,
  type SoapOperation,
} from "../openapi/types.js";
import type { PathStep } from "../response/index.js";
import { canMatch } from "./answer-shape.js";
import { parseSnapshot, snapshotLimit, WsdlError } from "./snapshot.js";
import {
  readWsdl,
  unusableMessage,
  type SoapMessages,
  type UsableSoapOperation,
  type WsdlService,
} from "./wsdl.js";

/** The description format of a SOAP configuration, as shown to an operator. */
export const SOAP_DESCRIPTION_FORMAT = "WSDL 1.1";

type Entries = ReadonlyMap<string, Pick<OperationPolicy, "access">>;

/** Most parts one warning names. */
const MAX_NAMED = 20;

// Beside the operation and not in it: the operation is part of the library's
// interface, and what its messages are made of is not.
const messages = new WeakMap<SoapOperation, SoapMessages>();

/** What an operation sends and gets; undefined for one not made here. */
export const messagesOf = (
  operation: SoapOperation,
): SoapMessages | undefined => messages.get(operation);

/** Whether a path of its `response` section can match in its answer. */
export function answerCanMatch(
  operation: SoapOperation,
  steps: readonly PathStep[],
): boolean {
  const answer = messagesOf(operation)?.answer;
  return answer === undefined || canMatch(answer, steps);
}

/** An operation, for its entry: a write unless that says `access: read`. */
export function soapOperation(
  operation: UsableSoapOperation,
  soapVersion: WsdlService["version"],
  access: OperationPolicy["access"],
): SoapOperation {
  const made: SoapOperation = Object.freeze({
    kind: "soap",
    operationId: operation.name,
    ...(operation.doc !== undefined && { description: operation.doc }),
    soapVersion,
    action: operation.action,
    element: Object.freeze({ ...operation.element }),
    inputSchema: operation.inputSchema,
    isWrite: access !== "read",
  });
  messages.set(made, operation.messages);
  return made;
}

const some = (names: readonly string[], separator = ", ") =>
  names.slice(0, MAX_NAMED).join(separator) +
  (names.length > MAX_NAMED
    ? `${separator}and ${names.length - MAX_NAMED} more`
    : "");

/** What the operator should know of an operation that is listed. */
function operationWarnings(
  { name, notes, headers: asked }: UsableSoapOperation,
  usernameToken: boolean,
): LoadWarning[] {
  // The one header this server can write.
  const headers = asked.filter((h) => !(usernameToken && h.security));
  const the = `the SOAP operation ${quote(name)}`;
  return [
    ...(notes.leftOut.length > 0
      ? [
          {
            code: "soap-part-left-out" as const,
            message: `${the} is offered without these optional parts: ${some(notes.leftOut, "; ")}`,
          },
        ]
      : []),
    ...(notes.noNull.length > 0
      ? [
          {
            code: "soap-null-not-offered" as const,
            message: `${the} takes no null for ${some(notes.noNull)}, although the schema allows nil there`,
          },
        ]
      : []),
    ...(notes.asThemselves.length > 0
      ? [
          {
            code: "soap-derived-types" as const,
            message: `${the} offers ${some(notes.asThemselves)} as they are: the schema has others that can stand in their place, which the agent cannot send`,
          },
        ]
      : []),
    ...(notes.withoutDocumentation
      ? [
          {
            code: "soap-documentation-left-out" as const,
            message: `${the} is offered without the WSDL's text about its fields, which made its input schema too large`,
          },
        ]
      : []),
    ...(headers.length > 0
      ? [
          {
            code: "soap-header-not-sent" as const,
            message: `${the} asks for the SOAP header${headers.length === 1 ? "" : "s"} ${some(headers.map((h) => quote(h.name)))}, which will not be sent`,
          },
        ]
      : []),
  ];
}

const sameAddress = (a: string, b: string): boolean => {
  try {
    return new URL(a).href === new URL(b).href;
  } catch {
    return a === b;
  }
};

/**
 * The description a WSDL gives for a configuration's entries. A listed
 * operation that cannot be used is a `CatalogError` that names the rule; one
 * that is not listed is a warning. `usernameToken`: a WS-Security header is
 * sent.
 */
export function describeSoap(
  url: string,
  service: WsdlService,
  entries: Entries,
  usernameToken = false,
): ApiDescription<SoapOperation> {
  const issues = service.unusable
    .filter(({ name }) => entries.has(name))
    .map(unusableMessage);
  if (issues.length > 0) throw new CatalogError(issues);
  const warnings: LoadWarning[] = [
    ...(service.address !== undefined && !sameAddress(service.address, url)
      ? [
          {
            code: "soap-address-differs" as const,
            message: `the WSDL gives the address ${quote(service.address)}; calls go to api.soap.url, ${url}`,
          },
        ]
      : []),
    ...(service.policies.length > 0
      ? [
          {
            code: "soap-policy" as const,
            message: `a policy of the WSDL asks for ${service.policies.join(" and ")}, which is not supported, so the service will probably refuse calls`,
          },
        ]
      : []),
    ...service.operations
      .filter(({ name }) => entries.has(name))
      .flatMap((operation) => operationWarnings(operation, usernameToken)),
    ...service.unusable.map((operation) => ({
      code: "unusable-soap-operation" as const,
      message: unusableMessage(operation),
    })),
  ];
  return {
    format: SOAP_DESCRIPTION_FORMAT,
    title: `SOAP service ${service.title}`,
    version: "",
    operations: service.operations.map((operation) =>
      soapOperation(
        operation,
        service.version,
        entries.get(operation.name)?.access,
      ),
    ),
    warnings,
  };
}

export interface SoapSourceOptions {
  /** The allowlist: whether an operation is a read is said by its entry. */
  readonly operations: Entries;
  /** Whether the credential is a WS-Security username token. */
  readonly usernameToken?: boolean;
  /** Reject files larger than this together. Defaults to 5 MiB. */
  readonly maxBytes?: number;
}

/** Gives the operations of a SOAP service from the pinned snapshot of its WSDL. */
export class SoapSource implements ApiDescriptionSource {
  constructor(
    private readonly settings: SoapUpstreamSettings,
    private readonly options: SoapSourceOptions,
  ) {}

  async load(): Promise<ApiDescription<SoapOperation>> {
    const { url, wsdl, sha256, port } = this.settings;
    const maxBytes = this.options.maxBytes ?? DEFAULT_MAX_DOCUMENT_BYTES;
    let bytes: Uint8Array;
    try {
      bytes = await readBoundedBytes(wsdl, snapshotLimit(maxBytes));
    } catch (error) {
      if (!(error instanceof OpenApiLoadError)) throw error;
      // The reader's messages name the file it usually reads.
      throw new OpenApiLoadError(
        error.code,
        error.message.replace("OpenAPI document", "WSDL snapshot"),
      );
    }
    const actual = sha256Hex(bytes);
    if (actual !== sha256.toLowerCase())
      throw new OpenApiLoadError(
        "hash-mismatch",
        `${wsdl} does not match api.soap.sha256: expected ${sha256.toLowerCase()}, actual ${actual}. ` +
          "The file changed since it was pinned. Run 'instant-mcp refresh' to see what the service's WSDL is now, and 'instant-mcp refresh --write' to pin it.",
      );
    let service: WsdlService;
    try {
      service = readWsdl(parseSnapshot(bytes, maxBytes), port);
    } catch (error) {
      if (!(error instanceof WsdlError)) throw error;
      throw new OpenApiLoadError(
        "invalid-document",
        `${wsdl} cannot be used: ${error.message}`,
      );
    }
    return describeSoap(
      url,
      service,
      this.options.operations,
      this.options.usernameToken,
    );
  }
}
