import { z } from "zod";
import {
  MAX_TOOL_NAME_LENGTH,
  TOOL_NAME_PATTERN,
} from "../catalog/tool-name.js";
import {
  DEFAULT_MAX_DOCUMENT_BYTES,
  MAX_DOCUMENT_BYTES_LIMIT,
} from "../openapi/parse.js";
import {
  isPartType,
  isTextAnswerType,
  isTypeRange,
} from "../openapi/media-type.js";
import { sameCookieName, sameQueryName } from "../openapi/query-name.js";
import { readText } from "../described/reference.js";
import { isXmlText } from "../openapi/xml-text.js";
import { MAX_DESCRIPTION_LENGTH, sanitizeText } from "../openapi/sanitize.js";
import { unlistedHeaderProblem } from "./response-header.js";
import { SECRET_NAME_PATTERN } from "../keychain/types.js";
import {
  readSigningKey,
  SIGNING_ALGORITHMS,
  type SigningAlgorithm,
} from "../executor/private-key.js";
import {
  MAX_PATH_LENGTH,
  parsePath,
  type ResponseOptions,
} from "../response/index.js";

export { DEFAULT_MAX_DOCUMENT_BYTES, MAX_DOCUMENT_BYTES_LIMIT };

/** The only configuration schema version this runtime understands. */
export const CONFIG_VERSION = 1;

export const DEFAULT_TIMEOUT_MS = 30_000;
export const MAX_TIMEOUT_MS = 300_000;
export const DEFAULT_MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
export const MAX_RESPONSE_BYTES_LIMIT = 100 * 1024 * 1024;
/** `http.maxUploadBytes` when it is absent. A file passes through the agent's context. */
export const DEFAULT_MAX_UPLOAD_BYTES = 1024 * 1024;
export const MAX_UPLOAD_BYTES_LIMIT = 100 * 1024 * 1024;
/** The highest `http.maxCallsPerMinute`. */
const MAX_CALLS_PER_MINUTE_LIMIT = 10_000;

const ENV_VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
// RFC 9110 token characters.
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
// Headers the HTTP client owns; a credential must not replace them.
const RESERVED_HEADERS = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "upgrade",
  "te",
  "trailer",
  "keep-alive",
  "proxy-authorization",
  "cookie",
]);
// Headers `api.headers` must not set besides those: Instant MCP sends its own
// value, or reads the answer in the one form it asked for.
const OWN_HEADERS = new Set([
  "accept",
  "accept-encoding",
  "content-type",
  "expect",
  "user-agent",
]);
// Visible ASCII with spaces and tabs inside, and not at either end.
const FIXED_HEADER_VALUE = /^[\x21-\x7e]([\t\x20-\x7e]*[\x21-\x7e])?$/;
const MAX_HEADER_NAME_LENGTH = 128;
// RFC 9110, section 12.5.1: media ranges with their parameters, and a comma
// between two. Without empty list members, which some servers refuse.
const ACCEPT_VALUE = (() => {
  const token = "[!#$%&'*+.^_`|~0-9A-Za-z\\-]+";
  const parameter = `[\\t ]*;[\\t ]*${token}=(?:${token}|"[\\t !#-\\[\\]-~]*")`;
  const range = `${token}/${token}(?:${parameter})*`;
  return new RegExp(`^${range}(?:[\\t ]*,[\\t ]*${range})*$`);
})();
const URL_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//;

/** True when `credentials.env` accepts this name. */
export function isEnvVarName(value: string): boolean {
  return ENV_VAR_NAME.test(value);
}

/** True when `credentials.header` accepts this name. */
export function isCredentialHeaderName(value: string): boolean {
  return HEADER_NAME.test(value) && !RESERVED_HEADERS.has(value.toLowerCase());
}

// Custom messages below never echo the offending value: a misplaced secret
// must not reach an error message or a log.
//
// The JSON Schema in schema/ is generated from these definitions (see
// json-schema.ts). `.describe()` gives a field the text an editor shows, and
// `.meta()` states, in JSON Schema keywords, a rule that is written here as a
// function. After changing a rule or a description, run `npm run schema`.

const openapiPath = z
  .string({ error: "must be a string path to a local OpenAPI document" })
  .min(1, { error: "must not be empty" })
  .refine((v) => !URL_SCHEME.test(v), {
    error: "must be a local file path, not a URL",
  })
  .meta({ not: { pattern: URL_SCHEME.source } });

/** Validates an upstream origin and returns it normalized (no trailing slash). */
const baseUrl = z
  .string({ error: "must be an http(s) URL string" })
  .transform((value, ctx) => {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      ctx.addIssue({ code: "custom", message: "must be an absolute URL" });
      return z.NEVER;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      ctx.addIssue({ code: "custom", message: "must use http or https" });
      return z.NEVER;
    }
    if (url.username !== "" || url.password !== "") {
      ctx.addIssue({
        code: "custom",
        message:
          "must not contain credentials; use the credentials section instead",
      });
      return z.NEVER;
    }
    if (url.search !== "" || value.includes("?")) {
      ctx.addIssue({ code: "custom", message: "must not contain a query" });
      return z.NEVER;
    }
    if (url.hash !== "" || value.includes("#")) {
      ctx.addIssue({ code: "custom", message: "must not contain a fragment" });
      return z.NEVER;
    }
    const path = url.pathname.replace(/\/+$/, "");
    return `${url.origin}${path}`;
  });

/** Where the local OpenAPI document was downloaded from. Stored as written by `new URL`. */
const sourceUrl = z
  .string({ error: "must be an http(s) URL string" })
  .transform((value, ctx) => {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      ctx.addIssue({ code: "custom", message: "must be an absolute URL" });
      return z.NEVER;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      ctx.addIssue({ code: "custom", message: "must use http or https" });
      return z.NEVER;
    }
    if (url.username !== "" || url.password !== "") {
      ctx.addIssue({ code: "custom", message: "must not contain credentials" });
      return z.NEVER;
    }
    if (url.hash !== "" || value.includes("#")) {
      ctx.addIssue({ code: "custom", message: "must not contain a fragment" });
      return z.NEVER;
    }
    return url.href;
  });

const sha256 = z
  .string({ error: "must be a SHA-256 hash: 64 hexadecimal characters" })
  .regex(/^[0-9a-fA-F]{64}$/, {
    error: "must be a SHA-256 hash: 64 hexadecimal characters",
  })
  .transform((v) => v.toLowerCase());

const apiSource = z.strictObject(
  {
    url: sourceUrl.describe(
      "The http or https URL the document was downloaded from. No user info or fragment. Only 'instant-mcp refresh' contacts it; serve and validate never do.",
    ),
    sha256: sha256
      .optional()
      .describe(
        "SHA-256 of the local document, as 64 hexadecimal characters. When set, serve and validate stop if the file at api.openapi has a different hash.",
      ),
  },
  { error: "must be a mapping with url and, optionally, sha256" },
);

/** Default of `api.mcp.verifySeconds`. */
export const DEFAULT_VERIFY_SECONDS = 300;
/** Largest `api.mcp.verifySeconds`. */
export const MAX_VERIFY_SECONDS = 3600;

/**
 * The address of an MCP server. The rule is the one the upstream client
 * applies (`parseUpstreamUrl`), without the part that depends on
 * `http.allowPrivateNetwork`, which the loader checks. Kept as written.
 */
const mcpUrl = z
  .string({ error: "must be an https URL string" })
  .superRefine((value, ctx) => {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      ctx.addIssue({ code: "custom", message: "must be an absolute URL" });
      return;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:")
      ctx.addIssue({ code: "custom", message: "must use https" });
    else if (url.username !== "" || url.password !== "")
      ctx.addIssue({
        code: "custom",
        message:
          "must not contain credentials; use the credentials section instead",
      });
    else if (value.includes("?"))
      ctx.addIssue({ code: "custom", message: "must not contain a query" });
    else if (value.includes("#"))
      ctx.addIssue({ code: "custom", message: "must not contain a fragment" });
  });

const snapshotPath = z
  .string({ error: "must be a string path to a local file" })
  .min(1, { error: "must not be empty" })
  .refine((v) => !URL_SCHEME.test(v), {
    error: "must be a local file path, not a URL",
  })
  .meta({ not: { pattern: URL_SCHEME.source } });

const apiMcp = z.strictObject(
  {
    url: mcpUrl.describe(
      "The MCP server's address, over Streamable HTTP: the only address requests go to. https, with an optional port and path; no user info, query, or fragment. Plain http only with http.allowPrivateNetwork: true.",
    ),
    tools: snapshotPath.describe(
      "Path to the snapshot: the server's tool definitions as they were when init or 'refresh --write' wrote the file. A relative path resolves from the directory of the configuration file. serve and validate read it and contact nothing.",
    ),
    sha256: sha256.describe(
      "The pin: SHA-256 of the snapshot file, as 64 hexadecimal characters. Required. serve and validate stop if the file has a different hash.",
    ),
    verifySeconds: z
      .number({ error: "must be a number" })
      .int({ error: "must be an integer" })
      .min(0, { error: "must be 0 or more" })
      .max(MAX_VERIFY_SECONDS, {
        error: `must be at most ${MAX_VERIFY_SECONDS} seconds`,
      })
      .optional()
      .default(DEFAULT_VERIFY_SECONDS)
      .describe(
        `How old, in seconds, the comparison of a tool's definition on the server with the pinned one may be when the tool is called. 0 compares before every call. Default ${DEFAULT_VERIFY_SECONDS}.`,
      ),
  },
  { error: "must be a mapping with url, tools and sha256" },
);

/**
 * The address of a GraphQL endpoint: the same rule as an MCP server's, which
 * the loader completes with `http.allowPrivateNetwork`. Kept as written.
 */
const graphqlUrl = mcpUrl;

const apiGraphql = z.strictObject(
  {
    url: graphqlUrl.describe(
      "The GraphQL endpoint: the only address requests go to. https, with an optional port and path; no user info, query, or fragment. Plain http only with http.allowPrivateNetwork: true. init and refresh send it the introspection query, with the credential, unless schemaUrl is set.",
    ),
    schema: snapshotPath.describe(
      "Path to the snapshot of the schema, as SDL sorted by name, written by init and 'refresh --write'. A relative path resolves from the directory of the configuration file. serve and validate read it and contact nothing.",
    ),
    sha256: sha256.describe(
      "The pin: SHA-256 of the schema snapshot, as 64 hexadecimal characters. Required. serve and validate stop if the file has a different hash.",
    ),
    documents: snapshotPath.describe(
      "Path to your GraphQL document: the named queries and mutations that can be listed under operations, and the fragments they use. It is your own file: it is not pinned and refresh never writes it. Each operation is checked against the snapshot when the configuration is loaded.",
    ),
    schemaUrl: sourceUrl
      .optional()
      .describe(
        "Where a published copy of the schema (SDL or an introspection result in JSON) is downloaded from by init and refresh, without a credential, in place of introspecting url. For a server that publishes one, or that has introspection switched off.",
      ),
  },
  { error: "must be a mapping with url, schema, sha256 and documents" },
);

/** Most origins in `api.soap.importOrigins`. */
export const MAX_IMPORT_ORIGINS = 50;

/**
 * The address of a SOAP service. Used exactly as written: some end in `/`,
 * and some have a query, so neither is refused or removed.
 */
const soapUrl = z
  .string({ error: "must be an https URL string" })
  .superRefine((value, ctx) => {
    const message = soapUrlProblem(value);
    if (message !== undefined) ctx.addIssue({ code: "custom", message });
  });

/**
 * What is wrong with the address of a SOAP service, but for plain `http`,
 * which depends on `http.allowPrivateNetwork`.
 */
export function soapUrlProblem(value: string): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "must be an absolute URL";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    return "must use https";
  if (url.username !== "" || url.password !== "")
    return "must not contain credentials; use the credentials section instead";
  if (value.includes("#")) return "must not contain a fragment";
  return undefined;
}

/** An origin as `URL.origin` writes it; undefined when the text is not only that. */
export function importOrigin(value: string): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  return (url.protocol === "https:" || url.protocol === "http:") &&
    url.href === `${url.origin}/` &&
    !/[?#]/.test(value)
    ? url.origin
    : undefined;
}

const MAX_SOAP_HEADER_PATH_LENGTH = 512;
const SOAP_HEADER_PATH_PROBLEM =
  "must be the name of a SOAP header, or a path in it such as Credentials/Username, without prefixes and at most 512 characters";
/** Most values in `api.soap.headers`. */
export const MAX_SOAP_HEADERS = 50;

// Whether the WSDL has the element is known once the snapshot is read.
const soapHeaderPath = z
  .string({ error: "must be the name of a SOAP header, or a path in it" })
  .regex(/^[^\s/:{}@]+(?:\/[^\s/:{}@]+)*$/, {
    error: SOAP_HEADER_PATH_PROBLEM,
  })
  .max(MAX_SOAP_HEADER_PATH_LENGTH, { error: SOAP_HEADER_PATH_PROBLEM });

const soapHeaders = z
  .record(
    soapHeaderPath,
    z
      .string({ error: "must be a string; write a number or a date in quotes" })
      .min(1, { error: "must not be empty" })
      .max(2048, { error: "is too long" })
      .superRefine((value, ctx) => {
        const problem = wssValueProblem(value);
        if (problem !== undefined)
          ctx.addIssue({ code: "custom", message: problem });
      })
      .describe(
        "The value of the element named by the key. It is not a secret: use credentials.type: soap-header for one.",
      ),
    {
      error: (issue) =>
        issue.code === "invalid_key"
          ? SOAP_HEADER_PATH_PROBLEM
          : "must be a mapping of SOAP header names to strings",
    },
  )
  .refine((v) => Object.keys(v).length <= MAX_SOAP_HEADERS, {
    error: `must not have more than ${MAX_SOAP_HEADERS} entries`,
  })
  .meta({ maxProperties: MAX_SOAP_HEADERS });

const apiSoap = z.strictObject(
  {
    url: soapUrl.describe(
      "The SOAP service's address: the only address calls go to, used exactly as written, with its final '/' and its query. https; no user info or fragment. Plain http only with http.allowPrivateNetwork: true. The address in the WSDL has no effect.",
    ),
    wsdl: snapshotPath.describe(
      "Path to the snapshot: the WSDL and every file it loads, in one JSON file, written by init and 'refresh --write'. A relative path resolves from the directory of the configuration file. serve and validate read it and contact nothing.",
    ),
    sha256: sha256.describe(
      "The pin: SHA-256 of the snapshot file, as 64 hexadecimal characters. Required. serve and validate stop if the file has a different hash.",
    ),
    source: sourceUrl
      .optional()
      .describe(
        "The http or https URL the WSDL was downloaded from. Only 'instant-mcp refresh' contacts it, without a credential. Absent when the WSDL was a local file.",
      ),
    port: z
      .string({ error: "must be a string" })
      .min(1, { error: "must not be empty" })
      .optional()
      .describe(
        "The port of the WSDL to use, by its name, or as <service>/<port> when two services have one of that name. Without it: the only SOAP port or, when two differ only in the version of SOAP, the SOAP 1.1 one. The version of SOAP follows from the port.",
      ),
    importOrigins: z
      .array(
        z.string({ error: "must be a string" }).transform((value, ctx) => {
          const origin = importOrigin(value);
          if (origin !== undefined) return origin;
          ctx.addIssue({
            code: "custom",
            message:
              "must be an origin: https, a host and an optional port, and nothing after them",
          });
          return z.NEVER;
        }),
        { error: "must be a list of origins" },
      )
      .max(MAX_IMPORT_ORIGINS, {
        error: `must have at most ${MAX_IMPORT_ORIGINS} origins`,
      })
      .optional()
      .describe(
        "Origins, besides that of source, that refresh may download the files the WSDL loads from, such as https://schemas.example.com. A file at any other origin is not read, and the operations that need it cannot be used.",
      ),
    headers: soapHeaders
      .optional()
      .describe(
        "SOAP headers with a fixed value, for the operations whose binding in the WSDL asks for them. The key is the header's element, or a path to an element in it, such as RequesterCredentials/Credentials/Subject; the value is not a secret. The agent does not see them and cannot change them. A secret goes in credentials with type: soap-header.",
      ),
  },
  { error: "must be a mapping with url, wsdl and sha256" },
);

const positiveInt = (max: number, label: string) =>
  z
    .number({ error: "must be a number" })
    .int({ error: "must be an integer" })
    .positive({ error: "must be greater than 0" })
    .max(max, { error: `must be at most ${max} ${label}` });

/** Most paths in one `select` or `omit` list. */
export const MAX_RESPONSE_PATHS = 200;

// The message gives the rule and the position, never the path's text.
const responsePath = z
  .string({ error: "must be a path string" })
  .superRefine((value, ctx) => {
    const parsed = parsePath(value);
    if (!parsed.ok) ctx.addIssue({ code: "custom", message: parsed.problem });
  })
  .meta({ minLength: 1, maxLength: MAX_PATH_LENGTH });

const responsePaths = z
  .array(responsePath, { error: "must be a list of paths" })
  .min(1, { error: "must list at least one path" })
  .max(MAX_RESPONSE_PATHS, {
    error: `must list at most ${MAX_RESPONSE_PATHS} paths`,
  });

/** Most entries in `response.files`. */
export const MAX_FILE_TYPES = 50;

/** One media type without parameters, or `type/*`; never everything. */
const fileType = z
  .string({ error: "must be a media type" })
  .superRefine((value, ctx) => {
    if (value.includes(";") || !(isPartType(value) || isTypeRange(value)))
      ctx.addIssue({
        code: "custom",
        message:
          "must be one media type without parameters, such as application/pdf, or a range, such as image/*",
      });
    else if (value === "*/*")
      ctx.addIssue({
        code: "custom",
        message: "must not be */*: name the types that may be returned",
      });
    else if (isTextAnswerType(value))
      ctx.addIssue({
        code: "custom",
        message: "is a type of text, which is always returned as text",
      });
  })
  .meta({ minLength: 3, maxLength: 256 });

/** Most entries in `response.headers`. */
export const MAX_RESPONSE_HEADERS = 20;

const responseHeader = z
  .string({ error: "must be an HTTP header name" })
  .regex(HEADER_NAME, { error: "must be a valid HTTP header name" })
  .max(MAX_HEADER_NAME_LENGTH, { error: "is too long" })
  .superRefine((value, ctx) => {
    const problem = unlistedHeaderProblem(value);
    if (problem !== undefined)
      ctx.addIssue({ code: "custom", message: problem });
  });

const responseHeaders = z
  .array(responseHeader, { error: "must be a list of header names" })
  .min(1, { error: "must list at least one header" })
  .max(MAX_RESPONSE_HEADERS, {
    error: `must list at most ${MAX_RESPONSE_HEADERS} headers`,
  })
  .superRefine((names, ctx) => {
    const seen = new Set<string>();
    names.forEach((name, index) => {
      const lower = name.toLowerCase();
      if (seen.has(lower))
        ctx.addIssue({
          code: "custom",
          path: [index],
          message: "is given twice; header names do not differ by case",
        });
      seen.add(lower);
    });
  });

/** Most items `response.stream.maxItems` can ask for. */
export const MAX_STREAM_ITEMS = 100_000;

/** Longest name or text of the end of a stream, in characters. */
export const MAX_STREAM_END_LENGTH = 200;

// An item is compared without the space around it, so such a text would
// never be found.
const streamEnd = z
  .string({ error: "must be a string" })
  .min(1, { error: "must not be empty" })
  .max(MAX_STREAM_END_LENGTH, {
    error: `must be at most ${MAX_STREAM_END_LENGTH} characters`,
  })
  .refine((value) => value === value.trim() && !/[\r\n]/.test(value), {
    error: "must be one line, without space at its start or end",
  });

const responseStream = z.strictObject(
  {
    maxItems: positiveInt(MAX_STREAM_ITEMS, "items")
      .optional()
      .describe("Stop after this many items. Default: 1000."),
    maxMs: positiveInt(MAX_TIMEOUT_MS, "milliseconds")
      .optional()
      .describe(
        "Stop this many milliseconds after the response began. http.timeoutMs, which covers the whole call, applies as well. Default: http.timeoutMs alone.",
      ),
    endEvent: streamEnd
      .optional()
      .describe(
        "The name of the server-sent event that is the last one. Its data is returned as the last item.",
      ),
    endData: streamEnd
      .optional()
      .describe(
        "The text of the item that marks the end, such as [DONE]. It is not returned.",
      ),
  },
  { error: "must be a mapping with maxItems, maxMs, endEvent, or endData" },
);

/** What is returned of one operation's results. */
const operationResponse = z
  .strictObject(
    {
      select: responsePaths
        .optional()
        .describe(
          "Keep only these paths of a successful JSON response. A path is object keys joined by '.', with '[]' after a key for every element of an array: properties.periods[].name. A path that matches nothing is not an error.",
        ),
      omit: responsePaths
        .optional()
        .describe(
          "Drop these paths from a successful JSON response. Same path syntax as select. With both, select applies first.",
        ),
      maxBytes: positiveInt(MAX_RESPONSE_BYTES_LIMIT, "bytes")
        .optional()
        .describe(
          "Cut this operation's successful JSON result to its first maxBytes bytes, after select and omit.",
        ),
      xmlToJson: z
        .boolean({ error: "must be true or false" })
        .optional()
        .describe(
          "true turns a successful XML response into JSON, before select, omit and maxBytes. '[]' after an element's name in select or omit makes it an array also when there is one. An XML response that cannot be converted is returned as text with a note. Not with api.mcp or api.graphql. Default: false.",
        ),
      files: z
        .array(fileType, { error: "must be a list of media types" })
        .min(1, { error: "must list at least one media type" })
        .max(MAX_FILE_TYPES, {
          error: `must list at most ${MAX_FILE_TYPES} media types`,
        })
        .optional()
        .describe(
          "Return a successful response of one of these media types to the agent as a file: an image, audio or an embedded resource. A type such as application/pdf, or a range such as image/*. Without it, a file is replaced with a line that gives its size. A file stays in the agent's context. Not with api.mcp or api.graphql.",
        ),
      maxFileBytes: positiveInt(MAX_RESPONSE_BYTES_LIMIT, "bytes")
        .optional()
        .describe(
          "The largest file that files returns, counted as base64, which is a third larger than the file. A larger one is not returned, and never cut. http.maxResponseBytes applies as well. Default: 1048576 (1 MiB).",
        ),
      headers: responseHeaders
        .optional()
        .describe(
          "Return these headers of a response to the agent, of an error response too: Link, Location, Retry-After, or the header an API puts its cursor in. By default only Content-Type is returned. Nothing in a header is followed. Set-Cookie and headers that carry a credential are refused. Not with api.mcp or api.graphql.",
        ),
      stream: responseStream
        .optional()
        .describe(
          "Read a successful response that arrives as a stream, server-sent events (text/event-stream) or one JSON value per line (application/x-ndjson), and return its items as a JSON list, to which select, omit and maxBytes apply. {} takes the defaults. At a limit, http.timeoutMs and http.maxResponseBytes too, the items so far are returned with a note. Not with api.mcp or api.graphql.",
        ),
    },
    {
      error:
        "must be a mapping with select, omit, maxBytes, xmlToJson, files, maxFileBytes, headers, or stream",
    },
  )
  .superRefine((value, ctx) => {
    if (value.maxFileBytes !== undefined && value.files === undefined)
      ctx.addIssue({
        code: "custom",
        path: ["maxFileBytes"],
        message: "is used only with files",
      });
  })
  .optional();

/** Most values in `wait.finished` and in `wait.failed`. */
export const MAX_WAIT_VALUES = 20;

/** Longest text of a state, in characters. */
export const MAX_WAIT_VALUE_LENGTH = 200;

/** Longest `wait.everySeconds` and `wait.maxSeconds`. */
export const MAX_WAIT_EVERY_SECONDS = 60;
export const MAX_WAIT_SECONDS = 240;
export const DEFAULT_WAIT_EVERY_SECONDS = 5;
/** Below the 60 seconds after which common MCP clients give a call up. */
export const DEFAULT_WAIT_SECONDS = 45;

const waitValues = z
  .array(
    z.union(
      [z.string().min(1).max(MAX_WAIT_VALUE_LENGTH), z.number(), z.boolean()],
      {
        error: `must be a text of 1 to ${MAX_WAIT_VALUE_LENGTH} characters, a number, true or false`,
      },
    ),
    { error: "must be a list of values" },
  )
  .min(1, { error: "must list at least one value" })
  .max(MAX_WAIT_VALUES, {
    error: `must list at most ${MAX_WAIT_VALUES} values`,
  });

