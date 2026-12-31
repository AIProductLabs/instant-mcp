// The `init` command: from an API URL or an OpenAPI document to a working
// configuration (see specs/023-init-command). It downloads through the same
// code as `fetch`, never selects a write operation, and never reads, asks
// for, or writes a credential value.
//
// `serve --api` (specs/026-serve-from-api-url) builds its configuration with
// the same two steps, locate and {@link buildConfiguration}; only where the
// result is kept differs.
import { constants } from "node:fs";
import {
  access,
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parse as parseYaml } from "yaml";
import { quoteArg } from "../clients/shared.js";
import {
  buildToolCatalog,
  CatalogError,
  toolNameFor,
} from "../catalog/index.js";
import {
  ConfigError,
  configSchemaUrl,
  credentialCookies,
  credentialParameters,
  signerHeaders,
  DEFAULT_MAX_DOCUMENT_BYTES,
  DEFAULT_TIMEOUT_MS,
  parseConfig,
  QUERY_CREDENTIAL_RISK,
  type RuntimeConfig,
  openApiSettings,
} from "../config/index.js";
import { savedDescriptionBytes } from "../discovery/index.js";
import { DescriptionFetchError, downloadDescription } from "../fetch/index.js";
import {
  firstAbsoluteServer,
  normalizeBaseUrl,
  chooseCredentialScheme,
  describeProposal,
  describeUnmet,
  headerPreferred,
  renderConfig,
  selectOperations,
  tagCounts,
  type CredentialPlan,
  type CredentialProposal,
  schemeList,
  type SchemeChoice,
  type SecurityScheme,
  type UnmetNeed,
  type Selection,
  type SelectionNames,
} from "../init/index.js";
import {
  formatForPath,
  normalizeOpenApiDocument,
  openApi3View,
  OpenApiLoadError,
  parseDocumentText,
  readBoundedBytes,
  sha256Hex,
  type ApiDescription,
} from "../openapi/index.js";
import { decodeDocument } from "../openapi/parse.js";
import type { Json } from "../openapi/refs.js";
import { sanitizeLine } from "../openapi/sanitize.js";
import {
  alreadyExists,
  defaultFileName,
  exists,
  pinUrl,
  replaceFile,
  stageFile,
} from "./fetch.js";
import { apiFields, CommandOutput } from "./output.js";
import { readVersion } from "./version.js";
import type { CliDeps, CliIo } from "./run.js";
import {
  DEFAULT_MAX_TOOL_TOKENS,
  toolListSize,
  toolListWarning,
} from "../transport/index.js";
import { exposeTools } from "../search/index.js";
import { modeCosts, summaryLines } from "./summary.js";

/** What decides the content of a generated configuration. */
export interface BuildArgs {
  /** A local file, the URL of an OpenAPI document, or an API base URL. */
  readonly source: string;
  readonly allowPrivateNetwork: boolean;
  readonly maxDocumentBytes?: number;
  /** Already normalized by {@link normalizeBaseUrl}. */
  readonly baseUrl?: string;
  readonly tokenEnv?: string;
  /**
   * The variable that holds the username, which asks for HTTP Basic. The
   * password is then what `tokenEnv` or `keychain` names.
   */
  readonly usernameEnv?: string;
  /** A keychain entry to read the credential from, in place of a variable. */
  readonly keychain?: string;
  readonly operations: readonly string[];
  readonly tags: readonly string[];
  readonly maxOperations: number;
  /** What selection messages call the lists. Default: the options. */
  readonly selectionNames?: SelectionNames;
}

export interface InitArgs extends BuildArgs {
  /** Target directory. Default: the current directory. */
  readonly out?: string;
  readonly force: boolean;
  /** Do everything except write. */
  readonly dryRun?: boolean;
  /** Print the result as one JSON document. */
  readonly json?: boolean;
}

export const CONFIG_FILE_NAME = "instant-mcp.yaml";

/** The platforms whose keychain `credentials.keychain` can name. */
export const KEYCHAIN_PLATFORMS: readonly NodeJS.Platform[] = [
  "darwin",
  "win32",
  "linux",
];

/** Where a description is looked for under an API base URL, in order. */
export const COMMON_DESCRIPTION_PATHS = [
  "/openapi.json",
  "/openapi.yaml",
  "/swagger.json",
  "/v3/api-docs",
  "/api-docs",
] as const;

/** Tells a URL argument from a local path. */
export const URL_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//;

export interface Located {
  readonly bytes: Uint8Array;
  readonly document: Json;
  readonly description: ApiDescription;
  /** Set when the document was downloaded. */
  readonly download?: {
    /** The URL that answered with the document, as `api.source.url` takes it. */
    readonly url: string;
    /**
     * The origin that answered after any redirect. A Swagger 2.0 document
     * without `host` or `schemes` is served from it. Absent when unknown:
     * `url` then stands in.
     */
    readonly origin?: string;
    readonly fileName: string;
    /** False when the argument was itself the document's URL. */
    readonly probed: boolean;
  };
  /** Set when the document is a local file. */
  readonly file?: string;
}

export type Outcome<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly message: string;
      /** Stable across releases; `--json` reports it. */
      readonly code?: string;
    };

/**
 * Parse and normalize a document; the file name only decides JSON or YAML.
 * The returned document is the OpenAPI 3 view, so a Swagger 2.0 document's
 * server and security schemes are read the same way. `sourceUrl` is the URL
 * that answered with the document, after any redirect: a Swagger 2.0
 * document that declares no `host` is served by that URL's host.
 */
export function parseDescription(
  bytes: Uint8Array,
  fileName: string,
  sourceUrl?: string,
) {
  const document = parseDocumentText(
    decodeDocument(bytes),
    formatForPath(fileName),
  );
  return {
    document: openApi3View(document, sourceUrl),
    description: normalizeOpenApiDocument(document),
  };
}

/** `origin + path`, for messages: a query string may carry a token. */
export function display(url: URL): string {
  return `${url.origin}${url.pathname}`;
}

