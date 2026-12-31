import { readFile } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { parse as parseYaml, YAMLParseError } from "yaml";
import type { z } from "zod";
import { ConfigError, type ConfigIssue } from "./errors.js";
import { describeOperation } from "../described/describe.js";
import { describeLogin } from "../described/login.js";
import {
  ACCOUNT_CREDENTIALS,
  AWS_CREDENTIALS,
  DIGEST_CREDENTIALS,
  configDocumentSchema,
  credentialEntries,
  credentialEnvPlaces,
  credentialTargets,
  takenByCredential,
  LOGIN_CREDENTIALS,
  OAUTH_CLIENT_CREDENTIALS,
  OAUTH_JWT_BEARER,
  PERSON_CREDENTIALS,
  signedTokenOf,
  COOKIE_CREDENTIALS,
  QUERY_CREDENTIALS,
  SOAP_HEADER_CREDENTIALS,
  WSS_USERNAME_CREDENTIALS,
  UPSTREAM_AUTH,
  type CredentialsRef,
  type LoginCredentialsRef,
  type RuntimeConfig,
} from "./schema.js";

/** Environment-variable overrides. Only these settings may be overridden. */
export const ENV_OVERRIDES = {
  INSTANT_MCP_BASE_URL: { path: ["api", "baseUrl"], kind: "string" },
  INSTANT_MCP_HTTP_TIMEOUT_MS: { path: ["http", "timeoutMs"], kind: "integer" },
  INSTANT_MCP_HTTP_MAX_RESPONSE_BYTES: {
    path: ["http", "maxResponseBytes"],
    kind: "integer",
  },
  INSTANT_MCP_NAME: { path: ["server", "name"], kind: "string" },
} as const satisfies Record<
  string,
  { path: readonly string[]; kind: "string" | "integer" }
>;

type Env = Readonly<Record<string, string | undefined>>;

export interface ParseConfigOptions {
  /** Absolute path of the configuration file; relative paths resolve from its directory. */
  readonly source: string;
  /** Environment used for overrides and credential presence checks. */
  readonly env?: Env;
  /**
   * Fail when the credential's environment variable is unset. Default true.
   * Commands that never call the upstream API (`refresh`) turn it off.
   */
  readonly requireCredentialEnv?: boolean;
}

/** Small boundary so other configuration sources can be added later. */
export interface ConfigProvider {
  load(): Promise<RuntimeConfig>;
}

export interface LocalFileConfigProviderOptions {
  /** Path to a `.yaml`, `.yml`, or `.json` file; relative paths resolve from `cwd`. */
  readonly path: string;
  readonly env?: Env;
  readonly cwd?: string;
  /** See {@link ParseConfigOptions.requireCredentialEnv}. */
  readonly requireCredentialEnv?: boolean;
}

/** Loads configuration from a local YAML or JSON file plus documented env overrides. */
export class LocalFileConfigProvider implements ConfigProvider {
  readonly #options: LocalFileConfigProviderOptions;

  constructor(options: LocalFileConfigProviderOptions) {
    this.#options = options;
  }

  async load(): Promise<RuntimeConfig> {
    const {
      path,
      env = process.env,
      cwd = process.cwd(),
      requireCredentialEnv,
    } = this.#options;
    const source = resolve(cwd, path);
    const format = formatFor(source);

    let text: string;
    try {
      text = await readFile(source, "utf8");
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      const reason =
        code === "ENOENT"
          ? "file not found"
          : code === "EACCES"
            ? "permission denied"
            : code === "EISDIR"
              ? "path is a directory"
              : `cannot read file (${code ?? "unknown error"})`;
      throw new ConfigError(source, [{ path: "", message: reason }]);
    }

    return parseConfig(parseConfigText(text, format, source), {
      source,
      env,
      ...(requireCredentialEnv !== undefined && { requireCredentialEnv }),
    });
  }
}

/** Convenience wrapper around {@link LocalFileConfigProvider}. */
export function loadConfigFile(
  path: string,
  options: Omit<LocalFileConfigProviderOptions, "path"> = {},
): Promise<RuntimeConfig> {
  return new LocalFileConfigProvider({ ...options, path }).load();
}

/**
 * Parse the text of a configuration file. Throws {@link ConfigError}; the
 * message gives a position and never quotes the text.
 */
export function parseConfigText(
  text: string,
  format: "json" | "yaml",
  source: string,
): unknown {
  return format === "json"
    ? parseJson(text, source)
    : parseYamlText(text, source);
}

