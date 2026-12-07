import { z } from "zod";
import {
  DEFAULT_MAX_DOCUMENT_BYTES,
  MAX_DOCUMENT_BYTES_LIMIT,
} from "../openapi/parse.js";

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

const openapiPath = z
  .string({ error: "must be a string path to a local OpenAPI document" })
  .min(1, { error: "must not be empty" })
  .refine((v) => !URL_SCHEME.test(v), {
    error: "must be a local file path, not a URL",
  });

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
  { url: sourceUrl, sha256: sha256.optional() },
  { error: "must be a mapping with url and, optionally, sha256" },
);

const operationPolicy = z
  .strictObject({
    allowWrite: z
      .boolean({ error: "must be true or false" })
      .optional()
      .default(false),
  })
  .nullable()
  .transform((v) => ({ allowWrite: v?.allowWrite ?? false }));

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
    ),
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

const credentials = z.discriminatedUnion(
  "type",
  [
    z.strictObject({ type: z.literal("bearer"), env: envVarName }),
    z.strictObject({
      type: z.literal("header"),
      env: envVarName,
      header: headerName,
    }),
  ],
  { error: "type must be 'bearer' or 'header'" },
);

const positiveInt = (max: number, label: string) =>
  z
    .number({ error: "must be a number" })
    .int({ error: "must be an integer" })
    .positive({ error: "must be greater than 0" })
    .max(max, { error: `must be at most ${max} ${label}` });

const http = z
  .strictObject({
    timeoutMs: positiveInt(MAX_TIMEOUT_MS, "milliseconds")
      .optional()
      .default(DEFAULT_TIMEOUT_MS),
    maxResponseBytes: positiveInt(MAX_RESPONSE_BYTES_LIMIT, "bytes")
      .optional()
      .default(DEFAULT_MAX_RESPONSE_BYTES),
    allowPrivateNetwork: z
      .boolean({ error: "must be true or false" })
      .optional()
      .default(false),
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

// RFC 6749 scope-token: visible ASCII without space, quote or backslash.
const SCOPE_TOKEN = /^[\x21\x23-\x5b\x5d-\x7e]+$/;
const MAX_AUTH_VALUE_LENGTH = 2048;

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
  type: z.literal("bearer"),
  env: z
    .union([envVarName, z.array(envVarName)], {
      error:
        "must be an environment variable name or a list of environment variable names",
    })
    .transform((v): readonly string[] => (typeof v === "string" ? [v] : v))
    .refine((v) => v.length > 0, {
      error: "must name at least one environment variable",
    })
    .refine((v) => new Set(v).size === v.length, {
      error: "must not name the same environment variable twice",
    }),
});

const oauthAuth = z.strictObject({
  type: z.literal("oauth"),
  issuer: authUrl,
  audience: z
    .string({ error: "must be a string" })
    .min(1, { error: "must not be empty" })
    .max(MAX_AUTH_VALUE_LENGTH, { error: "is too long" }),
  resource: authUrl.optional(),
  requiredScopes: z
    .array(
      z.string({ error: "must be a scope name" }).regex(SCOPE_TOKEN, {
        error: "must be a scope name without spaces or quotes",
      }),
      { error: "must be a list of scope names" },
    )
    .refine((v) => new Set(v).size === v.length, {
      error: "must not name the same scope twice",
    })
    .optional()
    .default([]),
  allowPrivateNetwork: z
    .boolean({ error: "must be true or false" })
    .optional()
    .default(false),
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
          allowPrivateNetwork: v.allowPrivateNetwork,
        },
  )
  .optional();

/** How `serve` is reached. Command-line flags and PORT override these. */
const server = z
  .strictObject({
    transport: z
      .enum(SERVER_TRANSPORTS, { error: "must be 'stdio' or 'http'" })
      .optional()
      .default("stdio"),
    host: z
      .string({ error: "must be a host name or IP address" })
      .regex(/^[A-Za-z0-9.\-:[\]]+$/, {
        error: "must be a host name or IP address",
      })
      .optional()
      .default(DEFAULT_SERVER_HOST),
    port: z
      .number({ error: "must be a number" })
      .int({ error: "must be an integer" })
      .min(0, { error: "must be at least 0" })
      .max(MAX_PORT, { error: `must be at most ${MAX_PORT}` })
      .optional()
      .default(DEFAULT_SERVER_PORT),
    auth: serverAuth,
  })
  .optional()
  .transform((v): ServerSettings => ({
    transport: v?.transport ?? "stdio",
    host: v?.host ?? DEFAULT_SERVER_HOST,
    port: v?.port ?? DEFAULT_SERVER_PORT,
    ...(v?.auth !== undefined && { auth: v.auth }),
  }));

/** Zod schema for a version 1 configuration document (before path resolution). */
export const configDocumentSchema = z.strictObject({
  version: z.literal(CONFIG_VERSION, {
    error: `unsupported or missing version; expected ${CONFIG_VERSION}`,
  }),
  api: z.strictObject(
    {
      openapi: openapiPath,
      baseUrl,
      maxDocumentBytes: positiveInt(MAX_DOCUMENT_BYTES_LIMIT, "bytes")
        .optional()
        .default(DEFAULT_MAX_DOCUMENT_BYTES),
      source: apiSource.optional(),
    },
    { error: "must be a mapping with openapi and baseUrl" },
  ),
  operations,
  credentials: credentials.optional(),
  http,
  server,
});

export interface OperationPolicy {
  /** True only when the operator opted this operation in to non-safe methods. */
  readonly allowWrite: boolean;
}

export type CredentialsRef =
  | { readonly type: "bearer"; readonly env: string }
  | { readonly type: "header"; readonly env: string; readonly header: string };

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
   * Allow an authorization server on plain http or on a private, loopback or
   * link-local address. For a local or self-hosted identity provider.
   */
  readonly allowPrivateNetwork: boolean;
}

export type ServerAuthRef = BearerAuthRef | OAuthAuthRef;

/** The `server` section: which transport `serve` uses and where HTTP listens. */
export interface ServerSettings {
  readonly transport: ServerTransport;
  /** Used by the HTTP transport only. */
  readonly host: string;
  /** Used by the HTTP transport only. 0 picks a free port. */
  readonly port: number;
  /** Used by the HTTP transport only. Without it, HTTP listens on loopback only. */
  readonly auth?: ServerAuthRef;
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
}
