// `instant-mcp init <name>` and `instant-mcp presets`: a maintained
// configuration for a common API (see specs/027-presets). The preset's file
// is copied as it is; only the description is downloaded, through the same
// code as `fetch`, and checked against the hash the preset was verified with.
// No credential value is read, asked for, or written.
import { dirname, join, resolve } from "node:path";
import { parse as parseYaml, parseDocument } from "yaml";
import {
  buildToolCatalog,
  CatalogError,
  toolNameFor,
  type ToolCatalog,
} from "../catalog/index.js";
import {
  ACCOUNT_CREDENTIALS,
  BASIC_CREDENTIALS,
  AWS_CREDENTIALS,
  DIGEST_CREDENTIALS,
  SOAP_HEADER_CREDENTIALS,
  WSS_USERNAME_CREDENTIALS,
  ConfigError,
  credentialEnvNames,
  credentialCookies,
  credentialParameters,
  signerHeaders,
  DEFAULT_MAX_DOCUMENT_BYTES,
  DEFAULT_TIMEOUT_MS,
  LOGIN_CREDENTIALS,
  OAUTH_CLIENT_CREDENTIALS,
  OAUTH_JWT_BEARER,
  PERSON_CREDENTIALS,
  SIGNED_JWT,
  COOKIE_CREDENTIALS,
  QUERY_CREDENTIALS,
  TOGETHER_CREDENTIALS,
  parseConfig,
  setSourceSha256,
  type CredentialsRef,
  type ValueCredentialsRef,
  type RuntimeConfig,
} from "../config/index.js";
import { DescriptionFetchError, downloadDescription } from "../fetch/index.js";
import { describeProposal } from "../init/index.js";
import {
  formatForPath,
  loadOpenApiBytes,
  OpenApiLoadError,
  sha256Hex,
  type ApiDescription,
} from "../openapi/index.js";
import {
  defaultPresetsDir,
  listPresets,
  readPreset,
  type Preset,
} from "../presets/index.js";
import { exposeTools } from "../search/index.js";
import {
  DEFAULT_MAX_TOOL_TOKENS,
  toolListSize,
  toolListWarning,
} from "../transport/index.js";
import { alreadyExists, exists } from "./fetch.js";
import {
  clientSetup,
  CONFIG_FILE_NAME,
  KEYCHAIN_PLATFORMS,
  targetBlocker,
  writeFiles,
} from "./init.js";
import { apiFields, CommandOutput } from "./output.js";
import type { CliDeps, CliIo } from "./run.js";
import { modeCosts, summaryLines } from "./summary.js";

export interface InitPresetArgs {
  /** The preset's name, already known to be one. */
  readonly name: string;
  /** Target directory. Default: the current directory. */
  readonly out?: string;
  readonly force: boolean;
  /** Do everything except write. */
  readonly dryRun?: boolean;
  /** Print the result as one JSON document. */
  readonly json?: boolean;
  /** For the download only. The preset's file is not changed by it. */
  readonly allowPrivateNetwork: boolean;
  readonly maxDocumentBytes?: number;
}

/** The directory presets are read from: this package's, unless a test gives one. */
export function presetsDir(deps: CliDeps): string {
  return deps.presetsDir ?? defaultPresetsDir();
}

/** The lines that name every preset, for a list and for an unknown name. */
function presetLines(presets: readonly Preset[]): string[] {
  const width = Math.max(0, ...presets.map((p) => p.name.length));
  return presets.map((p) => `  ${p.name.padEnd(width)}  ${p.description}`);
}

/** What to say when `init` was given a name that is no preset and no file. */
export function unknownPresetMessage(name: string, deps: CliDeps): string {
  const presets = listPresets(presetsDir(deps));
  return [
    `'${name}' is not a preset, and no file has that name.`,
    ...(presets.length > 0
      ? ["Presets:", ...presetLines(presets)]
      : ["This installation has no presets."]),
    "Or pass an API URL, the URL of an OpenAPI document, or the path of a local OpenAPI file.",
  ].join("\n");
}

/** `instant-mcp presets`. */
export function presetsCommand(
  args: { readonly json?: boolean },
  io: CliIo,
  deps: CliDeps,
): number {
  const out = new CommandOutput("presets", io, args.json ?? false);
  const presets = listPresets(presetsDir(deps));
  out.set({
    presets: presets.map((p) => ({
      name: p.name,
      description: p.description,
    })),
  });
  out.text(
    presets.length === 0
      ? ["This installation has no presets."]
      : [
          `Presets (${presets.length}):`,
          ...presetLines(presets),
          "",
          "Create a configuration from one:",
          "  instant-mcp init <name> --out <dir>",
        ],
  );
  return out.end(0);
}