/** Validates an already-parsed configuration document. Throws {@link ConfigError}. */
export function parseConfig(
  raw: unknown,
  options: ParseConfigOptions,
): RuntimeConfig {
  const { source, env = process.env, requireCredentialEnv = true } = options;
  const issues: ConfigIssue[] = [];
  const doc = applyEnvOverrides(raw, env, issues);
  // Zod's record parser silently drops a `__proto__` key; reject it instead
  // so an allowlist entry never disappears without a message.
  if (
    isPlainObject(doc) &&
    isPlainObject(doc["operations"]) &&
    Object.hasOwn(doc["operations"], "__proto__")
  ) {
    issues.push({
      path: 'operations["__proto__"]',
      message: "is not a valid operationId",
    });
  }

  // The same for the other mappings with free keys. A claim that
  // disappeared from `allow.claims` would admit people it was meant to keep
  // out.
  for (const path of PROTO_GUARDED) {
    const mapping = getIn(doc, path);
    if (isPlainObject(mapping) && Object.hasOwn(mapping, "__proto__"))
      issues.push({
        path: `${path.join(".")}["__proto__"]`,
        message: "is not a valid name",
      });
  }

  issues.push(...requestNameIssues(doc), ...apiShapeIssues(doc));

  // reportInput only lets toIssue tell a missing field from a wrong one;
  // inputs are never copied into ConfigIssue.
  const result = configDocumentSchema.safeParse(doc, { reportInput: true });
  if (!result.success) {
    issues.push(...result.error.issues.flatMap(credentialIssues).map(toIssue));
  }
  if (issues.length > 0 || !result.success) {
    throw new ConfigError(source, issues);
  }

  const parsed = result.data;
  const credentials = parsed.credentials;
  if (
    (credentials?.type === OAUTH_CLIENT_CREDENTIALS ||
      credentials?.type === OAUTH_JWT_BEARER) &&
    !parsed.http.allowPrivateNetwork &&
    new URL(credentials.tokenUrl).protocol !== "https:"
  ) {
    throw new ConfigError(source, [
      {
        path: "credentials.tokenUrl",
        message:
          "must use https; plain http is accepted only with http.allowPrivateNetwork: true",
      },
    ]);
  }
  const account = accountIssues(parsed);
  if (account.length > 0) throw new ConfigError(source, account);
  if (credentials?.type === LOGIN_CREDENTIALS) {
    const wrong = loginIssues(parsed, credentials);
    if (wrong.length > 0) throw new ConfigError(source, wrong);
  }
  for (const target of credentialTargets(credentials)) {
    const { to } = target;
    if (to.type !== "header") continue;
    const used = to.header.toLowerCase();
    const same = Object.keys(parsed.api.headers ?? {}).filter(
      (name) => name.toLowerCase() === used,
    );
    if (same.length > 0)
      throw new ConfigError(
        source,
        same.map((name) => ({
          path: formatPath(["api", "headers", name]),
          message: takenByCredential(target, "header"),
        })),
      );
    // What only a request is signed with, an answer may have.
    if (target.signer === true) continue;
    const listed = [...parsed.operations].flatMap(([id, { response }]) =>
      (response?.headers ?? []).flatMap((name, index) =>
        name.toLowerCase() === used
          ? [
              {
                path: `${formatPath(["operations", id])}.response.headers[${index}]`,
                message: takenByCredential(target, "header"),
              },
            ]
          : [],
      ),
    );
    const read = [...parsed.operations].flatMap(([id, { continuesIn }]) =>
      [
        ...[...(continuesIn?.arguments ?? [])].map(
          ([name, from]) => [["arguments", name], from] as const,
        ),
        [["address"], continuesIn?.address] as const,
      ].flatMap(([path, from]) =>
        from?.header?.toLowerCase() === used
          ? [
              {
                path: formatPath([
                  "operations",
                  id,
                  "continuesIn",
                  ...path,
                  "header",
                ]),
                message: takenByCredential(target, "header"),
              },
            ]
          : [],
      ),
    );
    if (listed.length + read.length > 0)
      throw new ConfigError(source, [...listed, ...read]);
  }
  // First: with an MCP server, per-person sign-in is not half configured,
  // it is not available.
  const upstream = mcpUpstreamIssues(parsed);
  if (upstream.length > 0) throw new ConfigError(source, upstream);
  // What the two operations are, and their arguments, the catalog checks.
  const next = [...parsed.operations].flatMap(([id, { continuesIn }]) => {
    if (continuesIn === undefined) return [];
    const message =
      continuesIn.operation === id
        ? "must be another operation: the one that says how the work stands"
        : parsed.operations.has(continuesIn.operation)
          ? undefined
          : "must be an operationId listed under operations";
    return message === undefined
      ? []
      : [
          {
            path: `${formatPath(["operations", id])}.continuesIn.operation`,
            message,
          },
        ];
  });
  if (next.length > 0) throw new ConfigError(source, next);
  const pairing = personSignInIssues(parsed);
  if (pairing.length > 0) throw new ConfigError(source, pairing);
  const described = [...parsed.operations].flatMap(([id, policy]) => {
    const { request } = policy;
    if (request === undefined) return [];
    const result = describeOperation(id, { ...policy, request }, credentials);
    return result.ok
      ? []
      : result.issues.map(({ path, message }) => ({
          path: formatPath(["operations", id, ...path]),
          message,
        }));
  });
  if (described.length > 0) throw new ConfigError(source, described);

  // A keychain entry is looked for by whatever starts the server: the
  // loader reads no keychain.
  if (credentials !== undefined && requireCredentialEnv) {
    const wrong = credentialEnvPlaces(credentials).flatMap((place) => {
      const { path, name, problem } = place;
      const value = readEnv(env, name);
      const why = value === undefined ? "is not set" : problem?.(value);
      return why === undefined
        ? []
        : [
            {
              path,
              message: `environment variable ${name} ${why}`,
            },
          ];
    });
    if (wrong.length > 0) throw new ConfigError(source, wrong);
  }

  // An operation named here must be one the allowlist selects: the list
  // chooses how an allowlisted operation is presented, never what is exposed.
  const notListed = parsed.tools.direct.flatMap((id, index) =>
    parsed.operations.has(id)
      ? []
      : [
          {
            path: `tools.direct[${index}]`,
            message: "must be an operationId listed under operations",
          },
        ],
  );
  if (notListed.length > 0) throw new ConfigError(source, notListed);

  const config: RuntimeConfig = {
    version: parsed.version,
    source,
    api:
      parsed.api.soap !== undefined
        ? {
            soap: {
              url: parsed.api.soap.url,
              wsdl: resolve(dirname(source), parsed.api.soap.wsdl),
              sha256: parsed.api.soap.sha256,
              ...(parsed.api.soap.source !== undefined && {
                source: parsed.api.soap.source,
              }),
              ...(parsed.api.soap.port !== undefined && {
                port: parsed.api.soap.port,
              }),
              ...(parsed.api.soap.importOrigins !== undefined && {
                importOrigins: parsed.api.soap.importOrigins,
              }),
              ...(parsed.api.soap.headers !== undefined && {
                headers: parsed.api.soap.headers,
              }),
            },
            maxDocumentBytes: parsed.api.maxDocumentBytes,
          }
        : parsed.api.graphql !== undefined
          ? {
              graphql: {
                url: parsed.api.graphql.url,
                schema: resolve(dirname(source), parsed.api.graphql.schema),
                sha256: parsed.api.graphql.sha256,
                documents: resolve(
                  dirname(source),
                  parsed.api.graphql.documents,
                ),
                ...(parsed.api.graphql.schemaUrl !== undefined && {
                  schemaUrl: parsed.api.graphql.schemaUrl,
                }),
              },
              maxDocumentBytes: parsed.api.maxDocumentBytes,
            }
          : parsed.api.mcp !== undefined
            ? {
                mcp: {
                  url: parsed.api.mcp.url,
                  tools: resolve(dirname(source), parsed.api.mcp.tools),
                  sha256: parsed.api.mcp.sha256,
                  verifySeconds: parsed.api.mcp.verifySeconds,
                },
                maxDocumentBytes: parsed.api.maxDocumentBytes,
              }
            : parsed.api.openapi === undefined
              ? {
                  // The operations have a `request`: apiShapeIssues stopped a
                  // document that has neither, or no base URL.
                  baseUrl: parsed.api.baseUrl ?? "",
                  ...(parsed.api.headers !== undefined && {
                    headers: parsed.api.headers,
                  }),
                  ...(parsed.api.accept !== undefined && {
                    accept: parsed.api.accept,
                  }),
                }
              : {
                  openapi: resolve(dirname(source), parsed.api.openapi),
                  baseUrl: parsed.api.baseUrl ?? "",
                  ...(parsed.api.headers !== undefined && {
                    headers: parsed.api.headers,
                  }),
                  ...(parsed.api.accept !== undefined && {
                    accept: parsed.api.accept,
                  }),
                  maxDocumentBytes: parsed.api.maxDocumentBytes,
                  ...(parsed.api.source !== undefined && {
                    source: {
                      url: parsed.api.source.url,
                      ...(parsed.api.source.sha256 !== undefined && {
                        sha256: parsed.api.source.sha256,
                      }),
                    },
                  }),
                },
    operations: parsed.operations,
    http: parsed.http,
    server: parsed.server,
    tools: parsed.tools,
    ...(credentials !== undefined && {
      credentials: withKeyPath(credentials, dirname(source)),
    }),
    ...(parsed.store !== undefined && {
      store: {
        ...parsed.store,
        path: resolve(dirname(source), parsed.store.path),
      },
    }),
  };
  return config;
}

