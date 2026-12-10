import { z } from "zod";
import {
  DEFAULT_MAX_DOCUMENT_BYTES,
  MAX_DOCUMENT_BYTES_LIMIT,
} from "../openapi/parse.js";
import { SECRET_NAME_PATTERN } from "../keychain/types.js";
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

/** How one operation's successful JSON results are cut down. */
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
    },
    { error: "must be a mapping with select, omit, or maxBytes" },
  )
  .optional();

const operationPolicy = z
  .strictObject({
    allowWrite: z
      .boolean({ error: "must be true or false" })
      .optional()
      .default(false)
      .describe(
        "true lets the operation use methods other than GET, HEAD, and OPTIONS. Without it, a write operation is not exposed.",
      ),
    response: operationResponse.meta({
      title: "operations.<id>.response",
      description:
        "Return only part of this operation's successful JSON responses. Error responses and responses that are not JSON are returned as they are.",
    }),
  })
  .nullable()
  .transform((v): OperationPolicy => {
    const response = v?.response;
    const shaped =
      response !== undefined &&
      (response.select !== undefined ||
        response.omit !== undefined ||
        response.maxBytes !== undefined);
    return {
      allowWrite: v?.allowWrite ?? false,
      ...(shaped && {
        response: {
          ...(response.select !== undefined && { select: response.select }),
          ...(response.omit !== undefined && { omit: response.omit }),
          ...(response.maxBytes !== undefined && {
            maxBytes: response.maxBytes,
          }),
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

/** The `credentials.type` that obtains its token from a token endpoint. */
export const OAUTH_CLIENT_CREDENTIALS = "oauth2-client-credentials";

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

const credentials = z
  .discriminatedUnion(
    "type",
    [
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
      z.strictObject({
        type: z
          .literal(OAUTH_CLIENT_CREDENTIALS)
          .describe(
            'Obtains a short-lived access token from tokenUrl with the OAuth 2.0 client credentials grant, and sends it as "Authorization: Bearer <token>". The token is kept in memory and replaced shortly before it expires.',
          ),
        tokenUrl: tokenUrl.describe(
          "The authorization server's token endpoint, an https URL. The client secret is sent there, and nowhere else. Plain http is accepted only with http.allowPrivateNetwork: true, and a private, loopback or link-local address is refused without it.",
        ),
        clientIdEnv: envVarName.describe(
          "Name of the environment variable that holds the client id.",
        ),
        clientSecretEnv: envVarName.describe(
          "Name of the environment variable that holds the client secret. The secret itself never goes in this file.",
        ),
        scopes: z
          .array(scopeName, { error: "must be a list of scope names" })
          .max(MAX_CREDENTIAL_SCOPES, {
            error: `must not list more than ${MAX_CREDENTIAL_SCOPES} scopes`,
          })
          .refine((v) => new Set(v).size === v.length, {
            error: "must not name the same scope twice",
          })
          .meta({ uniqueItems: true })
          .optional()
          .default([])
          .describe(
            "Scopes to ask for. Default: none, and the authorization server decides.",
          ),
        audience: z
          .string({ error: "must be a string" })
          .min(1, { error: "must not be empty" })
          .max(MAX_AUTH_VALUE_LENGTH, { error: "is too long" })
          .optional()
          .describe(
            "Sent as the audience parameter of the token request, for an authorization server that needs one (Auth0, for example).",
          ),
      }),
    ],
    {
      error: `type must be 'bearer', 'header' or '${OAUTH_CLIENT_CREDENTIALS}'`,
    },
  )
  .superRefine((value, ctx) => {
    // The token endpoint's credential names its two variables itself.
    if (value.type === OAUTH_CLIENT_CREDENTIALS) return;
    if (value.env !== undefined && value.keychain !== undefined)
      ctx.addIssue({
        code: "custom",
        message: "must have env or keychain, not both",
      });
    else if (value.env === undefined && value.keychain === undefined)
      ctx.addIssue({
        code: "custom",
        path: ["env"],
        message: "is required, unless keychain is given",
      });
  })
  .transform((value): CredentialsRef => {
    if (value.type === OAUTH_CLIENT_CREDENTIALS) {
      // No key that is present but undefined.
      const { audience, ...rest } = value;
      return audience === undefined ? rest : { ...rest, audience };
    }
    const how =
      value.type === "bearer"
        ? { type: value.type }
        : { type: value.type, header: value.header };
    return value.keychain !== undefined
      ? { ...how, keychain: value.keychain }
      : { ...how, env: value.env ?? "" };
  });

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

function isPlainHttp(value: string): boolean {
  try {
    return new URL(value).protocol === "http:";
  } catch {
    return false;
  }
}

const bearerAuth = z.strictObject({
  type: z
    .literal("bearer")
    .describe("Callers of /mcp must send a shared token as a bearer token."),
  env: z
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
      "Name of the environment variable that holds the token, or a list of names. A caller is accepted with the value of any of them. Each value must be at least 32 characters. The token itself never goes in this file.",
    ),
});

/** A scope a challenge or the metadata may name: any but the refresh token's. */
const challengeScope = scopeName.refine((v) => v !== REFRESH_TOKEN_SCOPE, {
  error: `must not be ${REFRESH_TOKEN_SCOPE}: it asks the identity provider for a refresh token, which a client requests by itself; it is not needed to call this server`,
});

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
  allowPrivateNetwork: z
    .boolean({ error: "must be true or false" })
    .optional()
    .default(false)
    .describe(
      "Set true only for an identity provider on your own network or a local one. It allows the issuer to use plain http and a private, loopback, or link-local address.",
    ),
});

/**
 * Who may call the HTTP transport. `bearer` names environment variables that
 * hold a shared secret (several names allow rotation) and never holds the
 * secret. `oauth` names the authorization server whose access tokens are
 * accepted; it holds no secret at all.
 */
const serverAuth = z
  .discriminatedUnion("type", [bearerAuth, oauthAuth], {
    error: "type must be 'bearer' or 'oauth'",
  })
  .superRefine((v, ctx) => {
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
      : {
          type: "oauth",
          issuer: v.issuer,
          audience: v.audience,
          resource: v.resource ?? v.audience,
          requiredScopes: v.requiredScopes,
          writeScopes: v.writeScopes,
          impliedScopes: v.impliedScopes,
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
    },
    { error: "must be a mapping with mode and, optionally, direct" },
  )
  .optional()
  .transform((v): ToolSettings => ({
    mode: v?.mode ?? "direct",
    direct: v?.direct ?? [],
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
        openapi: openapiPath.describe(
          "Path to a local OpenAPI document. URLs are rejected. A relative path resolves from the directory of the configuration file.",
        ),
        baseUrl: baseUrl.describe(
          "The only upstream destination: an absolute http or https URL with an optional port and base path. No user info, query, or fragment. Tool arguments cannot change it.",
        ),
        maxDocumentBytes: positiveInt(MAX_DOCUMENT_BYTES_LIMIT, "bytes")
          .optional()
          .default(DEFAULT_MAX_DOCUMENT_BYTES)
          .describe(
            "Largest OpenAPI document to load, in bytes. Raise it for large descriptions such as GitHub's or Stripe's.",
          ),
        source: apiSource.optional().meta({
          title: "api.source",
          description:
            "Where the OpenAPI document was downloaded from, and the hash it is pinned to. Written by init, and updated by 'instant-mcp refresh --write'.",
        }),
      },
      { error: "must be a mapping with openapi and baseUrl" },
    )
    .meta({
      title: "api",
      description:
        "The API to expose: its OpenAPI document and the one address requests go to.",
    }),
  operations: operations.meta({
    title: "operations",
    description:
      "Allowlist keyed by operationId, exactly as the OpenAPI document writes it; at least one entry. Operations not listed here are never exposed.",
  }),
  credentials: credentials.optional().meta({
    title: "credentials",
    description:
      "The credential sent to the upstream API: references to environment variables or to an entry in the operating system's keychain, never the secret itself.",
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
  /** How the operation's successful JSON results are cut down, when set. */
  readonly response?: ResponseOptions;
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
}

export type { ResponseOptions };

/**
 * Where the secret comes from: an environment variable, or an entry in the
 * operating system's keychain. Exactly one is set.
 */
export type CredentialSource =
  | { readonly env: string; readonly keychain?: undefined }
  | { readonly keychain: string; readonly env?: undefined };

/** A credential that is one value, sent as it is. */
export type ValueCredentialsRef = (
  | { readonly type: "bearer" }
  | { readonly type: "header"; readonly header: string }
) &
  CredentialSource;

/** A token obtained with the OAuth 2.0 client credentials grant (RFC 6749, 4.4). */
export interface OAuthClientCredentialsRef {
  readonly type: typeof OAUTH_CLIENT_CREDENTIALS;
  /** The token endpoint, as written. */
  readonly tokenUrl: string;
  readonly clientIdEnv: string;
  readonly clientSecretEnv: string;
  /** Scopes to ask for. May be empty. */
  readonly scopes: readonly string[];
  /** The `audience` parameter, for an authorization server that needs it. */
  readonly audience?: string;
  /** Never set: its secret is not one value from a variable or the keychain. */
  readonly env?: undefined;
  readonly keychain?: undefined;
}

export type CredentialsRef = ValueCredentialsRef | OAuthClientCredentialsRef;

/**
 * The environment variables a `credentials` section reads, in the order it
 * names them. None for a value kept in the keychain.
 */
export function credentialEnvNames(ref: CredentialsRef): readonly string[] {
  if (ref.type === OAUTH_CLIENT_CREDENTIALS)
    return [ref.clientIdEnv, ref.clientSecretEnv];
  return ref.env === undefined ? [] : [ref.env];
}

export interface HttpSettings {
  readonly timeoutMs: number;
  readonly maxResponseBytes: number;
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
  /**
   * Allow an authorization server on plain http or on a private, loopback or
   * link-local address. For a local or self-hosted identity provider.
   */
  readonly allowPrivateNetwork: boolean;
}

export type ServerAuthRef = BearerAuthRef | OAuthAuthRef;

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

/** A validated, fully resolved runtime configuration. Contains no secret values. */
export interface RuntimeConfig {
  readonly version: typeof CONFIG_VERSION;
  /** Absolute path of the configuration file this was loaded from. */
  readonly source: string;
  readonly api: {
    /** Absolute path to the local OpenAPI document. */
    readonly openapi: string;
    /** Normalized upstream origin plus optional base path, without trailing slash. */
    readonly baseUrl: string;
    /** Largest OpenAPI document accepted, in bytes. Defaults to 5 MiB. */
    readonly maxDocumentBytes?: number;
    /** Download origin and pinned hash of the document, when recorded. */
    readonly source?: ApiSourcePin;
  };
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