/** How the preset's credential is set up, for `--json`. Never a value. */
function credentialFields(
  ref: CredentialsRef | undefined,
): Record<string, unknown> {
  if (ref === undefined) return { state: "none" };
  if (ref.type === TOGETHER_CREDENTIALS)
    return { state: "written", together: ref.all.map(valueFields) };
  if (
    ref.type === OAUTH_CLIENT_CREDENTIALS ||
    ref.type === OAUTH_JWT_BEARER ||
    ref.type === ACCOUNT_CREDENTIALS ||
    ref.type === PERSON_CREDENTIALS ||
    ref.type === LOGIN_CREDENTIALS ||
    ref.type === SIGNED_JWT ||
    ref.type === BASIC_CREDENTIALS ||
    ref.type === DIGEST_CREDENTIALS ||
    ref.type === AWS_CREDENTIALS ||
    ref.type === WSS_USERNAME_CREDENTIALS
  )
    return { state: "written" };
  return { state: "written", ...valueFields(ref) };
}

function valueFields(ref: ValueCredentialsRef): Record<string, unknown> {
  return {
    ...(ref.keychain !== undefined
      ? { keychain: ref.keychain }
      : { env: ref.env }),
    type: ref.type,
    ...(ref.type === "header" && { header: ref.header }),
    ...(ref.type === QUERY_CREDENTIALS && { parameter: ref.parameter }),
    ...(ref.type === COOKIE_CREDENTIALS && { cookie: ref.cookie }),
    ...(ref.type === SOAP_HEADER_CREDENTIALS && { element: ref.element }),
  };
}

function describeValue(ref: ValueCredentialsRef): string {
  return `${ref.type === SOAP_HEADER_CREDENTIALS ? `${ref.element} SOAP header` : describeProposal(ref)} from ${
    ref.keychain !== undefined
      ? `the keychain entry ${ref.keychain}`
      : `the environment variable ${ref.env}`
  }`;
}

function describeCredentials(ref: CredentialsRef | undefined): string {
  if (ref === undefined) return "Credentials: none (the preset needs none)";
  if (ref.type === OAUTH_CLIENT_CREDENTIALS)
    return `Credentials: a token from ${ref.tokenUrl}, with ${
      ref.jwt === undefined
        ? `the client id and secret in the environment variables ${ref.clientIdEnv} and ${ref.clientSecretEnv}`
        : `the client id in the environment variable ${ref.clientIdEnv} and a token signed with your private key (credentials.jwt.key says where the key is)`
    }`;
  if (ref.type === OAUTH_JWT_BEARER)
    return `Credentials: a token from ${ref.tokenUrl}, for one signed with your private key (credentials.jwt.key says where the key is)`;
  if (ref.type === ACCOUNT_CREDENTIALS)
    return `Credentials: one account's sign-in at ${ref.provider.name}, ${ref.refreshTokenEnv === undefined ? "made with instant-mcp auth login" : `renewed with the refresh token in the environment variable ${ref.refreshTokenEnv}`}`;
  if (ref.type === LOGIN_CREDENTIALS)
    return `Credentials: a token from the API's own login${
      credentialEnvNames(ref).length === 0
        ? ""
        : `, with values from the environment: ${credentialEnvNames(ref).join(" and ")}`
    }`;
  if (ref.type === PERSON_CREDENTIALS)
    return "Credentials: the token of each person who signs in (server.auth.type: upstream)";
  if (ref.type === SIGNED_JWT)
    return "Credentials: a token signed with your private key (credentials.jwt.key says where the key is)";
  if (
    ref.type === BASIC_CREDENTIALS ||
    ref.type === DIGEST_CREDENTIALS ||
    ref.type === AWS_CREDENTIALS ||
    ref.type === WSS_USERNAME_CREDENTIALS
  )
    return `Credentials: ${
      ref.type === BASIC_CREDENTIALS
        ? describeProposal({ type: ref.type })
        : ref.type === DIGEST_CREDENTIALS
          ? "a username and password (HTTP Digest)"
          : ref.type === AWS_CREDENTIALS
            ? `AWS keys that sign each request for ${ref.service} in ${ref.region}`
            : "a WS-Security username token"
    }${
      credentialEnvNames(ref).length === 0
        ? ""
        : ` from the environment: ${credentialEnvNames(ref).join(" and ")}`
    }`;
  if (ref.type === TOGETHER_CREDENTIALS)
    return `Credentials: ${ref.all.map(describeValue).join(", and ")}`;
  return `Credentials: ${describeValue(ref)}`;
}

