// The executor for operations of the `soap` kind (specs/271-soap-wsdl, "The
// call" and "The answer"; specs/303-soap-calls): one `POST` to
// `api.soap.url` with an envelope whose every name comes from the pinned
// snapshot, and the answer as JSON or as a fault.
import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import { readVersion } from "../cli/version.js";
import type { HttpSettings, ResponseOptions } from "../config/index.js";
import { ArgumentError } from "../executor/argument-error.js";
import {
  describeErrors,
  MAX_RECURSIVE_ARGUMENT_DEPTH,
  nestsDeeperThan,
} from "../executor/arguments.js";
import type { CallLimiter } from "../executor/call-limit.js";
import { noopLogger } from "../executor/defaults.js";
import {
  DEFAULT_MAX_REDIRECTS,
  exchange,
  postRedirect,
  withClock,
} from "../executor/exchange.js";
import { setOwn } from "../executor/own.js";
import { NodeHttpClient } from "../executor/node-http-client.js";
import {
  encodedForms,
  errorResult,
  redact,
  redactPath,
  redactXml,
  renderResponse,
  type ExecutorErrorCode,
  type OperationResult,
} from "../executor/result.js";
import { escapeXml } from "../executor/xml.js";
import type {
  AppliedCredential,
  CredentialProvider,
  ExecuteOptions,
  ExecutionLogEntry,
  ExecutionLogger,
  HttpClient,
  HttpResponse,
} from "../executor/types.js";
import type { SoapOperation } from "../openapi/index.js";
import { quote, sanitizeLine } from "../openapi/sanitize.js";
import { ResponseShaper, shapingNote } from "../response/index.js";
import { collectStoreReads } from "../store/index.js";
import { decodeXml } from "../xml/decode.js";
import {
  readAnswer,
  type EnvelopeProblem,
  type SoapAnswer,
  type SoapFault,
} from "./answer.js";
import { writeBody, writeEnvelope } from "./envelope.js";
import { SoapHeaderError } from "./headers.js";
import { messagesOf } from "./source.js";
import { writeUsernameToken } from "./username-token.js";
import type { SoapMessages } from "./wsdl.js";

/** The line added to an error of a write that reached the service. */
export const WRITE_MAY_HAVE_RUN =
  "This operation is a write: it may have taken effect. Check before calling it again.";

/** The result of an operation that has no answer. */
export const ACCEPTED =
  "The service accepted the request. This operation has no answer.";

export interface SoapExecutorOptions {
  /** `api.soap.url`: the one address requests go to. */
  readonly url: string;
  readonly http: HttpSettings;
  /** The `response` section of each operation that has one, by operationId. */
  readonly responses?: ReadonlyMap<string, ResponseOptions>;
  /** The limit of `http.maxCallsPerMinute`. Default: none. */
  readonly callLimiter?: CallLimiter;
  /** Default: {@link NodeHttpClient} honoring `http.allowPrivateNetwork`. */
  readonly httpClient?: HttpClient;
  /** Where the upstream credential comes from. Absent: none is sent. */
  readonly credentialProvider?: CredentialProvider;
  /** Default: no logging. */
  readonly logger?: ExecutionLogger;
  readonly maxRedirects?: number;
}

type LogEntry = Omit<
  ExecutionLogEntry,
  "operationId" | "durationMs" | "method"
>;

const PROBLEMS: Readonly<Record<EnvelopeProblem, string>> = {
  doctype: "it has a DOCTYPE, which is refused",
  "too-deep": "its elements are nested too deeply",
  "not-well-formed": "it is not well-formed XML",
  "not-an-envelope": "it is not a SOAP envelope",
  "other-version":
    "it is an envelope of the other version of SOAP; api.soap.port chooses the version",
  "no-body": "its envelope has no body",
  "empty-body": "the body of its envelope is empty",
  "other-element":
    "its body has another element than the WSDL says; instant-mcp refresh shows whether the WSDL changed",
};