/** How a status operation waits for the work it reports on. */
const operationWait = z
  .strictObject(
    {
      state: responsePath
        .optional()
        .describe(
          "The path of the field that says how the work stands, such as status or job.state: object keys joined by '.', without '[]'. It is read before response.select and omit, and after xmlToJson.",
        ),
      finished: waitValues
        .optional()
        .describe(
          "The values of state that mean finished: texts, numbers, true or false, compared exactly, upper and lower case too. A value in neither list means not finished.",
        ),
      failed: waitValues
        .optional()
        .describe(
          "The values of state that mean the work failed. The call is then an error, whatever the HTTP status. Default: none.",
        ),
      whenMissing: z
        .enum(["finished", "running"], {
          error: "must be finished or running",
        })
        .optional()
        .describe(
          "What a successful answer without the field means. Default: finished.",
        ),
      runningStatus: z
        .array(
          z
            .number({ error: "must be an HTTP status" })
            .int({ error: "must be an HTTP status" })
            .min(200, { error: "must be from 200 to 299" })
            .max(299, { error: "must be from 200 to 299" }),
          { error: "must be a list of HTTP statuses" },
        )
        .min(1, { error: "must list at least one status" })
        .max(MAX_WAIT_VALUES, {
          error: `must list at most ${MAX_WAIT_VALUES} statuses`,
        })
        .optional()
        .describe(
          "In place of state, finished, failed and whenMissing: the 2xx statuses that mean not finished yet, such as 202.",
        ),
      everySeconds: positiveInt(MAX_WAIT_EVERY_SECONDS, "seconds")
        .optional()
        .default(DEFAULT_WAIT_EVERY_SECONDS)
        .describe(
          "The time between two checks, in seconds. A longer Retry-After of the API wins.",
        ),
      maxSeconds: positiveInt(MAX_WAIT_SECONDS, "seconds")
        .optional()
        .default(DEFAULT_WAIT_SECONDS)
        .describe(
          "The longest wait of one call, in seconds. The last answer is then returned with a note. Many MCP clients give a call up after 60 seconds.",
        ),
    },
    {
      error: "must be a mapping with state and finished, or with runningStatus",
    },
  )
  .superRefine((value, ctx) => {
    const issue = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: "custom", path, message });
    if (value.runningStatus !== undefined) {
      for (const key of ["state", "finished", "failed", "whenMissing"] as const)
        if (value[key] !== undefined)
          issue([key], "is not used together with runningStatus");
      return;
    }
    if (value.state === undefined)
      issue([], "must have state and finished, or runningStatus");
    else {
      const path = parsePath(value.state);
      if (path.ok && path.steps.some((step) => step.kind === "elements"))
        issue(["state"], "must name one field, without '[]'");
      if (value.finished === undefined) issue(["finished"], "is required");
    }
    value.failed?.forEach((one, index) => {
      if (value.finished?.includes(one) === true)
        issue(["failed", index], "is in finished too");
    });
  });

/** Most entries in `continuesIn.arguments`. */
export const MAX_CONTINUES_ARGUMENTS = 50;

/** The path of one field, and not of every element of a list. */
const fieldPath = responsePath
  .superRefine((value, ctx) => {
    const path = parsePath(value);
    if (path.ok && path.steps.some((step) => step.kind === "elements"))
      ctx.addIssue({
        code: "custom",
        message: "must name one field, without '[]'",
      });
  })
  .meta({ minLength: 1, maxLength: MAX_PATH_LENGTH });

const readHeader = z
  .string({ error: "must be an HTTP header name" })
  .regex(HEADER_NAME, { error: "must be a valid HTTP header name" })
  .max(MAX_HEADER_NAME_LENGTH, { error: "is too long" })
  .refine(
    (value) =>
      value.toLowerCase() === "content-type" ||
      unlistedHeaderProblem(value) === undefined,
    { error: "must not be a header that carries a credential or a cookie" },
  );

const jsonField = fieldPath
  .optional()
  .describe(
    "A field of the JSON answer: object keys joined by '.', without '[]'. It is read before response.select and omit, and after xmlToJson.",
  );
const answerHeader = readHeader
  .optional()
  .describe("A header of the answer, such as Location.");

/** Exactly one of the keys of a place a value is read from. */
const onePlace =
  (names: string) =>
  (value: Readonly<Record<string, unknown>>, ctx: z.core.$RefinementCtx) => {
    const given = Object.values(value).filter((one) => one !== undefined);
    if (given.length !== 1)
      ctx.addIssue({ code: "custom", message: `must have one of ${names}` });
  };

const argumentSource = z
  .strictObject(
    {
      json: jsonField,
      header: answerHeader,
      argument: z
        .string({ error: "must be the name of an argument" })
        .min(1, { error: "must not be empty" })
        .optional()
        .describe(
          "The value the agent gave this operation under this argument name, such as a project.",
        ),
    },
    { error: "must be a mapping with json, header or argument" },
  )
  .superRefine(onePlace("json, header and argument"))
  .describe(
    "Where the value of this argument is: one of json, header and argument.",
  );

const addressSource = z
  .strictObject(
    { json: jsonField, header: answerHeader },
    { error: "must be a mapping with json or header" },
  )
  .superRefine(onePlace("json and header"));

/** Which call says how the work stands that this operation starts. */
const operationContinuesIn = z.strictObject(
  {
    operation: z
      .string({ error: "must be an operationId listed under operations" })
      .min(1, { error: "must not be empty" })
      .describe(
        "The operation that says how the work stands, by its id under operations. It must be a read.",
      ),
    arguments: z
      .record(
        z.string().min(1, { error: "the argument name must not be empty" }),
        argumentSource,
        { error: "must be a mapping of argument names to where the value is" },
      )
      .refine((v) => Object.keys(v).length <= MAX_CONTINUES_ARGUMENTS, {
        error: `must have at most ${MAX_CONTINUES_ARGUMENTS} arguments`,
      })
      .optional()
      .describe(
        "For each argument of that operation's tool, where its value is: json (a field of the answer), header (a header of the answer) or argument (what the agent gave this operation).",
      ),
    address: addressSource
      .optional()
      .describe(
        "Where the answer has an address of that operation, for an API that gives a link in place of an id. The path and query arguments are read out of it. It is never requested, and one of another origin or path gives no arguments. An entry in arguments wins.",
      ),
  },
  { error: "must be a mapping with operation, and arguments or address" },
);

const envVarName = z
  .string({ error: "must be an environment variable name" })
  .regex(ENV_VAR_NAME, {
    error: "must be a valid environment variable name (letters, digits, _)",
  });

const headerName = z
  .string({ error: "must be an HTTP header name" })
  .regex(HEADER_NAME, { error: "must be a valid HTTP header name" })
  .refine((v) => !RESERVED_HEADERS.has(v.toLowerCase()), {
    error: "must not be a header managed by the HTTP client",
  });

/**
 * Headers sent with every API request. The name is the key, so an error names
 * the header by its path and never quotes the value. That a name is not the
 * one `credentials` uses is checked by the loader, which sees both sections.
 */
const fixedHeaderName = z
  .string()
  .regex(HEADER_NAME, { error: "must be a valid HTTP header name" })
  .max(MAX_HEADER_NAME_LENGTH, { error: "is too long" });

/** `api.accept` and `operations.<id>.accept`. An error never quotes it. */
const acceptValue = z
  .string({ error: "must be a string" })
  .max(2048, { error: "is too long" })
  .regex(ACCEPT_VALUE, {
    error:
      "must be one or more media types as the Accept header has them, such as application/json or application/vnd.example.v2+json, with a comma between two",
  });

/** Refuses the names a mapping of headers must not have. */
function fixedHeaderIssues(
  value: Readonly<Record<string, unknown>>,
  ctx: z.core.$RefinementCtx,
): void {
  const seen = new Set<string>();
  for (const name of Object.keys(value)) {
    const lower = name.toLowerCase();
    const message =
      lower === "authorization"
        ? "must not be set here; use the credentials section, which keeps the secret out of this file"
        : RESERVED_HEADERS.has(lower) || OWN_HEADERS.has(lower)
          ? `must not be a header managed by the HTTP client${lower === "accept" ? "; set api.accept, or accept of one operation" : ""}`
          : seen.has(lower)
            ? "is given twice; header names do not differ by case"
            : undefined;
    seen.add(lower);
    if (message !== undefined)
      ctx.addIssue({ code: "custom", path: [name], message });
  }
}

const fixedHeaders = z
  .record(
    fixedHeaderName,
    z
      .string({ error: "must be a string; write a number or a date in quotes" })
      .max(2048, { error: "is too long" })
      .regex(FIXED_HEADER_VALUE, {
        error:
          "must be printable ASCII without line breaks, not empty, and with no space at either end",
      })
      .describe(
        "The value sent in the header named by the key. It is not a secret: use credentials for one.",
      ),
    { error: "must be a mapping of header names to strings" },
  )
  .superRefine(fixedHeaderIssues);

/** The methods a `request` can have. */
export const REQUEST_METHODS = [
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
] as const;

/** What an input of a `request` can be. */
export const INPUT_TYPES = [
  "string",
  "integer",
  "number",
  "boolean",
  "array",
  "object",
] as const;

/** The name of an input, as it is written between the braces. */
const INPUT_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/;

/** What to say of `text: {text}`, which YAML reads as a mapping. */
export const UNQUOTED_REFERENCE =
  'must be written in quotes, as "{name}": without them YAML reads a mapping, not an input';

/** True for what YAML makes of `{name}` without quotes: one key, no value. */
export function isUnquotedReference(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return false;
  const values: unknown[] = Object.values(value);
  return values.length === 1 && values[0] === null;
}

// A number would be sent as YAML read it: 1.10 as 1.1.
const requestText = z.string({
  error: (issue) =>
    isUnquotedReference(issue.input)
      ? UNQUOTED_REFERENCE
      : "must be a string; write a number, true or false in quotes",
});

const requestLength = z
  .number({ error: "must be a number" })
  .int({ error: "must be an integer" })
  .nonnegative({ error: "must not be negative" });

const jsonSchemaMapping = z
  .record(z.string(), z.unknown(), {
    error: "must be a JSON Schema, written as a mapping",
  })
  .meta({ additionalProperties: true });

const MAX_ENUM_TEXT_LENGTH = 1024;

/** The keys of an input that `schema` stands in place of. */
const SHORT_INPUT_KEYS = [
  "type",
  "enum",
  "format",
  "pattern",
  "minimum",
  "maximum",
  "minLength",
  "maxLength",
  "items",
] as const;

/** The types a limit means something for. */
const LIMIT_TYPES: Readonly<
  Partial<Record<(typeof SHORT_INPUT_KEYS)[number], readonly string[]>>
> = {
  pattern: ["string"],
  minLength: ["string"],
  maxLength: ["string"],
  minimum: ["integer", "number"],
  maximum: ["integer", "number"],
  items: ["array"],
};

const requestInput = z
  .strictObject(
    {
      type: z
        .enum(INPUT_TYPES, {
          error: `must be one of ${INPUT_TYPES.join(", ")}`,
        })
        .optional()
        .describe("What the agent gives. Required unless schema is set."),
      description: z
        .string({ error: "must be a string" })
        .optional()
        .describe("What the input is, for the agent."),
      enum: z
        .array(
          z.union(
            [
              z.string().max(MAX_ENUM_TEXT_LENGTH, { error: "is too long" }),
              z.number(),
              z.boolean(),
            ],
            { error: "must be a string, a number, or true or false" },
          ),
          { error: "must be a list of values" },
        )
        .min(1, { error: "must list at least one value" })
        .optional()
        .describe("The only values accepted."),
      format: z
        .string({ error: "must be a string" })
        .optional()
        .describe("A hint for the agent, such as date. It is not checked."),
      pattern: z
        .string({ error: "must be a regular expression, as a string" })
        .optional()
        .describe("A regular expression a string must match."),
      minimum: z
        .number({ error: "must be a number" })
        .optional()
        .describe("The smallest number accepted."),
      maximum: z
        .number({ error: "must be a number" })
        .optional()
        .describe("The largest number accepted."),
      minLength: requestLength
        .optional()
        .describe("The fewest characters a string may have."),
      maxLength: requestLength
        .optional()
        .describe("The most characters a string may have."),
      items: jsonSchemaMapping
        .optional()
        .describe("The JSON Schema of each entry of an array."),
      optional: z
        .boolean({ error: "must be true or false" })
        .optional()
        .describe(
          "true lets the agent leave the input out; what it stands for is then not sent. Without it the input is required.",
        ),
      schema: jsonSchemaMapping
        .optional()
        .describe(
          "A whole JSON Schema for the input, in place of type and the limits. $ref is refused.",
        ),
    },
    { error: "must be a mapping with type, or with schema" },
  )
  .superRefine((input, ctx) => {
    if (input.schema !== undefined) {
      for (const key of SHORT_INPUT_KEYS)
        if (input[key] !== undefined)
          ctx.addIssue({
            code: "custom",
            path: [key],
            message: "is not used with schema: write it inside schema",
          });
      return;
    }
    const { type } = input;
    if (type === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["type"],
        message: "is required, unless schema is set",
      });
      return;
    }
    for (const key of SHORT_INPUT_KEYS) {
      const types = LIMIT_TYPES[key];
      if (input[key] !== undefined && types?.includes(type) === false)
        ctx.addIssue({
          code: "custom",
          path: [key],
          message: `is only used with type ${types.join(" or ")}`,
        });
    }
  })
  .meta({
    allOf: [
      {
        oneOf: [
          { properties: { type: {}, schema: false }, required: ["type"] },
          {
            properties: {
              schema: {},
              ...Object.fromEntries(SHORT_INPUT_KEYS.map((k) => [k, false])),
            },
            required: ["schema"],
          },
        ],
      },
    ],
  });

const REFERENCE_TEXT =
  'An input, as "{name}" in quotes, or fixed text that is always sent and that the agent does not see. "{{name}}" is the text {name}.';

const BODY_KINDS = ["json", "form", "xml", "raw"] as const;

const requestBody = z
  .strictObject(
    {
      json: z
        .unknown()
        .optional()
        .describe(
          'A JSON body: any value, in which the string "{name}" is replaced by that input, as a value.',
        ),
      form: z
        .record(
          z.string().min(1, { error: "must not be empty" }),
          z
            .union([requestText, z.array(requestText)], {
              error: (issue) =>
                isUnquotedReference(issue.input)
                  ? UNQUOTED_REFERENCE
                  : "must be a string or a list of strings; write a number, true or false in quotes",
            })
            .describe(REFERENCE_TEXT),
          { error: "must be a mapping of field names to strings" },
        )
        .refine((v) => Object.keys(v).length > 0, {
          error: "must have at least one field",
        })
        .optional()
        .describe(
          "A form body (application/x-www-form-urlencoded): a mapping of field to an input or fixed text, or a list of them, which repeats the field.",
        )
        .meta({ minProperties: 1 }),
      xml: z
        .unknown()
        .optional()
        .describe(
          'An XML body: a mapping with one key, the root element. A key is an element, "@name" an attribute and "#text" the text beside attributes; a list repeats the element. A value is an input, as "{name}" in quotes, or fixed text.',
        )
        .meta({ type: "object", minProperties: 1, maxProperties: 1 }),
      raw: z
        .literal(true, { error: "must be true" })
        .optional()
        .describe(
          "true for a body that is one text or one file. The agent gives all of it, as text or base64, and http.maxUploadBytes applies.",
        ),
      contentType: z
        .string({ error: "must be a string" })
        .optional()
        .describe(
          "The media type sent. With json: application/json (the default), an application/...+json type, or application/x-amz-json-1.0 or -1.1 for AWS. With form it can only be application/x-www-form-urlencoded. With xml: application/xml (the default), text/xml or a type that ends in +xml. With raw: any other type, application/octet-stream by default, or a range such as image/*, for which the agent states the type.",
        ),
    },
    { error: "must be a mapping with json, form, xml or raw" },
  )
  .superRefine((body, ctx) => {
    const given = BODY_KINDS.filter((key) => body[key] !== undefined);
    if (given.length !== 1)
      ctx.addIssue({
        code: "custom",
        message:
          given.length === 0
            ? "must have json, form, xml or raw"
            : "must have only one of json, form, xml and raw",
      });
  })
  .meta({
    allOf: [
      {
        oneOf: BODY_KINDS.map((kind) => ({
          properties: Object.fromEntries(
            BODY_KINDS.map((key) => [key, key === kind ? {} : false]),
          ),
          required: [kind],
        })),
      },
    ],
  });

const operationRequest = z.strictObject(
  {
    method: z
      .enum(REQUEST_METHODS, {
        error: `must be one of ${REQUEST_METHODS.join(", ")}`,
      })
      .describe(
        "The HTTP method. Every method except GET and HEAD is a write and needs allowWrite: true.",
      ),
    path: z
      .string({ error: "must be a string" })
      .regex(/^\/(?!\/)/, { error: "must start with one '/'" })
      .regex(/^[^?#]*$/, {
        error:
          "must not have a query or a fragment; write parameters under query",
      })
      .describe(
        "The path under api.baseUrl, starting with '/'. {name} is an input; one input fills one path segment or part of one.",
      ),
    query: z
      .record(
        z
          .string()
          .min(1, { error: "must not be empty" })
          .max(128, { error: "is too long" }),
        requestText.describe(REFERENCE_TEXT),
        { error: "must be a mapping of parameter names to strings" },
      )
      .optional()
      .describe("Query parameters, by the name the API gives them."),
    headers: z
      .record(fixedHeaderName, requestText.describe(REFERENCE_TEXT), {
        error: "must be a mapping of header names to strings",
      })
      .superRefine(fixedHeaderIssues)
      .optional()
      .describe(
        "Headers of this call. A fixed value is not a secret. The names api.headers refuses are refused here, and a header here wins over the same one in api.headers.",
      ),
    body: requestBody
      .optional()
      .describe("What is sent as the body. Not with GET or HEAD."),
    inputs: z
      .record(
        z.string().regex(INPUT_NAME),
        requestInput.describe("One input: its type and its limits."),
        {
          error: (issue) =>
            issue.code === "invalid_key"
              ? "must be 1 to 64 letters (A-Z, a-z), digits, '_', '-' or '.', and not start with '-' or '.'"
              : "must be a mapping of input names to their type",
        },
      )
      .optional()
      .describe(
        "Every input the agent gives. Each is used exactly once in path, query, headers or body.",
      ),
  },
  { error: "must be a mapping with method and path" },
);

/** The `request` section of an entry, as it is written. */
export type RequestSettings = z.output<typeof operationRequest>;

/** The `request` of a login, as it is written. */
export type LoginRequestSettings = z.output<typeof loginRequest>;

/** The `logout` of a login, as it is written. */
export type LogoutSettings = z.output<typeof loginLogout>;

/** One input of a `request`. */
export type RequestInput = z.output<typeof requestInput>;

/** What `operations.<id>.access` can say. */
export const OPERATION_ACCESS = ["read", "write"] as const;

const operationPolicy = z
  .strictObject({
    allowWrite: z
      .boolean({ error: "must be true or false" })
      .optional()
      .default(false)
      .describe(
        "true lets the operation use methods other than GET, HEAD, OPTIONS, and QUERY. Without it, a write operation is not exposed.",
      ),
    response: operationResponse.meta({
      title: "operations.<id>.response",
      description:
        "What is returned of this operation's successful responses: part of a JSON one, an XML one as JSON (xmlToJson), a file (files). Error responses and other text are returned as they are. headers adds response headers, for errors too. stream reads a response that arrives in pieces.",
    }),
    wait: operationWait.optional().meta({
      title: "operations.<id>.wait",
      description:
        "For a read that says how work stands which the API finishes later, such as an export: one call checks again and again until the work is done, for up to maxSeconds. Not with a write, response.stream, api.mcp, api.graphql or api.soap.",
    }),
    continuesIn: operationContinuesIn.optional().meta({
      title: "operations.<id>.continuesIn",
      description:
        "For an operation that starts work the API finishes later: the operation that says how the work stands, and where its arguments are. The answer is returned at once, with a note that names the next call. Not with wait, response.stream, api.mcp, api.graphql or api.soap.",
    }),
    access: z
      .enum(OPERATION_ACCESS, { error: "must be read or write" })
      .optional()
      .describe(
        "With api.mcp: whether the tool of the MCP server is a read or a write. Without it the tool is a write, whatever the server says of it, and needs allowWrite: true. With api.graphql: write makes a query a write; a mutation is always one, and read is refused for it. With api.soap: an operation is a write unless this says read, because a WSDL cannot say it. With request: write makes a GET or HEAD a write, for an API where one changes something. With api.openapi the HTTP method decides, and access is refused, except that read makes an operation from additionalOperations (OpenAPI 3.2) a read.",
      ),
    name: z
      .string({ error: "must be a string" })
      .regex(TOOL_NAME_PATTERN, {
        error: `must be 1 to ${MAX_TOOL_NAME_LENGTH} letters (A-Z, a-z), digits, '_', '-' or '.'`,
      })
      .optional()
      .describe(
        "The name a client is given for this tool, in place of the one made from the operationId: 1 to 128 letters, digits, '_', '-' or '.'. Two tools cannot have the same name. Logs and usage reports keep the operationId.",
      ),
    description: z
      .string({ error: "must be a string" })
      .max(MAX_DESCRIPTION_LENGTH, {
        error: `must be at most ${MAX_DESCRIPTION_LENGTH} characters`,
      })
      .refine((v) => sanitizeText(v, MAX_DESCRIPTION_LENGTH) !== undefined, {
        error: "must not be empty",
      })
      .transform((v) => sanitizeText(v, MAX_DESCRIPTION_LENGTH) ?? "")
      .optional()
      .describe(
        "The description a client is given for this tool, in place of the one from the API description or the MCP server.",
      )
      .meta({ minLength: 1 }),
    accept: acceptValue
      .optional()
      .describe(
        "The Accept header of this operation's request, in place of api.accept and of what response.files or response.stream asks for. The agent does not see it. Not with api.mcp, api.graphql or api.soap.",
      ),
    request: operationRequest.optional().meta({
      title: "operations.<id>.request",
      description:
        "The HTTP call this operation is, described by hand, for an API that publishes no description. With it on every entry there is no api.openapi; only api.baseUrl is needed.",
    }),
  })
  .superRefine((value, ctx) => {
    if (value.wait !== undefined && value.response?.stream !== undefined)
      ctx.addIssue({
        code: "custom",
        path: ["wait"],
        message:
          "is not used together with response.stream: a stream is read as it arrives",
      });
    if (value.continuesIn === undefined) return;
    if (value.wait !== undefined)
      ctx.addIssue({
        code: "custom",
        path: ["continuesIn"],
        message:
          "is not used together with wait: continuesIn is for the operation that starts the work, wait for the one that says how it stands",
      });
    if (value.response?.stream !== undefined)
      ctx.addIssue({
        code: "custom",
        path: ["continuesIn"],
        message:
          "is not used together with response.stream: a stream is read as it arrives",
      });
  })
  .nullable()
  .transform((v): OperationPolicy => {
    const response = v?.response;
    const wait = v?.wait;
    const shaped =
      response !== undefined &&
      (response.select !== undefined ||
        response.omit !== undefined ||
        response.maxBytes !== undefined ||
        response.xmlToJson === true ||
        response.files !== undefined ||
        response.headers !== undefined ||
        response.stream !== undefined);
    return {
      allowWrite: v?.allowWrite ?? false,
      ...(v?.access !== undefined && { access: v.access }),
      ...(v?.name !== undefined && { name: v.name }),
      ...(v?.description !== undefined && { description: v.description }),
      ...(v?.accept !== undefined && { accept: v.accept }),
      ...(v?.request !== undefined && { request: v.request }),
      ...(wait !== undefined && {
        wait: {
          ...(wait.state !== undefined && { state: wait.state }),
          finished: wait.finished ?? [],
          failed: wait.failed ?? [],
          whenMissing: wait.whenMissing ?? "finished",
          ...(wait.runningStatus !== undefined && {
            runningStatus: wait.runningStatus,
          }),
          everySeconds: wait.everySeconds,
          maxSeconds: wait.maxSeconds,
        },
      }),
      ...(v?.continuesIn !== undefined && {
        continuesIn: {
          operation: v.continuesIn.operation,
          arguments: new Map(Object.entries(v.continuesIn.arguments ?? {})),
          ...(v.continuesIn.address !== undefined && {
            address: v.continuesIn.address,
          }),
        },
      }),
      ...(shaped && {
        response: {
          ...(response.select !== undefined && { select: response.select }),
          ...(response.omit !== undefined && { omit: response.omit }),
          ...(response.maxBytes !== undefined && {
            maxBytes: response.maxBytes,
          }),
          ...(response.xmlToJson === true && { xmlToJson: true }),
          ...(response.files !== undefined && { files: response.files }),
          ...(response.maxFileBytes !== undefined && {
            maxFileBytes: response.maxFileBytes,
          }),
          ...(response.headers !== undefined && { headers: response.headers }),
          ...(response.stream !== undefined && { stream: response.stream }),
        },
      }),
    };
  })
  .describe(
    "Options for this operation. An empty entry or {} means read access only.",
  );

// `operations:` with every entry commented out parses as null. `init` writes
// that when nothing is selected, and it means the same as an empty mapping.
const operations = z.preprocess(
  (v) => (v === null ? {} : v),
  z
    .record(
      z.string().min(1, { error: "operationId must not be empty" }),
      operationPolicy,
      {
        error: "must be a mapping of operationId to options",
      },
    )
    .refine((v) => Object.keys(v).length > 0, {
      error: "no operations selected; list at least one operationId",
    })
    .transform(
      (v) => new Map(Object.entries(v)) as ReadonlyMap<string, OperationPolicy>,
    )
    .meta({ minProperties: 1 }),
);

/** The `credentials.type` that sends a username and a password (RFC 7617). */
export const BASIC_CREDENTIALS = "basic";

/** The `credentials.type` that answers an HTTP Digest challenge (RFC 7616). */
export const DIGEST_CREDENTIALS = "digest";

/**
 * Why HTTP Basic or Digest cannot carry a value, or undefined when it can. The first
 * ":" ends the username, so a username cannot contain one, and neither value
 * may contain a control character (RFC 7617, section 2). In HTTP Digest the
 * ":" ends the username in the text that is hashed. The value is never in
 * the message.
 */