/**
 * The preset's text with the hash of the downloaded description in place of
 * the one it was checked against, and every other byte as it was. The result
 * is read back: undefined when it does not pin `sha256`.
 */
function pinDownloaded(
  text: string,
  verifiedSha256: string,
  sha256: string,
): string | undefined {
  const pins = (candidate: string) => {
    try {
      const raw = parseYaml(candidate, { prettyErrors: false }) as {
        api?: { source?: { sha256?: unknown } };
      };
      return raw.api?.source?.sha256 === sha256;
    } catch {
      return false;
    }
  };
  // The hash is written once in a preset; replacing it there keeps the
  // comments where a person put them, which serializing the YAML does not.
  if (text.split(verifiedSha256).length === 2) {
    const replaced = text.replace(verifiedSha256, sha256);
    if (pins(replaced)) return replaced;
  }
  try {
    const rewritten = setSourceSha256(text, "yaml", sha256);
    return pins(rewritten) ? rewritten : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The preset's text with `api.maxDocumentBytes` set to `limit`. The result is
 * loaded as the file will be: undefined when it does not state the limit.
 */
function raiseDocumentLimit(
  text: string,
  limit: number,
  configPath: string,
): string | undefined {
  const states = (candidate: string) => {
    try {
      return (
        parseConfig(parseYaml(candidate, { prettyErrors: false }), {
          source: configPath,
          env: {},
          requireCredentialEnv: false,
        }).api.maxDocumentBytes === limit
      );
    } catch {
      return false;
    }
  };
  // A preset that states a limit has it on one line; the number is replaced
  // there, so the comments stay where a person put them.
  const stated = /^( +maxDocumentBytes: +)[0-9]+/gm;
  if ((text.match(stated) ?? []).length === 1) {
    const replaced = text.replace(stated, `$1${limit}`);
    if (states(replaced)) return replaced;
  }
  try {
    const doc = parseDocument(text, { prettyErrors: false });
    if (doc.errors.length > 0) return undefined;
    doc.setIn(["api", "maxDocumentBytes"], limit);
    const rewritten = doc.toString({ lineWidth: 0 });
    return states(rewritten) ? rewritten : undefined;
  } catch {
    return undefined;
  }
}

/**
 * `instant-mcp init <name>`: the preset's configuration and the description
 * it names, in the target directory.
 */
export async function initPresetCommand(
  args: InitPresetArgs,
  io: CliIo,
  deps: CliDeps,
): Promise<number> {
  const out = new CommandOutput("init", io, args.json ?? false);
  const dryRun = args.dryRun ?? false;
  out.set({ dryRun });
  const fail = (code: string, message: string) => out.fail(code, message);
  const cwd = deps.cwd ?? process.cwd();
  const platform = deps.platform ?? process.platform;
  const outDir = resolve(cwd, args.out ?? ".");
  const configPath = join(outDir, CONFIG_FILE_NAME);

  const preset = readPreset(presetsDir(deps), args.name);
  if (preset === undefined)
    return fail("unknown-preset", unknownPresetMessage(args.name, deps));
  // A preset that cannot be used is a fault in the package, not in what the
  // person typed: say so, and where to report it.
  const broken = (why: string) =>
    fail(
      "invalid-preset",
      `the preset '${preset.name}' cannot be used: ${why}. Nothing was written. Please report this at https://github.com/AIProductLabs/instant-mcp/issues`,
    );

  // The preset's file is loaded by the rules every configuration is loaded
  // by, as it will be where it is written. The environment is not read.
  let config: RuntimeConfig;
  try {
    config = parseConfig(
      parseYaml(preset.configText, { prettyErrors: false }),
      {
        source: configPath,
        env: {},
        requireCredentialEnv: false,
      },
    );
  } catch (error) {
    if (error instanceof ConfigError) return broken(error.message);
    return broken("its configuration is not valid YAML");
  }
  if (config.api.mcp !== undefined)
    return broken("it names an MCP server, which a preset does not");
  if (config.api.graphql !== undefined)
    return broken("it names a GraphQL endpoint, which a preset does not");
  if (config.api.soap !== undefined)
    return broken("it names a SOAP service, which a preset does not");
  if (config.api.openapi === undefined)
    return broken(
      "it describes its operations by hand, which a preset does not",
    );
  const pin = config.api.source;
  if (pin?.sha256 === undefined)
    return broken("it does not say where its description is downloaded from");
  const documentPath = config.api.openapi;
  // The description is saved next to the configuration, and nowhere else.
  if (dirname(documentPath) !== outDir || documentPath === configPath)
    return broken("api.openapi is not a file next to the configuration");

  // Fail before the download when the result could not be written.
  const blocked = await targetBlocker(outDir, configPath, args.force);
  if (blocked !== undefined) return fail(blocked.code, blocked.message);
  if (!args.force && (await exists(documentPath)))
    return fail("file-exists", alreadyExists(documentPath));

  let bytes: Uint8Array;
  try {
    ({ bytes } = await downloadDescription(pin.url, {
      maxBytes:
        args.maxDocumentBytes ??
        config.api.maxDocumentBytes ??
        DEFAULT_MAX_DOCUMENT_BYTES,
      timeoutMs: deps.downloadTimeoutMs ?? DEFAULT_TIMEOUT_MS,
      allowPrivateNetwork: args.allowPrivateNetwork,
    }));
  } catch (error) {
    if (error instanceof DescriptionFetchError)
      return fail(error.code, error.message);
    throw error;
  }
  let description: ApiDescription;
  try {
    description = loadOpenApiBytes(bytes, formatForPath(documentPath));
  } catch (error) {
    if (error instanceof OpenApiLoadError)
      return fail(
        error.code,
        `the downloaded description does not load, so nothing was written: ${error.message}`,
      );
    throw error;
  }

  // The preset's allowlist was chosen against the description with the
  // pinned hash. Another one is used only if every allowlisted operation is
  // still in it and still allowed as the preset allows it: a read that
  // became a write is refused here, as `validate` would refuse it.
  const sha256 = sha256Hex(bytes);
  const verified = sha256 === pin.sha256;
  const outOfDate = (issues: readonly string[]) =>
    fail(
      "preset-out-of-date",
      [
        `the description at ${pin.url} ${verified ? "does not have" : "has changed and no longer has"} what the preset '${preset.name}' allowlists:`,
        ...issues.map((issue) => `  - ${issue}`),
        "Nothing was written. The preset needs an update; please report this at https://github.com/AIProductLabs/instant-mcp/issues",
      ].join("\n"),
    );
  let catalog: ToolCatalog;
  try {
    catalog = buildToolCatalog({
      description,
      operations: config.operations,
      credentialParameters: credentialParameters(config.credentials),
      signerHeaders: signerHeaders(config.credentials),
      credentialCookies: credentialCookies(config.credentials),
      ...(config.api.headers !== undefined && {
        fixedHeaders: config.api.headers,
      }),
      ...(config.tools?.names !== undefined && { names: config.tools.names }),
    });
  } catch (error) {
    if (!(error instanceof CatalogError)) throw error;
    return outOfDate(error.issues);
  }
  // An allowlisted operation that policy keeps out, such as a read that is
  // now a write, would leave a tool missing without a word. The person asked
  // for the preset's set, so they get all of it or nothing.
  if (catalog.excluded.length > 0)
    return outOfDate(
      catalog.excluded.map(
        (op) =>
          `operation "${op.operationId}" is not allowed as the preset allowlists it (${op.reason})`,
      ),
    );

  // The file is the preset's, unchanged, unless the description is another
  // one: then the hash is the downloaded document's, which is what the
  // configuration now pins.
  const pinned = verified
    ? preset.configText
    : pinDownloaded(preset.configText, pin.sha256, sha256);
  if (pinned === undefined)
    return broken("api.source.sha256 could not be set in its configuration");
  // A description larger than the preset allows was downloaded only because
  // --max-document-bytes allowed it. validate and serve read the limit from
  // the file, so the file gets it too: otherwise they would refuse the
  // description that was just saved.
  const presetLimit = config.api.maxDocumentBytes ?? DEFAULT_MAX_DOCUMENT_BYTES;
  const raisedLimit =
    bytes.byteLength > presetLimit
      ? (args.maxDocumentBytes ?? bytes.byteLength)
      : undefined;
  const text =
    raisedLimit === undefined
      ? pinned
      : raiseDocumentLimit(pinned, raisedLimit, configPath);
  if (text === undefined)
    return broken("api.maxDocumentBytes could not be set in its configuration");

  const size = toolListSize(catalog.tools);
  const sizeWarning = toolListWarning(size, DEFAULT_MAX_TOOL_TOKENS);
  const selected = new Set(config.operations.keys());
  const written = !dryRun;
  out.warnLoad(description);
  out.set({
    preset: {
      name: preset.name,
      description: preset.description,
      verified,
      verifiedSha256: pin.sha256,
    },
    api: apiFields(description),
    document: {
      url: pin.url,
      path: documentPath,
      sha256,
      bytes: bytes.byteLength,
    },
    baseUrl: config.api.baseUrl,
    baseUrlFrom: "preset",
    credential: credentialFields(config.credentials),
    selection: "preset",
    selected: description.operations
      .filter((op) => selected.has(op.operationId))
      .map((op) => ({
        operationId: op.operationId,
        toolName:
          config.operations.get(op.operationId)?.name ??
          toolNameFor(op.operationId, config.tools?.names),
        method: op.method,
        path: op.pathTemplate,
      })),
    notSelected: description.operations
      .filter((op) => !selected.has(op.operationId))
      .map((op) => ({
        operationId: op.operationId,
        method: op.method,
        path: op.pathTemplate,
        reason: op.isWrite ? "write" : "not-chosen",
      })),
    files: [
      { kind: "description", path: documentPath, written },
      { kind: "configuration", path: configPath, written },
    ],
    configuration: text,
  });

  const failure = await writeFiles({
    outDir,
    configPath,
    configBytes: Buffer.from(text, "utf8"),
    document: { path: documentPath, bytes },
    force: args.force,
    dryRun,
  });
  if (failure !== undefined) {
    out.set({ files: [] });
    return fail(failure.code, failure.message);
  }

  const count = description.warnings.length;
  if (count > 0)
    io.stderr(
      `instant-mcp init: the document loads with ${count} warning${count === 1 ? "" : "s"}; 'instant-mcp validate' lists them\n`,
    );

  const lines = [
    `Preset: ${preset.name} (${preset.description})`,
    `Description: ${pin.url} (${dryRun ? "would be saved" : "saved"} to ${documentPath}, SHA-256 ${sha256})`,
  ];
  if (verified) {
    lines.push("  This is the description the preset was checked against.");
  } else {
    const message = `the description at ${pin.url} has changed since the preset '${preset.name}' was checked (it was checked against SHA-256 ${pin.sha256}). Every operation the preset allowlists is still in it, and the configuration pins the one downloaded now`;
    lines.push(
      "  Warning: this is a newer description than the one the preset was checked against",
      `  (SHA-256 ${pin.sha256}). Every operation the preset allowlists is still in`,
      "  it, and the configuration pins the one downloaded now. Read the tool list below",
      "  before you connect a client.",
    );
    out.warn({ code: "preset-description-changed", message });
  }
  if (raisedLimit !== undefined) {
    const message = `the description is ${bytes.byteLength} bytes, more than the ${presetLimit} the preset '${preset.name}' allows, so api.maxDocumentBytes is ${raisedLimit} in the configuration (from --max-document-bytes)`;
    lines.push(
      `  It is ${bytes.byteLength} bytes, more than the ${presetLimit} the preset allows, so the configuration`,
      `  sets api.maxDocumentBytes to ${raisedLimit} (from --max-document-bytes).`,
    );
    out.warn({ code: "preset-document-limit-raised", message });
  }
  lines.push(
    `Base URL: ${config.api.baseUrl} (from the preset)`,
    describeCredentials(config.credentials),
    `${dryRun ? "Would write" : "Wrote"}: ${configPath}`,
    "",
    ...summaryLines({
      source: configPath,
      description,
      baseUrl: config.api.baseUrl,
      catalog,
      size,
      modes: modeCosts(catalog, exposeTools(catalog), config.tools),
    }),
  );
  if (sizeWarning !== undefined) {
    lines.push(`Note: ${sizeWarning}.`);
    out.warn({ code: "tool-list-too-large", message: sizeWarning });
  }
  lines.push(
    "",
    `What the preset exposes, and what its API asks of you: ${preset.readmePath}`,
  );
  const ref = config.credentials;
  const credentialEnvs = ref === undefined ? [] : credentialEnvNames(ref);
  const credentialEnv =
    credentialEnvs.length === 1 ? credentialEnvs[0] : undefined;
  if (credentialEnv !== undefined)
    lines.push(
      "",
      `Set ${credentialEnv} in the environment before running validate or serve. Its value is never written to a file.`,
      ...(KEYCHAIN_PLATFORMS.includes(platform)
        ? [
            `Or keep it in the operating system's keychain: see "instant-mcp secret --help", and replace "env" under credentials in ${configPath} with "keychain: instant-mcp/${preset.name}".`,
          ]
        : []),
    );
  if (credentialEnvs.length > 1)
    lines.push(
      "",
      `Set ${credentialEnvs.join(" and ")} in the environment before running validate or serve. Their values are never written to a file.`,
    );
  lines.push(
    "",
    ...clientSetup(preset.name, configPath, credentialEnvs, platform),
    ...(dryRun
      ? [
          "",
          "Nothing was written (--dry-run). The configuration would be:",
          "",
          text.trimEnd(),
        ]
      : []),
  );
  out.text(lines);
  return out.end(0);
}