/** The credentials with the path of a key file made absolute. */
function withKeyPath(ref: CredentialsRef, base: string): CredentialsRef {
  const jwt = signedTokenOf(ref);
  if (jwt?.key.file === undefined) return ref;
  const key = { ...jwt.key, file: resolve(base, jwt.key.file) };
  return { ...ref, jwt: { ...jwt, key } } as CredentialsRef;
}

/** Mappings whose keys Zod's record parser would drop without a message. */
const PROTO_GUARDED: readonly (readonly string[])[] = [
  ["api", "headers"],
  ["credentials", "secrets"],
  ["credentials", "request", "query"],
  ["credentials", "request", "headers"],
  ["credentials", "request", "body", "form"],
  ["credentials", "jwt", "claims"],
  ["server", "auth", "allow", "claims"],
  ["server", "auth", "provider", "authorizationParams"],
];

/**
 * The rules that tie `server.auth.type: upstream` and `credentials.type:
 * person` together. Each half names the other, so half a configuration does
 * not load: sign-in without a person's credential would call the API with a
 * shared one, and a person's credential without sign-in has no person.
 */
function personSignInIssues(
  parsed: z.output<typeof configDocumentSchema>,
): ConfigIssue[] {
  const upstream = parsed.server.auth?.type === UPSTREAM_AUTH;
  const person = parsed.credentials?.type === PERSON_CREDENTIALS;
  if (!upstream && !person) return [];
  const issues: ConfigIssue[] = [];
  if (!upstream)
    issues.push({
      path: "credentials.type",
      message: `${PERSON_CREDENTIALS} needs server.auth.type: ${UPSTREAM_AUTH}, which signs each person in and keeps their token; without it there is no person to call the API as`,
    });
  if (!person)
    issues.push({
      path:
        parsed.credentials === undefined ? "credentials" : "credentials.type",
      message: `must be ${PERSON_CREDENTIALS} with server.auth.type: ${UPSTREAM_AUTH}: each person calls the API with their own token, never with a shared credential`,
    });
  if (!upstream) return issues;
  if (parsed.server.transport !== "http")
    issues.push({
      path: "server.transport",
      message: `must be http with server.auth.type: ${UPSTREAM_AUTH}: over stdio nobody signs in`,
    });
  if (parsed.store === undefined)
    issues.push({
      path: "store",
      message: `is required with server.auth.type: ${UPSTREAM_AUTH}: each person's tokens are kept there, encrypted`,
    });
  return issues;
}