type DownloadArgs = Pick<BuildArgs, "allowPrivateNetwork" | "maxDocumentBytes">;

/**
 * Download the document at the URL, or look for it at the common paths.
 * `invocation` is the command the failure message suggests, such as
 * "instant-mcp init".
 */
export async function locateByUrl(
  rawUrl: string,
  args: DownloadArgs,
  timeoutMs: number,
  invocation = "instant-mcp init",
): Promise<Outcome<Located>> {
  let base: URL;
  try {
    base = new URL(rawUrl);
  } catch {
    return {
      ok: false,
      code: "invalid-url",
      message: "the URL must be an absolute https URL",
    };
  }
  base.hash = "";
  const basePath = base.pathname.replace(/\/+$/, "");

  // The argument itself first, unless it is a bare origin; then the common
  // paths under its path, then at the root of the origin.
  const attempts: { url: string; probed: boolean }[] = [];
  const add = (url: string, probed: boolean) => {
    if (!attempts.some((a) => a.url === url)) attempts.push({ url, probed });
  };
  if (basePath !== "" || base.search !== "") add(base.href, false);
  if (basePath !== "" && !/\.(json|ya?ml)$/i.test(basePath)) {
    for (const path of COMMON_DESCRIPTION_PATHS)
      add(`${base.origin}${basePath}${path}`, true);
  }
  for (const path of COMMON_DESCRIPTION_PATHS)
    add(`${base.origin}${path}`, true);

  // One path can reset its connection or never answer while another works,
  // so those failures move on to the next path. The whole search is bounded:
  // a host that answers nothing costs two time limits, not one per path.
  let deadline = Date.now() + 2 * timeoutMs;
  const tried: string[] = [];
  for (const attempt of attempts) {
    const shown = display(new URL(attempt.url));
    const startedAt = Date.now();
    const remainingMs = deadline - startedAt;
    if (remainingMs <= 0) {
      tried.push(`${shown}: not tried, the search ran out of time`);
      continue;
    }
    const limitMs = Math.min(timeoutMs, remainingMs);
    let bytes: Uint8Array;
    let finalUrl: URL;
    try {
      ({ bytes, finalUrl } = await downloadDescription(attempt.url, {
        maxBytes: args.maxDocumentBytes ?? DEFAULT_MAX_DOCUMENT_BYTES,
        timeoutMs: limitMs,
        allowPrivateNetwork: args.allowPrivateNetwork,
      }));
    } catch (error) {
      if (!(error instanceof DescriptionFetchError)) throw error;
      // A path that timed out has used its whole time limit, whatever the
      // clock says: a timer can fire a millisecond before Date.now() reaches
      // the limit, and that sliver must not buy one more request.
      if (error.code === "timeout")
        deadline -= Math.max(0, startedAt + limitMs - Date.now());
      // These fail the same way for every path: the URL's scheme, and the
      // address of the origin itself. (A refused address reached through one
      // path's redirect is that path's failure only.)
      if (
        error.code === "invalid-url" ||
        error.code === "insecure-url" ||
        (error.code === "blocked-destination" &&
          error.message.startsWith(`${base.origin}/`))
      )
        return { ok: false, code: error.code, message: error.message };
      tried.push(
        `${shown}: ${error.message.startsWith(`${shown} `) ? error.message.slice(shown.length + 1) : error.message.replace(`: ${shown}`, "")}`,
      );
      continue;
    }
    // A Discovery document is saved and hashed in canonical form.
    bytes = savedDescriptionBytes(bytes);
    // The description must not land on the configuration's own path.
    const named = defaultFileName(attempt.url, bytes);
    const fileName =
      named.toLowerCase() === CONFIG_FILE_NAME ? "openapi.yaml" : named;
    try {
      return {
        ok: true,
        value: {
          bytes,
          ...parseDescription(bytes, fileName, finalUrl.origin),
          download: {
            url: pinUrl(attempt.url),
            origin: finalUrl.origin,
            fileName,
            probed: attempt.probed,
          },
        },
      };
    } catch (error) {
      if (!(error instanceof OpenApiLoadError)) throw error;
      tried.push(
        `${shown}: not an OpenAPI or Swagger 2.0 document (${sanitizeLine(error.message, 120) ?? "does not load"})`,
      );
    }
  }
  return {
    ok: false,
    code: "description-not-found",
    message: [
      `no OpenAPI description found from ${display(base)}. Tried:`,
      ...tried.map((line) => `  ${line}`),
      "Pass the URL of the OpenAPI document, or a local file with --base-url:",
      `  ${invocation} https://example.com/path/to/openapi.json`,
      `  ${invocation} ./openapi.yaml --base-url ${display(base)}`,
    ].join("\n"),
  };
}

export async function locateFile(
  path: string,
  args: DownloadArgs,
): Promise<Outcome<Located>> {
  try {
    const bytes = await readBoundedBytes(
      path,
      args.maxDocumentBytes ?? DEFAULT_MAX_DOCUMENT_BYTES,
    );
    return {
      ok: true,
      value: { bytes, ...parseDescription(bytes, path), file: path },
    };
  } catch (error) {
    if (!(error instanceof OpenApiLoadError)) throw error;
    return {
      ok: false,
      code: error.code,
      message: `cannot load the OpenAPI document: ${error.message}`,
    };
  }
}

/** True when both paths name the same file, also on a file system that ignores case. */
function samePath(a: string, b: string): boolean {
  return a === b || a.toLowerCase() === b.toLowerCase();
}

/** `api.openapi` for a document at `file`, as seen from the configuration's directory. */
export function openapiReference(outDir: string, file: string): string {
  const rel = relative(outDir, file);
  // A path that climbs far out of the directory is easier to read absolute.
  if (rel === "" || isAbsolute(rel) || rel.startsWith(join("..", "..", "..")))
    return file;
  const posix = rel.split(sep).join("/");
  return posix.startsWith("../") ? posix : `./${posix}`;
}

/**
 * The variable a username is read from when `--username-env` was not given
 * and the description asks for HTTP Basic.
 */