export function basicValueProblem(
  part: "username" | "password",
  value: string,
  scheme: "Basic" | "Digest" = "Basic",
): string | undefined {
  if (part === "username" && value.includes(":"))
    return `must not contain ':', which ends the username in HTTP ${scheme}`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(value))
    return "must not contain a line break or other control character";
  return undefined;
}

/**
 * The `credentials.type` that signs each request with AWS Signature Version 4.
 * See specs/276-signed-requests.
 */
export const AWS_CREDENTIALS = "aws-sigv4";

/** What the signer sets. No argument and no fixed value may. */
const AWS_SIGNED_HEADERS = [
  "X-Amz-Date",
  "X-Amz-Security-Token",
  "X-Amz-Content-Sha256",
] as const;
/** The parameters of a presigned address, which would be a second signature. */
const AWS_SIGNED_PARAMETERS = [
  "X-Amz-Algorithm",
  "X-Amz-Credential",
  "X-Amz-Date",
  "X-Amz-Expires",
  "X-Amz-SignedHeaders",
  "X-Amz-Signature",
  "X-Amz-Security-Token",
  "X-Amz-Content-Sha256",
] as const;

export type AwsKeyPart = "accessKeyId" | "secretAccessKey" | "sessionToken";

/**
 * Why a value cannot be a part of an AWS key, or undefined when it can. The id
 * is followed by a "/" and a "," in the header, so it has neither. The value
 * is never in the message.
 */
export function awsValueProblem(
  part: AwsKeyPart,
  value: string,
): string | undefined {
  if (part === "accessKeyId")
    return /^[\x21-\x2b\x2d\x2e\x30-\x7e]+$/.test(value)
      ? undefined
      : "must be an access key id: printable ASCII without a space, ',' or '/'";
  return /^[\x21-\x7e]+$/.test(value)
    ? undefined
    : "must be printable ASCII without a space or a line break";
}

/** True for the id of temporary keys, which are no use without their token. */
const isTemporaryKeyId = (value: string): boolean => value.startsWith("ASIA");

/**
 * The `credentials.type` that writes a WS-Security username token in the
 * header of a SOAP envelope. Only with `api.soap`.
 */
export const WSS_USERNAME_CREDENTIALS = "wss-username";

/** How a username token carries the password. */
export const WSS_PASSWORD_TYPES = ["text", "digest"] as const;
export type WssPasswordType = (typeof WSS_PASSWORD_TYPES)[number];

/**
 * Why a username token cannot carry a value, or undefined when it can. The
 * value is never in the message.
 */
export function wssValueProblem(value: string): string | undefined {
  // A line break is allowed in XML, and in a password it is a mistake: the
  // last one of a file, which would be a wrong password at the service.
  if (hasControlCharacter(value))
    return "must not contain a line break or other control character";
  return isXmlText(value)
    ? undefined
    : "must not contain a character that XML cannot carry";
}

/**
 * The `credentials.type` that writes the secret in a SOAP header the WSDL
 * declares. Only with `api.soap`.
 */
export const SOAP_HEADER_CREDENTIALS = "soap-header";

/** The `credentials.type` that sends the secret in the URL's query. */
export const QUERY_CREDENTIALS = "query";

// The characters a parameter name has in practice. "=", "&", "?" and "%" are
// left out: they mean that part of a URL was pasted.
const QUERY_PARAMETER_NAME = /^[A-Za-z0-9_.~$:@[\]-]{1,128}$/;

/** True when `credentials.parameter` accepts this name. */
export function isCredentialParameterName(value: string): boolean {
  return QUERY_PARAMETER_NAME.test(value);
}

/** What sending a key in the query means, for every place that says so. */
export const QUERY_CREDENTIAL_RISK =
  "the API and any proxy in between may write it to their logs";

/** Why a value should not be sent in the query, never quoting it. */
function queryValueProblem(value: string): string | undefined {
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u001f\u007f]/.test(value)
    ? "must not contain a line break or other control character"
    : undefined;
}

/** The `credentials.type` that sends the secret as a cookie. */
export const COOKIE_CREDENTIALS = "cookie";

/** True when `credentials.cookie` accepts this name (RFC 6265, 4.1.1). */
export function isCredentialCookieName(value: string): boolean {
  return value.length <= MAX_HEADER_NAME_LENGTH && HEADER_NAME.test(value);
}

/**
 * Why a cookie cannot carry a value, or undefined when it can. The value is
 * sent as it is, so a ";" in it would start another cookie. It is never in
 * the message.
 */
export function cookieValueProblem(value: string): string | undefined {
  return /^[\x21-\x3a\x3c-\x7e]*$/.test(value)
    ? undefined
    : "must be printable ASCII without a space or ';', which a cookie cannot carry";
}

/** The `credentials.type` that obtains its token from a token endpoint. */
export const OAUTH_CLIENT_CREDENTIALS = "oauth2-client-credentials";

/**
 * The `credentials.type` that exchanges a token signed with a private key
 * for an access token (RFC 7523, 2.1). See specs/314-signed-tokens.
 */
export const OAUTH_JWT_BEARER = "oauth2-jwt-bearer";

/**
 * The `credentials.type` that signs in with the API's own login call, and
 * sends the token or the cookie it gives. See specs/315-login-call.
 */
export const LOGIN_CREDENTIALS = "login";

/** The most tokens one login gives. */
export const MAX_LOGIN_TOKENS = 4;
/** The most values a login is given. */
export const MAX_LOGIN_SECRETS = 8;
/** What an API can answer to a request that is not signed in. */
export const LOGIN_REFUSED_STATUSES = [401, 403, 419, 440] as const;
const MIN_LOGIN_LIFETIME_SECONDS = 60;
const MAX_LOGIN_LIFETIME_SECONDS = 30 * 24 * 60 * 60;

/**
 * The `credentials.type` that sends the upstream token of the person who
 * signed in. It goes with `server.auth.type: upstream` and names no secret.
 */
export const PERSON_CREDENTIALS = "person";

/**
 * The `credentials.type` that renews one account's OAuth sign-in and keeps
 * it in the store. See specs/316-account-refresh-token.
 */
export const ACCOUNT_CREDENTIALS = "oauth2-refresh-token";

/**
 * The `credentials.type` that signs a token with a private key and sends it
 * as the bearer token. See specs/314-signed-tokens.
 */
export const SIGNED_JWT = "signed-jwt";

/**
 * The `server.auth.type` in which Instant MCP is the authorization server
 * for its own `/mcp` and signs each person in at the API's provider. See
 * specs/136-per-person-upstream and specs/182-per-person-config.
 */
export const UPSTREAM_AUTH = "upstream";

// RFC 6749 scope-token: visible ASCII without space, quote or backslash.
const SCOPE_TOKEN = /^[\x21\x23-\x5b\x5d-\x7e]+$/;
const MAX_AUTH_VALUE_LENGTH = 2048;

const scopeName = z
  .string({ error: "must be a scope name" })
  .regex(SCOPE_TOKEN, {
    error: "must be a scope name without spaces or quotes",
  });

/** True when `credentials.scopes` accepts this name. */
export function isScopeName(value: string): boolean {
  return SCOPE_TOKEN.test(value);
}

/** The most scopes `credentials.scopes` lists. */
export const MAX_CREDENTIAL_SCOPES = 64;

/**
 * Why a value is not a token endpoint URL, or undefined when it is one.
 * Whether plain http is acceptable depends on http.allowPrivateNetwork, so
 * the loader checks that.
 */
export function tokenUrlProblem(value: string): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "must be an absolute https URL";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    return "must be an https URL";
  if (url.username !== "" || url.password !== "")
    return "must not contain credentials";
  if (url.hash !== "" || value.includes("#"))
    return "must not contain a fragment";
  return undefined;
}

/** A token endpoint, kept as written. A query is allowed (RFC 6749, 3.2). */
const tokenUrl = z
  .string({ error: "must be an https URL string" })
  .max(MAX_AUTH_VALUE_LENGTH, { error: "is too long" })
  .superRefine((value, ctx) => {
    const problem = tokenUrlProblem(value);
    if (problem !== undefined)
      ctx.addIssue({ code: "custom", message: problem });
  });

const CREDENTIALS_ENV =
  "Name of the environment variable that holds the secret. The secret itself never goes in this file. Give env or keychain, not both.";

const CREDENTIALS_KEYCHAIN =
  "Name of an entry in the operating system's keychain, as <service>/<account>, stored with 'instant-mcp secret set'. For a server on a desktop; where there is no keychain (a container, a host), use env. Give env or keychain, not both.";

const keychainName = z
  .string({ error: "must be a keychain entry name" })
  .regex(SECRET_NAME_PATTERN, {
    error:
      "must be <service>/<account>: two names of letters, digits, '.', '_' or '-', each starting with a letter or digit and at most 64 long",
  });

// Exactly one place the secret comes from. JSON Schema says the same with
// oneOf, so an editor marks a section with both or neither.
const credentialSource = {
  env: envVarName.optional().describe(CREDENTIALS_ENV),
  keychain: keychainName.optional().describe(CREDENTIALS_KEYCHAIN),
};
const oneSource = (name: string) => ({
  type: "object",
  properties: { [name]: {} },
  required: [name],
});
// Under allOf, so the section's own fields stay where a reader of the schema
// looks for them and this is read as a rule about them.
const ONE_SOURCE = {
  allOf: [{ oneOf: [oneSource("env"), oneSource("keychain")] }],
};

// The username comes from one of three places, and the password from one of
// three. JSON Schema says so with two `oneOf`, as for the other types.
const ONE_USERNAME = {
  oneOf: [
    oneSource("username"),
    oneSource("usernameEnv"),
    oneSource("usernameKeychain"),
  ],
};
const BASIC_SOURCES = {
  allOf: [
    ONE_USERNAME,
    {
      oneOf: [
        oneSource("env"),
        oneSource("keychain"),
        oneSource("emptyPassword"),
      ],
    },
  ],
};

/** The shortest and the longest life of a signed token, in seconds. */
const MIN_JWT_LIFETIME_SECONDS = 120;
const MAX_JWT_LIFETIME_SECONDS = 3600;
const DEFAULT_JWT_LIFETIME_SECONDS = 300;
/** The most entries of `credentials.jwt.claims`. */
export const MAX_JWT_CLAIMS = 32;

/** Claims with a field of their own, or that Instant MCP sets itself. */
const RESERVED_JWT_CLAIMS = new Set([
  "iss",
  "sub",
  "aud",
  "iat",
  "nbf",
  "exp",
  "jti",
]);

const jwtText = (what: string) =>
  z
    .string({ error: `must be ${what}` })
    .min(1, { error: "must not be empty" })
    .max(MAX_AUTH_VALUE_LENGTH, { error: "is too long" });

const KEY_PLACES = ["file", "env", "keychain"] as const;

const privateKey = z
  .strictObject(
    {
      file: z
        .string({ error: "must be a path" })
        .min(1, { error: "must not be empty" })
        .max(MAX_AUTH_VALUE_LENGTH, { error: "is too long to be a path" })
        // Without this a key pasted here is looked for as a file, and its
        // text would be the path in a message.
        .refine((v) => !/[\r\n{]|-----BEGIN/.test(v), {
          error:
            "must be the path of a file; the key itself never goes in this file",
        })
        .optional()
        .describe(
          "Path of a file that holds the private key, relative to this file. Give file, env or keychain, one of them.",
        ),
      env: envVarName
        .optional()
        .describe(
          "Name of the environment variable that holds the private key. Line breaks may be written as \\n. The key itself never goes in this file.",
        ),
      keychain: keychainName
        .optional()
        .describe(
          "Name of an entry in the operating system's keychain that holds the private key as one line, as <service>/<account>.",
        ),
      id: jwtText("a key id")
        .optional()
        .describe(
          "The token's kid header, which tells the server which public key to check with. Default: the id in a JWK or a Google key file, if there is one.",
        ),
      algorithm: z
        .enum(SIGNING_ALGORITHMS, {
          error: `must be one of ${SIGNING_ALGORITHMS.join(", ")}: a token is signed with a private key, never with a shared secret or not at all`,
        })
        .optional()
        .describe(
          "The signing algorithm. Default: RS256 for an RSA key, and for the others the one that fits.",
        ),
      certificateSha256: z
        .string({ error: "must be a SHA-256 thumbprint" })
        .regex(
          /^(?:[A-Za-z0-9_-]{43}|(?:[0-9A-Fa-f]{2}:?){31}[0-9A-Fa-f]{2})$/,
          {
            error:
              "must be the certificate's SHA-256 thumbprint: 64 hexadecimal digits, with or without colons, or 43 characters of base64url",
          },
        )
        .optional()
        .describe(
          "The SHA-256 thumbprint of the certificate that belongs to the key, sent as the x5t#S256 header, for a server that asks for it (Microsoft Entra). It is not a secret.",
        ),
    },
    {
      error:
        "must be a mapping with file, env or keychain, which says where the key is",
    },
  )
  .meta({
    allOf: [{ oneOf: KEY_PLACES.map(oneSource) }],
  })
  .superRefine((value, ctx) => {
    const given = KEY_PLACES.filter((place) => value[place] !== undefined);
    if (given.length !== 1)
      ctx.addIssue({
        code: "custom",
        message:
          given.length === 0
            ? "must have file, env or keychain, which says where the key is"
            : `must have one of file, env and keychain, not ${given.join(" and ")}`,
      });
  });

const signedToken = z.strictObject(
  {
    key: privateKey.meta({
      title: "credentials.jwt.key",
      description: "Where the private key is.",
    }),
    issuer: jwtText("text").optional().describe("The token's iss claim."),
    subject: jwtText("text").optional().describe("The token's sub claim."),
    audience: jwtText("text")
      .optional()
      .describe(
        "The token's aud claim: who the token is for, exactly as the API's documentation writes it.",
      ),
    claims: z
      .record(
        jwtText("a claim name"),
        z
          .union(
            [
              z.string().max(MAX_AUTH_VALUE_LENGTH),
              z.number(),
              z.boolean(),
              z.array(z.string().max(MAX_AUTH_VALUE_LENGTH)).max(64),
            ],
            {
              error:
                "must be a text, a number, true or false, or a list of texts",
            },
          )
          .describe("The value of the claim named by the key."),
        { error: "must be a mapping of claim names to values" },
      )
      .refine((v) => Object.keys(v).length <= MAX_JWT_CLAIMS, {
        error: `must not have more than ${MAX_JWT_CLAIMS} entries`,
      })
      .superRefine((value, ctx) => {
        for (const name of Object.keys(value))
          if (RESERVED_JWT_CLAIMS.has(name))
            ctx.addIssue({
              code: "custom",
              path: [name],
              message:
                "must not be set here: iss, sub and aud are issuer, subject and audience, and iat, nbf, exp and jti are set for each token",
            });
      })
      .optional()
      .default({})
      .describe(
        "Further claims, as they are. They are not secret, and no tool argument changes them.",
      ),
    lifetimeSeconds: z
      .int({ error: "must be a whole number of seconds" })
      .min(MIN_JWT_LIFETIME_SECONDS, {
        error: `must be at least ${MIN_JWT_LIFETIME_SECONDS}`,
      })
      .max(MAX_JWT_LIFETIME_SECONDS, {
        error: `must be at most ${MAX_JWT_LIFETIME_SECONDS}`,
      })
      .optional()
      .default(DEFAULT_JWT_LIFETIME_SECONDS)
      .describe(
        `How long a token lives, from its iat claim to its exp claim. Default ${DEFAULT_JWT_LIFETIME_SECONDS}.`,
      ),
    type: jwtText("text")
      .optional()
      .default("JWT")
      .describe("The token's typ header. Default JWT."),
  },
  { error: "must be a mapping with key and the token's claims" },
);

const AUDIENCE_REQUIRED =
  "is required: usually the authorization server's issuer identifier, or the address of its token endpoint, as the provider's documentation says";

/**
 * A signed token that is exchanged for an access token. Its audience is
 * never guessed: providers differ, and RFC 10070 changed what is right.
 */
const assertion = signedToken.superRefine((value, ctx) => {
  if (value.audience === undefined)
    ctx.addIssue({
      code: "custom",
      path: ["audience"],
      message: AUDIENCE_REQUIRED,
    });
});

/** `private_key_jwt`: its issuer and subject are the client id. */
const clientAssertion = assertion
  .superRefine((value, ctx) => {
    for (const field of ["issuer", "subject"] as const)
      if (value[field] !== undefined)
        ctx.addIssue({
          code: "custom",
          path: [field],
          message: `must not be set with ${OAUTH_CLIENT_CREDENTIALS}: the issuer and the subject are the client id, from clientIdEnv`,
        });
  })
  .meta({
    title: "credentials.jwt",
    description:
      "In place of clientSecretEnv: the key, and what the token says that is signed with it for each token request (private_key_jwt). audience is required.",
    allOf: [
      oneSource("audience"),
      { not: { anyOf: [oneSource("issuer"), oneSource("subject")] } },
    ],
  });

/** The assertion of the JWT bearer grant. */
const grantAssertion = assertion
  .superRefine((value, ctx) => {
    if (value.issuer === undefined)
      ctx.addIssue({
        code: "custom",
        path: ["issuer"],
        message:
          "is required: who signs the token, such as a service account's address or a client id",
      });
  })
  .meta({
    title: "credentials.jwt",
    description:
      "The key, and what the token says that is signed with it for each token request. issuer and audience are required.",
    allOf: [oneSource("audience"), oneSource("issuer")],
  });

function signedTokenRef(value: z.output<typeof signedToken>): SignedTokenRef {
  const { key, issuer, subject, audience, ...rest } = value;
  const place =
    key.file !== undefined
      ? { file: key.file }
      : key.env !== undefined
        ? { env: key.env }
        : { keychain: key.keychain ?? "" };
  const thumbprint = key.certificateSha256;
  return {
    ...rest,
    key: {
      ...place,
      ...(key.id !== undefined && { id: key.id }),
      ...(key.algorithm !== undefined && { algorithm: key.algorithm }),
      ...(thumbprint !== undefined && {
        certificateSha256:
          thumbprint.length === 43
            ? thumbprint
            : Buffer.from(thumbprint.replaceAll(":", ""), "hex").toString(
                "base64url",
              ),
      }),
    },
    ...(issuer !== undefined && { issuer }),
    ...(subject !== undefined && { subject }),
    ...(audience !== undefined && { audience }),
  };
}

const basicCredentials = z
  .strictObject({
    type: z
      .literal(BASIC_CREDENTIALS)
      .describe(
        'Sends a username and a password as "Authorization: Basic <base64 of username:password>", encoded as UTF-8.',
      ),
    username: z
      .string({ error: "must be a string" })
      .max(MAX_AUTH_VALUE_LENGTH, { error: "is too long" })
      .superRefine((value, ctx) => {
        const problem = basicValueProblem("username", value);
        if (problem !== undefined)
          ctx.addIssue({ code: "custom", message: problem });
      })
      .optional()
      .describe(
        "The username as it is, when it is not a secret, such as an account id. It may be empty and must not contain ':'. Give username, usernameEnv or usernameKeychain, one of them.",
      ),
    usernameEnv: envVarName
      .optional()
      .describe(
        "Name of the environment variable that holds the username, for an API that takes its key there. The value is treated as a secret.",
      ),
    usernameKeychain: keychainName
      .optional()
      .describe(
        "Name of an entry in the operating system's keychain that holds the username, as <service>/<account>. The value is treated as a secret.",
      ),
    env: envVarName
      .optional()
      .describe(
        "Name of the environment variable that holds the password. The password itself never goes in this file. Give env, keychain or emptyPassword, one of them.",
      ),
    keychain: keychainName
      .optional()
      .describe(
        "Name of an entry in the operating system's keychain that holds the password, as <service>/<account>, stored with 'instant-mcp secret set'.",
      ),
    emptyPassword: z
      .literal(true, { error: "must be true, or left out" })
      .optional()
      .describe(
        "Set true for an API that takes its key as the username and no password. The username is then the secret, so it comes from usernameEnv or usernameKeychain.",
      ),
  })
  .meta(BASIC_SOURCES);

const digestCredentials = z
  .strictObject({
    type: z
      .literal(DIGEST_CREDENTIALS)
      .describe(
        "Signs in with HTTP Digest (RFC 7616): a request without a credential first, then the request with a hash made from the password and the server's challenge. The password itself is never sent.",
      ),
    username: z
      .string({ error: "must be a string" })
      .max(MAX_AUTH_VALUE_LENGTH, { error: "is too long" })
      .superRefine((value, ctx) => {
        const problem = basicValueProblem("username", value, "Digest");
        if (problem !== undefined)
          ctx.addIssue({ code: "custom", message: problem });
      })
      .optional()
      .describe(
        "The username as it is, when it is not a secret. It must not contain ':'. Give username, usernameEnv or usernameKeychain, one of them.",
      ),
    usernameEnv: envVarName
      .optional()
      .describe(
        "Name of the environment variable that holds the username. The value is treated as a secret.",
      ),
    usernameKeychain: keychainName
      .optional()
      .describe(
        "Name of an entry in the operating system's keychain that holds the username, as <service>/<account>. The value is treated as a secret.",
      ),
    env: envVarName
      .optional()
      .describe(
        "Name of the environment variable that holds the password. The password itself never goes in this file. Give env or keychain, not both.",
      ),
    keychain: keychainName
      .optional()
      .describe(
        "Name of an entry in the operating system's keychain that holds the password, as <service>/<account>, stored with 'instant-mcp secret set'.",
      ),
    allowMd5: z
      .literal(true, { error: "must be true, or left out" })
      .optional()
      .describe(
        "Set true for a server that offers HTTP Digest with MD5 only, as many devices do. MD5 is weak: whoever sees the exchange can try passwords against it quickly. SHA-256 is still used when the server offers it.",
      ),
  })
  .meta({ allOf: [ONE_USERNAME, ...ONE_SOURCE.allOf] });

/** A region or a service, as it is in what is signed. */
const awsScopeName = z
  .string({ error: "must be a string" })
  .regex(/^[a-z0-9-]{1,64}$/, {
    error: "must be 1 to 64 lower-case letters, digits or '-'",
  });

const awsCredentials = z
  .strictObject({
    type: z
      .literal(AWS_CREDENTIALS)
      .describe(
        "Signs each request with AWS Signature Version 4, for Amazon SQS, S3, IoT Core, or a private API behind API Gateway or a Lambda function URL. The secret itself is never sent.",
      ),
    region: awsScopeName.describe(
      "The AWS region the request is signed for, for example eu-west-1. It is not read from the address.",
    ),
    service: awsScopeName.describe(
      "The name AWS uses for the service in a signature: sqs, s3, execute-api for API Gateway, lambda for a function URL.",
    ),
    accessKeyId: z
      .string({ error: "must be a string" })
      .max(MAX_AUTH_VALUE_LENGTH, { error: "is too long" })
      .superRefine((value, ctx) => {
        const problem = awsValueProblem("accessKeyId", value);
        if (problem !== undefined)
          ctx.addIssue({ code: "custom", message: problem });
      })
      .optional()
      .describe(
        "The access key id as it is. It is an identifier and not a secret. Give accessKeyId or accessKeyIdEnv, not both.",
      ),
    accessKeyIdEnv: envVarName
      .optional()
      .describe(
        "Name of the environment variable that holds the access key id, for example AWS_ACCESS_KEY_ID.",
      ),
    env: envVarName
      .optional()
      .describe(
        "Name of the environment variable that holds the secret access key, for example AWS_SECRET_ACCESS_KEY. The key itself never goes in this file. Give env or keychain, not both.",
      ),
    keychain: keychainName
      .optional()
      .describe(
        "Name of an entry in the operating system's keychain that holds the secret access key, as <service>/<account>, stored with 'instant-mcp secret set'.",
      ),
    sessionTokenEnv: envVarName
      .optional()
      .describe(
        "Name of the environment variable that holds the session token, for temporary keys only, for example AWS_SESSION_TOKEN. When it is named, it must have a value.",
      ),
  })
  .meta({
    allOf: [
      { oneOf: [oneSource("accessKeyId"), oneSource("accessKeyIdEnv")] },
      ...ONE_SOURCE.allOf,
    ],
  });

/** What is wrong with the places an `aws-sigv4` section names, if anything. */
function awsSourceIssues(
  value: z.output<typeof awsCredentials>,
): { path: string[]; message: string }[] {
  const issues: { path: string[]; message: string }[] = [];
  for (const [first, second] of [
    ["accessKeyId", "accessKeyIdEnv"],
    ["env", "keychain"],
  ] as const) {
    const given = [value[first], value[second]].filter((v) => v !== undefined);
    if (given.length === 0)
      issues.push({
        path: [first],
        message: `is required, unless ${second} is given`,
      });
    if (given.length === 2)
      issues.push({
        path: [],
        message: `must have ${first} or ${second}, not both`,
      });
  }
  if (
    value.accessKeyId !== undefined &&
    isTemporaryKeyId(value.accessKeyId) &&
    value.sessionTokenEnv === undefined
  )
    issues.push({
      path: ["sessionTokenEnv"],
      message:
        "is required: an accessKeyId that begins with ASIA is a temporary one, which AWS accepts only with its session token",
    });
  return issues;
}

const wssUsernameCredentials = z
  .strictObject({
    type: z
      .literal(WSS_USERNAME_CREDENTIALS)
      .describe(
        "Sends a username and a password as a WS-Security username token, in the header of the SOAP envelope. Only with api.soap.",
      ),
    passwordType: z
      .enum(WSS_PASSWORD_TYPES, { error: "must be 'text' or 'digest'" })
      .describe(
        "How the token carries the password, as the service asks for it: 'text' as it is, which needs an https address in api.soap.url; 'digest' as a SHA-1 digest with a nonce and the time, both new for every request.",
      ),
    username: z
      .string({ error: "must be a string" })
      .min(1, { error: "must not be empty" })
      .max(MAX_AUTH_VALUE_LENGTH, { error: "is too long" })
      .superRefine((value, ctx) => {
        const problem = wssValueProblem(value);
        if (problem !== undefined)
          ctx.addIssue({ code: "custom", message: problem });
      })
      .optional()
      .describe(
        "The username as it is, when it is not a secret. Give username, usernameEnv or usernameKeychain, one of them.",
      ),
    usernameEnv: envVarName
      .optional()
      .describe(
        "Name of the environment variable that holds the username. The value is treated as a secret.",
      ),
    usernameKeychain: keychainName
      .optional()
      .describe(
        "Name of an entry in the operating system's keychain that holds the username, as <service>/<account>. The value is treated as a secret.",
      ),
    env: envVarName
      .optional()
      .describe(
        "Name of the environment variable that holds the password. The password itself never goes in this file. Give env or keychain, not both.",
      ),
    keychain: keychainName
      .optional()
      .describe(
        "Name of an entry in the operating system's keychain that holds the password, as <service>/<account>, stored with 'instant-mcp secret set'.",
      ),
  })
  .meta({ allOf: [ONE_USERNAME, ...ONE_SOURCE.allOf] });

/** The username a section names; {@link pairSourceIssues} checked it is one. */
function usernameOf(value: {
  readonly username?: string | undefined;
  readonly usernameEnv?: string | undefined;
  readonly usernameKeychain?: string | undefined;
}): BasicUsername {
  if (value.usernameEnv !== undefined)
    return { usernameEnv: value.usernameEnv };
  return value.usernameKeychain !== undefined
    ? { usernameKeychain: value.usernameKeychain }
    : { username: value.username ?? "" };
}

/**
 * What is wrong with the places a section with a username and a password
 * names, if anything.
 */
function pairSourceIssues(
  value:
    | z.output<typeof basicCredentials>
    | ((
        | z.output<typeof digestCredentials>
        | z.output<typeof wssUsernameCredentials>
      ) & {
        readonly emptyPassword?: undefined;
      }),
): { path: string[]; message: string }[] {
  const issues: { path: string[]; message: string }[] = [];
  const given = (keys: readonly (keyof typeof value)[]) =>
    keys.filter((key) => value[key] !== undefined);
  const username = given(["username", "usernameEnv", "usernameKeychain"]);
  const password = given(["env", "keychain", "emptyPassword"]);
  if (username.length === 0)
    issues.push({
      path: ["username"],
      message: "is required, unless usernameEnv or usernameKeychain is given",
    });
  else if (username.length > 1)
    issues.push({
      path: [],
      message: `must have one of username, usernameEnv and usernameKeychain, not ${username.join(" and ")}`,
    });
  if (password.length === 0)
    issues.push({
      path: ["env"],
      message:
        value.type === BASIC_CREDENTIALS
          ? "is required, unless keychain is given, or emptyPassword: true for an API that takes no password"
          : "is required, unless keychain is given",
    });
  else if (password.length > 1)
    issues.push({
      path: [],
      message:
        value.type === BASIC_CREDENTIALS
          ? `must have one of env, keychain and emptyPassword, not ${password.join(" and ")}`
          : "must have env or keychain, not both",
    });
  // Nothing else in the section could be the secret, and a secret never goes
  // in the file.
  if (value.emptyPassword === true && value.username !== undefined)
    issues.push({
      path: ["username"],
      message:
        "must not be written here with emptyPassword: true: the username is then the secret, so name it with usernameEnv or usernameKeychain",
    });
  return issues;
}

// The types whose secret is one value, sent as it is: alone, or
// several together in a list.
const valueSections = [
  z
    .strictObject({
      type: z
        .literal("bearer")
        .describe('Sends the secret as "Authorization: Bearer <value>".'),
      ...credentialSource,
    })
    .meta(ONE_SOURCE),
  z
    .strictObject({
      type: z
        .literal("header")
        .describe(
          "Sends the secret in the header named by credentials.header.",
        ),
      ...credentialSource,
      header: headerName.describe(
        "Header name, for example X-API-Key. Headers the HTTP client manages (Host, Content-Length, Connection, Cookie, and similar) are rejected.",
      ),
    })
    .meta(ONE_SOURCE),
  z
    .strictObject({
      type: z
        .literal(QUERY_CREDENTIALS)
        .describe(
          `Sends the secret in the URL, as the query parameter named by credentials.parameter. Only for an API that takes its key in no other way: ${QUERY_CREDENTIAL_RISK}. Prefer 'header' or 'bearer' when the API accepts one.`,
        ),
      ...credentialSource,
      parameter: z
        .string({ error: "must be a query parameter name" })
        .regex(QUERY_PARAMETER_NAME, {
          error:
            "must be the name of a query parameter alone, without '?', '=' or a value",
        })
        .describe(
          "Query parameter name, for example api_key. A parameter of this name in the API description is not offered to the agent.",
        ),
    })
    .meta(ONE_SOURCE),
  z
    .strictObject({
      type: z
        .literal(COOKIE_CREDENTIALS)
        .describe(
          "Sends the secret as the cookie named by credentials.cookie.",
        ),
      ...credentialSource,
      cookie: z
        .string({ error: "must be a cookie name" })
        .regex(HEADER_NAME, {
          error: "must be the name of a cookie alone, without '=' or a value",
        })
        .max(MAX_HEADER_NAME_LENGTH, { error: "is too long" })
        .describe(
          "Cookie name, for example session_id. A cookie parameter of this name in the API description is not offered to the agent.",
        ),
    })
    .meta(ONE_SOURCE),
  z
    .strictObject({
      type: z
        .literal(SOAP_HEADER_CREDENTIALS)
        .describe(
          "Sends the secret in the SOAP header named by credentials.element. Only with api.soap.",
        ),
      ...credentialSource,
      element: soapHeaderPath.describe(
        "The SOAP header's element as the WSDL names it, or a path to an element in it, for example DeveloperToken or RequesterCredentials/Credentials/Password. It is sent with the operations whose binding asks for the header.",
      ),
    })
    .meta(ONE_SOURCE),
] as const;

/** What is wrong with where a single value comes from, if anything. */
function valueSourceIssue(value: {
  readonly env?: string | undefined;
  readonly keychain?: string | undefined;
}): { path?: string[]; message: string } | undefined {
  if (value.env !== undefined && value.keychain !== undefined)
    return { message: "must have env or keychain, not both" };
  if (value.env === undefined && value.keychain === undefined)
    return { path: ["env"], message: "is required, unless keychain is given" };
  return undefined;
}

function valueRef(
  value: z.output<(typeof valueSections)[number]>,
): ValueCredentialsRef {
  const how =
    value.type === "bearer"
      ? { type: value.type }
      : value.type === "header"
        ? { type: value.type, header: value.header }
        : value.type === COOKIE_CREDENTIALS
          ? { type: value.type, cookie: value.cookie }
          : value.type === SOAP_HEADER_CREDENTIALS
            ? { type: value.type, element: value.element }
            : { type: value.type, parameter: value.parameter };
  return value.keychain !== undefined
    ? { ...how, keychain: value.keychain }
    : { ...how, env: value.env ?? "" };
}

const MAX_DISPLAY_NAME_LENGTH = 100;

// RFC 6749, appendix A.1: visible ASCII. Without the space, which a form
// would not carry unchanged.
const CLIENT_ID = /^[\x21-\x7e]+$/;

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** A name shown to the person on the consent page. */
const displayName = z
  .string({ error: "must be a name" })
  .min(1, { error: "must not be empty" })
  .max(MAX_DISPLAY_NAME_LENGTH, {
    error: `must be at most ${MAX_DISPLAY_NAME_LENGTH} characters`,
  })
  .refine((v) => !hasControlCharacter(v) && v.trim() === v, {
    error:
      "must not contain a line break or a control character, or begin or end with a space",
  });

/** An http(s) URL kept exactly as written: it is compared with token claims. */
const authUrl = z
  .string({ error: "must be an https URL string" })
  .max(MAX_AUTH_VALUE_LENGTH, { error: "is too long" })
  .superRefine((value, ctx) => {
    const problem = authUrlProblem(value);
    if (problem !== undefined)
      ctx.addIssue({ code: "custom", message: problem });
  });

function authUrlProblem(value: string): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "must be an absolute https URL";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    return "must be an https URL";
  if (url.username !== "" || url.password !== "")
    return "must not contain credentials";
  if (url.search !== "" || value.includes("?"))
    return "must not contain a query";
  if (url.hash !== "" || value.includes("#"))
    return "must not contain a fragment";
  return undefined;
}