/** What `credentials.type: oauth2-refresh-token` needs of the other sections. */
function accountIssues(
  parsed: z.output<typeof configDocumentSchema>,
): ConfigIssue[] {
  const { credentials } = parsed;
  if (credentials?.type !== ACCOUNT_CREDENTIALS) return [];
  const issues: ConfigIssue[] = [];
  if (!parsed.http.allowPrivateNetwork) {
    const { provider } = credentials;
    const urls = {
      issuer: provider.issuer,
      authorizationEndpoint: provider.authorizationEndpoint,
      tokenEndpoint: provider.tokenEndpoint,
      revocationEndpoint: provider.revocationEndpoint,
      "identity.endpoint": provider.identity?.endpoint,
    };
    for (const [key, url] of Object.entries(urls)) {
      if (url !== undefined && new URL(url).protocol !== "https:")
        issues.push({
          path: `credentials.provider.${key}`,
          message:
            "must use https; plain http is accepted only with http.allowPrivateNetwork: true",
        });
    }
  }
  if (parsed.store === undefined)
    issues.push({
      path: "store",
      message: `is required with credentials.type: ${ACCOUNT_CREDENTIALS}: a provider may replace the refresh token at each renewal, and the new one is kept there, encrypted`,
    });
  return issues;
}

function hasRequest(entry: unknown): boolean {
  return isPlainObject(entry) && Object.hasOwn(entry, "request");
}

/**
 * The rules of `credentials.type: login` that need the rest of the file, or
 * its `request` read as a whole.
 */
function loginIssues(
  parsed: z.output<typeof configDocumentSchema>,
  credentials: LoginCredentialsRef,
): ConfigIssue[] {
  const other = (["mcp", "graphql", "soap"] as const).find(
    (key) => parsed.api[key] !== undefined,
  );
  if (other !== undefined)
    return [
      {
        path: "credentials.type",
        message: `${LOGIN_CREDENTIALS} is not supported with api.${other} yet: it is for an HTTP API`,
      },
    ];
  const { url } = credentials.request;
  if (
    url !== undefined &&
    !parsed.http.allowPrivateNetwork &&
    new URL(url).protocol !== "https:"
  )
    return [
      {
        path: "credentials.request.url",
        message:
          "must use https; plain http is accepted only with http.allowPrivateNetwork: true",
      },
    ];
  const described = describeLogin(credentials, parsed.api.baseUrl ?? "");
  return described.ok
    ? []
    : described.issues.map(({ path, message }) => ({
        path: formatPath(["credentials", ...path]),
        message,
      }));
}

/**
 * A `__proto__` key in the mappings of a `request`, which Zod's record
 * parser would drop without a message. One inside `body.json` is found when
 * the body is read.
 */
