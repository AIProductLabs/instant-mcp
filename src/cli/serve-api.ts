// `serve --api <url-or-file>`: run from an API URL with no configuration file
// (see specs/026-serve-from-api-url). It is `init` into a per-user cache,
// then `serve`: the description is found and downloaded once, pinned by its
// SHA-256, and read from the cache on later starts, which make no network
// request. The configuration is built by the same code as `init`
// (buildConfiguration), from the pinned description and the command's own
// arguments, so only read operations are ever exposed. No credential value
// is written anywhere.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, isAbsolute, join, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import {
  ConfigError,
  credentialEnvPlaces,
  DEFAULT_MAX_DOCUMENT_BYTES,
  DEFAULT_TIMEOUT_MS,
  ENV_OVERRIDES,
  parseConfig,
  QUERY_CREDENTIAL_RISK,
  type RuntimeConfig,
  openApiSettings,
} from "../config/index.js";
import {
  OpenApiLoadError,
  readBoundedBytes,
  sha256Hex,
} from "../openapi/index.js";
import { headerPreferred, schemeList } from "../init/index.js";
import { CACHED_DOCUMENT_NAME, META_FILE_NAME } from "./description-cache.js";
import { defaultFileName, pinUrl, replaceFile } from "./fetch.js";
import {
  buildConfiguration,
  choices,
  DEFAULT_USERNAME_ENV,
  CONFIG_FILE_NAME,
  display,
  locateByUrl,
  locateFile,
  parseDescription,
  planEnvNames,
  URL_SCHEME,
  type BuildArgs,
  type Located,
  type Outcome,
} from "./init.js";
import type { CliDeps } from "./run.js";

export interface ServeApiArgs extends BuildArgs {
  /** Download the description again instead of using the cached copy. */
  readonly refresh: boolean;
  /** The configuration is only printed, so no credential is needed. */
  readonly printConfig: boolean;
  /**
   * The SHA-256 the description must have (INSTANT_MCP_API_SHA256). A
   * description with another hash stops startup and is not saved.
   */
  readonly expectedSha256?: string;
  /**
   * The arguments came from environment variables, not from options (see
   * serve-env.ts), so the messages name the variables.
   */
  readonly fromEnv?: boolean;
  /**
   * Write nothing: the generated configuration is not kept next to the
   * description. For a host whose disk cannot be written, where the
   * description is a local file (see src/lambda).
   */
  readonly writeNothing?: boolean;
}

/** The variables a server configured from the environment reads. */
export const API_ENV = "INSTANT_MCP_API";
export const OPERATIONS_ENV = "INSTANT_MCP_OPERATIONS";
export const TAGS_ENV = "INSTANT_MCP_TAGS";
export const API_SHA256_ENV = "INSTANT_MCP_API_SHA256";
export const ALLOW_PRIVATE_NETWORK_ENV = "INSTANT_MCP_ALLOW_PRIVATE_NETWORK";
export const MAX_DOCUMENT_BYTES_ENV = "INSTANT_MCP_MAX_DOCUMENT_BYTES";

/** The variable a credential is read from when `--token-env` is not given. */
export const DEFAULT_TOKEN_ENV = "INSTANT_MCP_TOKEN";

/** The documented override of `api.baseUrl` (see ENV_OVERRIDES). */
export const BASE_URL_ENV =
  "INSTANT_MCP_BASE_URL" satisfies keyof typeof ENV_OVERRIDES;

/** The documented override of `server.name` (see ENV_OVERRIDES). */
export const NAME_ENV = "INSTANT_MCP_NAME" satisfies keyof typeof ENV_OVERRIDES;

/** Overrides where descriptions are cached. */
export const CACHE_DIR_ENV = "INSTANT_MCP_CACHE_DIR";

export interface PreparedApi {
  /** The generated configuration, checked against the environment. */
  readonly config: RuntimeConfig;
  /** Its text, as saved in the cache and printed by `--print-config`. */
  readonly text: string;
  /** Lines for stderr: where the description came from, and anything to know. */
  readonly notes: readonly string[];
}

type Env = Readonly<Record<string, string | undefined>>;