/** The most scopes `server.auth.provider.scopes` lists. */
export const MAX_PROVIDER_SCOPES = MAX_CREDENTIAL_SCOPES;
/** The most entries of `server.auth.provider.authorizationParams`. */
export const MAX_AUTHORIZATION_PARAMS = 16;

/**
 * Parameters of the authorization request that Instant MCP sets itself. A
 * configuration that could replace one would undo the check it belongs to
 * (the state, PKCE, the nonce, where the answer goes).
 */
const RESERVED_AUTHORIZATION_PARAMS = new Set([
  "client_id",
  "client_secret",
  "redirect_uri",
  "response_type",
  "response_mode",
  "scope",
  "state",
  "nonce",
  "code_challenge",
  "code_challenge_method",
  "request",
  "request_uri",
]);

const PARAM_NAME = /^[A-Za-z0-9_.-]+$/;
const MAX_CLAIM_NAME_LENGTH = 256;

/** An endpoint of the upstream provider, kept as written. A query is allowed. */
const endpointUrl = tokenUrl;

const providerIdentity = z
  .strictObject(
    {
      idToken: z
        .literal(true, {
          error: "must be true, or left out when endpoint is given",
        })
        .optional()
        .describe(
          "true: the person's identity is the ID token the provider returns, verified against the provider's keys. Needs provider.issuer. Give idToken or endpoint, not both.",
        ),
      endpoint: endpointUrl
        .optional()
        .describe(
          "An https URL that returns the person's identity as a JSON object when called with their new upstream token, for a provider without OpenID Connect (GitHub: https://api.github.com/user). Give idToken or endpoint, not both.",
        ),
      subject: z
        .string({ error: "must be a claim name" })
        .min(1, { error: "must not be empty" })
        .max(MAX_CLAIM_NAME_LENGTH, { error: "is too long" })
        .describe(
          "The claim of that identity that is the account's stable id, taken as a string: sub for an ID token, id at GitHub. Never a login name or an email address, which can change hands.",
        ),
    },
    { error: "must be a mapping with subject and either idToken or endpoint" },
  )
  .superRefine((value, ctx) => {
    if (value.idToken !== undefined && value.endpoint !== undefined)
      ctx.addIssue({
        code: "custom",
        message: "must have idToken or endpoint, not both",
      });
    else if (value.idToken === undefined && value.endpoint === undefined)
      ctx.addIssue({
        code: "custom",
        path: ["idToken"],
        message: "is required, unless endpoint is given",
      });
  });

const providerScopes = z
  .array(scopeName, { error: "must be a list of scope names" })
  .max(MAX_PROVIDER_SCOPES, {
    error: `must not list more than ${MAX_PROVIDER_SCOPES} scopes`,
  })
  .refine((v) => new Set(v).size === v.length, {
    error: "must not name the same scope twice",
  })
  .meta({ uniqueItems: true })
  .optional()
  .default([]);

const authorizationParams = z
  .record(
    z
      .string()
      .regex(PARAM_NAME, {
        error: "must be a parameter name of letters, digits, _ . or -",
      })
      .max(MAX_CLAIM_NAME_LENGTH, { error: "is too long" }),
    z
      .string({ error: "must be a string" })
      .max(MAX_AUTH_VALUE_LENGTH, { error: "is too long" })
      .describe("The value sent for the parameter named by the key, as text."),
    {
      error: "must be a mapping of parameter names to strings",
    },
  )
  .refine((v) => Object.keys(v).length <= MAX_AUTHORIZATION_PARAMS, {
    error: `must not have more than ${MAX_AUTHORIZATION_PARAMS} entries`,
  })
  .superRefine((value, ctx) => {
    for (const name of Object.keys(value))
      if (RESERVED_AUTHORIZATION_PARAMS.has(name.toLowerCase()))
        ctx.addIssue({
          code: "custom",
          path: [name],
          message:
            "is a parameter Instant MCP sets itself and cannot be given here",
        });
  })
  .meta({ maxProperties: MAX_AUTHORIZATION_PARAMS })
  .optional()
  .default({})
  .describe(
    "Further parameters added to the authorization request, for a provider that needs them (Google: access_type: offline, without which it gives no refresh token). Not the ones Instant MCP sets: client_id, redirect_uri, response_type, scope, state, nonce and the PKCE parameters. Default: none.",
  );

/**
 * Where `auth login` listens: an address of this computer, with the port
 * written out, because the provider compares it with what is registered.
 */