function requestNameIssues(doc: unknown): ConfigIssue[] {
  const operations = getIn(doc, ["operations"]);
  if (!isPlainObject(operations)) return [];
  return Object.entries(operations).flatMap(([id, entry]) =>
    [["query"], ["headers"], ["inputs"], ["body", "form"]].flatMap((path) => {
      const mapping = getIn(entry, ["request", ...path]);
      return isPlainObject(mapping) && Object.hasOwn(mapping, "__proto__")
        ? [
            {
              path: formatPath([
                "operations",
                id,
                "request",
                ...path,
                "__proto__",
              ]),
              message: "is not a valid name",
            },
          ]
        : [];
    }),
  );
}

/**
 * `api` names an API (`openapi` with `baseUrl`), an MCP server (`mcp`), a
 * GraphQL endpoint (`graphql`) or a SOAP service (`soap`): one of them. Read from the document as it
 * was written, so that a missing field is reported whatever else is wrong
 * with the section.
 */
function apiShapeIssues(doc: unknown): ConfigIssue[] {
  const api = isPlainObject(doc) ? doc["api"] : undefined;
  if (!isPlainObject(api)) return [];
  const has = (key: string) => Object.hasOwn(api, key) && api[key] != null;
  const operations = isPlainObject(doc) ? doc["operations"] : undefined;
  const entries = isPlainObject(operations) ? Object.entries(operations) : [];
  const described = entries.filter(([, entry]) => hasRequest(entry));
  if (described.length > 0) {
    const other = ["openapi", "mcp", "graphql", "soap"].find((key) => has(key));
    if (other !== undefined)
      return described.map(([id]) => ({
        path: formatPath(["operations", id, "request"]),
        message: `is not used with api.${other}: choose one, api.${other} or operations that each have a request`,
      }));
    return [
      ...(has("baseUrl")
        ? []
        : [{ path: "api.baseUrl", message: "is required" }]),
      ...["source", "maxDocumentBytes"].filter(has).map((key) => ({
        path: `api.${key}`,
        message:
          "is not used when the operations have a request: there is no document",
      })),
      ...entries
        .filter(([, entry]) => !hasRequest(entry))
        .map(([id]) => ({
          path: formatPath(["operations", id, "request"]),
          message:
            "is required: another operation has one, and there is no api.openapi to find this one in",
        })),
    ];
  }
  if (has("soap"))
    return [
      "openapi",
      "baseUrl",
      "headers",
      "accept",
      "source",
      "mcp",
      "graphql",
    ]
      .filter((key) => has(key))
      .map((key) => ({
        path: `api.${key}`,
        message:
          "is not used with api.soap: a configuration names an API, an MCP server, a GraphQL endpoint or a SOAP service, one of them",
      }));
  if (has("graphql"))
    return ["openapi", "baseUrl", "headers", "accept", "source", "mcp"]
      .filter((key) => has(key))
      .map((key) => ({
        path: `api.${key}`,
        message:
          "is not used with api.graphql: a configuration names an API, an MCP server or a GraphQL endpoint, one of them",
      }));
  if (!has("mcp"))
    return ["openapi", "baseUrl"]
      .filter((key) => !has(key))
      .map((key) => ({ path: `api.${key}`, message: "is required" }));
  return ["openapi", "baseUrl", "headers", "accept", "source"]
    .filter((key) => has(key))
    .map((key) => ({
      path: `api.${key}`,
      message:
        "is not used with api.mcp: a configuration names an API or an MCP server, not both",
    }));
}

function headerCredentialOnly(
  credentials: CredentialsRef | undefined,
  upstream: string,
): ConfigIssue[] {
  return credentialEntries(credentials).flatMap(({ path, ref }) =>
    ref.type === QUERY_CREDENTIALS || ref.type === COOKIE_CREDENTIALS
      ? [
          {
            path: `${path}.type`,
            message: `${ref.type} is not supported with ${upstream}: send the credential in a header, with bearer, header or basic`,
          },
        ]
      : [],
  );
}

/**
 * The rules of a configuration whose upstream is an MCP server, and the one
 * rule `access` has without it.
 */