/** The headers that say what the body is, which differ by version. */
function soapHeaders({
  soapVersion,
  action,
}: SoapOperation): Record<string, string> {
  if (soapVersion === "1.1")
    return {
      "content-type": "text/xml; charset=utf-8",
      // Sent also when empty: SOAP 1.1 asks for it.
      soapaction: `"${action}"`,
    };
  // In a quoted parameter a backslash would hide what follows it.
  const parameter = action.replaceAll("\\", "\\\\");
  return {
    "content-type": `application/soap+xml; charset=utf-8${action === "" ? "" : `; action="${parameter}"`}`,
  };
}

/**
 * A copy of a value read from XML with `clean` applied to every string, the
 * names of members included. It comes before `JSON.stringify`: a string can
 * hold a piece of XML, and a secret written partly with XML references and
 * partly with JSON escapes has none of the forms that are looked for.
 */
function cleanStrings(
  value: unknown,
  clean: (text: string) => string,
): unknown {
  if (typeof value === "string") return clean(value);
  if (Array.isArray(value)) return value.map((v) => cleanStrings(v, clean));
  if (typeof value !== "object" || value === null) return value;
  const out: Record<string, unknown> = {};
  for (const [name, inner] of Object.entries(value))
    setOwn(out, clean(name), cleanStrings(inner, clean));
  return out;
}

/**
 * Each secret as a JSON string whose quotes are written as something else,
 * such as `&quot;`: how XML inside a JSON body has it, once its references
 * are read.
 */
const xmlInJson = (secrets: readonly string[]): string[] =>
  secrets.map((secret) =>
    secret
      .split('"')
      .map((part) => JSON.stringify(part).slice(1, -1))
      .join('"'),
  );

function faultText(
  { code, reason, detail }: SoapFault,
  clean: (text: string) => string,
): string {
  const shown = cleanStrings(detail, clean);
  return [
    ...(code !== undefined ? [`Code: ${code}`] : []),
    `Reason: ${reason ?? "(none given)"}`,
    ...(shown !== undefined
      ? [
          `Detail: ${typeof shown === "string" ? shown : JSON.stringify(shown, null, 2)}`,
        ]
      : []),
  ].join("\n");
}