const LOOPBACK_REDIRECT =
  /^http:\/\/(?:127\.0\.0\.1|\[::1\]|localhost):(\d{1,5})(?:\/[^?#\\]*)?$/;

const loopbackRedirect = z
  .string({ error: "must be a redirect URI string" })
  .max(MAX_AUTH_VALUE_LENGTH, { error: "is too long" })
  .refine(
    (value) => {
      const port = Number(LOOPBACK_REDIRECT.exec(value)?.[1]);
      return port >= 1 && port <= 65_535;
    },
    {
      error:
        "must be an http URL on 127.0.0.1, [::1] or localhost with a port and without a query, for example http://localhost:8765/callback",
    },
  );

const PROVIDER_ISSUER =
  "For an OpenID provider: its issuer identifier, an https URL, exactly as its ID tokens carry it in iss. The endpoints and keys are read from its discovery document.";

const clientAuthentication = z
  .enum(["basic", "body"], { error: "must be 'basic' or 'body'" })
  .optional()
  .describe(
    "How the client secret is sent to the token endpoint: 'basic' in the Authorization header (HTTP Basic), 'body' in the form. Default: as the issuer's discovery document says, and 'body' when the endpoints are written out.",
  );

const providerClientId = z
  .string({ error: "must be a client id string" })
  .regex(CLIENT_ID, {
    error: "must be a client id: visible characters without spaces",
  })
  .max(MAX_AUTH_VALUE_LENGTH, { error: "is too long" })
  .describe(
    "The id of the client you registered at the provider for this server. It is not a secret.",
  );

/**
 * `credentials.provider`: the fields of `server.auth.provider`, with the
 * same names and rules. A client may have been registered without a secret,
 * and the account's identity need not be read.
 */
const accountProvider = z
  .strictObject(
    {
      name: displayName.describe(
        "What messages call the provider, for example GitHub.",
      ),
      issuer: authUrl
        .optional()
        .describe(
          `${PROVIDER_ISSUER} Give issuer, or the endpoints, not both.`,
        ),
      authorizationEndpoint: endpointUrl
        .optional()
        .describe(
          "For a provider without a discovery document: the https URL 'instant-mcp auth login' opens to sign in. With tokenEndpoint, in place of issuer. It may be left out with refreshTokenEnv, where nobody signs in.",
        ),
      tokenEndpoint: tokenUrl
        .optional()
        .describe(
          "For a provider without a discovery document: the https URL where a refresh token is exchanged. The refresh token and the client secret are sent there. In place of issuer.",
        ),
      revocationEndpoint: tokenUrl
        .optional()
        .describe(
          "The provider's RFC 7009 revocation endpoint, an https URL, when it has one. Tokens that are no longer wanted are revoked there.",
        ),
      clientId: providerClientId,
      clientSecretEnv: envVarName
        .optional()
        .describe(
          "Name of the environment variable that holds that client's secret. The secret itself never goes in this file. Leave it out for a client that was registered without a secret.",
        ),
      clientAuthentication,
      scopes: providerScopes.describe(
        "Scopes 'instant-mcp auth login' asks for. Many providers give a refresh token only with one such as offline_access. Default: none.",
      ),
      authorizationParams,
      identity: providerIdentity
        .meta({
          title: "credentials.provider.identity",
          description:
            "Where the identity of the account that signed in is read from, and which claim of it is its stable id. 'instant-mcp auth status' shows it. Default: it is not read.",
          allOf: [{ oneOf: [oneSource("idToken"), oneSource("endpoint")] }],
        })
        .optional(),
      redirectUri: loopbackRedirect
        .optional()
        .describe(
          "Where 'instant-mcp auth login' receives the answer, for a provider that compares the port or wants localhost: an http URL on 127.0.0.1, [::1] or localhost, with a port. Default: http://127.0.0.1 with a free port and the path /oauth/callback.",
        ),
    },
    {
      error:
        "must be a mapping with name, clientId and the provider's issuer or tokenEndpoint",
    },
  )
  .superRefine((value, ctx) => {
    if (
      value.issuer !== undefined &&
      (value.tokenEndpoint !== undefined ||
        value.authorizationEndpoint !== undefined)
    )
      ctx.addIssue({
        code: "custom",
        message:
          "must have issuer, or authorizationEndpoint and tokenEndpoint, not both",
      });
    else if (value.issuer === undefined && value.tokenEndpoint === undefined)
      ctx.addIssue({
        code: "custom",
        path: ["tokenEndpoint"],
        message: "is required, unless issuer is given",
      });
    if (
      value.clientAuthentication !== undefined &&
      value.clientSecretEnv === undefined
    )
      ctx.addIssue({
        code: "custom",
        path: ["clientAuthentication"],
        message: "is only used with clientSecretEnv",
      });
    if (value.identity?.idToken === true && value.issuer === undefined)
      ctx.addIssue({
        code: "custom",
        path: ["identity", "idToken"],
        message:
          "needs provider.issuer: an ID token is verified against the issuer's keys",
      });
  });

/** Without the keys that are present but undefined. */
function defined(value: z.output<typeof accountProvider>): AccountProvider {
  return Object.fromEntries(
    Object.entries(value).filter(([, field]) => field !== undefined),
  ) as unknown as AccountProvider;
}

const TOKEN_URL =
  "The authorization server's token endpoint, an https URL. What proves who you are (the client secret, or the signed token) is sent there, and nowhere else. Plain http is accepted only with http.allowPrivateNetwork: true, and a private, loopback or link-local address is refused without it.";

const tokenScopes = z
  .array(scopeName, { error: "must be a list of scope names" })
  .max(MAX_CREDENTIAL_SCOPES, {
    error: `must not list more than ${MAX_CREDENTIAL_SCOPES} scopes`,
  })
  .refine((v) => new Set(v).size === v.length, {
    error: "must not name the same scope twice",
  })
  .meta({ uniqueItems: true })
  .optional()
  .default([]);

/** A path to one value of a JSON answer: the syntax of `response.select`, without `[]`. */
const loginJsonPath = z
  .string({ error: "must be a path, such as data.token" })
  .superRefine((value, ctx) => {
    const parsed = parsePath(value);
    if (!parsed.ok) ctx.addIssue({ code: "custom", message: parsed.problem });
    else if (parsed.steps.some((step) => step.kind === "elements"))
      ctx.addIssue({
        code: "custom",
        message: "must name one value, so it cannot have []",
      });
  });

const loginCookieName = z
  .string({ error: "must be a cookie name" })
  .regex(HEADER_NAME, {
    error: "must be the name of a cookie alone, without '=' or a value",
  })
  .max(MAX_HEADER_NAME_LENGTH, { error: "is too long" });

/** Refuses a mapping that has none, or several, of `keys`. */
function exactlyOne(keys: readonly string[]) {
  return (
    value: Readonly<Record<string, unknown>>,
    ctx: z.core.$RefinementCtx,
  ) => {
    const given = keys.filter((key) => value[key] !== undefined);
    if (given.length !== 1)
      ctx.addIssue({
        code: "custom",
        message:
          given.length === 0
            ? `must have one of ${keys.join(", ")}`
            : `must have only one of ${keys.join(", ")}`,
      });
  };
}

const LOGIN_FROM = ["json", "header", "cookie", "body"] as const;
const LOGIN_TO = ["header", "cookie", "query"] as const;

const loginToken = z.strictObject(
  {
    from: z
      .strictObject(
        {
          json: loginJsonPath
            .optional()
            .describe(
              "The path of a text in the JSON answer, such as session.sid. A '.' in a name is written '\\.'.",
            ),
          header: fixedHeaderName
            .optional()
            .describe("The name of a header of the answer."),
          cookie: loginCookieName
            .optional()
            .describe("The name of a cookie the answer sets."),
          body: z
            .literal(true, { error: "must be true" })
            .optional()
            .describe(
              "true when the whole answer is the token, as plain text or as one JSON text.",
            ),
        },
        { error: "must be a mapping with json, header, cookie or body" },
      )
      .superRefine(exactlyOne(LOGIN_FROM))
      .meta({ allOf: [{ oneOf: LOGIN_FROM.map(oneSource) }] })
      .describe("Where the token is in the login's answer."),
    to: z
      .strictObject(
        {
          header: z
            .string({ error: "must be a header name" })
            .regex(HEADER_NAME, { error: "must be a valid HTTP header name" })
            .max(MAX_HEADER_NAME_LENGTH, { error: "is too long" })
            .refine((v) => !RESERVED_HEADERS.has(v.toLowerCase()), {
              error: "must not be a header managed by the HTTP client",
            })
            .optional()
            .describe("The header that carries the token."),
          scheme: z
            .string({ error: "must be a word" })
            .regex(HEADER_NAME, { error: "must be one word, such as Bearer" })
            .max(MAX_HEADER_NAME_LENGTH, { error: "is too long" })
            .optional()
            .describe(
              "With header: a word sent before the token, with a space between them, such as Splunk.",
            ),
          cookie: loginCookieName
            .optional()
            .describe("The cookie that carries the token."),
          query: z
            .string({ error: "must be a query parameter name" })
            .regex(QUERY_PARAMETER_NAME, {
              error:
                "must be the name of a query parameter alone, without '?', '=' or a value",
            })
            .optional()
            .describe(
              `The query parameter that carries the token. Only for an API that takes it in no other way: ${QUERY_CREDENTIAL_RISK}.`,
            ),
        },
        { error: "must be a mapping with header, cookie or query" },
      )
      .superRefine(exactlyOne(LOGIN_TO))
      .superRefine((to, ctx) => {
        if (to.scheme !== undefined && to.header === undefined)
          ctx.addIssue({
            code: "custom",
            path: ["scheme"],
            message: "is only used with header",
          });
      })
      .meta({ allOf: [{ oneOf: LOGIN_TO.map(oneSource) }] })
      .optional()
      .describe(
        'Where every call carries the token. Default: the same cookie for a cookie, and "Authorization: Bearer <token>" for the others.',
      ),
  },
  { error: "must be a mapping with from" },
);

const LOGIN_TEXT =
  'A value under secrets, as "{name}" in quotes, or fixed text. "{{name}}" is the text {name}.';

const loginPath = z
  .string({ error: "must be a string" })
  .regex(/^\/(?!\/)/, { error: "must start with one '/'" })
  .regex(/^[^?#]*$/, {
    error: "must not have a query or a fragment; write parameters under query",
  });

/** The body of a login or a logout. */
const loginBody = (json: string, field: string) =>
  z
    .strictObject(
      {
        json: z.unknown().optional().describe(json),
        form: z
          .record(
            z.string().min(1, { error: "must not be empty" }),
            requestText.describe(field),
            { error: "must be a mapping of field names to strings" },
          )
          .refine((v) => Object.keys(v).length > 0, {
            error: "must have at least one field",
          })
          .optional()
          .describe("A form body (application/x-www-form-urlencoded).")
          .meta({ minProperties: 1 }),
      },
      { error: "must be a mapping with json or form" },
    )
    .superRefine(exactlyOne(["json", "form"]))
    .meta({ allOf: [{ oneOf: ["json", "form"].map(oneSource) }] })
    .describe("What is sent as the body. Not with GET.");

const loginRequest = z
  .strictObject(
    {
      path: loginPath
        .optional()
        .describe(
          "The path under api.baseUrl, starting with '/'. Give path or url, not both.",
        ),
      url: tokenUrl
        .optional()
        .describe(
          "The whole address, for a login on another host. Plain http is accepted only with http.allowPrivateNetwork: true. Give path or url, not both.",
        ),
      method: z
        .enum(["GET", "POST", "PUT"], { error: "must be GET, POST or PUT" })
        .optional()
        .default("POST")
        .describe("The HTTP method. Default: POST."),
      query: z
        .record(
          z.string().min(1, { error: "must not be empty" }),
          requestText.describe("Fixed text. A secret is refused here."),
          { error: "must be a mapping of parameter names to strings" },
        )
        .optional()
        .describe("Query parameters. A secret is not sent here."),
      headers: z
        .record(fixedHeaderName, requestText.describe(LOGIN_TEXT), {
          error: "must be a mapping of header names to strings",
        })
        .superRefine(loginHeaderIssues)
        .optional()
        .describe(
          "Headers of the login. Those of api.headers are sent too when it goes to the API's own origin.",
        ),
      basic: z
        .strictObject(
          {
            username: requestText.describe(LOGIN_TEXT),
            password: requestText.describe(
              'A value under secrets, as "{name}".',
            ),
          },
          { error: "must be a mapping with username and password" },
        )
        .optional()
        .describe("For a login that takes HTTP Basic."),
      body: loginBody(
        'A JSON body: any value, in which the string "{name}" is replaced by that secret, as a value.',
        LOGIN_TEXT,
      ).optional(),
    },
    { error: "must be a mapping with path or url" },
  )
  .superRefine(exactlyOne(["path", "url"]))
  .meta({ allOf: [{ oneOf: ["path", "url"].map(oneSource) }] });

/** The names `api.headers` refuses, but `Authorization` may be a secret. */
function loginHeaderIssues(
  value: Readonly<Record<string, string>>,
  ctx: z.core.$RefinementCtx,
): void {
  const secret = (name: string) =>
    name.toLowerCase() === "authorization" &&
    readText(value[name] ?? "").kind === "input";
  fixedHeaderIssues(
    Object.fromEntries(Object.entries(value).filter(([name]) => !secret(name))),
    ctx,
  );
}

const LOGOUT_TEXT = "Fixed text. The tokens are added by the server.";

const loginLogout = z.strictObject(
  {
    method: z
      .enum(["GET", "POST", "PUT", "DELETE"], {
        error: "must be GET, POST, PUT or DELETE",
      })
      .optional()
      .default("POST")
      .describe("The HTTP method. Default: POST."),
    path: loginPath.describe("The path under api.baseUrl, starting with '/'."),
    query: z
      .record(
        z.string().min(1, { error: "must not be empty" }),
        requestText.describe(LOGOUT_TEXT),
        { error: "must be a mapping of parameter names to strings" },
      )
      .optional()
      .describe("Query parameters."),
    headers: z
      .record(fixedHeaderName, requestText.describe(LOGOUT_TEXT), {
        error: "must be a mapping of header names to strings",
      })
      .superRefine(fixedHeaderIssues)
      .optional()
      .describe("Headers of the logout, beside those of api.headers."),
    body: loginBody(
      "A JSON body: any value. It is fixed.",
      LOGOUT_TEXT,
    ).optional(),
  },
  { error: "must be a mapping with path" },
);

const loginCredentials = z.strictObject({
  type: z
    .literal(LOGIN_CREDENTIALS)
    .describe(
      "Signs in with the API's own login call, and sends the token or the cookie of its answer with every call. For an API that has no API key and no standard sign-in. The token is kept in memory, and every call acts as the one account.",
    ),
  request: loginRequest.meta({
    title: "credentials.request",
    description:
      "The login. It is not a tool, and nothing of its answer but the tokens is used.",
  }),
  secrets: z
    .record(
      z.string().regex(INPUT_NAME),
      z
        .strictObject(credentialSource, {
          error: "must be a mapping with env or keychain",
        })
        .superRefine((value, ctx) => {
          const issue = valueSourceIssue(value);
          if (issue !== undefined) ctx.addIssue({ code: "custom", ...issue });
        })
        .meta(ONE_SOURCE)
        .describe("Where one value is: env or keychain."),
      {
        error: (issue) =>
          issue.code === "invalid_key"
            ? "must be 1 to 64 letters (A-Z, a-z), digits, '_', '-' or '.', and not start with '-' or '.'"
            : "must be a mapping of names to where each value is",
      },
    )
    .refine((v) => Object.keys(v).length > 0, {
      error: "must have at least one entry: a login without a secret is none",
    })
    .refine((v) => Object.keys(v).length <= MAX_LOGIN_SECRETS, {
      error: `must not have more than ${MAX_LOGIN_SECRETS} entries`,
    })
    .meta({ minProperties: 1, maxProperties: MAX_LOGIN_SECRETS })
    .describe(
      'The values the login is given, such as password: { env: EXAMPLE_PASSWORD }. Each is used in request, as "{password}".',
    ),
  tokens: z
    .array(loginToken, { error: "must be a list" })
    .min(1, { error: "must have at least one entry" })
    .max(MAX_LOGIN_TOKENS, {
      error: `must not have more than ${MAX_LOGIN_TOKENS} entries`,
    })
    .describe(
      "What the login gives. Every one must be in its answer, and all are sent with every call.",
    ),
  lifetimeSeconds: z
    .number({ error: "must be a number of seconds" })
    .int({ error: "must be a whole number of seconds" })
    .min(MIN_LOGIN_LIFETIME_SECONDS, {
      error: `must be at least ${MIN_LOGIN_LIFETIME_SECONDS}`,
    })
    .max(MAX_LOGIN_LIFETIME_SECONDS, {
      error: `must be at most ${MAX_LOGIN_LIFETIME_SECONDS} (30 days)`,
    })
    .optional()
    .describe(
      "How long a token is used, in seconds, counted from the login. Default: what expiresIn or the cookie says, or until the API refuses it.",
    ),
  expiresIn: loginJsonPath
    .optional()
    .describe(
      "The path of a number of seconds in the login's JSON answer: how long the token lives. Not used with lifetimeSeconds.",
    ),
  refusedStatus: z
    .array(
      z.literal(LOGIN_REFUSED_STATUSES, {
        error: `must be one of ${LOGIN_REFUSED_STATUSES.join(", ")}`,
      }),
      { error: "must be a list of statuses" },
    )
    .min(1, { error: "must have at least one status" })
    .refine((v) => new Set(v).size === v.length, {
      error: "must not name the same status twice",
    })
    .meta({ uniqueItems: true })
    .optional()
    .default([401])
    .describe(
      "The statuses with which the API says that a call is not signed in. Default: 401. Add 403 only for an API that answers it when there is no session.",
    ),
  logout: loginLogout
    .meta({ title: "credentials.logout" })
    .optional()
    .describe(
      "The call that ends a session, sent with the tokens when the server stops and after a token was replaced. It is not a tool. Default: none is sent.",
    ),
});

/** Where a token of a login goes: as written, or the default for its source. */
function loginDestination(
  token: z.output<typeof loginToken>,
): LoginDestination {
  const { from, to } = token;
  if (to?.header !== undefined)
    return {
      type: "header",
      header: to.header,
      ...(to.scheme !== undefined && { scheme: to.scheme }),
    };
  if (to?.query !== undefined)
    return { type: QUERY_CREDENTIALS, parameter: to.query };
  const cookie = to?.cookie ?? from.cookie;
  return cookie === undefined
    ? { type: "bearer" }
    : { type: COOKIE_CREDENTIALS, cookie };
}

function loginSource(from: z.output<typeof loginToken>["from"]): LoginSource {
  if (from.json !== undefined) return { json: from.json };
  if (from.header !== undefined) return { header: from.header };
  if (from.cookie !== undefined) return { cookie: from.cookie };
  return { body: true };
}

const oneCredential = z
  .discriminatedUnion(
    "type",
    [
      ...valueSections,
      basicCredentials,
      digestCredentials,
      awsCredentials,
      wssUsernameCredentials,
      loginCredentials,
      z
        .strictObject({
          type: z
            .literal(OAUTH_CLIENT_CREDENTIALS)
            .describe(
              'Obtains a short-lived access token from tokenUrl with the OAuth 2.0 client credentials grant, and sends it as "Authorization: Bearer <token>". The token is kept in memory and replaced shortly before it expires. The client proves who it is with clientSecretEnv or with jwt.',
            ),
          tokenUrl: tokenUrl.describe(TOKEN_URL),
          clientIdEnv: envVarName.describe(
            "Name of the environment variable that holds the client id.",
          ),
          clientSecretEnv: envVarName
            .optional()
            .describe(
              "Name of the environment variable that holds the client secret. The secret itself never goes in this file. Give clientSecretEnv or jwt, not both.",
            ),
          jwt: clientAssertion.optional(),
          scopes: tokenScopes.describe(
            "Scopes to ask for. Default: none, and the authorization server decides.",
          ),
          audience: z
            .string({ error: "must be a string" })
            .min(1, { error: "must not be empty" })
            .max(MAX_AUTH_VALUE_LENGTH, { error: "is too long" })
            .optional()
            .describe(
              "Sent as the audience parameter of the token request, for an authorization server that needs one (Auth0, for example). It is not the audience of a signed token, which is jwt.audience.",
            ),
        })
        .meta({
          allOf: [{ oneOf: [oneSource("clientSecretEnv"), oneSource("jwt")] }],
        }),
      z.strictObject({
        type: z
          .literal(OAUTH_JWT_BEARER)
          .describe(
            'Signs a token (JWT) with your private key, exchanges it at tokenUrl for a short-lived access token (the OAuth 2.0 JWT bearer grant), and sends that as "Authorization: Bearer <token>". For a Google service account, for example.',
          ),
        tokenUrl: tokenUrl.describe(TOKEN_URL),
        jwt: grantAssertion,
        scopes: tokenScopes.describe(
          "Sent as the scope parameter of the token request. Google wants the scopes in the signed token instead, as jwt.claims.scope. Default: none.",
        ),
      }),
      z.strictObject({
        type: z
          .literal(ACCOUNT_CREDENTIALS)
          .describe(
            'Renews the access token of one account with an OAuth refresh token, and sends it as "Authorization: Bearer <token>". Every call acts as that account, whoever the caller is. Needs store, where the tokens are kept, encrypted.',
          ),
        provider: accountProvider.meta({
          title: "credentials.provider",
          description:
            "The API's authorization server, and the client you registered there.",
        }),
        refreshTokenEnv: envVarName
          .optional()
          .describe(
            "Name of the environment variable that holds the first refresh token. The token itself never goes in this file. Once it was used, the tokens in the store are used in its place; a different value replaces them. Leave it out to sign in with 'instant-mcp auth login'.",
          ),
      }),
      z.strictObject({
        type: z
          .literal(SIGNED_JWT)
          .describe(
            'Signs a token (JWT) with your private key and sends it as "Authorization: Bearer <token>", for an API that accepts one directly. It is signed again shortly before it expires.',
          ),
        jwt: signedToken.meta({
          title: "credentials.jwt",
          description:
            "The key, and what the token says. issuer or subject is required.",
        }),
      }),
      z.strictObject({
        type: z
          .literal(PERSON_CREDENTIALS)
          .describe(
            `Sends the upstream token of the person who signed in, as "Authorization: Bearer <token>". Only with server.auth.type: ${UPSTREAM_AUTH}, which obtains that token and keeps it in the store. It names no variable: there is no shared secret.`,
          ),
      }),
    ],
    {
      error: `type must be 'bearer', 'header', '${QUERY_CREDENTIALS}', '${COOKIE_CREDENTIALS}', '${SOAP_HEADER_CREDENTIALS}', '${BASIC_CREDENTIALS}', '${DIGEST_CREDENTIALS}', '${AWS_CREDENTIALS}', '${WSS_USERNAME_CREDENTIALS}', '${LOGIN_CREDENTIALS}', '${OAUTH_CLIENT_CREDENTIALS}', '${OAUTH_JWT_BEARER}', '${ACCOUNT_CREDENTIALS}', '${SIGNED_JWT}' or '${PERSON_CREDENTIALS}'`,
    },
  )
  .superRefine((value, ctx) => {
    if (value.type === OAUTH_CLIENT_CREDENTIALS) {
      const { clientSecretEnv, jwt } = value;
      if (clientSecretEnv === undefined && jwt === undefined)
        ctx.addIssue({
          code: "custom",
          path: ["clientSecretEnv"],
          message: "is required, unless jwt is given",
        });
      else if (clientSecretEnv !== undefined && jwt !== undefined)
        ctx.addIssue({
          code: "custom",
          path: ["jwt"],
          message:
            "must not be given with clientSecretEnv: the client proves who it is with one of them",
        });
      return;
    }
    // The key's place is checked with it, and a person's token comes from
    // their sign-in.
    if (value.type === OAUTH_JWT_BEARER || value.type === PERSON_CREDENTIALS)
      return;
    if (value.type === LOGIN_CREDENTIALS) {
      const places = value.tokens.map(loginDestination);
      for (const [index, place] of places.entries()) {
        const first = places.findIndex((other) => samePlace(other, place));
        if (first < index)
          ctx.addIssue({
            code: "custom",
            path: ["tokens", index],
            message: `is sent in ${placeOf(place)}, as tokens[${first}] is: a request carries one of them`,
          });
      }
      return;
    }
    if (value.type === SIGNED_JWT) {
      if (value.jwt.issuer === undefined && value.jwt.subject === undefined)
        ctx.addIssue({
          code: "custom",
          path: ["jwt", "issuer"],
          message: "is required, unless subject is given",
        });
      return;
    }
    if (value.type === ACCOUNT_CREDENTIALS) {
      const { issuer, tokenEndpoint, authorizationEndpoint } = value.provider;
      if (
        value.refreshTokenEnv === undefined &&
        issuer === undefined &&
        tokenEndpoint !== undefined &&
        authorizationEndpoint === undefined
      )
        ctx.addIssue({
          code: "custom",
          path: ["provider", "authorizationEndpoint"],
          message:
            "is required without refreshTokenEnv: instant-mcp auth login opens it to sign in",
        });
      return;
    }
    if (value.type === AWS_CREDENTIALS) {
      for (const issue of awsSourceIssues(value))
        ctx.addIssue({ code: "custom", ...issue });
      return;
    }
    if (
      value.type === BASIC_CREDENTIALS ||
      value.type === DIGEST_CREDENTIALS ||
      value.type === WSS_USERNAME_CREDENTIALS
    ) {
      for (const issue of pairSourceIssues(value))
        ctx.addIssue({ code: "custom", ...issue });
      return;
    }
    const issue = valueSourceIssue(value);
    if (issue !== undefined) ctx.addIssue({ code: "custom", ...issue });
  })
  .transform((value): CredentialsRef => {
    if (value.type === PERSON_CREDENTIALS) return { type: value.type };
    if (value.type === LOGIN_CREDENTIALS)
      return {
        type: value.type,
        request: value.request,
        secrets: new Map(
          Object.entries(value.secrets).map(([name, { env, keychain }]) => [
            name,
            keychain !== undefined ? { keychain } : { env: env ?? "" },
          ]),
        ),
        tokens: value.tokens.map((token) => ({
          from: loginSource(token.from),
          to: loginDestination(token),
        })),
        ...(value.lifetimeSeconds !== undefined && {
          lifetimeSeconds: value.lifetimeSeconds,
        }),
        ...(value.expiresIn !== undefined && { expiresIn: value.expiresIn }),
        refusedStatus: value.refusedStatus,
        ...(value.logout !== undefined && { logout: value.logout }),
      };
    if (value.type === SIGNED_JWT)
      return { type: value.type, jwt: signedTokenRef(value.jwt) };
    if (value.type === ACCOUNT_CREDENTIALS)
      return {
        type: value.type,
        provider: defined(value.provider),
        ...(value.refreshTokenEnv !== undefined && {
          refreshTokenEnv: value.refreshTokenEnv,
        }),
      };
    if (value.type === OAUTH_CLIENT_CREDENTIALS) {
      // No key that is present but undefined.
      const { audience, clientSecretEnv, jwt, ...rest } = value;
      return {
        ...rest,
        ...(jwt === undefined
          ? { clientSecretEnv: clientSecretEnv ?? "" }
          : { jwt: signedTokenRef(jwt) }),
        ...(audience !== undefined && { audience }),
      };
    }
    if (value.type === OAUTH_JWT_BEARER)
      return { ...value, jwt: signedTokenRef(value.jwt) };
    if (value.type === BASIC_CREDENTIALS) {
      const { type } = value;
      const user = usernameOf(value);
      return value.emptyPassword === true
        ? { type, ...user, emptyPassword: true }
        : value.keychain !== undefined
          ? { type, ...user, keychain: value.keychain }
          : { type, ...user, env: value.env ?? "" };
    }
    if (value.type === DIGEST_CREDENTIALS)
      return {
        type: value.type,
        ...usernameOf(value),
        ...(value.keychain !== undefined
          ? { keychain: value.keychain }
          : { env: value.env ?? "" }),
        ...(value.allowMd5 === true && { allowMd5: true as const }),
      };
    if (value.type === AWS_CREDENTIALS)
      return {
        type: value.type,
        region: value.region,
        service: value.service,
        ...(value.accessKeyIdEnv !== undefined
          ? { accessKeyIdEnv: value.accessKeyIdEnv }
          : { accessKeyId: value.accessKeyId ?? "" }),
        ...(value.keychain !== undefined
          ? { keychain: value.keychain }
          : { env: value.env ?? "" }),
        ...(value.sessionTokenEnv !== undefined && {
          sessionTokenEnv: value.sessionTokenEnv,
        }),
      };
    if (value.type === WSS_USERNAME_CREDENTIALS) {
      const { type, passwordType } = value;
      const rest = { type, passwordType, ...usernameOf(value) };
      return value.keychain !== undefined
        ? { ...rest, keychain: value.keychain }
        : { ...rest, env: value.env ?? "" };
    }
    return valueRef(value);
  });

/** The most credentials one request carries. */
export const MAX_CREDENTIALS = 8;

/** The type of a list of credentials that are all sent. Not written in a file. */
export const TOGETHER_CREDENTIALS = "together";

/** Where on a request a credential goes, for an error message. */
function placeOf(ref: CredentialDestination): string {
  if (ref.type === COOKIE_CREDENTIALS) return `the cookie ${ref.cookie}`;
  if (ref.type === SOAP_HEADER_CREDENTIALS)
    return `the SOAP header ${ref.element}`;
  return ref.type === QUERY_CREDENTIALS
    ? `the query parameter ${ref.parameter}`
    : `the ${ref.type === "bearer" ? "Authorization" : ref.header} header`;
}

/** Whether two credentials would be sent in the same place of a request. */
export function samePlace(
  a: CredentialDestination,
  b: CredentialDestination,
): boolean {
  if (a.type === QUERY_CREDENTIALS || b.type === QUERY_CREDENTIALS)
    return (
      a.type === QUERY_CREDENTIALS &&
      b.type === QUERY_CREDENTIALS &&
      sameQueryName(a.parameter, b.parameter)
    );
  if (a.type === COOKIE_CREDENTIALS || b.type === COOKIE_CREDENTIALS)
    return (
      a.type === COOKIE_CREDENTIALS &&
      b.type === COOKIE_CREDENTIALS &&
      sameCookieName(a.cookie, b.cookie)
    );
  if (a.type === SOAP_HEADER_CREDENTIALS || b.type === SOAP_HEADER_CREDENTIALS)
    return (
      a.type === SOAP_HEADER_CREDENTIALS &&
      b.type === SOAP_HEADER_CREDENTIALS &&
      a.element === b.element
    );
  const header = (ref: typeof a | typeof b) =>
    ref.type === "bearer" ? "authorization" : ref.header.toLowerCase();
  return header(a) === header(b);
}

const credentialList = z
  .array(
    z
      .discriminatedUnion("type", valueSections, {
        error: `type must be 'bearer', 'header', '${QUERY_CREDENTIALS}', '${COOKIE_CREDENTIALS}' or '${SOAP_HEADER_CREDENTIALS}' in a list of credentials`,
      })
      .superRefine((value, ctx) => {
        const issue = valueSourceIssue(value);
        if (issue !== undefined) ctx.addIssue({ code: "custom", ...issue });
      })
      .transform(valueRef),
  )
  .min(2, {
    error:
      "must list two credentials or more; write a single one without the list",
  })
  .max(MAX_CREDENTIALS, {
    error: `must not list more than ${MAX_CREDENTIALS} credentials`,
  })
  .superRefine((list, ctx) => {
    for (const [index, ref] of list.entries()) {
      const first = list.findIndex((other) => samePlace(other, ref));
      if (first < index)
        ctx.addIssue({
          code: "custom",
          path: [index],
          message: `is sent in ${placeOf(ref)}, as credentials[${first}] is: a request carries one of them`,
        });
    }
  })
  .transform((all): TogetherCredentialsRef => ({
    type: TOGETHER_CREDENTIALS,
    all,
  }))
  .describe(
    "Several credentials that are all sent with every request, for an API that asks for two together. Each is 'bearer', 'header', 'query', 'cookie' or 'soap-header', with its own env or keychain, and no two go in the same place.",
  );

const credentials = z.union([oneCredential, credentialList]);

const http = z
  .strictObject({
    timeoutMs: positiveInt(MAX_TIMEOUT_MS, "milliseconds")
      .optional()
      .default(DEFAULT_TIMEOUT_MS)
      .describe(
        "Time limit for one upstream request, in milliseconds, including reading the body.",
      ),
    maxResponseBytes: positiveInt(MAX_RESPONSE_BYTES_LIMIT, "bytes")
      .optional()
      .default(DEFAULT_MAX_RESPONSE_BYTES)
      .describe(
        "Largest upstream response body returned to the agent, in bytes. A longer body is cut off.",
      ),
    maxUploadBytes: positiveInt(MAX_UPLOAD_BYTES_LIMIT, "bytes")
      .optional()
      .describe(
        "Largest upload a tool sends, in bytes: a multipart/form-data body with its files, fields and part headers together, or a body that is one text or one file. A call above it is refused and nothing is sent. Default: 1048576 (1 MiB).",
      ),
    maxCallsPerMinute: positiveInt(MAX_CALLS_PER_MINUTE_LIMIT, "calls")
      .optional()
      .describe(
        "Most calls sent to the API, or to the MCP server of api.mcp, in any 60 seconds, for all callers of this process together. A call above the limit sends no request, and the agent is told in how many seconds it can try again. Default: no limit.",
      ),
    allowPrivateNetwork: z
      .boolean({ error: "must be true or false" })
      .optional()
      .default(false)
      .describe(
        "Set true only for a legitimate private API. It allows upstream addresses that are private, loopback, or link-local.",
      ),
  })
  .optional()
  .transform(
    (v) =>
      v ?? {
        timeoutMs: DEFAULT_TIMEOUT_MS,
        maxResponseBytes: DEFAULT_MAX_RESPONSE_BYTES,
        allowPrivateNetwork: false,
      },
  );

export const SERVER_TRANSPORTS = ["stdio", "http"] as const;
export const DEFAULT_SERVER_HOST = "127.0.0.1";
export const DEFAULT_SERVER_PORT = 3000;
export const MAX_PORT = 65_535;

/** Shortest inbound secret `serve` accepts, in characters. */
export const MIN_SERVER_TOKEN_LENGTH = 32;

/**
 * The scope a client adds to ask for a refresh token. It is not something a
 * token needs in order to call this server, and the MCP authorization
 * specification says a server should not name it in a challenge or in its
 * metadata.
 */
export const REFRESH_TOKEN_SCOPE = "offline_access";

function isPlainHttp(value: string): boolean {
  try {
    return new URL(value).protocol === "http:";
  } catch {
    return false;
  }
}

/** The variables that hold shared tokens: one name, or a list of names. */
const sharedTokenEnv = z
  .union(
    [
      envVarName,
      z
        .array(envVarName)
        .min(1, { error: "must name at least one environment variable" })
        .meta({ uniqueItems: true }),
    ],
    {
      error:
        "must be an environment variable name or a list of environment variable names",
    },
  )
  .transform((v): readonly string[] => (typeof v === "string" ? [v] : v))
  .refine((v) => new Set(v).size === v.length, {
    error: "must not name the same environment variable twice",
  });

const bearerAuth = z.strictObject({
  type: z
    .literal("bearer")
    .describe("Callers of /mcp must send a shared token as a bearer token."),
  env: sharedTokenEnv.describe(
    "Name of the environment variable that holds the token, or a list of names. A caller is accepted with the value of any of them. Each value must be at least 32 characters. The token itself never goes in this file.",
  ),
});

const oauthTokens = z
  .strictObject(
    {
      env: sharedTokenEnv.describe(
        "Name of the environment variable that holds a shared token, or a list of names. A caller that sends the value of any of them is accepted without signing in. Each value must be at least 32 characters. The token itself never goes in this file.",
      ),
      allowWrite: z
        .boolean({ error: "must be true or false" })
        .optional()
        .describe(
          "With writeScopes: true lets a caller with a shared token call the write tools too. Default false. Only with writeScopes; without them every accepted caller can call every tool.",
        ),
    },
    { error: "must be a mapping with env" },
  )
  .optional();

/** A scope a challenge or the metadata may name: any but the refresh token's. */
const challengeScope = scopeName.refine((v) => v !== REFRESH_TOKEN_SCOPE, {
  error: `must not be ${REFRESH_TOKEN_SCOPE}: it asks the identity provider for a refresh token, which a client requests by itself; it is not needed to call this server`,
});

/** The most accounts `server.auth.allow.subjects` lists. */
export const MAX_ALLOWED_SUBJECTS = 10_000;
/** The most claims `server.auth.allow.claims` names. */
export const MAX_ALLOWED_CLAIMS = 32;
const MAX_SUBJECT_LENGTH = 255;

/** What differs between the two modes `server.auth.allow` exists for. */
interface AllowText {
  /** Completes "who may ..." in the messages. */
  readonly may: string;
  /** What an unusable subject is told it must be. */
  readonly subject: string;
  readonly subjects: string;
  readonly claim: string;
  readonly claims: string;
  readonly anyone: string;
}

/**
 * `server.auth.allow`: one set of rules for `type: upstream`, where it is
 * compared with the identity the provider returned at sign-in, and for
 * `type: oauth`, where it is compared with each access token.
 */
const allowSection = (text: AllowText) =>
  z
    .strictObject(
      {
        subjects: z
          .array(
            z
              .string({
                error: text.subject,
              })
              .min(1, { error: "must not be empty" })
              .max(MAX_SUBJECT_LENGTH, { error: "is too long" }),
            { error: "must be a list of account ids" },
          )
          .min(1, { error: "must list at least one account id" })
          .max(MAX_ALLOWED_SUBJECTS, {
            error: `must not list more than ${MAX_ALLOWED_SUBJECTS} account ids`,
          })
          .refine((v) => new Set(v).size === v.length, {
            error: "must not name the same account id twice",
          })
          .meta({ uniqueItems: true })
          .optional()
          .describe(text.subjects),
        claims: z
          .record(
            z
              .string()
              .min(1, { error: "a claim name must not be empty" })
              .max(MAX_CLAIM_NAME_LENGTH, { error: "is too long" }),
            z
              .union(
                [
                  z
                    .string()
                    .max(MAX_AUTH_VALUE_LENGTH, { error: "is too long" }),
                  z.number(),
                  z.boolean(),
                ],
                { error: "must be a string, a number, or true or false" },
              )
              .describe(text.claim),
            { error: "must be a mapping of claim names to values" },
          )
          .refine((v) => Object.keys(v).length > 0, {
            error: "must name at least one claim",
          })
          .refine((v) => Object.keys(v).length <= MAX_ALLOWED_CLAIMS, {
            error: `must not name more than ${MAX_ALLOWED_CLAIMS} claims`,
          })
          .meta({ minProperties: 1, maxProperties: MAX_ALLOWED_CLAIMS })
          .optional()
          .describe(text.claims),
        anyone: z
          .literal(true, {
            error: `must be true; leave the field out to limit who may ${text.may}`,
          })
          .optional()
          .describe(text.anyone),
      },
      { error: "must be a mapping with subjects, claims, or anyone: true" },
    )
    .superRefine((value, ctx) => {
      const limited =
        value.subjects !== undefined || value.claims !== undefined;
      if (value.anyone === undefined && !limited)
        ctx.addIssue({
          code: "custom",
          message: `must say who may ${text.may}: subjects, claims, or anyone: true. Nobody is admitted by default`,
        });
      // Read as "either", it would admit everyone; read as "both", it would
      // say nothing. Neither reading is left to chance.
      if (value.anyone === true && limited)
        ctx.addIssue({
          code: "custom",
          path: ["anyone"],
          message: `cannot be combined with subjects or claims: remove it to limit who may ${text.may}, or remove them to admit everyone`,
        });
    });

const upstreamAllow = allowSection({
  may: "sign in",
  subject:
    "must be the provider's id for an account, written as a string (in quotes when it is a number)",
  subjects:
    "The provider's stable ids of the accounts that may sign in, each as a string. Never a login name or an email address: those can change hands.",
  claim:
    "The value the claim named by the key must have. Compared exactly, type included: true is not the text 'true'.",
  claims:
    "Claims the person's identity must carry, every one of them, for example hd: example.com and email_verified: true from a Google ID token.",
  anyone:
    "true: everyone the provider signs in may use this server, each with what the API gives their own account. It has to be written out, and cannot be combined with subjects or claims.",
});

const oauthAllow = allowSection({
  may: "call the server",
  subject:
    "must be the sub claim of a token, written as a string (in quotes when it is a number)",
  subjects:
    "The sub claims of the callers that may use this server, each as a string and compared exactly.",
  claim:
    "The value the claim named by the key must have. Compared exactly, type included: true is not the text 'true'. A claim that is a list, such as groups, matches when one of its members is this value.",
  claims:
    "Claims the access token must carry, every one of them, for example org_id: org_123.",
  anyone:
    "true: every token the issuer gives for the audience is admitted, as without allow. It has to be written out, and cannot be combined with subjects or claims.",
});

/** The section as the rest of the program reads it: no key that is undefined. */
function allowRef(allow: z.output<typeof upstreamAllow>): UpstreamAllow {
  return {
    ...(allow.subjects !== undefined && { subjects: allow.subjects }),
    ...(allow.claims !== undefined && { claims: allow.claims }),
    ...(allow.anyone !== undefined && { anyone: allow.anyone }),
  };
}

const oauthAuth = z.strictObject({
  type: z
    .literal("oauth")
    .describe(
      "Callers of /mcp must send an access token issued by your identity provider.",
    ),
  issuer: authUrl.describe(
    "The authorization server's issuer identifier, an https URL, exactly as its tokens carry it in iss (a trailing slash matters).",
  ),
  audience: z
    .string({ error: "must be a string" })
    .min(1, { error: "must not be empty" })
    .max(MAX_AUTH_VALUE_LENGTH, { error: "is too long" })
    .describe(
      "The value a token must carry in aud. Normally this server's public URL. Must be an https URL unless resource is set.",
    ),
  resource: authUrl
    .optional()
    .describe(
      "This server's public URL, when it differs from audience. Defaults to audience.",
    ),
  requiredScopes: z
    .array(challengeScope, { error: "must be a list of scope names" })
    .refine((v) => new Set(v).size === v.length, {
      error: "must not name the same scope twice",
    })
    .meta({ uniqueItems: true })
    .optional()
    .default([])
    .describe(
      "Scopes every token must carry. When empty, every token the issuer gives for the audience is accepted.",
    ),
  writeScopes: z
    .array(challengeScope, { error: "must be a list of scope names" })
    .refine((v) => new Set(v).size === v.length, {
      error: "must not name the same scope twice",
    })
    .meta({ uniqueItems: true })
    .optional()
    .default([])
    .describe(
      "Scopes a token must carry, in addition to requiredScopes, to call a tool whose operation is a write (allowWrite: true). A token without them can list every tool and call the read tools. Default: none; every accepted token can call every tool.",
    ),
  allow: oauthAllow
    .meta({
      title: "server.auth.allow",
      description:
        "Who may call the server, compared with the claims of each access token. A caller must satisfy every form given; one who does not is answered 403. Default: every token the issuer gives for the audience is accepted.",
      minProperties: 1,
    })
    .optional(),
  impliedScopes: z
    .record(
      scopeName,
      z
        .array(scopeName, { error: "must be a list of scope names" })
        .min(1, { error: "must name at least one scope" })
        .describe(
          "The scopes that the scope named by the key implies. At least one.",
        ),
      { error: "must be a map from a scope name to a list of scope names" },
    )
    .optional()
    .default({})
    .describe(
      "For an identity provider whose scopes form a hierarchy: each key is a broader scope, and its value lists the scopes it implies. A token that carries the broader scope is treated as carrying those too. Default: none; scopes are compared by name.",
    ),
  tokens: oauthTokens.meta({
    title: "server.auth.tokens",
    description:
      "Shared tokens accepted beside the identity provider's, for a script or a health check that cannot sign in. Default: none.",
  }),
  allowPrivateNetwork: z
    .boolean({ error: "must be true or false" })
    .optional()
    .default(false)
    .describe(
      "Set true only for an identity provider on your own network or a local one. It allows the issuer to use plain http and a private, loopback, or link-local address.",
    ),
});

/** The most clients `server.auth.clients.registered` lists. */
export const MAX_REGISTERED_CLIENTS = 64;
/** The most redirect URIs of one registered client. */
export const MAX_REDIRECT_URIS = 16;
/** The most hosts `server.auth.clients.metadataDocumentHosts` lists. */
export const MAX_METADATA_DOCUMENT_HOSTS = 64;

export const DEFAULT_ACCESS_TOKEN_MINUTES = 15;
export const MIN_ACCESS_TOKEN_MINUTES = 5;
export const MAX_ACCESS_TOKEN_MINUTES = 60;
export const DEFAULT_REFRESH_TOKEN_DAYS = 30;
export const MAX_REFRESH_TOKEN_DAYS = 365;

// A DNS name as a URL's host has it: lower case, at least two labels.
const HOST_NAME =
  /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "[::1]", "localhost"]);