function mcpUpstreamIssues(
  parsed: z.output<typeof configDocumentSchema>,
): ConfigIssue[] {
  const issues: ConfigIssue[] = [];
  const { graphql, soap } = parsed.api;
  const kind = (["soap", "graphql", "mcp"] as const).find(
    (key) => parsed.api[key] !== undefined,
  );
  if (kind !== undefined)
    for (const [id, policy] of parsed.operations)
      if (policy.accept !== undefined)
        issues.push({
          path: `${formatPath(["operations", id])}.accept`,
          message: `is not used with api.${kind}: its protocol decides the Accept header`,
        });
  if (soap !== undefined) return [...issues, ...soapIssues(parsed, soap)];
  if (parsed.credentials?.type === WSS_USERNAME_CREDENTIALS)
    issues.push({
      path: "credentials.type",
      message: `${WSS_USERNAME_CREDENTIALS} is only used with api.soap: the username token is written in the header of a SOAP envelope`,
    });
  for (const { path, ref } of credentialEntries(parsed.credentials))
    if (ref.type === SOAP_HEADER_CREDENTIALS)
      issues.push({
        path: `${path}.type`,
        message: `${SOAP_HEADER_CREDENTIALS} is only used with api.soap: use header for a header of an HTTP request`,
      });
  // Neither answers in XML or with a file of its own, and the headers of
  // either belong to its protocol, so the keys would say what never happens.
  if (graphql !== undefined || parsed.api.mcp !== undefined)
    for (const [id, policy] of parsed.operations) {
      if (policy.wait !== undefined)
        issues.push({
          path: `${formatPath(["operations", id])}.wait`,
          message: `is not used with ${graphql !== undefined ? "api.graphql" : "api.mcp"}: only an operation of an HTTP API is checked again`,
        });
      if (policy.continuesIn !== undefined)
        issues.push({
          path: `${formatPath(["operations", id])}.continuesIn`,
          message: `is not used with ${graphql !== undefined ? "api.graphql" : "api.mcp"}: only an operation of an HTTP API names the next call`,
        });
      if (policy.response?.xmlToJson === true)
        issues.push({
          path: `${formatPath(["operations", id])}.response.xmlToJson`,
          message: `is not used with ${graphql !== undefined ? "api.graphql" : "api.mcp"}: only an HTTP API answers in XML`,
        });
      if (policy.response?.files !== undefined)
        issues.push({
          path: `${formatPath(["operations", id])}.response.files`,
          message: `is not used with ${graphql !== undefined ? "api.graphql" : "api.mcp"}: only the files of an HTTP API are returned`,
        });
      if (policy.response?.headers !== undefined)
        issues.push({
          path: `${formatPath(["operations", id])}.response.headers`,
          message: `is not used with ${graphql !== undefined ? "api.graphql" : "api.mcp"}: only the headers of an HTTP API are returned`,
        });
      if (policy.response?.stream !== undefined)
        issues.push({
          path: `${formatPath(["operations", id])}.response.stream`,
          message: `is not used with ${graphql !== undefined ? "api.graphql" : "api.mcp"}: only an HTTP API's answer is read as a stream`,
        });
    }
  if (graphql !== undefined) {
    // Whether `access: read` names a mutation is known once the document is
    // read; the source refuses it then.
    if (
      new URL(graphql.url).protocol !== "https:" &&
      !parsed.http.allowPrivateNetwork
    )
      issues.push({
        path: "api.graphql.url",
        message:
          "must use https; plain http is accepted only with http.allowPrivateNetwork: true",
      });
    if (parsed.credentials?.type === PERSON_CREDENTIALS)
      issues.push({
        path: "credentials.type",
        message: `${PERSON_CREDENTIALS} is not supported with api.graphql yet: a GraphQL endpoint is called with one credential for the deployment`,
      });
    issues.push(...headerCredentialOnly(parsed.credentials, "api.graphql"));
    if (parsed.server.auth?.type === UPSTREAM_AUTH)
      issues.push({
        path: "server.auth.type",
        message: `${UPSTREAM_AUTH} is not supported with api.graphql yet: a GraphQL endpoint is called with one credential for the deployment`,
      });
    return issues;
  }
  const mcp = parsed.api.mcp;
  if (mcp === undefined) {
    // An API operation is a read or a write by its method. Only for one of
    // `additionalOperations` can an entry say `read`; whether it is one is
    // known once the description is read, and the catalog refuses the others.
    for (const [id, policy] of parsed.operations)
      if (policy.access === "write" && policy.request === undefined)
        issues.push({
          path: `${formatPath(["operations", id])}.access`,
          message:
            "is only used with api.mcp, api.graphql, api.soap or a request; for an API the HTTP method decides what is a write",
        });
    return issues;
  }
  if (
    new URL(mcp.url).protocol !== "https:" &&
    !parsed.http.allowPrivateNetwork
  )
    issues.push({
      path: "api.mcp.url",
      message:
        "must use https; plain http is accepted only with http.allowPrivateNetwork: true",
    });
  // One session and one credential for the deployment: a person's own
  // credential would need a session for each person.
  if (parsed.credentials?.type === PERSON_CREDENTIALS)
    issues.push({
      path: "credentials.type",
      message: `${PERSON_CREDENTIALS} is not supported with api.mcp: an MCP server is called with one credential for the deployment`,
    });
  issues.push(...headerCredentialOnly(parsed.credentials, "api.mcp"));
  if (parsed.credentials?.type === AWS_CREDENTIALS)
    issues.push({
      path: "credentials.type",
      message: `${AWS_CREDENTIALS} is not supported with api.mcp: an MCP server takes a credential in a header, with bearer, header or basic`,
    });
  if (parsed.credentials?.type === DIGEST_CREDENTIALS)
    issues.push({
      path: "credentials.type",
      message: `${DIGEST_CREDENTIALS} is not supported with api.mcp: an MCP server takes a credential in a header, with bearer, header or basic`,
    });
  if (parsed.server.auth?.type === UPSTREAM_AUTH)
    issues.push({
      path: "server.auth.type",
      message: `${UPSTREAM_AUTH} is not supported with api.mcp: an MCP server is called with one credential for the deployment`,
    });
  return issues;
}