export const DEFAULT_USERNAME_ENV = "INSTANT_MCP_USERNAME";

function credentialPlan(
  choice: Extract<SchemeChoice, { ok: true }>,
  args: Pick<BuildArgs, "tokenEnv" | "keychain" | "usernameEnv">,
  defaultToken: BuildTarget["defaultToken"],
): CredentialPlan {
  const { usernameEnv } = args;
  const { together } = choice;
  // Only init writes a file that a person completes. What is started with
  // arguments or variables has one place for a secret: it sends the one it
  // is given, as before, and says what else is needed. So does init when a
  // username is named: that asks for HTTP Basic, whatever is declared.
  const forPerson = defaultToken === undefined && usernameEnv === undefined;
  if (forPerson && together !== undefined)
    return {
      state: "together",
      needed: together,
      ...(choice.unmet !== undefined && { unmet: choice.unmet }),
    };
  if (forPerson && choice.unmet !== undefined && !choice.required)
    return { state: "incomplete", unmet: choice.unmet };
  const several = choice.unmet ?? together;
  const unmet =
    several === undefined
      ? undefined
      : usernameEnv !== undefined
        ? {
            ...several,
            missing: several.schemes.filter(
              (s) => s.proposal?.type !== "basic",
            ),
          }
        : { missing: several.schemes, ...several };
  const basic = choice.schemes.find((s) => s.proposal?.type === "basic");
  const plan =
    usernameEnv === undefined
      ? schemePlan(choice, args.tokenEnv, defaultToken, args.keychain)
      : ({
          state: "written",
          proposal: { type: "basic" },
          ...(args.keychain !== undefined
            ? { keychain: args.keychain }
            : { env: args.tokenEnv ?? defaultToken?.env ?? "" }),
          ...(basic !== undefined && { scheme: basic }),
        } satisfies CredentialPlan);
  if (plan.state !== "written" && plan.state !== "commented") return plan;
  const { insteadOfQuery } = choice;
  return {
    ...plan,
    ...(plan.state === "written" &&
      plan.proposal.type === "basic" && {
        usernameEnv: usernameEnv ?? DEFAULT_USERNAME_ENV,
      }),
    ...(insteadOfQuery !== undefined && { insteadOfQuery }),
    ...(unmet !== undefined && { unmet }),
  };
}

function schemePlan(
  choice: Extract<SchemeChoice, { ok: true }>,
  tokenEnv: string | undefined,
  defaultToken: BuildTarget["defaultToken"],
  keychain?: string,
): CredentialPlan {
  // The scheme comes from the security of the selected operations, so the
  // credential is sent the way those operations take it.
  const { schemes, scheme: usable } = choice;
  // The operator names a keychain entry, as --token-env names a variable.
  if (keychain !== undefined) {
    return usable?.proposal !== undefined
      ? {
          state: "written",
          proposal: usable.proposal,
          keychain,
          scheme: usable,
        }
      : { state: "written", proposal: { type: "bearer" }, keychain };
  }
  // With a default variable, the credential is written when the selected
  // operations need one, or when the variable is set and the document has a
  // scheme to send it with. Otherwise it stays a comment, as without a
  // default.
  if (
    tokenEnv === undefined &&
    defaultToken !== undefined &&
    usable?.proposal !== undefined &&
    (choice.required ||
      (defaultToken.present &&
        (usable.proposal.type !== "basic" || defaultToken.usernamePresent)))
  ) {
    return {
      state: "written",
      proposal: usable.proposal,
      env: defaultToken.env,
      scheme: usable,
    };
  }
  if (tokenEnv !== undefined) {
    return usable?.proposal !== undefined
      ? {
          state: "written",
          proposal: usable.proposal,
          env: tokenEnv,
          scheme: usable,
        }
      : // The operator says there is a token; a bearer token is the common case.
        { state: "written", proposal: { type: "bearer" }, env: tokenEnv };
  }
  if (usable?.proposal !== undefined)
    return {
      state: "commented",
      proposal: usable.proposal,
      scheme: usable,
      ...(choice.clientCredentials !== undefined && {
        clientCredentials: choice.clientCredentials,
      }),
      ...(choice.authorizationCode !== undefined && {
        authorizationCode: choice.authorizationCode,
      }),
    };
  return schemes.length > 0
    ? { state: "unsupported", schemes }
    : { state: "none" };
}

/** The variables a written credential is read from, the username's first. */
export function planEnvNames(plan: CredentialPlan): readonly string[] {
  if (plan.state !== "written") return [];
  return [...new Set([plan.usernameEnv, plan.env])].filter(
    (name) => name !== undefined,
  );
}

function describeCredentials(plan: CredentialPlan): string[] {
  const lines = credentialSummary(plan);
  if (plan.state === "together" && plan.unmet !== undefined)
    lines.push(`  Not complete: ${describeUnmet(plan.unmet)}`);
  if (plan.state !== "written" && plan.state !== "commented") return lines;
  if (plan.unmet !== undefined)
    lines.push(`  Not complete: ${describeUnmet(plan.unmet)}`);
  if (plan.proposal.type === "query")
    lines.push(
      `  The key is sent in the URL, because these operations offer no other way: ${QUERY_CREDENTIAL_RISK}.`,
      "  If the API also accepts the key in a header, use type: header in the file instead",
    );
  if (plan.insteadOfQuery !== undefined)
    lines.push(`  ${headerPreferred(plan.insteadOfQuery)}`);
  return lines;
}