function envValue(env: Env, name: string): string | undefined {
  if (!Object.hasOwn(env, name)) return undefined;
  const value = env[name];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** The per-user cache directory: the override, then the platform's place. */
export function cacheRoot(env: Env, cwd: string): string {
  const override = envValue(env, CACHE_DIR_ENV);
  if (override !== undefined) return resolve(cwd, override);
  if (process.platform === "win32") {
    const local = envValue(env, "LOCALAPPDATA");
    if (local !== undefined && isAbsolute(local))
      return join(local, "instant-mcp", "Cache");
  } else if (process.platform === "darwin") {
    return join(homedir(), "Library", "Caches", "instant-mcp");
  } else {
    // The XDG rule: a relative value is ignored.
    const xdg = envValue(env, "XDG_CACHE_HOME");
    if (xdg !== undefined && isAbsolute(xdg)) return join(xdg, "instant-mcp");
  }
  return join(homedir(), ".cache", "instant-mcp");
}

const SHA256 = /^[0-9a-f]{64}$/;

/** What the cache records about a downloaded description. */
interface CacheMeta {
  readonly version: 1;
  /** The `--api` argument the entry is for. */
  readonly source: string;
  /** The URL that answered with the document. */
  readonly url: string;
  /**
   * The origin that answered after any redirect. Absent in an entry written
   * before it was recorded: `url` then stands in.
   */
  readonly origin?: string;
  /** False when the argument was itself the document's URL. */
  readonly probed: boolean;
  /** The document's file in this directory. The name carries its hash. */
  readonly document: string;
  readonly sha256: string;
  readonly fetchedAt: string;
}

/** True for a string that is exactly an `http:` or `https:` origin. */
function isHttpOrigin(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.origin === value
    );
  } catch {
    return false;
  }
}

function readMeta(text: string, source: string): CacheMeta | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof raw !== "object" || raw === null) return undefined;
  const meta = raw as Record<string, unknown>;
  const { url, origin, probed, document, sha256, fetchedAt } = meta;
  if (
    meta["version"] !== 1 ||
    meta["source"] !== source ||
    typeof url !== "string" ||
    (origin !== undefined && !isHttpOrigin(origin)) ||
    typeof probed !== "boolean" ||
    typeof document !== "string" ||
    !CACHED_DOCUMENT_NAME.test(document) ||
    typeof sha256 !== "string" ||
    !SHA256.test(sha256) ||
    !document.startsWith(`openapi-${sha256.slice(0, 16)}.`)
  )
    return undefined;
  try {
    if (pinUrl(url) !== url) return undefined;
  } catch {
    return undefined;
  }
  return {
    version: 1,
    source,
    url,
    ...(origin === undefined ? {} : { origin }),
    probed,
    document,
    sha256,
    fetchedAt: typeof fetchedAt === "string" ? fetchedAt : "",
  };
}

interface CachedDescription {
  readonly located: Located;
  readonly documentPath: string;
}

/**
 * The cached description for `source`, or undefined when there is none. A
 * cached document that no longer has its recorded hash, or no longer loads,
 * is an error: the pin is what makes a later start the same as the first.
 */
async function readCache(
  entryDir: string,
  source: string,
  maxBytes: number,
): Promise<Outcome<CachedDescription | undefined>> {
  let meta: CacheMeta | undefined;
  try {
    meta = readMeta(
      await readFile(join(entryDir, META_FILE_NAME), "utf8"),
      source,
    );
  } catch {
    // No entry, or one that cannot be read: download again.
  }
  if (meta === undefined) return { ok: true, value: undefined };
  const documentPath = join(entryDir, meta.document);
  const again =
    "run once with --refresh to download it again, or raise --max-document-bytes if it is too large";
  let bytes: Uint8Array;
  try {
    bytes = await readBoundedBytes(documentPath, maxBytes);
  } catch (error) {
    if (!(error instanceof OpenApiLoadError)) throw error;
    if (error.code === "file-not-found") return { ok: true, value: undefined };
    return {
      ok: false,
      message: `cannot read the cached description: ${error.message}; ${again}`,
    };
  }
  const actual = sha256Hex(bytes);
  if (actual !== meta.sha256)
    return {
      ok: false,
      message: `the cached description ${documentPath} changed since it was downloaded: expected SHA-256 ${meta.sha256}, actual ${actual}; run once with --refresh to download it again`,
    };
  try {
    return {
      ok: true,
      value: {
        documentPath,
        located: {
          bytes,
          ...parseDescription(bytes, meta.document, meta.origin ?? meta.url),
          download: {
            url: meta.url,
            ...(meta.origin === undefined ? {} : { origin: meta.origin }),
            fileName: meta.document,
            probed: meta.probed,
          },
        },
      },
    };
  } catch (error) {
    if (!(error instanceof OpenApiLoadError)) throw error;
    return {
      ok: false,
      message: `the cached description ${documentPath} does not load: ${error.message}; ${again}`,
    };
  }
}