/** The rules of a configuration whose upstream is a SOAP service. */
function soapIssues(
  parsed: z.output<typeof configDocumentSchema>,
  soap: NonNullable<z.output<typeof configDocumentSchema>["api"]["soap"]>,
): ConfigIssue[] {
  const issues: ConfigIssue[] = [];
  for (const [id, policy] of parsed.operations) {
    if (policy.wait !== undefined)
      issues.push({
        path: `${formatPath(["operations", id])}.wait`,
        message:
          "is not used with api.soap: only an operation of an HTTP API is checked again",
      });
    if (policy.continuesIn !== undefined)
      issues.push({
        path: `${formatPath(["operations", id])}.continuesIn`,
        message:
          "is not used with api.soap: only an operation of an HTTP API names the next call",
      });
    if (policy.response?.xmlToJson !== undefined)
      issues.push({
        path: `${formatPath(["operations", id])}.response.xmlToJson`,
        message:
          "is not used with api.soap: the answer of a SOAP service is always given as JSON",
      });
    if (policy.response?.files !== undefined)
      issues.push({
        path: `${formatPath(["operations", id])}.response.files`,
        message:
          "is not used with api.soap: only the files of an HTTP API are returned",
      });
    if (policy.response?.headers !== undefined)
      issues.push({
        path: `${formatPath(["operations", id])}.response.headers`,
        message:
          "is not used with api.soap: only the headers of an HTTP API are returned",
      });
    if (policy.response?.stream !== undefined)
      issues.push({
        path: `${formatPath(["operations", id])}.response.stream`,
        message:
          "is not used with api.soap: only an HTTP API's answer is read as a stream",
      });
  }
  if (
    new URL(soap.url).protocol !== "https:" &&
    !parsed.http.allowPrivateNetwork
  )
    issues.push({
      path: "api.soap.url",
      message:
        "must use https; plain http is accepted only with http.allowPrivateNetwork: true",
    });
  if (parsed.credentials?.type === PERSON_CREDENTIALS)
    issues.push({
      path: "credentials.type",
      message: `${PERSON_CREDENTIALS} is not supported with api.soap: a SOAP service is called with one credential for the deployment`,
    });
  issues.push(...headerCredentialOnly(parsed.credentials, "api.soap"));
  for (const { path, ref } of credentialEntries(parsed.credentials))
    if (
      ref.type === SOAP_HEADER_CREDENTIALS &&
      Object.hasOwn(soap.headers ?? {}, ref.element)
    )
      issues.push({
        path: formatPath(["api", "soap", "headers", ref.element]),
        message: `must not be the element named by ${path}.element, which carries the credential`,
      });
  // Also with http.allowPrivateNetwork: the digest is there for such a service.
  if (
    parsed.credentials?.type === WSS_USERNAME_CREDENTIALS &&
    parsed.credentials.passwordType === "text" &&
    new URL(soap.url).protocol !== "https:"
  )
    issues.push({
      path: "credentials.passwordType",
      message:
        "text needs an https address in api.soap.url, since the password is sent as it is; use digest if the service accepts it",
    });
  if (parsed.server.auth?.type === UPSTREAM_AUTH)
    issues.push({
      path: "server.auth.type",
      message: `${UPSTREAM_AUTH} is not supported with api.soap: a SOAP service is called with one credential for the deployment`,
    });
  return issues;
}

function formatFor(source: string): "json" | "yaml" {
  const ext = extname(source).toLowerCase();
  if (ext === ".json") return "json";
  if (ext === ".yaml" || ext === ".yml") return "yaml";
  throw new ConfigError(source, [
    {
      path: "",
      message: "unsupported file extension; use .yaml, .yml, or .json",
    },
  ]);
}

// Parser messages can quote source text, which may contain a misplaced
// secret, so only positions are reported.
function parseJson(text: string, source: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (err) {
    const match = /position (\d+)/.exec((err as Error).message);
    const where = match ? ` at ${lineCol(text, Number(match[1]))}` : "";
    throw new ConfigError(source, [
      { path: "", message: `invalid JSON${where}` },
    ]);
  }
}