function credentialSummary(plan: CredentialPlan): string[] {
  switch (plan.state) {
    case "none":
      return ["Credentials: none (the document declares no security scheme)"];
    case "unsupported":
      return [
        `Credentials: none written. The document asks for ${plan.schemes
          .map((s) => `${s.name} (${s.kind})`)
          .join(", ")}, which init cannot set up`,
      ];
    case "incomplete":
      return [`Credentials: none written. ${describeUnmet(plan.unmet)}`];
    case "together":
      return [
        `Credentials: written as a comment. ${plan.needed.operation} needs ${schemeList(plan.needed.schemes)} together;`,
        "  edit the file to name the variable or the keychain entry that holds each",
      ];
    case "commented":
      if (plan.clientCredentials !== undefined)
        return [
          `Credentials: written as a comment. The document asks for ${plan.scheme.name} (${plan.scheme.kind}) with the client credentials flow;`,
          "  edit the file to name the variables that hold the client id and secret, after checking tokenUrl,",
          "  or run again with --token-env <NAME> if you have a token",
        ];
      if (plan.authorizationCode !== undefined)
        return [
          `Credentials: written as a comment. The document asks for ${plan.scheme.name} (${plan.scheme.kind}), which a person signs in to;`,
          "  the file says how to sign in as one account with instant-mcp auth login,",
          "  or run again with --token-env <NAME> if you have a token",
        ];
      return [
        `Credentials: written as a comment. The document asks for ${plan.scheme.name} (${plan.scheme.kind});`,
        `  run again with ${plan.proposal.type === "basic" ? "--username-env <NAME> and " : ""}--token-env <NAME>, or edit the file, if your calls need it`,
      ];
    case "written": {
      return [
        `Credentials: ${describeProposal(plan.proposal)} from ${
          plan.usernameEnv === undefined
            ? ""
            : `the environment variable ${plan.usernameEnv} and `
        }${
          plan.keychain !== undefined
            ? `the keychain entry ${plan.keychain}`
            : `the environment variable ${plan.env}`
        }` +
          (plan.scheme === undefined
            ? " (the document declares no scheme init can use; a bearer token was assumed)"
            : ` (scheme ${plan.scheme.name})`),
      ];
    }
  }
}

/** A short MCP server name from the API title. */
function serverName(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/, "");
  return slug === "" ? "api" : slug;
}

export function clientSetup(
  name: string,
  configPath: string,
  envs: readonly string[],
  platform: NodeJS.Platform,
): string[] {
  // A POSIX shell expands the variable, so the token is not in the command.
  // cmd and PowerShell write a variable differently from each other, so on
  // Windows the command has a placeholder, as the entry above it does.
  const placeholder = (env: string) =>
    envs.length === 1 ? "<your token>" : `<value of ${env}>`;
  const token = envs
    .map((env) =>
      platform === "win32"
        ? `-e ${quoteArg(`${env}=${placeholder(env)}`, platform)} `
        : `-e ${env}="$${env}" `,
    )
    .join("");
  const entry = {
    mcpServers: {
      [name]: {
        command: "npx",
        args: ["-y", "instant-mcp", "serve", "--config", configPath],
        ...(envs.length > 0 && {
          env: Object.fromEntries(envs.map((env) => [env, placeholder(env)])),
        }),
      },
    },
  };
  return [
    "Client setup. Most MCP clients, including Claude Desktop and Cursor, take this entry:",
    JSON.stringify(entry, null, 2),
    "",
    "Claude Code:",
    `  claude mcp add ${name} ${token}-- npx -y instant-mcp serve --config ${quoteArg(configPath, platform)}`,
  ];
}

/** Whether the nearest path above `dir` that exists is not a directory. */
async function belowAFile(dir: string): Promise<boolean> {
  for (let path = dirname(dir); ; path = dirname(path)) {
    try {
      return !(await stat(path)).isDirectory();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOTDIR") return true;
      if (code !== "ENOENT" || dirname(path) === path) return false;
    }
  }
}

/** What to print when nothing was selected, so the operator can choose. */
export function choices(description: ApiDescription): string[] {
  const reads = description.operations.filter((op) => !op.isWrite);
  if (reads.length === 0) return [];
  const tags = tagCounts(reads);
  const lines: string[] = [];
  if (tags.length > 0) {
    const width = Math.max(...tags.map((t) => t.tag.length));
    lines.push("", "Tags (read operations):");
    for (const t of tags) lines.push(`  ${t.tag.padEnd(width)}  ${t.count}`);
    const untagged = reads.filter((op) => (op.tags ?? []).length === 0).length;
    if (untagged > 0) lines.push(`  ${untagged} read operations have no tag`);
  } else {
    const width = Math.max(...reads.map((op) => op.operationId.length));
    lines.push("", `Read operations (${reads.length}):`);
    for (const op of reads)
      lines.push(
        `  ${op.operationId.padEnd(width)}  ${op.method} ${op.pathTemplate}`,
      );
  }
  return lines;
}

export interface BuildTarget {
  /** Absolute path the configuration has, or would have. */
  readonly configPath: string;
  /** `api.openapi` as it is written in the configuration. */
  readonly openapi: string;
  /**
   * The variable a credential is read from when `--token-env` was not given,
   * and whether it is set. Without this the section is a comment until a
   * variable is named. `usernamePresent`: whether {@link DEFAULT_USERNAME_ENV}
   * is set too, which HTTP Basic also needs.
   */
  readonly defaultToken?: {
    readonly env: string;
    readonly present: boolean;
    readonly usernamePresent: boolean;
  };
  /** The command named in the file's first lines. Default: instant-mcp init. */
  readonly generatedBy?: string;
}

export interface Built {
  readonly baseUrl: string;
  /** Where the base URL came from, for messages. */
  readonly baseUrlFrom: "--base-url" | "servers" | "argument";
  readonly selection: Extract<Selection, { ok: true }>;
  readonly selected: ReadonlySet<string>;
  readonly credentials: CredentialPlan;
  /** The configuration file's text. */
  readonly text: string;
  /** What `validate` would print. Empty when nothing is selected. */
  readonly summary: readonly string[];
  /** Set when the tool list is larger than the default limit, as validate warns. */
  readonly sizeWarning?: string;
}

/**
 * Where the API is served: the option, then the document, then the argument.
 */