/**
 * Why a value is not a redirect URI a registered client may have, or
 * undefined when it is one: https, or http on a loopback address, which is
 * where a program on the person's own computer listens.
 */
export function redirectUriProblem(value: string): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "must be an absolute URL";
  }
  if (url.hash !== "" || value.includes("#"))
    return "must not contain a fragment";
  if (url.username !== "" || url.password !== "")
    return "must not contain credentials";
  if (url.protocol === "https:") return undefined;
  if (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname))
    return undefined;
  return "must be an https URL, or an http URL on 127.0.0.1, [::1] or localhost";
}

const redirectUri = z
  .string({ error: "must be a redirect URI string" })
  .max(MAX_AUTH_VALUE_LENGTH, { error: "is too long" })
  .superRefine((value, ctx) => {
    const problem = redirectUriProblem(value);
    if (problem !== undefined)
      ctx.addIssue({ code: "custom", message: problem });
  });

const upstreamProvider = z
  .strictObject(
    {
      name: displayName.describe(
        "What the consent page calls the provider, for example GitHub.",
      ),
      issuer: authUrl
        .optional()
        .describe(
          `${PROVIDER_ISSUER} Give issuer, or authorizationEndpoint and tokenEndpoint, not both.`,
        ),
      authorizationEndpoint: endpointUrl
        .optional()
        .describe(
          "For a provider without a discovery document: the https URL people are sent to in order to sign in. With tokenEndpoint, in place of issuer.",
        ),
      tokenEndpoint: endpointUrl
        .optional()
        .describe(
          "For a provider without a discovery document: the https URL where a code and a refresh token are exchanged. The client secret is sent there. With authorizationEndpoint, in place of issuer.",
        ),
      revocationEndpoint: endpointUrl
        .optional()
        .describe(
          "The provider's RFC 7009 revocation endpoint, an https URL, when it has one. A removed person's upstream tokens are revoked there.",
        ),
      clientId: providerClientId,
      clientSecretEnv: envVarName.describe(
        "Name of the environment variable that holds that client's secret. The secret itself never goes in this file.",
      ),
      clientAuthentication,
      scopes: providerScopes.describe(
        "Scopes asked of the provider, the same for everyone, and shown on the consent page. Ask for read scopes when no write operation is allowed. Default: none.",
      ),
      authorizationParams,
      identity: providerIdentity.meta({
        title: "server.auth.provider.identity",
        description:
          "Where the identity of the person who signed in is read from, and which claim of it is their stable id.",
        allOf: [{ oneOf: [oneSource("idToken"), oneSource("endpoint")] }],
      }),
    },
    {
      error:
        "must be a mapping with name, clientId, clientSecretEnv, identity and the provider's issuer or endpoints",
    },
  )
  .superRefine((value, ctx) => {
    const written =
      value.authorizationEndpoint !== undefined ||
      value.tokenEndpoint !== undefined;
    if (value.issuer !== undefined && written) {
      ctx.addIssue({
        code: "custom",
        message:
          "must have issuer, or authorizationEndpoint and tokenEndpoint, not both",
      });
      return;
    }
    if (value.issuer === undefined) {
      for (const key of ["authorizationEndpoint", "tokenEndpoint"] as const)
        if (value[key] === undefined)
          ctx.addIssue({
            code: "custom",
            path: [key],
            message: "is required, unless issuer is given",
          });
      // An ID token is checked against the issuer's keys.
      if (value.identity.idToken === true)
        ctx.addIssue({
          code: "custom",
          path: ["identity", "idToken"],
          message:
            "needs provider.issuer: an ID token is verified against the issuer's keys",
        });
    }
  });

const registeredClient = z.strictObject(
  {
    clientId: z
      .string({ error: "must be a client id string" })
      .regex(CLIENT_ID, {
        error: "must be a client id: visible characters without spaces",
      })
      .max(MAX_AUTH_VALUE_LENGTH, { error: "is too long" })
      .describe(
        "The client id the person or an administrator enters in the client.",
      ),
    name: displayName.describe("What the consent page calls the client."),
    redirectUris: z
      .array(redirectUri, { error: "must be a list of redirect URIs" })
      .min(1, { error: "must list at least one redirect URI" })
      .max(MAX_REDIRECT_URIS, {
        error: `must not list more than ${MAX_REDIRECT_URIS} redirect URIs`,
      })
      .refine((v) => new Set(v).size === v.length, {
        error: "must not name the same redirect URI twice",
      })
      .meta({ uniqueItems: true })
      .describe(
        "The client's redirect URIs: https, or http on 127.0.0.1, [::1] or localhost. Each is compared as text; only the port of a loopback address is not compared.",
      ),
  },
  { error: "must be a mapping with clientId, name and redirectUris" },
);

const upstreamClients = z
  .strictObject(
    {
      registered: z
        .array(registeredClient, { error: "must be a list of clients" })
        .max(MAX_REGISTERED_CLIENTS, {
          error: `must not list more than ${MAX_REGISTERED_CLIENTS} clients`,
        })
        .refine((v) => new Set(v.map((c) => c.clientId)).size === v.length, {
          error: "must not name the same clientId twice",
        })
        .optional()
        .default([])
        .describe(
          "Clients registered by hand, for a client that cannot identify itself with a Client ID Metadata Document: each a mapping with clientId, name and redirectUris. They have no secret. Default: none.",
        ),
      metadataDocumentHosts: z
        .array(
          z.string({ error: "must be a host name" }).regex(HOST_NAME, {
            error:
              "must be a host name in lower case, without a scheme, a port or a path",
          }),
          { error: "must be a list of host names" },
        )
        .min(1, {
          error:
            "must list at least one host; leave the field out to accept a document from any public host",
        })
        .max(MAX_METADATA_DOCUMENT_HOSTS, {
          error: `must not list more than ${MAX_METADATA_DOCUMENT_HOSTS} hosts`,
        })
        .refine((v) => new Set(v).size === v.length, {
          error: "must not name the same host twice",
        })
        .meta({ uniqueItems: true })
        .optional()
        .describe(
          "When set, a client's metadata document is accepted only from these hosts, each matched exactly, for example claude.ai. Default: any public https host.",
        ),
    },
    { error: "must be a mapping with registered or metadataDocumentHosts" },
  )
  .optional();

const upstreamTokens = z
  .strictObject(
    {
      accessTokenMinutes: z
        .number({ error: "must be a number" })
        .int({ error: "must be an integer" })
        .min(MIN_ACCESS_TOKEN_MINUTES, {
          error: `must be at least ${MIN_ACCESS_TOKEN_MINUTES}`,
        })
        .max(MAX_ACCESS_TOKEN_MINUTES, {
          error: `must be at most ${MAX_ACCESS_TOKEN_MINUTES}`,
        })
        .optional()
        .default(DEFAULT_ACCESS_TOKEN_MINUTES)
        .describe(
          `How long an access token Instant MCP issues is valid, in minutes, from ${MIN_ACCESS_TOKEN_MINUTES} to ${MAX_ACCESS_TOKEN_MINUTES}. Default ${DEFAULT_ACCESS_TOKEN_MINUTES}.`,
        ),
      refreshTokenDays: positiveInt(MAX_REFRESH_TOKEN_DAYS, "days")
        .optional()
        .default(DEFAULT_REFRESH_TOKEN_DAYS)
        .describe(
          `After this many days without use, a refresh token Instant MCP issued ends and the person signs in again. Default ${DEFAULT_REFRESH_TOKEN_DAYS}.`,
        ),
      env: sharedTokenEnv
        .optional()
        .describe(
          "Name of the environment variable that holds a shared token, or a list of names. A caller that sends the value of any of them is accepted without signing in. It has no account at the API, so it can list the tools and not call them. Each value must be at least 32 characters. Default: none.",
        ),
    },
    {
      error:
        "must be a mapping with accessTokenMinutes, refreshTokenDays or env",
    },
  )
  .optional();

const upstreamAuth = z.strictObject({
  type: z
    .literal(UPSTREAM_AUTH)
    .describe(
      "Instant MCP signs each person in at the API's own provider and calls the API with that person's token. Callers of /mcp send a token Instant MCP issued.",
    ),
  publicUrl: authUrl.describe(
    "This server's URL as clients reach it, an https URL that normally ends in /mcp. Tokens are issued for it, and its origin is the issuer.",
  ),
  provider: upstreamProvider.meta({
    title: "server.auth.provider",
    description:
      "The API's authorization server, where Instant MCP is one client that you registered by hand.",
  }),
  // Not optional, and without a default: the safe answer to "who may sign
  // in" is nobody, so it has to be stated.
  allow: upstreamAllow.meta({
    title: "server.auth.allow",
    description:
      "Who may sign in. Required: nobody is admitted by default. A person must satisfy every form given.",
    minProperties: 1,
  }),
  clients: upstreamClients.meta({
    title: "server.auth.clients",
    description:
      "Which MCP clients may ask people to sign in. Without it, any client that identifies itself with a Client ID Metadata Document on a public https host.",
  }),
  tokens: upstreamTokens.meta({
    title: "server.auth.tokens",
    description:
      "Lifetimes of the tokens Instant MCP issues to clients, and shared tokens accepted beside them.",
  }),
  allowPrivateNetwork: z
    .boolean({ error: "must be true or false" })
    .optional()
    .default(false)
    .describe(
      "Set true only for an identity provider on your own network or a local one. It allows the issuer to use plain http and a private, loopback, or link-local address. With type: upstream it allows the same of publicUrl and of the provider's endpoints.",
    ),
});

/** The section as the rest of the program reads it: no key that is undefined. */
function upstreamAuthRef(v: z.output<typeof upstreamAuth>): UpstreamAuthRef {
  const { provider, allow } = v;
  const { identity } = provider;
  return {
    type: v.type,
    publicUrl: v.publicUrl,
    provider: {
      name: provider.name,
      ...(provider.issuer !== undefined && { issuer: provider.issuer }),
      ...(provider.authorizationEndpoint !== undefined && {
        authorizationEndpoint: provider.authorizationEndpoint,
      }),
      ...(provider.tokenEndpoint !== undefined && {
        tokenEndpoint: provider.tokenEndpoint,
      }),
      ...(provider.revocationEndpoint !== undefined && {
        revocationEndpoint: provider.revocationEndpoint,
      }),
      clientId: provider.clientId,
      clientSecretEnv: provider.clientSecretEnv,
      ...(provider.clientAuthentication !== undefined && {
        clientAuthentication: provider.clientAuthentication,
      }),
      scopes: provider.scopes,
      authorizationParams: provider.authorizationParams,
      // The checks above leave exactly one of the two.
      identity:
        identity.endpoint !== undefined
          ? { subject: identity.subject, endpoint: identity.endpoint }
          : { subject: identity.subject, idToken: true },
    },
    allow: allowRef(allow),
    clients: {
      registered: v.clients?.registered ?? [],
      ...(v.clients?.metadataDocumentHosts !== undefined && {
        metadataDocumentHosts: v.clients.metadataDocumentHosts,
      }),
    },
    tokens: {
      accessTokenMinutes:
        v.tokens?.accessTokenMinutes ?? DEFAULT_ACCESS_TOKEN_MINUTES,
      refreshTokenDays:
        v.tokens?.refreshTokenDays ?? DEFAULT_REFRESH_TOKEN_DAYS,
      ...(v.tokens?.env !== undefined && { env: v.tokens.env }),
    },
    allowPrivateNetwork: v.allowPrivateNetwork,
  };
}

/**
 * Who may call the HTTP transport. `bearer` names environment variables that
 * hold a shared secret (several names allow rotation) and never holds the
 * secret. `oauth` names the authorization server whose access tokens are
 * accepted; it holds no secret at all. `upstream` makes Instant MCP that
 * authorization server, with the API's provider behind it; it names the
 * variable that holds the client secret.
 */
const serverAuth = z
  .discriminatedUnion("type", [bearerAuth, oauthAuth, upstreamAuth], {
    error: `type must be 'bearer', 'oauth' or '${UPSTREAM_AUTH}'`,
  })
  .superRefine((v, ctx) => {
    if (v.type === UPSTREAM_AUTH) {
      if (v.allowPrivateNetwork) return;
      const urls: readonly (readonly [
        readonly string[],
        string | undefined,
      ])[] = [
        [["publicUrl"], v.publicUrl],
        [["provider", "issuer"], v.provider.issuer],
        [
          ["provider", "authorizationEndpoint"],
          v.provider.authorizationEndpoint,
        ],
        [["provider", "tokenEndpoint"], v.provider.tokenEndpoint],
        [["provider", "revocationEndpoint"], v.provider.revocationEndpoint],
        [["provider", "identity", "endpoint"], v.provider.identity.endpoint],
      ];
      for (const [path, value] of urls)
        if (value !== undefined && isPlainHttp(value))
          ctx.addIssue({
            code: "custom",
            path: [...path],
            message:
              "must use https; plain http is accepted only with allowPrivateNetwork: true",
          });
      return;
    }
    if (v.type !== "oauth") return;
    // Without `resource`, the audience is this server's URL.
    if (v.resource === undefined) {
      const problem = authUrlProblem(v.audience);
      if (problem !== undefined)
        ctx.addIssue({
          code: "custom",
          path: ["audience"],
          message: `${problem}, or set resource to this server's URL`,
        });
    }
    // Every token carries a required scope, so it would separate nobody.
    v.writeScopes.forEach((scope, index) => {
      if (v.requiredScopes.includes(scope))
        ctx.addIssue({
          code: "custom",
          path: ["writeScopes", index],
          message:
            "must not also be in requiredScopes: every accepted token carries it, so it would not limit who can call a write tool",
        });
    });
    // It would say that a shared token is limited when nothing limits it.
    if (v.tokens?.allowWrite !== undefined && v.writeScopes.length === 0)
      ctx.addIssue({
        code: "custom",
        path: ["tokens", "allowWrite"],
        message:
          "is only used with writeScopes: without them every accepted caller can call every tool",
      });
    if (v.allowPrivateNetwork) return;
    for (const key of ["issuer", "resource"] as const) {
      if (v[key] !== undefined && isPlainHttp(v[key]))
        ctx.addIssue({
          code: "custom",
          path: [key],
          message:
            "must use https; plain http is accepted only with allowPrivateNetwork: true",
        });
    }
    if (v.resource === undefined && isPlainHttp(v.audience))
      ctx.addIssue({
        code: "custom",
        path: ["audience"],
        message:
          "must use https; plain http is accepted only with allowPrivateNetwork: true",
      });
  })
  .transform((v): ServerAuthRef =>
    v.type === "bearer"
      ? v
      : v.type === UPSTREAM_AUTH
        ? upstreamAuthRef(v)
        : {
            type: "oauth",
            issuer: v.issuer,
            audience: v.audience,
            resource: v.resource ?? v.audience,
            requiredScopes: v.requiredScopes,
            writeScopes: v.writeScopes,
            impliedScopes: v.impliedScopes,
            ...(v.tokens !== undefined && {
              tokens: {
                env: v.tokens.env,
                allowWrite: v.tokens.allowWrite ?? false,
              },
            }),
            ...(v.allow !== undefined && { allow: allowRef(v.allow) }),
            allowPrivateNetwork: v.allowPrivateNetwork,
          },
  )
  .optional();

const ORIGIN_MESSAGE =
  "must be an origin as a browser sends it: http or https, a host, and a port if it is not the default, in lower case, with no path and no trailing slash";

/**
 * One origin a browser page may call `/mcp` from. It is compared with the
 * `Origin` header as text, so it has to be written the way a browser writes
 * it. `*` and `null` are not origins and are refused.
 */
const corsOrigin = z
  .string({ error: ORIGIN_MESSAGE })
  .max(MAX_AUTH_VALUE_LENGTH, { error: "is too long" })
  .refine((v) => isSerializedOrigin(v), { error: ORIGIN_MESSAGE })
  .meta({ pattern: "^https?://[^/?#@\\s*]+$" });

/**
 * True when `value` is what `new URL(value).origin` gives back. `URL` accepts
 * `*` in a host name; it is refused here so that nothing reads as a pattern.
 */
function isSerializedOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.origin === value &&
      !value.includes("*")
    );
  } catch {
    return false;
  }
}

const serverCors = z
  .strictObject(
    {
      allowedOrigins: z
        .array(corsOrigin, { error: "must be a list of origins" })
        .refine((v) => new Set(v).size === v.length, {
          error: "must not name the same origin twice",
        })
        .meta({ uniqueItems: true })
        .optional()
        .default([])
        .describe(
          "Origins of the web pages that may call /mcp from a browser, for example https://inspector.example.com. Each is matched exactly; there is no wildcard. Default: none.",
        ),
    },
    { error: "must be a mapping with allowedOrigins" },
  )
  .optional();

/**
 * A server name: what `install --name` accepts too. It is a field name in a
 * client's configuration and part of a tool's prefix there, so it is plain.
 */
export const SERVER_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

const SERVER_NAME_ERROR =
  "must be 1 to 64 letters, digits, '-' or '_', and start with a letter or digit";

