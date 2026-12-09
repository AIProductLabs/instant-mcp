import { readFile } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { parse as parseYaml, YAMLParseError } from "yaml";
import type { z } from "zod";
import { ConfigError, type ConfigIssue } from "./errors.js";
import {
  configDocumentSchema,
  OAUTH_CLIENT_CREDENTIALS,
  type CredentialsRef,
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

  // reportInput only lets toIssue tell a missing field from a wrong one;
  // inputs are never copied into ConfigIssue.
  const result = configDocumentSchema.safeParse(doc, { reportInput: true });
  if (!result.success) {
    issues.push(...result.error.issues.map(toIssue));
  }
  if (issues.length > 0 || !result.success) {
    throw new ConfigError(source, issues);
  }

  const parsed = result.data;
  const credentials = credentialsOf(parsed.credentials);
  if (
    credentials?.type === OAUTH_CLIENT_CREDENTIALS &&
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
  if (credentials !== undefined && requireCredentialEnv) {
    const unset = (
      credentials.type === OAUTH_CLIENT_CREDENTIALS
        ? ([
            ["clientIdEnv", credentials.clientIdEnv],
            ["clientSecretEnv", credentials.clientSecretEnv],
          ] as const)
        : ([["env", credentials.env]] as const)
    ).filter(([, name]) => readEnv(env, name) === undefined);
    if (unset.length > 0) {
      throw new ConfigError(
        source,
        unset.map(([field, name]) => ({
          path: `credentials.${field}`,
          message: `environment variable ${name} is not set`,
        })),
      );
    }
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
    api: {
      openapi: resolve(dirname(source), parsed.api.openapi),
      baseUrl: parsed.api.baseUrl,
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
    ...(credentials !== undefined && { credentials }),
    ...(parsed.store !== undefined && {
      store: {
        ...parsed.store,
        path: resolve(dirname(source), parsed.store.path),
      },
    }),
  };
  return config;
}

/** The section as the runtime holds it: no key that is present but undefined. */
function credentialsOf(
  parsed: z.infer<typeof configDocumentSchema>["credentials"],
): CredentialsRef | undefined {
  if (parsed === undefined || parsed.type !== OAUTH_CLIENT_CREDENTIALS)
    return parsed;
  const { audience, ...rest } = parsed;
  return audience === undefined ? rest : { ...rest, audience };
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

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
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