const codeOf = (error: unknown) =>
  (error as NodeJS.ErrnoException).code ?? "error";

function cannotWrite(dir: string, error: unknown): string {
  return `cannot write the cache directory ${dir} (${codeOf(error)}); set ${CACHE_DIR_ENV} to a directory you can write to`;
}

/**
 * Save a downloaded description. The document's name carries its hash and
 * the record that names it is replaced last, so a start that reads the cache
 * at the same moment sees the previous pair or the new one, never a mix.
 */
async function writeCache(
  entryDir: string,
  source: string,
  located: Located,
): Promise<Outcome<CachedDescription>> {
  const { bytes, download } = located;
  if (download === undefined) throw new Error("not a download");
  const sha256 = sha256Hex(bytes);
  const extension = /\.json$/i.test(defaultFileName(download.url, bytes))
    ? "json"
    : "yaml";
  const document = `openapi-${sha256.slice(0, 16)}.${extension}`;
  const documentPath = join(entryDir, document);
  const metaPath = join(entryDir, META_FILE_NAME);
  const meta: CacheMeta = {
    version: 1,
    source,
    url: download.url,
    ...(download.origin === undefined ? {} : { origin: download.origin }),
    probed: download.probed,
    document,
    sha256,
    fetchedAt: new Date().toISOString(),
  };
  try {
    await mkdir(entryDir, { recursive: true, mode: 0o700 });
    await replaceFile(documentPath, bytes);
    await replaceFile(
      metaPath,
      Buffer.from(`${JSON.stringify(meta, null, 2)}\n`, "utf8"),
    );
  } catch (error) {
    return { ok: false, message: cannotWrite(entryDir, error) };
  }
  // A document an earlier download left here is kept. Its name is its hash,
  // so it never changes, and a configuration printed with --print-config
  // may still point to it.
  return {
    ok: true,
    value: {
      documentPath,
      located: {
        ...located,
        download: { ...download, fileName: document },
      },
    },
  };
}

/**
 * Save the copy of the description a printed configuration owns. A file
 * that is already there is kept when it is the same document, and is never
 * replaced when it is not.
 */
async function exportDescription(
  path: string,
  bytes: Uint8Array,
): Promise<Outcome<undefined>> {
  try {
    await writeFile(path, bytes, { flag: "wx" });
    return { ok: true, value: undefined };
  } catch (error) {
    if (codeOf(error) !== "EEXIST")
      return {
        ok: false,
        message: `cannot save the description to ${path} (${codeOf(error)}); --print-config saves a copy in the current directory for the printed configuration to refer to`,
      };
  }
  let same = false;
  try {
    same = Buffer.from(bytes).equals(await readFile(path));
  } catch {
    // Reported below as a file that is in the way.
  }
  return same
    ? { ok: true, value: undefined }
    : {
        ok: false,
        message: `${path} already exists and is not this description, so it was not replaced. --print-config saves a copy of the description in the current directory; run it in another directory, or remove the file`,
      };
}

/**
 * Find the description (cache, download, or local file), build the
 * configuration from it and the arguments, and check everything that must
 * hold before the server starts. Never writes to stdout.
 */