/** How `serve` is reached. Command-line flags and PORT override these. */
const server = z
  .strictObject({
    name: z
      .string({ error: SERVER_NAME_ERROR })
      .regex(SERVER_NAME_PATTERN, { error: SERVER_NAME_ERROR })
      .optional()
      .describe(
        "The name the server gives itself when a client connects (serverInfo.name). Default: instant-mcp. The INSTANT_MCP_NAME environment variable overrides it. A client that lists servers by the name of its own entry, as most do, does not show it.",
      ),
    transport: z
      .enum(SERVER_TRANSPORTS, { error: "must be 'stdio' or 'http'" })
      .optional()
      .default("stdio")
      .describe(
        "stdio: the client starts the process. http: listen for Streamable HTTP. The --transport option of serve overrides it.",
      ),
    host: z
      .string({ error: "must be a host name or IP address" })
      .regex(/^[A-Za-z0-9.\-:[\]]+$/, {
        error: "must be a host name or IP address",
      })
      .optional()
      .default(DEFAULT_SERVER_HOST)
      .describe(
        "Address the HTTP transport listens on. Without server.auth it must be a loopback address (127.0.0.1, ::1, or localhost). The --host option overrides it.",
      ),
    port: z
      .number({ error: "must be a number" })
      .int({ error: "must be an integer" })
      .min(0, { error: "must be at least 0" })
      .max(MAX_PORT, { error: `must be at most ${MAX_PORT}` })
      .optional()
      .default(DEFAULT_SERVER_PORT)
      .describe(
        "Port the HTTP transport listens on. 0 picks a free port. The PORT environment variable and the --port option override it.",
      ),
    auth: serverAuth.meta({
      title: "server.auth",
      description:
        "Who may call the HTTP transport. Without it, the HTTP transport accepts every caller and listens on a loopback address only.",
    }),
    cors: serverCors.meta({
      title: "server.cors",
      description:
        "Which web pages may call the HTTP transport from a browser. Without it, no response from /mcp carries CORS headers and a page on another origin cannot connect.",
    }),
  })
  .optional()
  .transform((v): ServerSettings => ({
    ...(v?.name !== undefined && { name: v.name }),
    transport: v?.transport ?? "stdio",
    host: v?.host ?? DEFAULT_SERVER_HOST,
    port: v?.port ?? DEFAULT_SERVER_PORT,
    ...(v?.auth !== undefined && { auth: v.auth }),
    ...(v?.cors !== undefined &&
      v.cors.allowedOrigins.length > 0 && {
        cors: { allowedOrigins: v.cors.allowedOrigins },
      }),
  }));

export const TOOL_MODES = ["direct", "search"] as const;

/** How the allowlist is presented to the client as tools. */
const tools = z
  .strictObject(
    {
      mode: z
        .enum(TOOL_MODES, { error: "must be 'direct' or 'search'" })
        .optional()
        .default("direct")
        .describe(
          "direct: one tool per allowlisted operation. search: read operations are reached through three fixed tools (search_operations, describe_operation, call_operation), so the tool list stays small for a large allowlist. Write operations stay tools of their own in both modes.",
        ),
      direct: z
        .array(
          z
            .string({ error: "must be an operationId" })
            .min(1, { error: "operationId must not be empty" }),
          { error: "must be a list of operationIds" },
        )
        .refine((v) => new Set(v).size === v.length, {
          error: "must not name the same operationId twice",
        })
        .meta({ uniqueItems: true })
        .optional()
        .default([])
        .describe(
          "With mode: search, operationIds from operations that stay tools of their own beside the three search tools. With mode: direct every operation is already its own tool and the list has no effect.",
        ),
      names: z
        .literal("strict", {
          error: "must be 'strict'; leave it out for the default names",
        })
        .optional()
        .describe(
          "strict: a tool name made from an operationId has only letters, digits, '_' and '-', and at most 64 characters, for clients that refuse a dot or a longer name; two names that differ only in case are an error. Without it a dot is kept and the limit is 128. A name set with operations.<id>.name is used as written.",
        ),
    },
    { error: "must be a mapping with mode, direct or names" },
  )
  .optional()
  .transform((v): ToolSettings => ({
    mode: v?.mode ?? "direct",
    direct: v?.direct ?? [],
    ...(v?.names !== undefined && { names: v.names }),
  }));

export const DEFAULT_STORE_UNUSED_DAYS = 90;
export const MAX_STORE_UNUSED_DAYS = 3650;

/** Where secrets obtained at run time are kept, encrypted. */
const store = z
  .strictObject(
    {
      path: z
        .string({ error: "must be a string path to the store file" })
        .min(1, { error: "must not be empty" })
        .refine((v) => !URL_SCHEME.test(v), {
          error: "must be a local file path, not a URL",
        })
        .describe(
          "The file the store is kept in. Instant MCP creates it, readable by its owner only. A relative path resolves from the directory of the configuration file.",
        ),
      keyEnv: z
        .union(
          [
            envVarName,
            z
              .array(envVarName)
              .min(1, { error: "must name at least one environment variable" })
              .meta({ uniqueItems: true }),
          ],
          {
            error:
              "must be an environment variable name or a list of environment variable names",
          },
        )
        .transform((v): readonly string[] => (typeof v === "string" ? [v] : v))
        .refine((v) => new Set(v).size === v.length, {
          error: "must not name the same environment variable twice",
        })
        .describe(
          "Name of the environment variable that holds the key, or a list of names. The first encrypts and must be set; every one that is set decrypts, which is how a key is replaced. A key is 32 random bytes in base64url: 'instant-mcp store key' prints one. The key itself never goes in this file.",
        ),
      deleteUnusedAfterDays: positiveInt(MAX_STORE_UNUSED_DAYS, "days")
        .optional()
        .default(DEFAULT_STORE_UNUSED_DAYS)
        .describe(
          "A record that was not read or written for this many days is deleted, whatever its own expiry.",
        ),
    },
    { error: "must be a mapping with path and keyEnv" },
  )
  .optional();

/** Zod schema for a version 1 configuration document (before path resolution). */
export const configDocumentSchema = z.strictObject({
  version: z
    .literal(CONFIG_VERSION, {
      error: `unsupported or missing version; expected ${CONFIG_VERSION}`,
    })
    .describe(
      `Version of the configuration format. Must be ${CONFIG_VERSION}.`,
    ),
  api: z
    .strictObject(
      {
        // Which of the two an `api` section must have (`openapi` with
        // `baseUrl`, or `mcp`) is checked by the loader, which says
        // "is required" for a field that is missing whatever else is wrong.
        openapi: openapiPath
          .optional()
          .describe(
            "Path to a local OpenAPI document. URLs are rejected. A relative path resolves from the directory of the configuration file. Required unless api.mcp, api.graphql or api.soap is set, or the operations are described with request.",
          ),
        baseUrl: baseUrl
          .optional()
          .describe(
            "The only upstream destination: an absolute http or https URL with an optional port and base path. No user info, query, or fragment. Tool arguments cannot change it. Required unless api.mcp is set.",
          ),
        headers: fixedHeaders.optional().meta({
          title: "api.headers",
          description:
            "Headers sent with every request to api.baseUrl, next to the credential, such as the client name or the API version an API asks for. The values are not secret: they are in this file as they are, and are not redacted. Use credentials for a secret. Not Authorization, the header credentials uses, or a header the HTTP client manages (Host, Content-Type, Accept, User-Agent, and similar). For Accept there is api.accept. Not with api.mcp.",
        }),
        accept: acceptValue
          .optional()
          .describe(
            "The Accept header of every request to the API, in place of 'application/json, */*;q=0.5': for an API that answers an error to that, or that chooses the version of its answer by this header. An operation's own accept wins, and so does what its response.files or response.stream asks for. Not a secret. Not with api.mcp, api.graphql or api.soap.",
          ),
        maxDocumentBytes: positiveInt(MAX_DOCUMENT_BYTES_LIMIT, "bytes")
          .optional()
          .default(DEFAULT_MAX_DOCUMENT_BYTES)
          .describe(
            "Largest OpenAPI document to load, in bytes. Raise it for large descriptions such as GitHub's or Stripe's. With api.mcp: the largest snapshot, and the largest tool list 'refresh' reads.",
          ),
        source: apiSource.optional().meta({
          title: "api.source",
          description:
            "Where the OpenAPI document was downloaded from, and the hash it is pinned to. Written by init, and updated by 'instant-mcp refresh --write'.",
        }),
        mcp: apiMcp.optional().meta({
          title: "api.mcp",
          description:
            "An MCP server as the upstream, in place of an API: its address, the snapshot of its tool definitions, and the hash the snapshot is pinned to. Written by 'instant-mcp init --mcp', and updated by 'instant-mcp refresh --write'. Not with openapi, baseUrl, headers or source.",
        }),
        graphql: apiGraphql.optional().meta({
          title: "api.graphql",
          description:
            "A GraphQL endpoint as the upstream, in place of an API: its address, the snapshot of its schema and the hash it is pinned to, and your document of named queries and mutations. Written by 'instant-mcp init --graphql'; the snapshot and its hash are updated by 'instant-mcp refresh --write'. Not with openapi, baseUrl, headers, source or mcp.",
        }),
        soap: apiSoap.optional().meta({
          title: "api.soap",
          description:
            "A SOAP service as the upstream, in place of an API: its address, and the snapshot of its WSDL with the hash it is pinned to. Written by 'instant-mcp init --wsdl'; the snapshot and its hash are updated by 'instant-mcp refresh --write'. Not with openapi, baseUrl, headers, source, mcp or graphql.",
        }),
      },
      {
        error:
          "must be a mapping with openapi and baseUrl, with mcp, with graphql, or with soap",
      },
    )
    .meta({
      title: "api",
      description:
        "What is exposed: an API (its OpenAPI document and the one address requests go to), an MCP server (api.mcp), a GraphQL endpoint (api.graphql), or a SOAP service (api.soap).",
      // The rule the loader checks, in a form a strict validator takes: a
      // property a branch refuses is `false` there.
      allOf: [
        {
          oneOf: [
            {
              properties: {
                openapi: {},
                baseUrl: {},
                mcp: false,
                graphql: false,
                soap: false,
              },
              required: ["openapi", "baseUrl"],
            },
            {
              // The operations are described with `request`.
              properties: {
                baseUrl: {},
                openapi: false,
                maxDocumentBytes: false,
                source: false,
                mcp: false,
                graphql: false,
                soap: false,
              },
              required: ["baseUrl"],
            },
            {
              properties: {
                mcp: {},
                openapi: false,
                baseUrl: false,
                headers: false,
                source: false,
                graphql: false,
                soap: false,
              },
              required: ["mcp"],
            },
            {
              properties: {
                graphql: {},
                soap: false,
                openapi: false,
                baseUrl: false,
                headers: false,
                source: false,
                mcp: false,
              },
              required: ["graphql"],
            },
            {
              properties: {
                soap: {},
                openapi: false,
                baseUrl: false,
                headers: false,
                source: false,
                mcp: false,
                graphql: false,
              },
              required: ["soap"],
            },
          ],
        },
      ],
    }),
  operations: operations.meta({
    title: "operations",
    description:
      "Allowlist keyed by operationId, exactly as the OpenAPI document writes it; at least one entry. Operations not listed here are never exposed. With api.mcp the keys are the names of the MCP server's tools; with api.graphql, the names of the operations in api.graphql.documents; with api.soap, the names of the WSDL's operations. With request, the key is the name you give the operation.",
  }),
  credentials: credentials.optional().meta({
    title: "credentials",
    description:
      "The credential sent to the upstream API, or a list of credentials that are all sent: references to environment variables or to an entry in the operating system's keychain, never the secret itself.",
  }),
  http: http.meta({
    title: "http",
    description: "Limits and address rules for requests to the upstream API.",
  }),
  server: server.meta({
    title: "server",
    description:
      "How serve is reached. Command-line options override these settings.",
  }),
  tools: tools.meta({
    title: "tools",
    description:
      "How the allowlist is presented to the client: one tool per operation (the default), or three fixed tools that search, describe and call the read operations.",
  }),
  store: store.meta({
    title: "store",
    description:
      "Where secrets Instant MCP obtains while it runs are kept between restarts: one local file, each record encrypted with a key from the environment.",
  }),
});

export interface OperationPolicy {
  /** True only when the operator opted this operation in to non-safe methods. */
  readonly allowWrite: boolean;
  /**
   * With `api.mcp`: what the operator says the tool is. Absent means a
   * write: nothing the MCP server says of its own tool makes it a read.
   * With `api.graphql`: `write` makes a query a write; `read` is refused
   * for a mutation. With `api.soap`: a write unless it is `read`. With
   * `request`: `write` makes a `GET` a write.
   */
  readonly access?: (typeof OPERATION_ACCESS)[number];
  /**
   * The tool name a client is given, in place of the one made from the
   * operationId. A valid MCP tool name.
   */
  readonly name?: string;
  /** The description a client is given, in place of the upstream's. Cleaned text. */
  readonly description?: string;
  /** How the operation's successful JSON results are cut down, when set. */
  readonly response?: ResponseOptions;
  /** The `Accept` header of its request. Wins over every other one. */
  readonly accept?: string;
  /** The HTTP call, described by hand, when no API description names it. */
  readonly request?: RequestSettings;
  /** How a call waits for work that the API finishes later, when set. */
  readonly wait?: WaitSettings;
  /** The call that says how the work stands that this one starts, when set. */
  readonly continuesIn?: ContinuesInSettings;
}

/** Where the start's answer has an address. One of the two is set. */
export interface AddressSource {
  /** The path of a field of the JSON answer. */
  readonly json?: string | undefined;
  /** The name of a header of the answer. */
  readonly header?: string | undefined;
}

/** Where the value of an argument is. One of the three is set. */
export interface ArgumentSource extends AddressSource {
  /** The name of an argument of the start. */
  readonly argument?: string | undefined;
}

/** The `continuesIn` section of an operation that starts work. */
export interface ContinuesInSettings {
  /** The id of the operation that says how the work stands. */
  readonly operation: string;
  /** By the name of an argument of that operation's tool. */
  readonly arguments: ReadonlyMap<string, ArgumentSource>;
  /** An address the other arguments are read out of. Never requested. */
  readonly address?: AddressSource;
}

/**
 * The `wait` section of an operation that says how work stands. Either
 * `state` or `runningStatus` is set.
 */
export interface WaitSettings {
  /** The path of the field that says how the work stands. */
  readonly state?: string;
  /** The values of `state` that mean finished. */
  readonly finished: readonly (string | number | boolean)[];
  /** The values of `state` that mean failed. */
  readonly failed: readonly (string | number | boolean)[];
  /** What a successful answer without the field means. */
  readonly whenMissing: "finished" | "running";
  /** The statuses that mean "not yet", in place of `state`. */
  readonly runningStatus?: readonly number[];
  /** The time between two checks. A longer `Retry-After` wins. */
  readonly everySeconds: number;
  /** The longest wait of one call. */
  readonly maxSeconds: number;
}

export type ToolMode = (typeof TOOL_MODES)[number];

/** The `tools` section: how allowlisted operations are presented as tools. */
export interface ToolSettings {
  /**
   * `direct`: one tool per operation. `search`: read operations are reached
   * through three fixed tools; writes and `direct` stay tools of their own.
   */
  readonly mode: ToolMode;
  /** operationIds that stay tools of their own in `search` mode. */
  readonly direct: readonly string[];
  /**
   * `strict`: names made from operationIds have no dot and at most 64
   * characters, and names are compared without case.
   */
  readonly names?: "strict";
}

export type { ResponseOptions };

/**
 * Where the secret comes from: an environment variable, or an entry in the
 * operating system's keychain. Exactly one is set.
 */
export type CredentialSource =
  | { readonly env: string; readonly keychain?: undefined }
  | { readonly keychain: string; readonly env?: undefined };

/** Where on a request a single value is sent. */
export type CredentialDestination =
  | { readonly type: "bearer" }
  | { readonly type: "header"; readonly header: string }
  | { readonly type: typeof QUERY_CREDENTIALS; readonly parameter: string }
  | { readonly type: typeof COOKIE_CREDENTIALS; readonly cookie: string }
  | {
      readonly type: typeof SOAP_HEADER_CREDENTIALS;
      /** The header's element, or a path to one in it. */
      readonly element: string;
    };

/** A credential that is one value, sent as it is. */
export type ValueCredentialsRef = CredentialDestination & CredentialSource;

/**
 * Several credentials, all sent with every request: a `credentials` section
 * that is a list. No two go in the same header, query parameter or cookie.
 */
export interface TogetherCredentialsRef {
  readonly type: typeof TOGETHER_CREDENTIALS;
  /** Two or more, in the order of the file. */
  readonly all: readonly ValueCredentialsRef[];
  /** Never set: each credential names its own. */
  readonly env?: undefined;
  readonly keychain?: undefined;
}

/** Where the username of a pair comes from. Exactly one is set. */
export type BasicUsername =
  | {
      /** The username itself: not a secret. May be empty. */
      readonly username: string;
      readonly usernameEnv?: undefined;
      readonly usernameKeychain?: undefined;
    }
  | {
      readonly usernameEnv: string;
      readonly username?: undefined;
      readonly usernameKeychain?: undefined;
    }
  | {
      readonly usernameKeychain: string;
      readonly username?: undefined;
      readonly usernameEnv?: undefined;
    };

/**
 * A username and a password, sent as HTTP Basic (RFC 7617). `env` and
 * `keychain` name the password; `emptyPassword` says that there is none.
 */
export type BasicCredentialsRef = {
  readonly type: typeof BASIC_CREDENTIALS;
} & BasicUsername &
  (
    | (CredentialSource & { readonly emptyPassword?: undefined })
    | {
        readonly emptyPassword: true;
        readonly env?: undefined;
        readonly keychain?: undefined;
      }
  );

/**
 * A username and a password that answer an HTTP Digest challenge (RFC 7616).
 * `env` and `keychain` name the password.
 */
export type DigestCredentialsRef = {
  readonly type: typeof DIGEST_CREDENTIALS;
  /** Accept a server that offers MD5 only. */
  readonly allowMd5?: true;
} & BasicUsername &
  CredentialSource;

/**
 * An AWS access key that signs each request. `env` and `keychain` name the
 * secret access key.
 */
export type AwsCredentialsRef = {
  readonly type: typeof AWS_CREDENTIALS;
  readonly region: string;
  /** The name used for signing, such as `execute-api`. */
  readonly service: string;
  /** Of temporary keys only. */
  readonly sessionTokenEnv?: string;
} & (
  | { readonly accessKeyId: string; readonly accessKeyIdEnv?: undefined }
  | { readonly accessKeyIdEnv: string; readonly accessKeyId?: undefined }
) &
  CredentialSource;

/**
 * A username and a password, sent as a WS-Security username token in the
 * header of a SOAP envelope. `env` and `keychain` name the password.
 */
export type WssUsernameCredentialsRef = {
  readonly type: typeof WSS_USERNAME_CREDENTIALS;
  readonly passwordType: WssPasswordType;
} & BasicUsername &
  CredentialSource;

/** A token obtained with the OAuth 2.0 client credentials grant (RFC 6749, 4.4). */
export type OAuthClientCredentialsRef = {
  readonly type: typeof OAUTH_CLIENT_CREDENTIALS;
  /** The token endpoint, as written in the file. */
  readonly tokenUrl: string;
  readonly clientIdEnv: string;
  /** Scopes to ask for. Empty: the authorization server decides. */
  readonly scopes: readonly string[];
  /** The `audience` parameter of the token request, not that of `jwt`. */
  readonly audience?: string;
  /** Never set: its secret is not one value from a variable or the keychain. */
  readonly env?: undefined;
  readonly keychain?: undefined;
} & (
  | { readonly clientSecretEnv: string; readonly jwt?: undefined }
  | {
      /** Signed for each token request in place of a secret, without issuer and subject. */
      readonly jwt: SignedTokenRef;
      readonly clientSecretEnv?: undefined;
    }
);

/** A signed token exchanged for an access token (RFC 7523, 2.1). */
export interface OAuthJwtBearerCredentialsRef {
  readonly type: typeof OAUTH_JWT_BEARER;
  readonly tokenUrl: string;
  readonly jwt: SignedTokenRef;
  /** The `scope` parameter of the token request. Empty: none is sent. */
  readonly scopes: readonly string[];
  /** Never set: the key's place is in `jwt.key`. */
  readonly env?: undefined;
  readonly keychain?: undefined;
}

/**
 * The provider one account signed in at. Its token endpoint is read from
 * `issuer`'s discovery document or written out, never both.
 */
export interface AccountProvider {
  /** What messages call the provider. */
  readonly name: string;
  readonly issuer?: string;
  /** Absent without an issuer: nobody can sign in here. */
  readonly authorizationEndpoint?: string;
  readonly tokenEndpoint?: string;
  /** An RFC 7009 revocation endpoint, when the provider has one. */
  readonly revocationEndpoint?: string;
  readonly clientId: string;
  /** Absent: the client was registered without a secret. */
  readonly clientSecretEnv?: string;
  /** How the secret is sent. See {@link UpstreamProvider.clientAuthentication}. */
  readonly clientAuthentication?: "basic" | "body";
  readonly scopes: readonly string[];
  readonly authorizationParams: Readonly<Record<string, string>>;
  /** Absent: who signed in is not read. */
  readonly identity?: UpstreamProvider["identity"];
  /** Where `auth login` listens. Absent: 127.0.0.1 with a free port. */
  readonly redirectUri?: string;
}

/** One account's OAuth sign-in, renewed with its refresh token and kept in the store. */
export interface AccountCredentialsRef {
  readonly type: typeof ACCOUNT_CREDENTIALS;
  readonly provider: AccountProvider;
  /** The variable that holds the first refresh token. Absent: a person signs in with `auth login`. */
  readonly refreshTokenEnv?: string;
  /** Never set: what is sent is not a value from a variable or the keychain. */
  readonly env?: undefined;
  readonly keychain?: undefined;
}

/** Where a private key is, and how it signs. Exactly one place is set. */
export type PrivateKeyRef = (
  | {
      /** An absolute path once a configuration file was loaded. */
      readonly file: string;
      readonly env?: undefined;
      readonly keychain?: undefined;
    }
  | {
      readonly env: string;
      readonly file?: undefined;
      readonly keychain?: undefined;
    }
  | {
      readonly keychain: string;
      readonly file?: undefined;
      readonly env?: undefined;
    }
) & {
  /** The `kid` header. Absent: the one the key's text states, if any. */
  readonly id?: string;
  /** Absent: the usual one of the key. */
  readonly algorithm?: SigningAlgorithm;
  /** The `x5t#S256` header, in base64url. */
  readonly certificateSha256?: string;
};

/** What a signed token says, and the key it is signed with. */
export interface SignedTokenRef {
  readonly key: PrivateKeyRef;
  readonly issuer?: string;
  readonly subject?: string;
  readonly audience?: string;
  /** Further claims. May be empty. */
  readonly claims: Readonly<
    Record<string, string | number | boolean | readonly string[]>
  >;
  readonly lifetimeSeconds: number;
  /** The `typ` header. */
  readonly type: string;
}

/** A token signed with a private key and sent as the bearer token. */
export interface SignedJwtCredentialsRef {
  readonly type: typeof SIGNED_JWT;
  readonly jwt: SignedTokenRef;
  /** Never set: the key's place is in `jwt.key`. */
  readonly env?: undefined;
  readonly keychain?: undefined;
}

/**
 * The upstream token of the person who signed in, with
 * `server.auth.type: upstream`. The section names nothing else.
 */
export interface PersonCredentialsRef {
  readonly type: typeof PERSON_CREDENTIALS;
  /** Never set: there is no shared secret. */
  readonly env?: undefined;
  readonly keychain?: undefined;
}

/** Where a token is in the answer of a login. */
export type LoginSource =
  | { readonly json: string }
  | { readonly header: string }
  | { readonly cookie: string }
  | { readonly body: true };

/** Where calls carry a token of a login. */
export type LoginDestination =
  | Exclude<
      CredentialDestination,
      { readonly type: "header" | typeof SOAP_HEADER_CREDENTIALS }
    >
  | {
      readonly type: "header";
      readonly header: string;
      /** A word before the token, with a space between them. */
      readonly scheme?: string;
    };

/**
 * A token or a cookie the API's own login call gives for a username and a
 * password. See specs/315-login-call.
 */
export interface LoginCredentialsRef {
  readonly type: typeof LOGIN_CREDENTIALS;
  /** The login as written, with `{name}` where a secret goes. */
  readonly request: LoginRequestSettings;
  /** Where each value the login is given comes from, by its name. */
  readonly secrets: ReadonlyMap<string, CredentialSource>;
  readonly tokens: readonly {
    readonly from: LoginSource;
    readonly to: LoginDestination;
  }[];
  /** How long a token is used. Absent: what the answer says. */
  readonly lifetimeSeconds?: number;
  /** The path of the lifetime in the JSON answer, in seconds. */
  readonly expiresIn?: string;
  /** The statuses that say that a call is not signed in. */
  readonly refusedStatus: readonly number[];
  /** The call that ends a session. Absent: none is sent. */
  readonly logout?: LogoutSettings;
  /** Never set: each value is under `secrets`. */
  readonly env?: undefined;
  readonly keychain?: undefined;
}

export type CredentialsRef =
  | ValueCredentialsRef
  | LoginCredentialsRef
  | BasicCredentialsRef
  | DigestCredentialsRef
  | AwsCredentialsRef
  | WssUsernameCredentialsRef
  | OAuthClientCredentialsRef
  | OAuthJwtBearerCredentialsRef
  | AccountCredentialsRef
  | SignedJwtCredentialsRef
  | PersonCredentialsRef
  | TogetherCredentialsRef;

/** The token a credential signs, whatever is done with it. Usually none. */
export function signedTokenOf(
  ref: CredentialsRef | undefined,
): SignedTokenRef | undefined {
  return ref !== undefined && "jwt" in ref ? ref.jwt : undefined;
}

/** One credential of a `credentials` section, and where the file has it. */
export interface CredentialEntry {
  /** `credentials`, or `credentials[1]` in a list. */
  readonly path: string;
  readonly ref: Exclude<CredentialsRef, TogetherCredentialsRef>;
}

/** The credentials of a section: none, one, or every one of a list. */
export function credentialEntries(
  ref: CredentialsRef | undefined,
): readonly CredentialEntry[] {
  if (ref === undefined) return [];
  return ref.type === TOGETHER_CREDENTIALS
    ? ref.all.map((one, index) => ({ path: `credentials[${index}]`, ref: one }))
    : [{ path: "credentials", ref }];
}