export function resolveBaseUrl(
  located: Located,
  args: Pick<BuildArgs, "source" | "baseUrl">,
): Outcome<Pick<Built, "baseUrl" | "baseUrlFrom">> {
  const fail = (message: string) => ({
    ok: false as const,
    code: "base-url-unknown",
    message,
  });
  if (args.baseUrl !== undefined)
    return {
      ok: true,
      value: { baseUrl: args.baseUrl, baseUrlFrom: "--base-url" },
    };
  const fromServers = firstAbsoluteServer(located.document);
  if (fromServers !== undefined)
    return {
      ok: true,
      value: { baseUrl: fromServers, baseUrlFrom: "servers" },
    };
  if (!URL_SCHEME.test(args.source))
    return fail(
      "the document has no absolute servers entry, so the base URL is unknown; pass --base-url <url>",
    );
  const argument = new URL(args.source);
  // An API base URL is used as given; a document URL only lends its origin.
  const fallback = normalizeBaseUrl(
    located.download?.probed === true
      ? `${argument.origin}${argument.pathname}`
      : argument.origin,
  );
  if (fallback === undefined)
    return fail("cannot work out the base URL; pass --base-url <url>");
  return { ok: true, value: { baseUrl: fallback, baseUrlFrom: "argument" } };
}

/**
 * The one place a configuration is generated from a description: base URL,
 * read-only selection, credential reference, and the file's text. The text is
 * read back and compared with the selection before it is returned, so it
 * exposes exactly what was chosen and enables no write. Nothing is written
 * and the environment is not read.
 */
export function buildConfiguration(
  located: Located,
  args: BuildArgs,
  target: BuildTarget,
): Outcome<Built> {
  const fail = (code: string, message: string) => ({
    ok: false as const,
    code,
    message,
  });
  const { bytes, document, description, download } = located;

  const base = resolveBaseUrl(located, args);
  if (!base.ok) return base;
  const { baseUrl, baseUrlFrom } = base.value;

  const selection = selectOperations(description, {
    operations: args.operations,
    tags: args.tags,
    maxOperations: args.maxOperations,
    ...(args.selectionNames !== undefined && { names: args.selectionNames }),
  });
  if (!selection.ok) return fail(selection.code, selection.message);
  const selected = new Set(selection.selected.map((op) => op.operationId));

  const choice = chooseCredentialScheme(document, selection.selected);
  // A file that a person completes can have a list where no one credential
  // serves every operation.
  const together =
    choice.ok ||
    target.defaultToken !== undefined ||
    args.usernameEnv !== undefined
      ? undefined
      : choice.together;
  if (!choice.ok && together === undefined)
    return fail("credential-conflict", choice.message);
  const credentials: CredentialPlan = choice.ok
    ? credentialPlan(choice, args, target.defaultToken)
    : together !== undefined
      ? { state: "together", needed: together }
      : { state: "none" };

  const text = renderConfig({
    description,
    selected,
    openapi: target.openapi,
    ...(download !== undefined && {
      source: { url: download.url, sha256: sha256Hex(bytes) },
    }),
    baseUrl,
    ...(bytes.byteLength > DEFAULT_MAX_DOCUMENT_BYTES &&
      args.maxDocumentBytes !== undefined && {
        maxDocumentBytes: args.maxDocumentBytes,
      }),
    credentials,
    allowPrivateNetwork: args.allowPrivateNetwork,
    ...(target.generatedBy !== undefined && {
      generatedBy: target.generatedBy,
    }),
    // The schema as it was at this version's release tag, so the editor
    // checks the file against the rules this version loads it with.
    schemaUrl: configSchemaUrl(`v${readVersion()}`),
  });

  // Read the text back before it is used: the file must select exactly what
  // was chosen here, with no write enabled, whatever the document contained.
  let config: RuntimeConfig | undefined;
  try {
    config = parseConfig(parseYaml(text, { prettyErrors: false }), {
      source: target.configPath,
      env: {},
      requireCredentialEnv: false,
    });
  } catch (error) {
    if (!(error instanceof ConfigError) || selected.size > 0)
      return fail(
        "generated-config-invalid",
        `the generated configuration does not load, so nothing was written: ${(error as Error).message}`,
      );
  }
  if (config !== undefined) {
    const keys = [...config.operations.keys()];
    const same =
      keys.length === selected.size && keys.every((key) => selected.has(key));
    const anyWrite = [...config.operations.values()].some((p) => p.allowWrite);
    if (!same || anyWrite || selected.size === 0)
      return fail(
        "generated-config-invalid",
        "the generated configuration does not select what was chosen, so nothing was written; please report this",
      );
  }
  let summary: string[] = [];
  let sizeWarning: string | undefined;
  if (config !== undefined) {
    try {
      const catalog = buildToolCatalog({
        description,
        operations: config.operations,
        credentialParameters: credentialParameters(config.credentials),
        signerHeaders: signerHeaders(config.credentials),
        credentialCookies: credentialCookies(config.credentials),
      });
      const size = toolListSize(catalog.tools);
      sizeWarning = toolListWarning(size, DEFAULT_MAX_TOOL_TOKENS);
      summary = summaryLines({
        source: target.configPath,
        description,
        baseUrl: openApiSettings(config).baseUrl,
        catalog,
        size,
        modes: modeCosts(catalog, exposeTools(catalog), config.tools),
      });
    } catch (error) {
      if (!(error instanceof CatalogError)) throw error;
      return fail("invalid-catalog", `${error.message}\nNothing was written.`);
    }
  }
  return {
    ok: true,
    value: {
      baseUrl,
      baseUrlFrom,
      selection,
      selected,
      credentials,
      text,
      summary,
      ...(sizeWarning !== undefined && { sizeWarning }),
    },
  };
}

/**
 * Why the files could not be written, found without writing anything:
 * undefined when nothing that can be seen beforehand is in the way. A dry run
 * checks this in place of the writes a real run makes. `outDir` is known to
 * be a directory when it exists, and without --force no file is at `paths`.
 */