/** Read the bytes of an answer as an envelope, or say why they are not one. */
function readEnvelope(
  response: HttpResponse,
  operation: SoapOperation,
  messages: SoapMessages,
): SoapAnswer | { readonly why: string } {
  const type = response.headers["content-type"] ?? "";
  if (/^\s*multipart\//i.test(type))
    return { why: "it has attachments (MIME), which are not supported" };
  const { text, problem } = decodeXml(response.body, type);
  if (problem === "unknown-character-set")
    return { why: "its character set is not known" };
  if (problem !== undefined)
    return { why: "it has bytes that are not valid in its character set" };
  return readAnswer(text, operation.soapVersion, messages.answer);
}

/**
 * Runs one allowlisted SOAP operation as one `POST` to the configured
 * address. Policy is checked by the caller before {@link
 * SoapExecutor.execute}. The arguments are checked against the operation's
 * input schema and the limits it cannot carry, and are only ever the text of
 * elements and attributes.
 */
export class SoapExecutor {
  readonly #endpoint: URL;
  readonly #options: SoapExecutorOptions;
  readonly #httpClient: HttpClient;
  readonly #logger: ExecutionLogger;
  readonly #userAgent = `instant-mcp/${readVersion()}`;
  readonly #shapers = new Map<string, ResponseShaper>();
  readonly #validators = new WeakMap<SoapOperation, ValidateFunction | Error>();

  constructor(options: SoapExecutorOptions) {
    this.#endpoint = new URL(options.url);
    this.#options = options;
    this.#httpClient =
      options.httpClient ??
      new NodeHttpClient({
        allowPrivateNetwork: options.http.allowPrivateNetwork,
      });
    this.#logger = options.logger ?? noopLogger;
    for (const [operationId, response] of options.responses ?? []) {
      const shaper = new ResponseShaper(response);
      if (shaper.active) this.#shapers.set(operationId, shaper);
    }
  }

  execute(
    operation: SoapOperation,
    args: unknown,
    options: ExecuteOptions = {},
  ): Promise<OperationResult> {
    // Every credential value given or read from the store for this call is
    // redacted from the answer and the log, as for an API.
    const secrets: string[] = [];
    return collectStoreReads(
      (value) => secrets.push(value),
      () => this.#run(operation, args, options, secrets),
    );
  }

  async #run(
    operation: SoapOperation,
    args: unknown,
    options: ExecuteOptions,
    secrets: string[],
  ): Promise<OperationResult> {
    const { operationId } = operation;
    const started = Date.now();
    const log = (entry: LogEntry) =>
      this.#logger.log({
        operationId,
        method: "POST",
        durationMs: Date.now() - started,
        ...entry,
        ...(entry.path !== undefined && {
          path: redactPath(entry.path, secrets),
        }),
      });
    const reject = (
      code: ExecutorErrorCode,
      message: string,
      path?: string,
    ) => {
      log({
        ...(path !== undefined && { path }),
        outcome:
          code === "invalid-arguments" || code === "call-limit"
            ? "rejected"
            : "failed",
        errorCode: code,
      });
      return errorResult(code, message);
    };

    const messages = messagesOf(operation);
    if (messages === undefined)
      return reject(
        "request-rejected",
        `the SOAP operation ${quote(operationId)} was not read from a WSDL, so nothing says how to write its request`,
      );
    let content: string;
    try {
      content = writeBody(
        messages.request,
        this.#checked(operation, args ?? {}),
      );
    } catch (error) {
      if (!(error instanceof ArgumentError)) throw error;
      return reject("invalid-arguments", error.message);
    }

    // Written for each request: a username token is never sent twice.
    const body = ({
      usernameToken,
      soapHeaders = {},
    }: AppliedCredential): Uint8Array => {
      let header = "";
      if (usernameToken !== undefined) {
        const token = writeUsernameToken(usernameToken);
        secrets.push(...token.secrets);
        header = token.header;
      }
      for (const block of messages.headers) {
        const written = block.write(soapHeaders);
        secrets.push(...written.secrets);
        header += written.xml;
      }
      return new TextEncoder().encode(
        writeEnvelope(operation.soapVersion, content, header),
      );
    };

    const sending = exchange({
      request: {
        method: "POST",
        url: this.#endpoint,
        headers: { "user-agent": this.#userAgent, ...soapHeaders(operation) },
        body,
      },
      http: this.#options.http,
      httpClient: this.#httpClient,
      credentialProvider: this.#options.credentialProvider,
      callLimiter: this.#options.callLimiter,
      maxRedirects: this.#options.maxRedirects ?? DEFAULT_MAX_REDIRECTS,
      context:
        options.subject === undefined ? {} : { subject: options.subject },
      signal: options.signal,
      secrets,
      // Only the operator's entry makes a read, and a write is never sent
      // twice.
      isWrite: operation.isWrite !== false,
      redirect: (status, method, _from, to) =>
        postRedirect(
          this.#endpoint,
          status,
          method,
          to,
          "the SOAP service",
          "api.soap.url",
        ),
      reject,
    });
    let exchanged: Awaited<typeof sending>;
    try {
      exchanged = await sending;
    } catch (error) {
      // Thrown while a request was written, so that one was not sent.
      if (!(error instanceof SoapHeaderError)) throw error;
      return reject(
        "credential-unavailable",
        `the upstream credential cannot be sent (${error.message})`,
      );
    }
    if ("refused" in exchanged) return exchanged.refused;
    return withClock(
      this.#answer(
        operation,
        messages,
        exchanged.response,
        exchanged.url,
        secrets,
        log,
      ),
      exchanged,
    );
  }

  /** The arguments, when they fit the input schema. */
  #checked(
    operation: SoapOperation,
    args: unknown,
  ): Readonly<Record<string, unknown>> {
    const validate = this.#validatorFor(operation);
    if (validate instanceof Error)
      throw new ArgumentError(
        `the input schema for ${quote(operation.operationId)} could not be compiled`,
      );
    // A schema that contains itself follows the arguments to any depth.
    if (nestsDeeperThan(args, MAX_RECURSIVE_ARGUMENT_DEPTH))
      throw new ArgumentError(
        `invalid arguments: they nest deeper than ${MAX_RECURSIVE_ARGUMENT_DEPTH} levels`,
      );
    if (!validate(args))
      throw new ArgumentError(describeErrors(validate.errors ?? []));
    return args as Readonly<Record<string, unknown>>;
  }

  /** The result for the service's answer, and its one log line. */
  #answer(
    operation: SoapOperation,
    messages: SoapMessages,
    response: HttpResponse,
    url: URL,
    secrets: readonly string[],
    log: (entry: LogEntry) => void,
  ): OperationResult {
    const { maxResponseBytes } = this.#options.http;
    const forms = [
      ...encodedForms(secrets),
      ...xmlInJson(secrets),
      // As the envelope had them: a page can quote the request as its text.
      ...secrets.map(escapeXml),
    ];
    // Also as XML writes them: a value can hold a piece of XML as its text.
    const clean = (text: string) => redactXml(text, forms);
    const sizes = {
      path: url.pathname,
      status: response.status,
      responseBytes: response.body.byteLength,
      truncated: response.truncated,
    };
    const failed = (code: ExecutorErrorCode, message: string, more = "") => {
      log({ ...sizes, outcome: "failed", errorCode: code });
      const lines = [
        message,
        ...(operation.isWrite !== false ? [WRITE_MAY_HAVE_RUN] : []),
      ];
      return errorResult(code, `${lines.join("\n")}${more}`);
    };

    // Not cut: a fault could be in the part that is missing.
    if (response.truncated)
      return failed(
        "response-too-large",
        `the SOAP service's answer is larger than http.maxResponseBytes (${maxResponseBytes} bytes), so it is not shown: half of it could not show whether it held a fault. Ask for less, or raise the limit`,
      );

    const statusText = response.statusText
      ? redact(sanitizeLine(response.statusText, 100) ?? "", forms)
      : undefined;
    const succeeded = (
      body: string,
      contentType?: string,
      returnedBytes?: number,
    ): OperationResult => {
      log({
        ...sizes,
        outcome: "ok",
        ...(returnedBytes !== undefined && { returnedBytes }),
      });
      return {
        ok: true,
        status: response.status,
        ...(statusText !== undefined && { statusText }),
        ...(contentType !== undefined && { contentType }),
        body,
        truncated: false,
      };
    };

    const ok = response.status >= 200 && response.status < 300;
    const isEmpty = response.body.byteLength === 0;
    if (ok && isEmpty && messages.answer === undefined)
      return succeeded(ACCEPTED);
    const answer = isEmpty
      ? { why: "it is empty" }
      : readEnvelope(response, operation, messages);

    // A fault is one whatever the status says.
    if ("fault" in answer)
      return failed(
        "soap-fault",
        "the SOAP service answered with a fault",
        `\n\n${clean(faultText(answer.fault, clean))}`,
      );
    if (!ok) {
      // As for an API: the status, and what the service said, unshaped.
      const { result } = renderResponse(response, maxResponseBytes, forms);
      log({ ...sizes, outcome: "http-error" });
      return { ...result, body: clean(result.body) };
    }
    if ("why" in answer || "problem" in answer)
      return failed(
        "invalid-response",
        `the answer to ${quote(operation.operationId)} cannot be read: ${"why" in answer ? answer.why : PROBLEMS[answer.problem]}`,
      );
    if ("accepted" in answer) return succeeded(ACCEPTED);

    const text = clean(JSON.stringify(cleanStrings(answer.value, clean)));
    const shaper = this.#shapers.get(operation.operationId);
    if (shaper === undefined) return succeeded(text, "application/json");
    const shaped = shaper.shape(text, clean);
    // Compared with the JSON, not the XML: the note says what was left out.
    const size = new TextEncoder().encode(text).byteLength;
    const note = shapingNote(shaped, size, shaper.maxBytes);
    return succeeded(
      note === undefined ? shaped.text : `${shaped.text}\n\n${note}`,
      "application/json",
      shaped.bytes,
    );
  }

  #validatorFor(operation: SoapOperation): ValidateFunction | Error {
    let entry = this.#validators.get(operation);
    if (entry === undefined) {
      try {
        // One validator for each schema, which loads nothing to resolve a
        // reference: the schema's `$defs` are its own.
        entry = new Ajv2020({
          strict: false,
          allErrors: true,
          validateFormats: false,
          addUsedSchema: false,
          logger: false,
        }).compile(operation.inputSchema);
      } catch (error) {
        entry = error instanceof Error ? error : new Error(String(error));
      }
      this.#validators.set(operation, entry);
    }
    return entry;
  }
}
