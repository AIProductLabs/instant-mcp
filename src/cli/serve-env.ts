// `serve` with no --config and no --api, configured from environment
// variables alone (see specs/035-env-only-config), and `env --config <file>`,
// which prints the variables equivalent to a read-only configuration.
//
// It is `serve --api` with its arguments read from the environment: the same
// code builds the configuration (prepareApi), so only read operations are
// ever exposed. Two things differ. The description is downloaded at every
// start, because a host's disk may not persist, and INSTANT_MCP_API_SHA256
// pins it. And the HTTP transport and its inbound authentication can be
// set, because a hosted server has no file to state them in.
//
// The variables are read only here, and only when no configuration file is
// given. With --config, none of them changes anything.
import { toolNameFor } from "../catalog/index.js";
import {
  ACCOUNT_CREDENTIALS,
  BASIC_CREDENTIALS,
  AWS_CREDENTIALS,
  DIGEST_CREDENTIALS,
  SOAP_HEADER_CREDENTIALS,
  WSS_USERNAME_CREDENTIALS,
  ConfigError,
  DEFAULT_MAX_DOCUMENT_BYTES,
  DEFAULT_MAX_RESPONSE_BYTES,
  DEFAULT_TIMEOUT_MS,
  LocalFileConfigProvider,
  MAX_DOCUMENT_BYTES_LIMIT,
  type RuntimeConfig,
  type ServerSettings,
  LOGIN_CREDENTIALS,
  OAUTH_CLIENT_CREDENTIALS,
  OAUTH_JWT_BEARER,
  PERSON_CREDENTIALS,
  SIGNED_JWT,
  COOKIE_CREDENTIALS,
  QUERY_CREDENTIALS,
  TOGETHER_CREDENTIALS,
  UPSTREAM_AUTH,
} from "../config/index.js";
import {
  configDocumentSchema,
  DEFAULT_SERVER_HOST,
  DEFAULT_SERVER_PORT,
} from "../config/schema.js";
import {
  DEFAULT_MAX_SELECTED_OPERATIONS,
  normalizeBaseUrl,
} from "../init/index.js";
import { sha256Hex } from "../openapi/index.js";
import { DEFAULT_SERVER_TOKEN_ENV } from "./connect.js";
import {
  buildConfiguration,
  DEFAULT_USERNAME_ENV,
  locateFile,
  type Outcome,
} from "./init.js";
import type { CliDeps, CliIo } from "./run.js";
import {
  ALLOW_PRIVATE_NETWORK_ENV,
  API_ENV,
  API_SHA256_ENV,
  BASE_URL_ENV,
  DEFAULT_TOKEN_ENV,
  MAX_DOCUMENT_BYTES_ENV,
  NAME_ENV,
  OPERATIONS_ENV,
  TAGS_ENV,
} from "./serve-api.js";

export const TRANSPORT_ENV = "INSTANT_MCP_TRANSPORT";
export const HOST_ENV = "INSTANT_MCP_HOST";
export const OAUTH_ISSUER_ENV = "INSTANT_MCP_OAUTH_ISSUER";
export const OAUTH_AUDIENCE_ENV = "INSTANT_MCP_OAUTH_AUDIENCE";
const HTTP_TIMEOUT_ENV = "INSTANT_MCP_HTTP_TIMEOUT_MS";
const HTTP_MAX_RESPONSE_ENV = "INSTANT_MCP_HTTP_MAX_RESPONSE_BYTES";

/**
 * The variables that are read only without a configuration file and are
 * never the name of a credential a file could refer to. `serve --config` and
 * `serve --api` say so when one of them is set.
 */
export const ENV_ONLY_VARIABLES = [
  OPERATIONS_ENV,
  TAGS_ENV,
  API_SHA256_ENV,
  ALLOW_PRIVATE_NETWORK_ENV,
  MAX_DOCUMENT_BYTES_ENV,
  TRANSPORT_ENV,
  HOST_ENV,
  OAUTH_ISSUER_ENV,
  OAUTH_AUDIENCE_ENV,
] as const;

type Env = Readonly<Record<string, string | undefined>>;