async function writeBlocker(
  outDir: string,
  paths: readonly string[],
): Promise<string | undefined> {
  const codeOf = (error: unknown) =>
    (error as NodeJS.ErrnoException).code ?? "error";
  // The directory files are created in: `outDir`, or the nearest directory
  // above it that exists, where the missing ones would be made.
  let dir = outDir;
  for (;;) {
    try {
      if (!(await stat(dir)).isDirectory())
        return `cannot create ${outDir}: ${dir} is not a directory`;
      break;
    } catch (error) {
      const code = codeOf(error);
      const parent = dirname(dir);
      if ((code !== "ENOENT" && code !== "ENOTDIR") || parent === dir)
        return `cannot create ${outDir} (${code})`;
      dir = parent;
    }
  }
  try {
    await access(dir, constants.W_OK | constants.X_OK);
  } catch (error) {
    return dir === outDir
      ? `cannot write the files in ${outDir} (${codeOf(error)})`
      : `cannot create ${outDir}: ${dir} cannot be written (${codeOf(error)})`;
  }
  // With --force a file at a path is replaced. A directory there cannot be.
  for (const path of paths) {
    try {
      if ((await stat(path)).isDirectory())
        return `cannot replace ${path}: it is a directory`;
    } catch (error) {
      if (codeOf(error) !== "ENOENT")
        return `cannot write ${path} (${codeOf(error)})`;
    }
  }
  return undefined;
}

/** Why a command stops, with the code `--json` reports. */
export interface Failure {
  readonly code: string;
  readonly message: string;
}

const failure = (code: string, message: string): Failure => ({ code, message });

/**
 * Why nothing can be written to `outDir`, found before anything is
 * downloaded: undefined when the directory can be used and, without --force,
 * no configuration is there yet.
 */
export async function targetBlocker(
  outDir: string,
  configPath: string,
  force: boolean,
): Promise<Failure | undefined> {
  try {
    if (!(await stat(outDir)).isDirectory())
      return failure("not-a-directory", `${outDir} is not a directory`);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // A file somewhere above it: the directory can never be created. Windows
    // reports that as a path that does not exist, so the path is looked at.
    if (code === "ENOTDIR" || (code === "ENOENT" && (await belowAFile(outDir))))
      return failure(
        "not-a-directory",
        `${outDir} cannot be created: part of its path is not a directory`,
      );
    // Anything else, such as a directory above it that cannot be entered:
    // nothing can be written there, and nothing was.
    if (code !== "ENOENT")
      return failure(
        "write-failed",
        `cannot use ${outDir} (${code ?? "error"})`,
      );
  }
  if (!force && (await exists(configPath)))
    return failure(
      "file-exists",
      `${configPath} already exists; pass --force to replace it, or choose another directory with --out`,
    );
  return undefined;
}

/** What {@link writeFiles} writes, and how. */
export interface WriteTarget {
  readonly outDir: string;
  readonly configPath: string;
  readonly configBytes: Uint8Array;
  /** The downloaded description, saved next to the configuration. */
  readonly document?: { readonly path: string; readonly bytes: Uint8Array };
  readonly force: boolean;
  /** Check what would stop the writes, and write nothing. */
  readonly dryRun: boolean;
}

/**
 * Write the configuration and, when there is one, the downloaded description:
 * both or neither. Undefined when it worked. What a failed write leaves
 * behind is said in its message.
 */
export async function writeFiles(
  target: WriteTarget,
): Promise<Failure | undefined> {
  const { outDir, configPath, configBytes, document, force, dryRun } = target;
  const documentPath = document?.path ?? "";
  const bytes = document?.bytes ?? new Uint8Array();
  const codeOf = (error: unknown) =>
    (error as NodeJS.ErrnoException).code ?? "error";
  if (dryRun) {
    // Everything above ran as it does for a real run; only the files differ.
    // What would stop the writes is looked for without writing, so that a
    // preview that succeeds is one the same command can apply.
    const blocker = await writeBlocker(outDir, [
      ...(document !== undefined ? [documentPath] : []),
      configPath,
    ]);
    if (blocker !== undefined) return failure("write-failed", blocker);
  } else if (!force) {
    try {
      await mkdir(outDir, { recursive: true });
    } catch (error) {
      return failure(
        "write-failed",
        `cannot create ${outDir} (${codeOf(error)})`,
      );
    }
    // Nothing exists at either path, so there is nothing to put back.
    if (document !== undefined) {
      try {
        await writeFile(documentPath, bytes, { flag: "wx" });
      } catch (error) {
        return codeOf(error) === "EEXIST"
          ? failure("file-exists", alreadyExists(documentPath))
          : failure(
              "write-failed",
              `cannot write ${documentPath} (${codeOf(error)})`,
            );
      }
    }
    try {
      await writeFile(configPath, configBytes, { flag: "wx" });
    } catch (error) {
      // The document was created just now; do not leave it alone.
      if (document !== undefined) await rm(documentPath, { force: true });
      return codeOf(error) === "EEXIST"
        ? failure(
            "file-exists",
            `${configPath} already exists; pass --force to replace it`,
          )
        : failure(
            "write-failed",
            `cannot write ${configPath} (${codeOf(error)})`,
          );
    }
  } else {
    try {
      await mkdir(outDir, { recursive: true });
    } catch (error) {
      return failure(
        "write-failed",
        `cannot create ${outDir} (${codeOf(error)})`,
      );
    }
    // As `refresh --write` does: stage both files before replacing either,
    // so a destination that cannot be written is found while the existing
    // document and the configuration that pins it still agree.
    let previous: Uint8Array | undefined;
    let stagedDocument: string | undefined;
    let stagedConfig: string | undefined;
    try {
      if (document !== undefined) {
        try {
          previous = await readFile(documentPath);
        } catch (error) {
          if (codeOf(error) !== "ENOENT") throw error;
        }
        stagedDocument = await stageFile(documentPath, bytes);
      }
      stagedConfig = await stageFile(configPath, configBytes);
      if (stagedDocument !== undefined)
        await rename(stagedDocument, documentPath);
    } catch (error) {
      for (const staged of [stagedDocument, stagedConfig]) {
        if (staged !== undefined) await rm(staged, { force: true });
      }
      return failure(
        "write-failed",
        `cannot write the files in ${outDir} (${codeOf(error)}); nothing was changed`,
      );
    }
    try {
      await rename(stagedConfig, configPath);
    } catch (error) {
      await rm(stagedConfig, { force: true });
      // The document is already replaced: put the previous one back, so it
      // still matches the hash in the configuration that stays.
      let restored = document === undefined;
      if (document !== undefined) {
        try {
          if (previous !== undefined) await replaceFile(documentPath, previous);
          else await rm(documentPath, { force: true });
          restored = true;
        } catch {
          // Reported below.
        }
      }
      return failure(
        "write-failed",
        restored
          ? `cannot replace ${configPath} (${codeOf(error)}); nothing was changed`
          : `cannot replace ${configPath} (${codeOf(error)}), and the previous document could not be put back: ${documentPath} now holds the new one`,
      );
    }
  }
  return undefined;
}