/** One place of a request that a credential goes in. */
export interface CredentialTarget {
  /** The field that names it, such as `credentials.header`. */
  readonly field: string;
  readonly to: CredentialDestination;
  /** Set for what a signature adds to a request beside `Authorization`. */
  readonly signer?: true;
}

/** Why a name of the file cannot be used: a credential has the place. */
export function takenByCredential(
  { field, signer }: CredentialTarget,
  what: "header" | "query parameter",
): string {
  return signer === true
    ? `must not be set: it belongs to the signature that ${field}: ${AWS_CREDENTIALS} adds to each request`
    : `must not be the ${what} named by ${field}, which carries the credential`;
}

/**
 * The headers, query parameters and cookies the file names for its
 * credentials, and those a signature needs. Not those of `basic`, `digest` and
 * the OAuth types, which are always the `Authorization` header.
 */
export function credentialTargets(
  ref: CredentialsRef | undefined,
): readonly CredentialTarget[] {
  return credentialEntries(ref).flatMap(({ path, ref: one }) => {
    if (one.type === LOGIN_CREDENTIALS)
      return one.tokens.map(({ to }, index) => ({
        field: `${path}.tokens[${index}].to.${to.type === "bearer" ? "header" : to.type}`,
        to,
      }));
    if (one.type === AWS_CREDENTIALS)
      return [
        ...AWS_SIGNED_HEADERS.map(
          (header) => ({ type: "header", header }) as const,
        ),
        ...AWS_SIGNED_PARAMETERS.map(
          (parameter) => ({ type: QUERY_CREDENTIALS, parameter }) as const,
        ),
      ].map((to) => ({ field: `${path}.type`, to, signer: true as const }));
    if (one.type === "bearer") return [{ field: `${path}.type`, to: one }];
    if (one.type === "header") return [{ field: `${path}.header`, to: one }];
    if (one.type === QUERY_CREDENTIALS)
      return [{ field: `${path}.parameter`, to: one }];
    if (one.type === COOKIE_CREDENTIALS)
      return [{ field: `${path}.cookie`, to: one }];
    return [];
  });
}

/** The query parameters credentials are sent in, or a signature could be. Usually none. */
export function credentialParameters(
  ref: CredentialsRef | undefined,
): readonly string[] {
  return credentialTargets(ref).flatMap(({ to }) =>
    to.type === QUERY_CREDENTIALS ? [to.parameter] : [],
  );
}

/** The headers a signature sets beside `Authorization`. Usually none. */
export function signerHeaders(
  ref: CredentialsRef | undefined,
): readonly string[] {
  return credentialTargets(ref).flatMap(({ to, signer }) =>
    signer === true && to.type === "header" ? [to.header] : [],
  );
}

/** The cookies credentials are sent as. Usually none. */
export function credentialCookies(
  ref: CredentialsRef | undefined,
): readonly string[] {
  return credentialTargets(ref).flatMap(({ to }) =>
    to.type === COOKIE_CREDENTIALS ? [to.cookie] : [],
  );
}

/** The SOAP headers a configuration sends, each by the path of its element. */
export interface SentSoapHeaders {
  /** The credential is a WS-Security username token. */
  readonly usernameToken: boolean;
  /** `api.soap.headers`. */
  readonly fixed: Readonly<Record<string, string>>;
  /** The paths of the `soap-header` credentials. */
  readonly secret: readonly string[];
}

export const NO_SOAP_HEADERS: SentSoapHeaders = {
  usernameToken: false,
  fixed: {},
  secret: [],
};

export function sentSoapHeaders(
  config: Pick<RuntimeConfig, "api" | "credentials">,
): SentSoapHeaders {
  return {
    usernameToken: config.credentials?.type === WSS_USERNAME_CREDENTIALS,
    fixed: config.api.soap?.headers ?? {},
    secret: credentialEntries(config.credentials).flatMap(({ ref }) =>
      ref.type === SOAP_HEADER_CREDENTIALS ? [ref.element] : [],
    ),
  };
}

/** One place a `credentials` section reads a value from. */
export interface CredentialPlace {
  /** The field that names it, such as `credentials.env` or `credentials[1].env`. */
  readonly path: string;
  /** The variable's or the keychain entry's name. */
  readonly name: string;
  /** Why a value found there cannot be sent, never quoting it. */
  readonly problem?: (value: string) => string | undefined;
}

/**
 * The environment variables a `credentials` section reads, in the order it
 * names them. None for a value kept in the keychain, and none for a person's
 * own token.
 */
export function credentialEnvNames(ref: CredentialsRef): readonly string[] {
  // One variable may be named twice; it is asked for once.
  return [...new Set(credentialEnvPlaces(ref).map(({ name }) => name))];
}

/**
 * The environment variables a server started over stdio needs: those of its
 * credentials, and the store's keys, because `serve` opens the store of any
 * configuration that has one. The first key must be set; `optional` are the
 * later ones, which may be left unset.
 */
export function stdioEnvNames(config: RuntimeConfig): {
  readonly names: readonly string[];
  readonly optional: ReadonlySet<string>;
} {
  const credentials =
    config.credentials === undefined
      ? []
      : credentialEnvNames(config.credentials);
  const [first, ...later] = config.store?.keyEnv ?? [];
  const needed = new Set([
    ...credentials,
    ...(first === undefined ? [] : [first]),
  ]);
  return {
    names: [...new Set([...needed, ...later])],
    optional: new Set(later.filter((name) => !needed.has(name))),
  };
}

/** The same variables, each with the field that names it. */
export function credentialEnvPlaces(
  ref: CredentialsRef,
): readonly CredentialPlace[] {
  if (ref.type === OAUTH_CLIENT_CREDENTIALS)
    return [
      { path: "credentials.clientIdEnv", name: ref.clientIdEnv },
      ...(ref.jwt === undefined
        ? [{ path: "credentials.clientSecretEnv", name: ref.clientSecretEnv }]
        : places({ path: "credentials", ref }, "env")),
    ];
  if (ref.type === ACCOUNT_CREDENTIALS) {
    const { clientSecretEnv } = ref.provider;
    return [
      ...(clientSecretEnv === undefined
        ? []
        : [
            {
              path: "credentials.provider.clientSecretEnv",
              name: clientSecretEnv,
            },
          ]),
      ...(ref.refreshTokenEnv === undefined
        ? []
        : [{ path: "credentials.refreshTokenEnv", name: ref.refreshTokenEnv }]),
    ];
  }
  return credentialEntries(ref).flatMap((entry) => places(entry, "env"));
}

/**
 * Why the login cannot carry the value of a secret where it is used, or
 * undefined when it can. A body carries any text. The value is never in the
 * message.
 */
export function loginValueProblem(
  request: LoginRequestSettings,
  secret: string,
  value: string,
):
  { readonly place: "header" | "basic"; readonly message: string } | undefined {
  const isUsed = (text: string | undefined) => {
    const read = text === undefined ? undefined : readText(text);
    return read?.kind === "input" && read.name === secret;
  };
  if (
    Object.values(request.headers ?? {}).some(isUsed) &&
    !FIXED_HEADER_VALUE.test(value)
  )
    return {
      place: "header",
      message:
        "must be printable ASCII without a line break or a space at either end, which a header cannot carry",
    };
  for (const part of ["username", "password"] as const) {
    if (!isUsed(request.basic?.[part])) continue;
    const message = basicValueProblem(part, value);
    if (message !== undefined) return { place: "basic", message };
  }
  return undefined;
}

/** The keychain entries a `credentials` section reads. Usually none or one. */
export function credentialKeychainPlaces(
  ref: CredentialsRef | undefined,
): readonly CredentialPlace[] {
  return credentialEntries(ref).flatMap((entry) => places(entry, "keychain"));
}

function places(
  { path, ref }: CredentialEntry,
  source: "env" | "keychain",
): CredentialPlace[] {
  if (ref.type === LOGIN_CREDENTIALS)
    return [...ref.secrets].flatMap(([secret, from]) => {
      const found = from[source];
      return found === undefined
        ? []
        : [
            {
              path: `${path}.secrets.${secret}.${source}`,
              name: found,
              problem: (value: string) =>
                loginValueProblem(ref.request, secret, value)?.message,
            },
          ];
    });
  const jwt = signedTokenOf(ref);
  if (jwt !== undefined) {
    const { key } = jwt;
    const held = key[source];
    return held === undefined
      ? []
      : [
          {
            path: `${path}.jwt.key.${source}`,
            name: held,
            problem: (value: string) => {
              const read = readSigningKey(value, key.algorithm);
              return read.ok ? undefined : read.problem;
            },
          },
        ];
  }
  if (ref.type === AWS_CREDENTIALS) return awsPlaces(path, ref, source);
  const name = ref[source];
  if (
    ref.type !== BASIC_CREDENTIALS &&
    ref.type !== DIGEST_CREDENTIALS &&
    ref.type !== WSS_USERNAME_CREDENTIALS
  )
    return name === undefined
      ? []
      : [
          {
            path: `${path}.${source}`,
            name,
            ...(ref.type === QUERY_CREDENTIALS && {
              problem: queryValueProblem,
            }),
            ...(ref.type === COOKIE_CREDENTIALS && {
              problem: cookieValueProblem,
            }),
            ...(ref.type === SOAP_HEADER_CREDENTIALS && {
              problem: wssValueProblem,
            }),
          },
        ];
  const field = source === "env" ? "usernameEnv" : "usernameKeychain";
  const username = ref[field];
  const problemOf = (part: "username" | "password") => (value: string) =>
    ref.type === WSS_USERNAME_CREDENTIALS
      ? wssValueProblem(value)
      : basicValueProblem(
          part,
          value,
          ref.type === DIGEST_CREDENTIALS ? "Digest" : "Basic",
        );
  return [
    ...(username === undefined
      ? []
      : [
          {
            path: `${path}.${field}`,
            name: username,
            problem: problemOf("username"),
          },
        ]),
    ...(name === undefined
      ? []
      : [
          {
            path: `${path}.${source}`,
            name,
            problem: problemOf("password"),
          },
        ]),
  ];
}

function awsPlaces(
  path: string,
  ref: AwsCredentialsRef,
  source: "env" | "keychain",
): CredentialPlace[] {
  const secret = ref[source];
  const place = (
    field: string,
    name: string | undefined,
    problem: NonNullable<CredentialPlace["problem"]>,
  ) =>
    name === undefined ? [] : [{ path: `${path}.${field}`, name, problem }];
  const ofSecret = place(source, secret, (value) =>
    awsValueProblem("secretAccessKey", value),
  );
  if (source === "keychain") return ofSecret;
  return [
    ...place("accessKeyIdEnv", ref.accessKeyIdEnv, (value) =>
      isTemporaryKeyId(value) && ref.sessionTokenEnv === undefined
        ? "holds the id of a temporary key (it begins with ASIA), which AWS accepts only with its session token: name the token's variable in credentials.sessionTokenEnv"
        : awsValueProblem("accessKeyId", value),
    ),
    ...ofSecret,
    ...place("sessionTokenEnv", ref.sessionTokenEnv, (value) =>
      awsValueProblem("sessionToken", value),
    ),
  ];
}

export interface HttpSettings {
  readonly timeoutMs: number;
  readonly maxResponseBytes: number;
  /** Largest multipart body sent. Absent: 1 MiB. */
  readonly maxUploadBytes?: number | undefined;
  /** Most calls in any 60 seconds. Absent: no limit. */
  readonly maxCallsPerMinute?: number | undefined;
  readonly allowPrivateNetwork: boolean;
}

export type ServerTransport = (typeof SERVER_TRANSPORTS)[number];

/**
 * Reference to the secrets a caller of the HTTP transport must present; never
 * the values. A caller is accepted with the value of any one variable.
 */
export interface BearerAuthRef {
  readonly type: "bearer";
  readonly env: readonly string[];
}

/**
 * The authorization server whose access tokens the HTTP transport accepts.
 * Instant MCP is the resource server: it validates tokens and issues none.
 */
export interface OAuthAuthRef {
  readonly type: "oauth";
  /** The issuer identifier, exactly as tokens carry it in `iss`. */
  readonly issuer: string;
  /** The value a token must carry in `aud`. */
  readonly audience: string;
  /** This server's public URL, as clients reach it. Defaults to `audience`. */
  readonly resource: string;
  /** Scopes every token must carry. May be empty. */
  readonly requiredScopes: readonly string[];
  /**
   * Scopes a token must carry as well to call a tool whose operation is a
   * write. May be empty: every accepted token then calls every tool.
   */
  readonly writeScopes: readonly string[];
  /**
   * The identity provider's scope hierarchy: a broader scope, and the scopes
   * a token that carries it is treated as carrying too. May be empty.
   */
  readonly impliedScopes: Readonly<Record<string, readonly string[]>>;
  /** Shared tokens accepted beside the issuer's. Absent: none. */
  readonly tokens?: {
    /** The variables that hold them, as in {@link BearerAuthRef}. */
    readonly env: readonly string[];
    /** With `writeScopes`: their callers may call the write tools too. */
    readonly allowWrite: boolean;
  };
  /**
   * Who may call the server, compared with the claims of each token. Absent:
   * every token the issuer gives for the audience is accepted.
   */
  readonly allow?: UpstreamAllow;
  /**
   * Allow an authorization server on plain http or on a private, loopback or
   * link-local address. For a local or self-hosted identity provider.
   */
  readonly allowPrivateNetwork: boolean;
}

/** A value `allow.claims` compares a claim with. */
export type ClaimValue = string | number | boolean;

/**
 * Who is admitted: at sign-in in `upstream` mode, and by the claims of the
 * access token in `oauth` mode. At least one form is present, and `anyone`
 * is never beside another: a person must satisfy every form given.
 */
export interface UpstreamAllow {
  /** The provider's stable ids of the accounts admitted: `sub` of a token. */
  readonly subjects?: readonly string[];
  /** Claims a person's identity or token must carry, each compared exactly. */
  readonly claims?: Readonly<Record<string, ClaimValue>>;
  /** Everyone the provider signs in. Only ever written out as `true`. */
  readonly anyone?: true;
}

/**
 * The API's authorization server, of which Instant MCP is one pre-registered
 * client. Its endpoints are either read from `issuer`'s discovery document
 * or written out, never both. Holds the name of the variable with the client
 * secret, never the secret.
 */
export interface UpstreamProvider {
  /** What the consent page calls the provider. */
  readonly name: string;
  /** An OpenID provider's issuer, when its endpoints come from discovery. */
  readonly issuer?: string;
  readonly authorizationEndpoint?: string;
  readonly tokenEndpoint?: string;
  /** An RFC 7009 revocation endpoint, when the provider has one. */
  readonly revocationEndpoint?: string;
  readonly clientId: string;
  readonly clientSecretEnv: string;
  /**
   * How the secret is sent. Absent: as the discovery document says, and in
   * the body when the endpoints are written out.
   */
  readonly clientAuthentication?: "basic" | "body";
  /** Scopes asked of the provider, the same for everyone. May be empty. */
  readonly scopes: readonly string[];
  /** Further parameters of the authorization request. May be empty. */
  readonly authorizationParams: Readonly<Record<string, string>>;
  /** Where a person's identity is read from, and which claim is the subject. */
  readonly identity: {
    /** The claim that is the person's stable id. */
    readonly subject: string;
  } & (
    | { readonly idToken: true; readonly endpoint?: undefined }
    | { readonly endpoint: string; readonly idToken?: undefined }
  );
}

/** A client the operator registered by hand. It has no secret. */
export interface RegisteredClient {
  readonly clientId: string;
  /** What the consent page calls the client. */
  readonly name: string;
  /** Compared as text, except the port of a loopback address. */
  readonly redirectUris: readonly string[];
}

/**
 * Instant MCP as the authorization server for its own `/mcp`, with one
 * upstream provider. The section is validated here; this version has no
 * server for it yet (specs/182-per-person-config).
 */
export interface UpstreamAuthRef {
  readonly type: typeof UPSTREAM_AUTH;
  /** This server's URL as clients reach it: the audience of its tokens. */
  readonly publicUrl: string;
  readonly provider: UpstreamProvider;
  readonly allow: UpstreamAllow;
  readonly clients: {
    readonly registered: readonly RegisteredClient[];
    /** When present, the only hosts a client's metadata document may come from. */
    readonly metadataDocumentHosts?: readonly string[];
  };
  readonly tokens: {
    readonly accessTokenMinutes: number;
    readonly refreshTokenDays: number;
    /**
     * The variables that hold shared tokens accepted beside the issued
     * ones. Their callers list the tools and have no account to call with.
     */
    readonly env?: readonly string[];
  };
  /** Allow plain http, and a provider on a private or loopback address. */
  readonly allowPrivateNetwork: boolean;
}

export type ServerAuthRef = BearerAuthRef | OAuthAuthRef | UpstreamAuthRef;

/** The web pages that may call the HTTP transport from a browser. */
export interface ServerCors {
  /** Origins as browsers send them in `Origin`, matched exactly. */
  readonly allowedOrigins: readonly string[];
}

/** The `server` section: which transport `serve` uses and where HTTP listens. */
export interface ServerSettings {
  /** What the server calls itself to a client. Absent: `instant-mcp`. */
  readonly name?: string;
  readonly transport: ServerTransport;
  /** Used by the HTTP transport only. */
  readonly host: string;
  /** Used by the HTTP transport only. 0 picks a free port. */
  readonly port: number;
  /** Used by the HTTP transport only. Without it, HTTP listens on loopback only. */
  readonly auth?: ServerAuthRef;
  /**
   * Used by the HTTP transport only. Present when at least one origin is
   * listed; without it no response carries CORS headers.
   */
  readonly cors?: ServerCors;
}

/** The `store` section: the file for secrets obtained at run time. Holds no key. */
export interface StoreSettings {
  /** Absolute path of the store file. */
  readonly path: string;
  /** The variables that hold the keys: the first encrypts, all decrypt. */
  readonly keyEnv: readonly string[];
  /** Days after which a record nothing read or wrote is deleted. */
  readonly deleteUnusedAfterDays: number;
}

/** Where `api.openapi` was downloaded from, and the hash it is pinned to. */
export interface ApiSourcePin {
  /** The URL `instant-mcp refresh` downloads from. Never contacted by `serve` or `validate`. */
  readonly url: string;
  /** Lower-case hex SHA-256 the local document must have, when set. */
  readonly sha256?: string;
}

/** `api` for an API: its OpenAPI document and the one address requests go to. */
export interface OpenApiSettings {
  /** Absolute path to the local OpenAPI document. */
  readonly openapi: string;
  /** Normalized upstream origin plus optional base path, without trailing slash. */
  readonly baseUrl: string;
  /**
   * Headers sent with every request to `baseUrl`, by name as written. Not
   * secret, and never one the credential uses.
   */
  readonly headers?: Readonly<Record<string, string>>;
  /** The `Accept` header of requests to `baseUrl`, in place of the default. */
  readonly accept?: string;
  /** Largest OpenAPI document accepted, in bytes. Defaults to 5 MiB. */
  readonly maxDocumentBytes?: number;
  /** Download origin and pinned hash of the document, when recorded. */
  readonly source?: ApiSourcePin;
  readonly mcp?: undefined;
  readonly graphql?: undefined;
  readonly soap?: undefined;
}

/** `api.mcp`: an MCP server as the upstream. */
export interface McpUpstreamSettings {
  /** The only address requests go to, as it was written. */
  readonly url: string;
  /** Absolute path of the snapshot of the server's tool definitions. */
  readonly tools: string;
  /** The pin: lower-case hex SHA-256 the snapshot file must have. */
  readonly sha256: string;
  /** How old the comparison with the live definition may be at a call, in seconds. */
  readonly verifySeconds: number;
}

/** `api` for an MCP server. It has no OpenAPI document and no base URL. */
export interface McpApiSettings {
  readonly mcp: McpUpstreamSettings;
  /** Largest snapshot accepted, in bytes. Defaults to 5 MiB. */
  readonly maxDocumentBytes?: number;
  readonly openapi?: undefined;
  readonly baseUrl?: undefined;
  readonly headers?: undefined;
  readonly accept?: undefined;
  readonly source?: undefined;
  readonly graphql?: undefined;
  readonly soap?: undefined;
}

/** `api.graphql`: a GraphQL endpoint as the upstream. */
export interface GraphqlUpstreamSettings {
  /** The only address requests go to, as it was written. */
  readonly url: string;
  /** Absolute path of the schema snapshot (SDL). */
  readonly schema: string;
  /** The pin: lower-case hex SHA-256 the snapshot file must have. */
  readonly sha256: string;
  /** Absolute path of the operator's document of named operations. */
  readonly documents: string;
  /** Where init and refresh download a published schema from, when set. */
  readonly schemaUrl?: string;
}

/** `api` for a GraphQL endpoint. It has no OpenAPI document and no base URL. */
export interface GraphqlApiSettings {
  readonly graphql: GraphqlUpstreamSettings;
  /** Largest snapshot, and largest document, accepted, in bytes. Defaults to 5 MiB. */
  readonly maxDocumentBytes?: number;
  readonly openapi?: undefined;
  readonly baseUrl?: undefined;
  readonly headers?: undefined;
  readonly accept?: undefined;
  readonly source?: undefined;
  readonly mcp?: undefined;
  readonly soap?: undefined;
}

/** `api.soap`: a SOAP service as the upstream. */
export interface SoapUpstreamSettings {
  /** The only address calls go to, as it was written. */
  readonly url: string;
  /** Absolute path of the snapshot of the WSDL. */
  readonly wsdl: string;
  /** The pin: lower-case hex SHA-256 the snapshot file must have. */
  readonly sha256: string;
  /** Where refresh downloads the WSDL from; absent for a local one. */
  readonly source?: string;
  /** The port to use, when it was named. */
  readonly port?: string;
  /** Origins besides that of `source` that files may come from. */
  readonly importOrigins?: readonly string[];
  /** SOAP headers with a fixed value, by the path of the element. */
  readonly headers?: Readonly<Record<string, string>>;
}

/** `api` for a SOAP service. It has no OpenAPI document and no base URL. */
export interface SoapApiSettings {
  readonly soap: SoapUpstreamSettings;
  /** Largest WSDL accepted, with its files, in bytes. Defaults to 5 MiB. */
  readonly maxDocumentBytes?: number;
  readonly openapi?: undefined;
  readonly baseUrl?: undefined;
  readonly headers?: undefined;
  readonly accept?: undefined;
  readonly source?: undefined;
  readonly mcp?: undefined;
  readonly graphql?: undefined;
}

/**
 * `api` for an API whose operations are described by hand, in the `request`
 * section of each entry. It has no document.
 */
export interface DescribedApiSettings {
  /** Normalized upstream origin plus optional base path, without trailing slash. */
  readonly baseUrl: string;
  /** See {@link OpenApiSettings.headers}. */
  readonly headers?: Readonly<Record<string, string>>;
  /** See {@link OpenApiSettings.accept}. */
  readonly accept?: string;
  /** Not used: there is no document. */
  readonly maxDocumentBytes?: number;
  readonly openapi?: undefined;
  readonly source?: undefined;
  readonly mcp?: undefined;
  readonly graphql?: undefined;
  readonly soap?: undefined;
}

/** What a configuration's `api` can name. */
export type ApiSettings =
  | OpenApiSettings
  | DescribedApiSettings
  | McpApiSettings
  | GraphqlApiSettings
  | SoapApiSettings;

/**
 * The `api` of a configuration that names an API description. Throws for any
 * other: for the code that reads an OpenAPI document and has no
 * meaning for anything else.
 */
export function openApiSettings(config: {
  readonly api: ApiSettings;
}): OpenApiSettings {
  if (config.api.mcp !== undefined)
    throw new TypeError(
      "this configuration names an MCP server (api.mcp), not an API",
    );
  if (config.api.graphql !== undefined)
    throw new TypeError(
      "this configuration names a GraphQL endpoint (api.graphql), not an API",
    );
  if (config.api.soap !== undefined)
    throw new TypeError(
      "this configuration names a SOAP service (api.soap), not an API",
    );
  if (config.api.openapi === undefined)
    throw new TypeError(
      "this configuration describes its operations by hand (request), and has no API description",
    );
  return config.api;
}

/**
 * Whether several processes use the store at once: each then holds its lock
 * for one change at a time. With per-person sign-in the `auth` commands run
 * beside the server; for one account each MCP client starts its own server.
 */
export function sharesStore(
  config: Pick<RuntimeConfig, "credentials" | "server">,
): boolean {
  return (
    config.server.auth?.type === UPSTREAM_AUTH ||
    config.credentials?.type === ACCOUNT_CREDENTIALS
  );
}

/** A validated, fully resolved runtime configuration. Contains no secret values. */
export interface RuntimeConfig {
  readonly version: typeof CONFIG_VERSION;
  /** Absolute path of the configuration file this was loaded from. */
  readonly source: string;
  /**
   * An API (`openapi` with `baseUrl`, or `baseUrl` alone when the operations
   * have a `request`), an MCP server (`mcp`), a GraphQL endpoint
   * (`graphql`), or a SOAP service (`soap`): one of them.
   */
  readonly api: ApiSettings;
  /** Allowlist keyed by operationId. Operations not present are not exposed. */
  readonly operations: ReadonlyMap<string, OperationPolicy>;
  /** Reference to where the upstream credential comes from; never the value. */
  readonly credentials?: CredentialsRef;
  readonly http: HttpSettings;
  readonly server: ServerSettings;
  /** Absent means `direct` mode: one tool per operation. */
  readonly tools?: ToolSettings;
  /** Absent: nothing obtained at run time is kept between restarts. */
  readonly store?: StoreSettings;
}
