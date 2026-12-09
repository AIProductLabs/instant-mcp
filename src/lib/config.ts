// Library entry: configuration (see docs/library.md and
// specs/129-library-entry-point). A configuration that is not valid is an
// answer, not an exception: both functions return the problems they found.
import { resolve } from "node:path";
import {
  ConfigError,
  LocalFileConfigProvider,
  parseConfig,
  parseConfigText,
  type ConfigIssue,
  type RuntimeConfig,
} from "../config/index.js";

/** Environment variables, as `process.env` holds them. */
export type Env = Readonly<Record<string, string | undefined>>;

export interface ConfigOptions {
  /**
   * The environment the configuration is checked against: the documented
   * overrides (`INSTANT_MCP_BASE_URL` and the two `INSTANT_MCP_HTTP_*`
   * variables) are applied from it, and the variable `credentials.env` names
   * must be set in it. Default: none. Nothing is overridden and the
   * credential's variable is not looked for; `process.env` is not read. Pass
   * `process.env` for what the CLI does.
   */
  readonly env?: Env;
  /**
   * Report a `credentials.env` variable that is not set in `env`. Default:
   * true when `env` is given, false without it.
   */
  readonly requireCredentialEnv?: boolean;
}

export interface LoadConfigOptions extends ConfigOptions {
  /** A relative path is resolved from here. Default: the working directory. */
  readonly cwd?: string;
}

export interface ValidateConfigOptions extends ConfigOptions {
  /**
   * The file the document is taken to be: a relative `api.openapi` is
   * resolved from its directory, and it is the `source` of the result.
   * Default: `instant-mcp.yaml` in the working directory.
   */
  readonly path?: string;
}

/** The text of a configuration file that is not on disk. */
export interface ConfigText {
  readonly text: string;
  /** Default: `json` when the text starts with `{`, otherwise `yaml`. */
  readonly format?: "json" | "yaml";
  /** See {@link ValidateConfigOptions.path}. A relative path is resolved from `cwd`. */
  readonly path?: string;
}

export type ConfigResult =
  | {
      readonly ok: true;
      /** The configuration with its defaults filled in and its paths resolved. */
      readonly config: RuntimeConfig;
    }
  | {
      readonly ok: false;
      /** The file the problems are in, as an absolute path. */
      readonly source: string;
      /** Every problem found. Messages name fields and rules, never a value. */
      readonly issues: readonly ConfigIssue[];
    };

function checks(options: ConfigOptions) {
  return {
    env: options.env ?? {},
    requireCredentialEnv:
      options.requireCredentialEnv ?? options.env !== undefined,
  };
}

async function attempt(
  source: string,
  load: () => RuntimeConfig | Promise<RuntimeConfig>,
): Promise<ConfigResult> {
  try {
    return { ok: true, config: await load() };
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    // The loader names the file it read, which is the one to report.
    return { ok: false, source: error.source || source, issues: error.issues };
  }
}

/**
 * Read and check a configuration: a `.yaml`, `.yml` or `.json` file, or the
 * text of one. A file that cannot be read or parsed is reported like any
 * other problem. Resolves to the normalized configuration or to the list of
 * problems; it does not reject for an invalid configuration.
 */
export function loadConfig(
  source: string | ConfigText,
  options: LoadConfigOptions = {},
): Promise<ConfigResult> {
  const cwd = options.cwd ?? process.cwd();
  if (typeof source === "string") {
    return attempt(resolve(cwd, source), () =>
      new LocalFileConfigProvider({
        path: source,
        cwd,
        ...checks(options),
      }).load(),
    );
  }
  const path = resolve(cwd, source.path ?? "instant-mcp.yaml");
  const format =
    source.format ??
    (source.text.trimStart().startsWith("{") ? "json" : "yaml");
  return attempt(path, () =>
    parseConfig(parseConfigText(source.text, format, path), {
      source: path,
      ...checks(options),
    }),
  );
}

/**
 * Check a configuration that is already an object, as `JSON.parse` or a YAML
 * parser returns it. Returns the normalized configuration or the list of
 * problems; it does not throw for an invalid configuration, and reads no
 * file.
 */
export function validateConfig(
  document: unknown,
  options: ValidateConfigOptions = {},
): ConfigResult {
  const source = resolve(options.path ?? "instant-mcp.yaml");
  try {
    return {
      ok: true,
      config: parseConfig(document, { source, ...checks(options) }),
    };
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return { ok: false, source, issues: error.issues };
  }
}