/**
 * How the credential is set up, for `--json`: the variable's name and how it
 * is sent. Never a value; init does not read one.
 */
function credentialFields(plan: CredentialPlan): Record<string, unknown> {
  const proposal = (p: CredentialProposal) =>
    p.type === "header"
      ? { type: p.type, header: p.header }
      : p.type === "query"
        ? { type: p.type, parameter: p.parameter }
        : p.type === "cookie"
          ? { type: p.type, cookie: p.cookie }
          : { type: p.type };
  const named = (schemes: readonly SecurityScheme[]) =>
    schemes.map((s) => ({ name: s.name, kind: s.kind }));
  const unmet = (need: UnmetNeed | undefined) =>
    need !== undefined && {
      unmet: {
        operation: need.operation,
        schemes: named(need.schemes),
        missing: named(need.missing),
      },
    };
  switch (plan.state) {
    case "none":
      return { state: plan.state };
    case "unsupported":
      return {
        state: plan.state,
        schemes: named(plan.schemes),
      };
    case "incomplete":
      return { state: plan.state, ...unmet(plan.unmet) };
    case "together":
      return {
        state: plan.state,
        schemes: plan.needed.schemes.map((s) => ({
          name: s.name,
          kind: s.kind,
          ...(s.proposal !== undefined && proposal(s.proposal)),
        })),
        ...unmet(plan.unmet),
      };
    case "commented":
      return {
        state: plan.state,
        ...proposal(plan.proposal),
        scheme: plan.scheme.name,
        ...(plan.clientCredentials !== undefined && {
          clientCredentials: plan.clientCredentials,
        }),
        ...(plan.authorizationCode !== undefined && {
          authorizationCode: plan.authorizationCode,
        }),
        ...unmet(plan.unmet),
      };
    case "written":
      return {
        state: plan.state,
        ...(plan.keychain !== undefined
          ? { keychain: plan.keychain }
          : { env: plan.env }),
        ...(plan.usernameEnv !== undefined && {
          usernameEnv: plan.usernameEnv,
        }),
        ...proposal(plan.proposal),
        ...(plan.scheme !== undefined && { scheme: plan.scheme.name }),
        ...unmet(plan.unmet),
      };
  }
}