function parseYamlText(text: string, source: string): unknown {
  try {
    return parseYaml(text, { prettyErrors: false }) as unknown;
  } catch (err) {
    if (err instanceof YAMLParseError) {
      const where = ` at ${lineCol(text, err.pos[0])}`;
      throw new ConfigError(source, [
        { path: "", message: `invalid YAML${where} (${err.code})` },
      ]);
    }
    throw new ConfigError(source, [{ path: "", message: "invalid YAML" }]);
  }
}

function lineCol(text: string, offset: number): string {
  const before = text.slice(0, offset);
  const line = before.split("\n").length;
  const col = offset - before.lastIndexOf("\n");
  return `line ${line}, column ${col}`;
}

function applyEnvOverrides(raw: unknown, env: Env, issues: ConfigIssue[]) {
  if (!isPlainObject(raw)) return raw;
  let doc: Record<string, unknown> = raw;
  for (const [name, spec] of Object.entries(ENV_OVERRIDES)) {
    const value = readEnv(env, name);
    if (value === undefined) continue;
    let parsed: unknown = value;
    if (spec.kind === "integer") {
      if (!/^\d+$/.test(value)) {
        issues.push({ path: name, message: "must be a positive integer" });
        continue;
      }
      parsed = Number(value);
    }
    if (
      name === "INSTANT_MCP_BASE_URL" &&
      isPlainObject(doc["api"]) &&
      doc["api"]["soap"] != null
    ) {
      issues.push({
        path: name,
        message:
          "is not used with api.soap: the service's address is api.soap.url. Unset it",
      });
      continue;
    }
    // The address of an MCP server is api.mcp.url, which no variable
    // changes: said, so that the variable is not taken to have moved it.
    if (
      name === "INSTANT_MCP_BASE_URL" &&
      isPlainObject(doc["api"]) &&
      doc["api"]["graphql"] != null
    ) {
      issues.push({
        path: name,
        message:
          "is not used with api.graphql: the endpoint's address is api.graphql.url. Unset it",
      });
      continue;
    }
    if (
      name === "INSTANT_MCP_BASE_URL" &&
      isPlainObject(doc["api"]) &&
      doc["api"]["mcp"] != null
    ) {
      issues.push({
        path: name,
        message:
          "is not used with api.mcp: the MCP server's address is api.mcp.url. Unset it",
      });
      continue;
    }
    doc = setIn(doc, spec.path, parsed);
  }
  return doc;
}

// Plain `env[name]` would return inherited members such as `toString`, so
// only an own, non-empty string value counts as set.
function readEnv(env: Env, name: string): string | undefined {
  if (!Object.hasOwn(env, name)) return undefined;
  const value: unknown = env[name];
  return typeof value === "string" && value !== "" ? value : undefined;
}

function setIn(
  obj: Record<string, unknown>,
  path: readonly string[],
  value: unknown,
): Record<string, unknown> {
  const [head, ...rest] = path;
  if (head === undefined) return obj;
  if (rest.length === 0) return { ...obj, [head]: value };
  const child = obj[head];
  return {
    ...obj,
    [head]: setIn(isPlainObject(child) ? child : {}, rest, value),
  };
}

function getIn(value: unknown, path: readonly string[]): unknown {
  let current = value;
  for (const key of path) {
    if (!isPlainObject(current) || !Object.hasOwn(current, key))
      return undefined;
    current = current[key];
  }
  return current;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * `credentials` is one section or a list. Zod reports what is wrong with a
 * union as what is wrong with each form; only the form that was written is of
 * interest.
 */
function credentialIssues(issue: z.core.$ZodIssue): z.core.$ZodIssue[] {
  if (
    issue.code !== "invalid_union" ||
    issue.path.length !== 1 ||
    issue.path[0] !== "credentials"
  )
    return [issue];
  const written = issue.errors[Array.isArray(issue.input) ? 1 : 0] ?? [];
  return written.map((one) => ({
    ...one,
    path: [...issue.path, ...one.path],
  }));
}

function toIssue(issue: z.core.$ZodIssue): ConfigIssue {
  let message = issue.message;
  // Zod's default messages never include input values, but make the most
  // common ones friendlier.
  if (issue.code === "unrecognized_keys") {
    message = `unknown field${issue.keys.length > 1 ? "s" : ""} ${issue.keys
      .map((k) => `'${k}'`)
      .join(", ")}`;
  } else if (
    issue.code === "invalid_type" &&
    "input" in issue &&
    issue.input === undefined
  ) {
    message = "is required";
  }
  return { path: formatPath(issue.path), message };
}

function formatPath(path: readonly PropertyKey[]): string {
  let out = "";
  for (const seg of path) {
    if (typeof seg === "number") out += `[${seg}]`;
    else if (typeof seg === "string" && /^[A-Za-z_$][\w$]*$/.test(seg))
      out += out === "" ? seg : `.${seg}`;
    else out += `[${JSON.stringify(String(seg))}]`;
  }
  return out;
}