/** A variable's value; unset and empty are the same, as hosts write both. */
export function envValue(env: Env, name: string): string | undefined {
  if (!Object.hasOwn(env, name)) return undefined;
  const value = env[name];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** What the environment says to serve. Holds no secret value. */
export interface ServeEnv {
  /** INSTANT_MCP_API: what `serve --api` takes. */
  readonly source: string;
  readonly operations: readonly string[];
  readonly tags: readonly string[];
  /**
   * INSTANT_MCP_BASE_URL, normalized. It is the override a file also takes;
   * here it is also what `--base-url` is to `serve --api`, so that a
   * description with no servers entry has an address.
   */
  readonly baseUrl?: string;
  /** INSTANT_MCP_API_SHA256, in lower case. */
  readonly sha256?: string;
  readonly allowPrivateNetwork: boolean;
  readonly maxDocumentBytes?: number;
  /** Transport, address and inbound authentication. PORT is read by serve. */
  readonly server: ServerSettings;
}

function list(text: string | undefined): string[] {
  return (text ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");
}

/** Which variable a problem in the `server` section is about. */
const SERVER_VARIABLES: Readonly<Record<string, string>> = {
  name: NAME_ENV,
  transport: TRANSPORT_ENV,
  host: HOST_ENV,
  "auth.issuer": OAUTH_ISSUER_ENV,
  "auth.audience": OAUTH_AUDIENCE_ENV,
};

/**
 * Read and check the variables. Messages name the variable and never its
 * value: a secret pasted into the wrong one must not reach the log.
 */
export function readServeEnv(env: Env): Outcome<ServeEnv> {
  const fail = (message: string) => ({ ok: false as const, message });
  const source = envValue(env, API_ENV);
  if (source === undefined) return fail(`${API_ENV} is not set`);

  const operations = list(envValue(env, OPERATIONS_ENV));
  if (envValue(env, OPERATIONS_ENV) !== undefined && operations.length === 0)
    return fail(`${OPERATIONS_ENV} needs at least one operationId`);
  const tags = list(envValue(env, TAGS_ENV));
  if (envValue(env, TAGS_ENV) !== undefined && tags.length === 0)
    return fail(`${TAGS_ENV} needs at least one tag`);

  const rawBaseUrl = envValue(env, BASE_URL_ENV);
  const baseUrl =
    rawBaseUrl === undefined ? undefined : normalizeBaseUrl(rawBaseUrl);
  if (rawBaseUrl !== undefined && baseUrl === undefined)
    return fail(
      `${BASE_URL_ENV} must be an http(s) URL without credentials, query, or fragment`,
    );

  const rawHash = envValue(env, API_SHA256_ENV);
  if (rawHash !== undefined && !/^[0-9a-fA-F]{64}$/.test(rawHash))
    return fail(
      `${API_SHA256_ENV} must be a SHA-256 hash: 64 hexadecimal characters`,
    );

  const rawPrivate = envValue(env, ALLOW_PRIVATE_NETWORK_ENV);
  if (
    rawPrivate !== undefined &&
    rawPrivate !== "true" &&
    rawPrivate !== "false"
  )
    return fail(`${ALLOW_PRIVATE_NETWORK_ENV} must be true or false`);

  let maxDocumentBytes: number | undefined;
  const rawMax = envValue(env, MAX_DOCUMENT_BYTES_ENV);
  if (rawMax !== undefined) {
    maxDocumentBytes = /^[0-9]+$/.test(rawMax) ? Number(rawMax) : NaN;
    if (
      !Number.isSafeInteger(maxDocumentBytes) ||
      maxDocumentBytes < 1 ||
      maxDocumentBytes > MAX_DOCUMENT_BYTES_LIMIT
    )
      return fail(
        `${MAX_DOCUMENT_BYTES_ENV} must be an integer from 1 to ${MAX_DOCUMENT_BYTES_LIMIT}`,
      );
  }

  // Inbound authentication: a shared token, or OAuth, never both.
  const hasToken = envValue(env, DEFAULT_SERVER_TOKEN_ENV) !== undefined;
  const issuer = envValue(env, OAUTH_ISSUER_ENV);
  const audience = envValue(env, OAUTH_AUDIENCE_ENV);
  let auth: unknown;
  if (issuer !== undefined || audience !== undefined) {
    if (hasToken)
      return fail(
        `set ${DEFAULT_SERVER_TOKEN_ENV} for a shared token, or ${OAUTH_ISSUER_ENV} and ${OAUTH_AUDIENCE_ENV} for OAuth, not both`,
      );
    if (issuer === undefined || audience === undefined)
      return fail(
        `${issuer === undefined ? OAUTH_ISSUER_ENV : OAUTH_AUDIENCE_ENV} is not set: OAuth needs both ${OAUTH_ISSUER_ENV} and ${OAUTH_AUDIENCE_ENV}`,
      );
    auth = { type: "oauth", issuer, audience };
  } else if (hasToken) {
    auth = { type: "bearer", env: DEFAULT_SERVER_TOKEN_ENV };
  }

  // The rules of the `server` section of a file, applied to the same values.
  const transport = envValue(env, TRANSPORT_ENV);
  const host = envValue(env, HOST_ENV);
  // The loader applies this one to a file too. It is read here as well,
  // because the server settings below replace the generated file's.
  const name = envValue(env, NAME_ENV);
  const parsed = configDocumentSchema.shape.server.safeParse({
    ...(name !== undefined && { name }),
    ...(transport !== undefined && { transport }),
    ...(host !== undefined && { host }),
    ...(auth !== undefined && { auth }),
  });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = (issue?.path ?? []).join(".");
    const variable = SERVER_VARIABLES[path] ?? "the server settings";
    // The file's rules name the file's fields; these are what a variable
    // cannot state.
    const message = (issue?.message ?? "is not valid")
      .replace(", or set resource to this server's URL", "")
      .replace(
        "; plain http is accepted only with allowPrivateNetwork: true",
        "; an identity provider on plain http needs a configuration file",
      );
    return fail(`${variable}: ${message}`);
  }

  return {
    ok: true,
    value: {
      source,
      operations,
      tags,
      ...(baseUrl !== undefined && { baseUrl }),
      ...(rawHash !== undefined && { sha256: rawHash.toLowerCase() }),
      allowPrivateNetwork: rawPrivate === "true",
      ...(maxDocumentBytes !== undefined && { maxDocumentBytes }),
      server: parsed.data,
    },
  };
}

export interface EnvArgs {
  readonly config: string;
}

/**
 * `instant-mcp env --config <file>`: print, as NAME=value lines, the
 * variables that make `serve` expose what the file exposes. A file that
 * says something no variable can say is refused, so the output never
 * exposes more, or checks callers less, than the file does. Secrets are
 * never read or printed; stderr says which variables to set them in.
 */
export async function envCommand(
  args: EnvArgs,
  io: CliIo,
  deps: CliDeps,
): Promise<number> {
  const fail = (message: string) => {
    io.stderr(`instant-mcp env: ${message}\n`);
    return 1;
  };
  let config: RuntimeConfig;
  try {
    config = await new LocalFileConfigProvider({
      path: args.config,
      ...(deps.env !== undefined && { env: deps.env }),
      ...(deps.cwd !== undefined && { cwd: deps.cwd }),
      // Nothing is called, and the credential's value is not needed.
      requireCredentialEnv: false,
    }).load();
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return fail(error.message);
  }

  // What an MCP server lists is pinned by a snapshot file, and a host with
  // no file has none.
  if (config.api.mcp !== undefined)
    return fail(
      "a configuration with api.mcp cannot be run from environment variables alone: it needs its snapshot file and the pin in the configuration. Run it with serve --config",
    );
  // The same for a GraphQL endpoint, whose operations are in a document the
  // operator wrote, which no variable can be.
  if (config.api.graphql !== undefined)
    return fail(
      "a configuration with api.graphql cannot be run from environment variables alone: it needs its schema snapshot, the pin, and the document of operations you wrote. Run it with serve --config",
    );
  if (config.api.soap !== undefined)
    return fail(
      "a configuration with api.soap cannot be run from environment variables alone: it needs the snapshot of the WSDL and its pin",
    );
  // And for calls described by hand, which are the configuration itself.
  if (config.api.openapi === undefined)
    return fail(
      "a configuration whose operations have a request cannot be run from environment variables alone: the calls are written in the file, and no variable can hold them. Run it with serve --config",
    );
  const located = await locateFile(config.api.openapi, {
    allowPrivateNetwork: config.http.allowPrivateNetwork,
    ...(config.api.maxDocumentBytes !== undefined && {
      maxDocumentBytes: config.api.maxDocumentBytes,
    }),
  });
  if (!located.ok) return fail(located.message);
  const { bytes, description } = located.value;
  const hash = sha256Hex(bytes);
  const pin = config.api.source?.sha256;
  if (pin !== undefined && pin !== hash)
    return fail(
      `${config.api.openapi} does not match api.source.sha256: expected ${pin}, actual ${hash}. Run instant-mcp refresh --config ${args.config}`,
    );

  // Everything the file says that no variable can say.
  const problems: string[] = [];
  const notes: string[] = [];
  const byId = new Map(
    description.operations.map((op) => [op.operationId, op]),
  );
  const operations: string[] = [];
  for (const [id, policy] of config.operations) {
    const op = byId.get(id);
    if (policy.allowWrite) {
      problems.push(
        `operations: ${JSON.stringify(id)} has allowWrite: true, and a write operation needs a configuration file`,
      );
    } else if (policy.access !== undefined) {
      // Before `isWrite`, which is the description's and not the entry's.
      problems.push(
        `operations: ${JSON.stringify(id)} has access: ${policy.access}, and saying whether an operation is a read needs a configuration file`,
      );
    } else if (policy.response !== undefined) {
      problems.push(
        `operations: ${JSON.stringify(id)} has a response section, and response shaping needs a configuration file`,
      );
    } else if (policy.wait !== undefined) {
      problems.push(
        `operations: ${JSON.stringify(id)} has a wait section, and waiting for work to finish needs a configuration file`,
      );
    } else if (policy.continuesIn !== undefined) {
      problems.push(
        `operations: ${JSON.stringify(id)} has a continuesIn section, and naming the next call needs a configuration file`,
      );
    } else if (policy.accept !== undefined) {
      problems.push(
        `operations: ${JSON.stringify(id)} has accept, and an Accept header of its own needs a configuration file`,
      );
    } else if (op === undefined) {
      problems.push(
        `operations: ${JSON.stringify(id)} is not in the OpenAPI document`,
      );
    } else if (op.isWrite) {
      // The file does not expose it either: a write without allowWrite.
      notes.push(
        `${JSON.stringify(id)} is a write operation without allowWrite, which the file does not expose; it is left out`,
      );
    } else if (policy.name !== undefined && policy.name !== toolNameFor(id)) {
      problems.push(
        `operations: ${JSON.stringify(id)} has the name ${JSON.stringify(policy.name)}, and a name for a tool needs a configuration file`,
      );
    } else if (
      policy.name === undefined &&
      toolNameFor(id, config.tools?.names) !== toolNameFor(id)
    ) {
      problems.push(
        `operations: ${JSON.stringify(id)} has the name ${JSON.stringify(toolNameFor(id, config.tools?.names))} because of tools.names: strict, which needs a configuration file`,
      );
    } else if (id !== id.trim() || id.includes(",") || /[\r\n]/.test(id)) {
      problems.push(
        `operations: ${JSON.stringify(id)} contains a comma, a line break, or a space at either end, which ${OPERATIONS_ENV} cannot carry`,
      );
    } else {
      operations.push(id);
    }
  }
  if (operations.length === 0 && problems.length === 0)
    problems.push("operations: the file exposes no read operation");

  if (config.api.headers !== undefined)
    problems.push(
      "api.headers: no variable states headers to send with every request",
    );

  if (config.api.accept !== undefined)
    problems.push("api.accept: no variable states the Accept header");

  if (config.http.maxCallsPerMinute !== undefined)
    problems.push(
      "http.maxCallsPerMinute: no variable states a limit of calls, and without it the server would have none",
    );

  if (config.tools?.mode === "search")
    problems.push(
      "tools.mode: no variable selects search mode; from the environment every operation is a tool of its own",
    );

  if (config.store !== undefined)
    problems.push(
      "store: no variable names a store; keeping secrets between restarts needs a configuration file",
    );

  const { server } = config;
  if (server.cors !== undefined)
    problems.push(
      "server.cors: no variable lists the web pages that may call the server",
    );
  if (server.auth?.type === "bearer" && server.auth.env.length > 1)
    problems.push(
      `server.auth.env names ${server.auth.env.length} variables; from the environment one token is read, from ${DEFAULT_SERVER_TOKEN_ENV}`,
    );
  if (server.auth?.type === "oauth") {
    if (server.auth.requiredScopes.length > 0)
      problems.push(
        "server.auth.requiredScopes: no variable states the scopes a token must carry",
      );
    if (server.auth.writeScopes.length > 0)
      problems.push(
        "server.auth.writeScopes: no variable states the scopes a write tool needs",
      );
    if (server.auth.allow !== undefined)
      problems.push(
        "server.auth.allow: no variable states who may call the server, and without it every token for the audience would be accepted",
      );
    if (Object.keys(server.auth.impliedScopes).length > 0)
      problems.push(
        "server.auth.impliedScopes: no variable states which scopes imply others",
      );
    if (server.auth.tokens !== undefined)
      problems.push(
        "server.auth.tokens: no variable adds a shared token to OAuth; from the environment it is one or the other",
      );
    if (server.auth.resource !== server.auth.audience)
      problems.push(
        "server.auth.resource: no variable states a resource that differs from the audience",
      );
    if (server.auth.allowPrivateNetwork)
      problems.push(
        "server.auth.allowPrivateNetwork: no variable allows an identity provider on plain http or a private address",
      );
  }

  if (server.auth?.type === UPSTREAM_AUTH)
    problems.push(
      `server.auth.type: ${UPSTREAM_AUTH}: no variable states the provider people sign in at, who may sign in, or which clients may ask; per-person sign-in needs a configuration file`,
    );

  // The credential: from the environment it is sent the way the description
  // declares, so the same code decides, and the result is compared with what
  // the file says.
  const fileCredentials = config.credentials;
  if (
    fileCredentials?.type === OAUTH_CLIENT_CREDENTIALS ||
    fileCredentials?.type === OAUTH_JWT_BEARER
  ) {
    problems.push(
      "credentials: no variable states a token endpoint; from the environment the credential is a value that is sent as it is",
    );
  } else if (fileCredentials?.type === SIGNED_JWT) {
    problems.push(
      `credentials.type: ${SIGNED_JWT}: no variable states what a signed token says; from the environment the credential is a value that is sent as it is`,
    );
  } else if (fileCredentials?.type === ACCOUNT_CREDENTIALS) {
    problems.push(
      `credentials.type: ${ACCOUNT_CREDENTIALS}: no variable states the provider, and there is no store to keep a renewed token in; from the environment the credential is a value that is sent as it is`,
    );
  } else if (fileCredentials?.type === LOGIN_CREDENTIALS) {
    problems.push(
      `credentials.type: ${LOGIN_CREDENTIALS}: no variable states a login call; from the environment the credential is a value that is sent as it is`,
    );
  } else if (fileCredentials?.type === AWS_CREDENTIALS) {
    problems.push(
      `credentials.type: ${AWS_CREDENTIALS}: no variable states the region and the service a request is signed for; from the environment the credential is a value that is sent as it is`,
    );
  } else if (fileCredentials?.type === DIGEST_CREDENTIALS) {
    problems.push(
      `credentials.type: ${DIGEST_CREDENTIALS}: no variable states HTTP Digest; from the environment the credential is a value that is sent as it is`,
    );
  } else if (fileCredentials?.type === TOGETHER_CREDENTIALS) {
    problems.push(
      `credentials: the file sends ${fileCredentials.all.length} credentials together; from the environment one is read, from ${DEFAULT_TOKEN_ENV}`,
    );
  } else if (fileCredentials?.type === PERSON_CREDENTIALS) {
    // It exists only with server.auth.type: upstream, which is refused above.
    problems.push(
      `credentials.type: ${PERSON_CREDENTIALS}: from the environment the credential is one value for every caller, not each person's own`,
    );
  } else if (
    fileCredentials?.type === WSS_USERNAME_CREDENTIALS ||
    fileCredentials?.type === SOAP_HEADER_CREDENTIALS
  ) {
    // It exists only with api.soap, which is refused above.
    problems.push(
      `credentials.type: ${fileCredentials.type}: no variable states what goes in a SOAP envelope`,
    );
  } else if (
    fileCredentials?.type === BASIC_CREDENTIALS &&
    (fileCredentials.emptyPassword === true || fileCredentials.username === "")
  ) {
    problems.push(
      `credentials: no variable states that the ${fileCredentials.emptyPassword === true ? "password" : "username"} is empty`,
    );
  } else if (operations.length > 0) {
    const built = buildConfiguration(
      located.value,
      {
        source: config.api.source?.url ?? config.api.openapi,
        allowPrivateNetwork: config.http.allowPrivateNetwork,
        baseUrl: config.api.baseUrl,
        operations,
        tags: [],
        maxOperations: DEFAULT_MAX_SELECTED_OPERATIONS,
        selectionNames: { operations: OPERATIONS_ENV, tag: TAGS_ENV },
      },
      {
        configPath: config.source,
        openapi: config.api.openapi,
        defaultToken: {
          env: DEFAULT_TOKEN_ENV,
          present: fileCredentials !== undefined,
          usernamePresent: fileCredentials?.type === BASIC_CREDENTIALS,
        },
      },
    );
    if (!built.ok) {
      problems.push(built.message);
    } else {
      const plan = built.value.credentials;
      const fromEnvironment =
        plan.state === "written" ? how(plan.proposal) : "no credential";
      const fromFile =
        fileCredentials === undefined ? "no credential" : how(fileCredentials);
      if (fromEnvironment !== fromFile)
        problems.push(
          `credentials: the file sends ${fromFile}, and a server configured from the environment sends ${fromEnvironment}, as the OpenAPI document declares for these operations`,
        );
    }
  }

  if (problems.length > 0)
    return fail(
      [
        `${config.source} cannot be expressed in environment variables:`,
        ...problems.map((problem) => `  - ${problem}`),
        "Keep the configuration file for this server.",
      ].join("\n"),
    );

  const sourceUrl = config.api.source?.url;
  const lines: [string, string][] = [
    [API_ENV, sourceUrl ?? config.api.openapi],
    [API_SHA256_ENV, hash],
    [BASE_URL_ENV, config.api.baseUrl],
    [OPERATIONS_ENV, operations.join(",")],
  ];
  if (config.http.allowPrivateNetwork)
    lines.push([ALLOW_PRIVATE_NETWORK_ENV, "true"]);
  const maxDocumentBytes = config.api.maxDocumentBytes;
  if (
    maxDocumentBytes !== undefined &&
    maxDocumentBytes !== DEFAULT_MAX_DOCUMENT_BYTES
  )
    lines.push([MAX_DOCUMENT_BYTES_ENV, String(maxDocumentBytes)]);
  if (config.http.timeoutMs !== DEFAULT_TIMEOUT_MS)
    lines.push([HTTP_TIMEOUT_ENV, String(config.http.timeoutMs)]);
  if (config.http.maxResponseBytes !== DEFAULT_MAX_RESPONSE_BYTES)
    lines.push([HTTP_MAX_RESPONSE_ENV, String(config.http.maxResponseBytes)]);
  if (server.name !== undefined) lines.push([NAME_ENV, server.name]);
  if (server.transport === "http") {
    lines.push([TRANSPORT_ENV, "http"]);
    if (server.host !== DEFAULT_SERVER_HOST)
      lines.push([HOST_ENV, server.host]);
    if (server.port !== DEFAULT_SERVER_PORT)
      lines.push(["PORT", String(server.port)]);
    if (server.auth?.type === "oauth")
      lines.push(
        [OAUTH_ISSUER_ENV, server.auth.issuer],
        [OAUTH_AUDIENCE_ENV, server.auth.audience],
      );
  }
  // A username written in the file is not a secret.
  if (
    fileCredentials?.type === BASIC_CREDENTIALS &&
    fileCredentials.username !== undefined
  )
    lines.push([DEFAULT_USERNAME_ENV, fileCredentials.username]);
  const unprintable = lines.find(([, value]) => /[\r\n]/.test(value));
  if (unprintable !== undefined)
    return fail(`the value for ${unprintable[0]} contains a line break`);

  io.stdout(lines.map(([name, value]) => `${name}=${value}\n`).join(""));

  if (sourceUrl === undefined)
    notes.push(
      `the file records no api.source.url, so ${API_ENV} is the path of the local document: put the document at that path on the host, or set ${API_ENV} to its URL`,
    );
  else
    notes.push(
      `the description is downloaded from ${API_ENV} at every start, and startup stops if it is not the document with the hash in ${API_SHA256_ENV}, which is the hash of ${config.api.openapi}`,
    );
  if (
    fileCredentials !== undefined &&
    fileCredentials.type !== OAUTH_CLIENT_CREDENTIALS &&
    fileCredentials.type !== OAUTH_JWT_BEARER &&
    fileCredentials.type !== TOGETHER_CREDENTIALS &&
    fileCredentials.type !== SIGNED_JWT &&
    fileCredentials.type !== PERSON_CREDENTIALS
  )
    notes.push(
      `not printed: the API's ${fileCredentials.type === BASIC_CREDENTIALS ? "password" : "credential"}. Set ${DEFAULT_TOKEN_ENV} to it, as a secret` +
        (fileCredentials.env === DEFAULT_TOKEN_ENV
          ? ""
          : fileCredentials.keychain !== undefined
            ? ` (the file reads it from the keychain entry ${fileCredentials.keychain}, and a host has no keychain)`
            : ` (the file reads it from ${fileCredentials.env})`),
    );
  if (
    fileCredentials?.type === BASIC_CREDENTIALS &&
    fileCredentials.username === undefined
  )
    notes.push(
      `not printed: the username. Set ${DEFAULT_USERNAME_ENV} to it, as a secret` +
        (fileCredentials.usernameEnv === DEFAULT_USERNAME_ENV
          ? ""
          : fileCredentials.usernameKeychain !== undefined
            ? ` (the file reads it from the keychain entry ${fileCredentials.usernameKeychain}, and a host has no keychain)`
            : ` (the file reads it from ${fileCredentials.usernameEnv})`),
    );
  if (server.transport === "http" && server.auth?.type === "bearer") {
    const name = server.auth.env[0] ?? DEFAULT_SERVER_TOKEN_ENV;
    notes.push(
      `not printed: the token callers send. Set ${DEFAULT_SERVER_TOKEN_ENV} to it, as a secret` +
        (name === DEFAULT_SERVER_TOKEN_ENV
          ? ""
          : ` (the file reads it from ${name})`),
    );
  }
  if (server.transport === "http" && server.auth === undefined)
    notes.push(
      `the file has no server.auth, so the server listens on a loopback address only. To listen on another address, set ${DEFAULT_SERVER_TOKEN_ENV}, or ${OAUTH_ISSUER_ENV} and ${OAUTH_AUDIENCE_ENV}`,
    );
  if (server.transport === "stdio" && server.auth !== undefined)
    notes.push(
      `server.transport is stdio, so server.auth is not used and is left out; set ${TRANSPORT_ENV}=http to serve over HTTP`,
    );
  for (const note of notes) io.stderr(`instant-mcp env: ${note}\n`);
  return 0;
}

/** How a credential is sent, for comparing a file with the description. */
function how(
  credential:
    | { readonly type: "bearer" }
    | { readonly type: "header"; readonly header: string }
    | { readonly type: typeof BASIC_CREDENTIALS }
    | { readonly type: typeof QUERY_CREDENTIALS; readonly parameter: string }
    | { readonly type: typeof COOKIE_CREDENTIALS; readonly cookie: string },
): string {
  if (credential.type === BASIC_CREDENTIALS)
    return "a username and password (HTTP Basic)";
  if (credential.type === QUERY_CREDENTIALS)
    return `the ${credential.parameter} query parameter`;
  if (credential.type === COOKIE_CREDENTIALS)
    return `the ${credential.cookie} cookie`;
  return credential.type === "bearer"
    ? "a bearer token"
    : `the ${credential.header.toLowerCase()} header`;
}