/** `instant-mcp init <source>`. */
export async function initCommand(
  args: InitArgs,
  io: CliIo,
  deps: CliDeps,
): Promise<number> {
  const out = new CommandOutput("init", io, args.json ?? false);
  const dryRun = args.dryRun ?? false;
  out.set({ dryRun });
  const fail = (code: string, message: string) => out.fail(code, message);
  const cwd = deps.cwd ?? process.cwd();
  // The shell that the printed commands are quoted for.
  const platform = deps.platform ?? process.platform;
  const outDir = resolve(cwd, args.out ?? ".");
  const configPath = join(outDir, CONFIG_FILE_NAME);
  const isUrl = URL_SCHEME.test(args.source);

  // A local document at the configuration's path would be replaced by it.
  if (!isUrl && samePath(resolve(cwd, args.source), configPath))
    return fail(
      "config-path-conflict",
      `${configPath} is where the configuration is written, so it cannot also be the OpenAPI document; rename the document or choose another directory with --out`,
    );

  // Fail before any download when the result could not be written.
  const blocked = await targetBlocker(outDir, configPath, args.force);
  if (blocked !== undefined) return fail(blocked.code, blocked.message);

  const located = isUrl
    ? await locateByUrl(
        args.source,
        args,
        deps.downloadTimeoutMs ?? DEFAULT_TIMEOUT_MS,
      )
    : await locateFile(resolve(cwd, args.source), args);
  if (!located.ok) return fail(located.code ?? "failed", located.message);
  const { bytes, description, download, file } = located.value;

  const documentPath =
    download !== undefined ? join(outDir, download.fileName) : (file ?? "");
  if (download !== undefined && !args.force && (await exists(documentPath)))
    return fail("file-exists", alreadyExists(documentPath));

  const built = buildConfiguration(located.value, args, {
    configPath,
    openapi: openapiReference(outDir, documentPath),
  });
  if (!built.ok) return fail(built.code ?? "failed", built.message);
  const { baseUrl, baseUrlFrom, selection, selected, credentials, text } =
    built.value;
  const { summary, sizeWarning } = built.value;

  const sha256 = sha256Hex(bytes);
  const credentialEnvs = planEnvNames(credentials);
  const credentialKeychain =
    credentials.state === "written" ? credentials.keychain : undefined;
  const reads = description.operations.filter((op) => !op.isWrite).length;
  const written = !dryRun;
  out.warnLoad(description);
  out.set({
    api: apiFields(description),
    document: {
      ...(download !== undefined && { url: download.url }),
      path: documentPath,
      sha256,
      bytes: bytes.byteLength,
    },
    baseUrl,
    baseUrlFrom,
    credential: credentialFields(credentials),
    selection: selection.how,
    selected: selection.selected.map((op) => ({
      operationId: op.operationId,
      toolName: toolNameFor(op.operationId),
      method: op.method,
      path: op.pathTemplate,
    })),
    notSelected: description.operations
      .filter((op) => !selected.has(op.operationId))
      .map((op) => ({
        operationId: op.operationId,
        method: op.method,
        path: op.pathTemplate,
        // init never selects a write, whatever was asked for.
        reason: op.isWrite
          ? "write"
          : selection.how === "over-limit"
            ? "over-limit"
            : "not-chosen",
      })),
    files: [
      ...(download !== undefined
        ? [{ kind: "description", path: documentPath, written }]
        : []),
      { kind: "configuration", path: configPath, written },
    ],
    configuration: text,
  });

  const failure = await writeFiles({
    outDir,
    configPath,
    configBytes: Buffer.from(text, "utf8"),
    ...(download !== undefined && { document: { path: documentPath, bytes } }),
    force: args.force,
    dryRun,
  });
  if (failure !== undefined) {
    // What a failed write leaves behind is said in its message; the document
    // then reports no file as written.
    out.set({ files: [] });
    return fail(failure.code, failure.message);
  }

  for (const { code, message } of description.warnings)
    if (code === "schema-simplified")
      io.stderr(`instant-mcp init: warning: ${message}\n`);
  const count = description.warnings.length;
  if (count > 0) {
    io.stderr(
      `instant-mcp init: the document loads with ${count} warning${count === 1 ? "" : "s"}; 'instant-mcp validate' lists them\n`,
    );
  }

  const lines = [
    download !== undefined
      ? `Description: ${download.url} (${dryRun ? "would be saved" : "saved"} to ${documentPath}, SHA-256 ${sha256})`
      : `Description: ${documentPath}`,
    `Base URL: ${baseUrl} (from ${
      baseUrlFrom === "servers"
        ? "the document's servers entry"
        : baseUrlFrom === "argument"
          ? "the URL argument"
          : baseUrlFrom
    })`,
  ];
  if (isUrl && new URL(baseUrl).origin !== new URL(args.source).origin) {
    lines.push(
      "  This is a different origin from the URL you gave. Check it before adding a credential.",
    );
    out.warn({
      code: "base-url-other-origin",
      message: `the base URL ${baseUrl} is a different origin from the URL given; check it before adding a credential`,
    });
  }
  lines.push(
    ...describeCredentials(credentials),
    `${dryRun ? "Would write" : "Wrote"}: ${configPath}`,
  );
  // What a dry run ends with: the text a real run puts in the file.
  const preview = dryRun
    ? [
        "",
        "Nothing was written (--dry-run). The configuration would be:",
        "",
        text.trimEnd(),
      ]
    : [];
  if (selected.size === 0) {
    lines.push(
      "",
      selection.how === "over-limit"
        ? `No operations are selected: the document has ${reads} read operations, more than the limit of ${args.maxOperations} (--max-operations), and init does not pick a subset for you.`
        : "No operations are selected: the document has no read operations, and init never selects a write.",
      ...choices(description),
      ...preview,
    );
    out.text(lines);
    // The same command, with every option that decides where and how.
    const again = [
      "instant-mcp init",
      quoteArg(args.source, platform),
      ...(args.out !== undefined
        ? ["--out", quoteArg(args.out, platform)]
        : []),
      ...(args.baseUrl !== undefined
        ? ["--base-url", quoteArg(args.baseUrl, platform)]
        : []),
      ...(args.usernameEnv !== undefined
        ? ["--username-env", args.usernameEnv]
        : []),
      ...(args.tokenEnv !== undefined ? ["--token-env", args.tokenEnv] : []),
      ...(args.keychain !== undefined ? ["--keychain", args.keychain] : []),
      ...(args.allowPrivateNetwork ? ["--allow-private-network"] : []),
      ...(args.maxDocumentBytes !== undefined
        ? ["--max-document-bytes", String(args.maxDocumentBytes)]
        : []),
    ].join(" ");
    return fail(
      "no-operations-selected",
      [
        `no operations selected, so ${configPath} is not usable yet.`,
        ...(reads > 0
          ? [
              "Select by operationId or by tag and write it again:",
              `  ${again} --operations <id>,<id> --force`,
              `  ${again} --tag <name> --force`,
              `or remove the "# " in front of the operations you want in ${configPath}.`,
            ]
          : [
              `Every operation is listed in ${configPath} as a comment; add the ones you want by hand.`,
            ]),
      ].join("\n"),
    );
  }

  const unselected = description.operations.length - selected.size;
  lines.push("", ...summary);
  if (unselected > 0)
    lines.push(
      "",
      `${unselected} other operation${unselected === 1 ? " is" : "s are"} listed in the file as comments.`,
    );
  if (selection.how === "explicit" && selected.size > args.maxOperations)
    lines.push(
      `Note: ${selected.size} tools is more than the usual limit of ${args.maxOperations}; every tool takes room in the agent's context.`,
    );
  // The same figures and default limit as validate.
  if (sizeWarning !== undefined) {
    lines.push(
      `Note: ${sizeWarning}, or select fewer with --operations or --tag.`,
    );
    out.warn({ code: "tool-list-too-large", message: sizeWarning });
  }
  if (credentialEnvs.length > 0)
    lines.push(
      "",
      `Set ${credentialEnvs.join(" and ")} in the environment before running validate or serve. ${credentialEnvs.length > 1 ? "Their values are" : "Its value is"} never written to a file.`,
      // On a desktop, the token need not be in the client's entry at all.
      ...(credentialKeychain === undefined &&
      KEYCHAIN_PLATFORMS.includes(platform)
        ? [
            `Or keep it in the operating system's keychain, so that no file holds it: run init again with --keychain <service>/<account> (for example --keychain instant-mcp/${serverName(description.title)}) and --force.`,
          ]
        : []),
    );
  if (credentialKeychain !== undefined)
    lines.push(
      "",
      `Store the credential before running validate or serve: instant-mcp secret set ${credentialKeychain}`,
      `It is kept in the operating system's keychain: no file holds it, and the client entry below needs no ${credentialEnvs.length > 0 ? "password" : "token"}.`,
    );
  lines.push(
    "",
    ...clientSetup(
      serverName(description.title),
      configPath,
      credentialEnvs,
      platform,
    ),
    ...preview,
  );
  out.text(lines);
  return out.end(0);
}