export async function prepareApi(
  args: ServeApiArgs,
  deps: CliDeps,
): Promise<Outcome<PreparedApi>> {
  const fail = (message: string) => ({ ok: false as const, message });
  const env = deps.env ?? process.env;
  const cwd = deps.cwd ?? process.cwd();
  const isUrl = URL_SCHEME.test(args.source);
  const fromEnv = args.fromEnv ?? false;
  const mode = fromEnv
    ? "a server configured from the environment"
    : "serve --api";
  // The pin: checked before a download is saved, so a description that does
  // not match is never the one a later start reads.
  const pinned = (bytes: Uint8Array) => {
    const actual = sha256Hex(bytes);
    return args.expectedSha256 === undefined || actual === args.expectedSha256
      ? undefined
      : `the API description does not match ${API_SHA256_ENV}: expected SHA-256 ${args.expectedSha256}, actual ${actual}. ` +
          `If the API's description changed and you have reviewed it, set ${API_SHA256_ENV} to the actual hash`;
  };
  const maxBytes = args.maxDocumentBytes ?? DEFAULT_MAX_DOCUMENT_BYTES;

  // One cache entry per argument: the URL without its fragment, or the
  // absolute path of a local file.
  let key: string;
  if (isUrl) {
    try {
      key = pinUrl(args.source);
    } catch {
      return fail(
        `${fromEnv ? API_ENV : "--api"} must be an absolute https URL or a local file`,
      );
    }
  } else {
    if (args.refresh)
      return fail(
        "--refresh downloads the description again, and --api names a local file, which is read on every start",
      );
    key = resolve(cwd, args.source);
  }
  const entryDir = join(
    cacheRoot(env, cwd),
    sha256Hex(Buffer.from(key, "utf8")).slice(0, 32),
  );
  const configPath = join(entryDir, CONFIG_FILE_NAME);

  let located: Located;
  let documentPath: string;
  let origin: string;
  if (!isUrl) {
    const file = await locateFile(key, args);
    if (!file.ok) return fail(file.message);
    const mismatch = pinned(file.value.bytes);
    if (mismatch !== undefined) return fail(mismatch);
    located = file.value;
    documentPath = key;
    origin = "a local file, read on every start";
  } else {
    let cached: CachedDescription | undefined;
    if (!args.refresh) {
      const read = await readCache(entryDir, key, maxBytes);
      if (!read.ok) return fail(read.message);
      cached = read.value;
    }
    if (cached !== undefined) {
      const mismatch = pinned(cached.located.bytes);
      if (mismatch !== undefined) return fail(mismatch);
      origin = `from the cache in ${entryDir}; --refresh downloads it again`;
    } else {
      const downloaded = await locateByUrl(
        args.source,
        args,
        deps.downloadTimeoutMs ?? DEFAULT_TIMEOUT_MS,
        "instant-mcp serve --api",
      );
      if (!downloaded.ok) {
        // The advice at the end names options; here the variable is what to
        // change.
        if (!fromEnv) return fail(downloaded.message);
        const advice = "\nPass the URL of the OpenAPI document";
        const at = downloaded.message.indexOf(advice);
        const message =
          at === -1
            ? downloaded.message
            : `${downloaded.message.slice(0, at)}\nSet ${API_ENV} to the URL of the OpenAPI document.`;
        return fail(
          message
            .replaceAll(
              "--allow-private-network",
              `${ALLOW_PRIVATE_NETWORK_ENV}=true`,
            )
            .replaceAll("--max-document-bytes", MAX_DOCUMENT_BYTES_ENV),
        );
      }
      const mismatch = pinned(downloaded.value.bytes);
      if (mismatch !== undefined) return fail(mismatch);
      // Saved before anything else can fail, so a start that stops below
      // (too many operations, a missing token) does not download again.
      const saved = await writeCache(entryDir, key, downloaded.value);
      if (!saved.ok) return fail(saved.message);
      cached = saved.value;
      origin = fromEnv
        ? `downloaded now and saved in ${entryDir}`
        : `downloaded now and cached in ${entryDir}`;
    }
    ({ located, documentPath } = cached);
  }
  const { description, download } = located;
  const shown =
    download !== undefined ? display(new URL(download.url)) : documentPath;
  const notes = [
    `API description: ${shown} (SHA-256 ${sha256Hex(located.bytes)}; ${origin})`,
  ];
  // Without a cache that persists, the pin is the variable. The hash is
  // always printed above so that it can be copied into it.
  if (fromEnv)
    notes.push(
      args.expectedSha256 !== undefined
        ? `the description matches ${API_SHA256_ENV}`
        : `the description is not pinned: it is ${isUrl ? "downloaded" : "read"} at every start. Set ${API_SHA256_ENV}=${sha256Hex(located.bytes)} to stop startup when it changes`,
    );

  // A printed configuration becomes a file of the operator's own, and a file
  // of their own must not point into the cache: `refresh --write` rewrites
  // api.openapi in place, and the cache's documents are shared and pinned.
  // So printing saves a copy of the description in the current directory and
  // the configuration refers to that. A local file is already theirs.
  const exportPath =
    args.printConfig && download !== undefined
      ? join(cwd, `openapi${extname(documentPath)}`)
      : undefined;

  const built = buildConfiguration(
    located,
    fromEnv
      ? {
          ...args,
          selectionNames: { operations: OPERATIONS_ENV, tag: TAGS_ENV },
        }
      : args,
    {
      configPath,
      // Absolute, so the printed configuration works from any directory.
      openapi: exportPath ?? documentPath,
      defaultToken: {
        env: DEFAULT_TOKEN_ENV,
        present: envValue(env, DEFAULT_TOKEN_ENV) !== undefined,
        usernamePresent: envValue(env, DEFAULT_USERNAME_ENV) !== undefined,
      },
      generatedBy: fromEnv
        ? `instant-mcp serve with ${API_ENV}`
        : "instant-mcp serve --api",
    },
  );
  if (!built.ok)
    return fail(
      fromEnv
        ? built.message.replace(
            "pass --base-url <url>",
            `set ${BASE_URL_ENV} to it`,
          )
        : built.message,
    );
  const { baseUrlFrom, selection, credentials, text } = built.value;

  if (selection.selected.length === 0) {
    const reads = description.operations.filter((op) => !op.isWrite).length;
    if (selection.how !== "over-limit")
      return fail(
        `the API description has no read operations (GET, HEAD, OPTIONS, QUERY), and ${mode} never exposes a write. ` +
          `To expose a write, create a configuration file: instant-mcp init ${args.source}`,
      );
    return fail(
      [
        `the API has ${reads} read operations, more than the limit of ${args.maxOperations}${fromEnv ? "" : " (--max-operations)"}, and ${mode} does not pick a subset for you.`,
        ...choices(description),
        "",
        ...(fromEnv
          ? [
              "Narrow it in the environment:",
              `  ${OPERATIONS_ENV}=<id>,<id>,<id>`,
              `  ${TAGS_ENV}=<name>,<name>`,
            ]
          : [
              "Narrow it in the arguments:",
              "  --operations <id>,<id>,<id>",
              "  --tag <name>              (may be repeated)",
            ]),
        "or create a configuration file you can edit:",
        `  instant-mcp init ${args.source}`,
      ].join("\n"),
    );
  }

  // The configuration as the runtime will use it: the documented
  // environment overrides (INSTANT_MCP_BASE_URL among them) are applied here,
  // so the checks below are about where requests really go. The credential's
  // presence is checked further down, with a message of its own.
  let config: RuntimeConfig;
  try {
    config = parseConfig(parseYaml(text, { prettyErrors: false }), {
      source: configPath,
      env,
      requireCredentialEnv: false,
    });
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return fail(error.message);
  }
  // Built without --keychain, so a written credential names variables: one,
  // or the username's and the password's.
  const credentialEnvs = planEnvNames(credentials);
  const effectiveBaseUrl = openApiSettings(config).baseUrl;
  const overridden = envValue(env, BASE_URL_ENV) !== undefined;

  // Nobody reads the output of an unattended start, so a credential is not
  // sent to an origin the operator did not name. The operator names it with
  // --base-url or with the override variable; the description does not.
  if (isUrl) {
    const given = new URL(args.source).origin;
    if (new URL(effectiveBaseUrl).origin !== given) {
      const sent =
        credentials.state === "written"
          ? ` and the credential in ${credentialEnvs.join(" and ")}`
          : "";
      if (overridden) {
        notes.push(
          `${BASE_URL_ENV} sets the base URL to ${effectiveBaseUrl}, a different origin from ${given}; calls${sent} go there`,
        );
      } else if (baseUrlFrom === "servers") {
        // Printing sends nothing anywhere; the file is what gets reviewed.
        if (credentials.state === "written" && !args.printConfig)
          return fail(
            `the description from ${given} says the API is served at ${effectiveBaseUrl}, a different origin, and the credential in ${credentialEnvs.join(" and ")} would be sent there. If that is right, ${fromEnv ? `set ${BASE_URL_ENV}=` : "pass --base-url "}${effectiveBaseUrl}`,
          );
        notes.push(
          `the description says the API is served at ${effectiveBaseUrl}, a different origin from ${given}; calls${sent} go there`,
        );
      }
    }
  }

  if (credentials.state === "written") {
    const basic = credentials.proposal.type === "basic";
    const unset = args.printConfig
      ? undefined
      : credentialEnvs.find((name) => envValue(env, name) === undefined);
    if (unset !== undefined)
      return fail(
        (credentials.scheme !== undefined
          ? `the API description declares ${credentials.scheme.name} (${credentials.scheme.kind}), and`
          : `${args.usernameEnv !== undefined ? "--username-env" : "--token-env"} names a credential, and`) +
          (basic
            ? ` it is a username and a password, read from ${credentialEnvs.join(" and ")};`
            : "") +
          ` the environment variable ${unset} is not set. ` +
          (fromEnv
            ? "Set it in the service's environment, as a secret"
            : 'Set it in the client entry\'s "env"' +
              (unset === credentials.usernameEnv
                ? args.usernameEnv === undefined
                  ? ", or name another variable with --username-env <NAME>"
                  : ""
                : args.tokenEnv === undefined
                  ? ", or name another variable with --token-env <NAME>"
                  : "")) +
          (basic && unset === credentials.env
            ? ". For an API that takes no password, use a configuration file with emptyPassword: true under credentials"
            : ""),
      );
    if (!args.printConfig && config.credentials !== undefined)
      for (const { name, problem } of credentialEnvPlaces(config.credentials)) {
        const why = problem?.(envValue(env, name) ?? "");
        if (why !== undefined)
          return fail(`the value of the environment variable ${name} ${why}`);
      }
    if (credentials.proposal.type === "query")
      notes.push(
        `the credential is sent in the URL, as the query parameter ${credentials.proposal.parameter}, because these operations offer no other way: ${QUERY_CREDENTIAL_RISK}`,
      );
    if (credentials.insteadOfQuery !== undefined)
      notes.push(headerPreferred(credentials.insteadOfQuery));
  } else if (credentials.state === "commented") {
    notes.push(
      `no credential is sent: the description offers ${credentials.scheme.name} (${credentials.scheme.kind}) without requiring it for these operations. Set ${credentials.proposal.type === "basic" ? `${DEFAULT_USERNAME_ENV} and ` : ""}${DEFAULT_TOKEN_ENV} to send one`,
    );
  } else {
    if (credentials.state === "unsupported")
      notes.push(
        `no credential is sent: the description asks for ${credentials.schemes
          .map((s) => `${s.name} (${s.kind})`)
          .join(", ")}, which this command cannot set up`,
      );
    if (envValue(env, DEFAULT_TOKEN_ENV) !== undefined)
      notes.push(
        `${DEFAULT_TOKEN_ENV} is set but not sent: the description declares no bearer, HTTP Basic or API-key security that can be sent. ` +
          (fromEnv
            ? "To send it anyway, use a configuration file with a credentials section"
            : `Pass --token-env ${DEFAULT_TOKEN_ENV} to send it as a bearer token`),
      );
  }

  if (
    (credentials.state === "written" || credentials.state === "commented") &&
    credentials.unmet !== undefined
  )
    notes.push(
      `${credentials.unmet.operation} needs ${schemeList(credentials.unmet.schemes)} together, and ${mode} sends one credential, so the API may refuse its calls. A configuration file can send several: instant-mcp init ${args.source}`,
    );

  if (exportPath !== undefined) {
    const saved = await exportDescription(exportPath, located.bytes);
    if (!saved.ok) return fail(saved.message);
    notes.push(
      `description saved to ${exportPath}; the printed configuration refers to that copy, not to the cache`,
    );
    return { ok: true, value: { config, text, notes } };
  }

  if (args.writeNothing === true)
    return { ok: true, value: { config, text, notes } };

  // Kept next to the description for inspection. The server runs from the
  // copy in memory, so two starts with different arguments cannot hand each
  // other a different allowlist through this file.
  try {
    await mkdir(entryDir, { recursive: true, mode: 0o700 });
    await replaceFile(configPath, Buffer.from(text, "utf8"));
  } catch (error) {
    return fail(cannotWrite(entryDir, error));
  }
  return { ok: true, value: { config, text, notes } };
}
