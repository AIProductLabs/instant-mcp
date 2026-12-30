// The text of the configuration file `init` writes. It is YAML written line
// by line, so every operation can sit on its own line, selected or commented
// out. Text from the document only ever lands in a quoted key or a comment.
import { QUERY_CREDENTIAL_RISK } from "../config/index.js";
import { yamlSchemaComment } from "../config/json-schema.js";
import type { ApiDescription, NormalizedOperation } from "../openapi/index.js";
import { sanitizeLine } from "../openapi/sanitize.js";
import type {
  AuthorizationCodeProposal,
  ClientCredentialsProposal,
  CredentialProposal,
  NeededTogether,
  SecurityScheme,
  UnmetNeed,
} from "./document.js";

export interface RenderInput {
  readonly description: ApiDescription;
  /** operationIds to select. Everything else is written as a comment. */
  readonly selected: ReadonlySet<string>;
  /** `api.openapi`, relative to the configuration file where possible. */
  readonly openapi: string;
  /** Where the document was downloaded from, when it was. */
  readonly source?: { readonly url: string; readonly sha256: string };
  readonly baseUrl: string;
  /** `api.maxDocumentBytes`, when the document needs more than the default. */
  readonly maxDocumentBytes?: number;
  readonly credentials: CredentialPlan;
  /** Write `http.allowPrivateNetwork: true`. */
  readonly allowPrivateNetwork: boolean;
  /** The command named in the first lines. Default: instant-mcp init. */
  readonly generatedBy?: string;
  /** URL of the configuration's JSON Schema, for the editor comment line. */
  readonly schemaUrl?: string;
}

export type CredentialPlan =
  /** Nothing to write: the document asks for none and no variable was named. */
  | { readonly state: "none" }
  /** A live section naming `env`, or a keychain entry in its place. */
  | ({
      readonly state: "written";
      readonly proposal: CredentialProposal;
      readonly scheme?: SecurityScheme;
      /** With a `basic` proposal: the variable that holds the username. */
      readonly usernameEnv?: string;
      /** The query scheme that was passed over for this one. */
      readonly insteadOfQuery?: SecurityScheme;
      /** An operation this credential alone does not meet. */
      readonly unmet?: UnmetNeed;
    } & (
      | { readonly env: string; readonly keychain?: undefined }
      | { readonly keychain: string; readonly env?: undefined }
    ))
  /** A commented-out section: the API asks for a credential but no variable was named. */
  | {
      readonly state: "commented";
      readonly proposal: CredentialProposal;
      readonly scheme: SecurityScheme;
      /**
       * Set when the scheme has a client credentials flow: the comment then
       * proposes `oauth2-client-credentials`, so that the token is obtained
       * and renewed, in place of a token the operator would fetch by hand.
       */
      readonly clientCredentials?: ClientCredentialsProposal;
      /**
       * Set when a person can sign in: the comment then proposes
       * `oauth2-refresh-token`, with the store it needs.
       */
      readonly authorizationCode?: AuthorizationCodeProposal;
      /** The query scheme that was passed over for this one. */
      readonly insteadOfQuery?: SecurityScheme;
      /** An operation this credential alone does not meet. */
      readonly unmet?: UnmetNeed;
    }
  /**
   * A commented-out list: operations ask for several schemes in one request.
   * It is a comment also when a variable was named, because one name does
   * not say which of them it is for.
   */
  | {
      readonly state: "together";
      readonly needed: NeededTogether;
      readonly unmet?: UnmetNeed;
    }
  /** A note only: the operations need several schemes, and one cannot be sent. */
  | { readonly state: "incomplete"; readonly unmet: UnmetNeed }
  /** A note only: the document's schemes are ones instant-mcp cannot send. */
  | {
      readonly state: "unsupported";
      readonly schemes: readonly SecurityScheme[];
    };

const PLAIN_KEY = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
const RESERVED_WORDS = new Set([
  "true",
  "false",
  "null",
  "yes",
  "no",
  "on",
  "off",
  "y",
  "n",
  "~",
]);

/** How a proposed credential is sent, in a few words, for messages. */
export function describeProposal(proposal: CredentialProposal): string {
  switch (proposal.type) {
    case "bearer":
      return "bearer token";
    case "header":
      return `${proposal.header} header`;
    case "basic":
      return "username and password (HTTP Basic)";
    case "query":
      return `${proposal.parameter} query parameter`;
    case "cookie":
      return `${proposal.cookie} cookie`;
  }
}

/** Schemes by name and kind, for messages: `a (HTTP bearer token) and b (...)`. */
export function schemeList(schemes: readonly SecurityScheme[]): string {
  return schemes.map((s) => `${s.name} (${s.kind})`).join(" and ");
}

/** What an operation needs that is not sent, and which scheme is missing. */
export function describeUnmet(unmet: UnmetNeed): string {
  const all = unmet.missing.length === unmet.schemes.length;
  return (
    `${unmet.operation} needs ${schemeList(unmet.schemes)} together, and ` +
    (all
      ? "Instant MCP does not send them beside the credential it is set up with"
      : `Instant MCP cannot send ${schemeList(unmet.missing)} beside the other`) +
    ", so the API may refuse its calls"
  );
}

/** Why a header was chosen over the query parameter a document also offers. */
export function headerPreferred(inQuery: SecurityScheme): string {
  return `The document also offers ${inQuery.name} (${inQuery.kind}). A header is better: a key in the URL can be written to the logs of the API and of any proxy in between`;
}

/** A double-quoted YAML scalar in printable ASCII. A JSON string is a YAML string. */
export function yamlString(value: string): string {
  return JSON.stringify(value).replace(
    /[\u007f-￿]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/**
 * A key or value that must stay a string: plain when it is a simple
 * identifier YAML does not read as null, a boolean, or a number; quoted
 * otherwise.
 */
export function yamlScalar(value: string): string {
  return PLAIN_KEY.test(value) && !RESERVED_WORDS.has(value.toLowerCase())
    ? value
    : yamlString(value);
}

/** Untrusted text as it may appear after "# ": one line, no control characters. */
export function comment(value: string, maxLength = 160): string {
  return sanitizeLine(value, maxLength) ?? "";
}

function operationLine(op: NormalizedOperation, selected: boolean): string {
  const what = [`${op.method} ${comment(op.pathTemplate)}`];
  if (op.summary !== undefined) what.push(comment(op.summary, 100));
  return `  ${selected ? "" : "# "}${yamlScalar(op.operationId)}: # ${what.join(": ")}`;
}

/** A comment of any length, at the width of the file's other comments. */
function wrapped(text: string): string[] {
  const lines = ["#"];
  for (const word of comment(text, 2000).split(" ")) {
    const last = lines[lines.length - 1] ?? "#";
    if (last !== "#" && last.length + 1 + word.length > 78)
      lines.push(`# ${word}`);
    else lines[lines.length - 1] = `${last} ${word}`;
  }
  return lines;
}

function credentialLines(plan: CredentialPlan): string[] {
  const own = credentialSection(plan);
  const lines =
    plan.state !== "incomplete" && "unmet" in plan && plan.unmet !== undefined
      ? [...wrapped(`Not complete: ${describeUnmet(plan.unmet)}.`), ...own]
      : own;
  if (!("insteadOfQuery" in plan) || plan.insteadOfQuery === undefined)
    return lines;
  const { name, kind } = plan.insteadOfQuery;
  return [
    `# The document also offers ${comment(name)} (${comment(kind)}).`,
    "# A header is better: a key in the URL can be written to the logs of the API",
    "# and of any proxy in between.",
    ...lines,
  ];
}

function credentialSection(plan: CredentialPlan): string[] {
  if (plan.state === "none") {
    return [
      "# No credentials section: the document declares no security scheme. To add",
      "# one later, see docs/how-to/add-credentials.md.",
    ];
  }
  if (plan.state === "unsupported") {
    const kinds = plan.schemes
      .map((s) => `${comment(s.name)} (${comment(s.kind)})`)
      .join(", ");
    return [
      `# No credentials section: the document asks for ${kinds},`,
      "# which init cannot set up. instant-mcp sends a bearer token, a header, a",
      "# username and password, a key in the query or a cookie, or a token it gets",
      "# with OAuth client credentials; see docs/how-to/add-credentials.md.",
    ];
  }
  if (plan.state === "incomplete")
    return wrapped(
      `No credentials section: ${describeUnmet(plan.unmet)}. See docs/how-to/add-credentials.md.`,
    );
  if (plan.state === "together")
    return [
      ...wrapped(
        `The document asks for several credentials in one request: ${schemeList(plan.needed.schemes)}.`,
      ),
      '# If your calls need them, remove the first "# " from the lines below and name',
      "# the environment variable that holds each. If one of them is not a secret,",
      "# such as the name of a client, put it under api.headers instead.",
      "# credentials:",
      ...plan.needed.schemes.flatMap(({ proposal }, index) => {
        if (proposal === undefined) return [];
        return [
          ...(proposal.type === "query"
            ? [`#   # Sent in the URL: ${QUERY_CREDENTIAL_RISK}.`]
            : []),
          `#   - type: ${proposal.type}`,
          ...(proposal.type === "header"
            ? [`#     header: ${yamlString(proposal.header)}`]
            : proposal.type === "query"
              ? [`#     parameter: ${yamlString(proposal.parameter)}`]
              : proposal.type === "cookie"
                ? [`#     cookie: ${yamlString(proposal.cookie)}`]
                : []),
          `#     env: YOUR_VARIABLE_${index + 1}`,
        ];
      }),
    ];
  const { proposal } = plan;
  const how = (name: string, usernameEnv: string): string[] => {
    switch (proposal.type) {
      case "bearer":
        return [
          `  type: bearer # sends "Authorization: Bearer <value of ${name}>"`,
        ];
      case "header":
        return [
          `  type: header # sends "${comment(proposal.header)}: <value of ${name}>"`,
          `  header: ${yamlString(proposal.header)}`,
        ];
      case "basic":
        return [
          "  type: basic # sends a username and a password",
          "  # The variable that holds the username. A username that is not a secret",
          '  # can be written here instead, as "username: <the username>".',
          `  usernameEnv: ${yamlScalar(usernameEnv)}`,
          "  # The password. For an API that takes only a key, as the username, put",
          '  # "emptyPassword: true" in place of this line.',
        ];
      case "query":
        return [
          "  # The key is sent in the URL, because these operations offer no other way:",
          `  # ${QUERY_CREDENTIAL_RISK}.`,
          "  # If the API also accepts the key in a header, use type: header instead.",
          `  type: query # adds "${comment(proposal.parameter)}=<value of ${name}>" to the URL`,
          `  parameter: ${yamlString(proposal.parameter)}`,
        ];
      case "cookie":
        return [
          "  # The value alone, without the cookie's name. A cookie from a browser's",
          "  # sign-in ends after a while, and Instant MCP does not renew it.",
          `  type: cookie # sends "Cookie: ${comment(proposal.cookie)}=<value of ${name}>"`,
          `  cookie: ${yamlString(proposal.cookie)}`,
        ];
    }
  };
  const section = (
    name: string,
    source: "env" | "keychain" = "env",
    usernameEnv = "YOUR_USERNAME_VARIABLE",
  ) => [
    "credentials:",
    ...how(name, usernameEnv),
    `  ${source}: ${yamlScalar(name)}`,
  ];
  if (plan.state === "written") {
    return plan.keychain !== undefined
      ? [
          "# The name of the entry in the operating system's keychain that holds the",
          `# credential. Store it with: instant-mcp secret set ${plan.keychain}`,
          "# The value itself never goes in this file.",
          ...section(plan.keychain, "keychain", plan.usernameEnv),
        ]
      : [
          "# The name of the environment variable that holds the credential. The value",
          "# itself never goes in this file.",
          ...section(plan.env, "env", plan.usernameEnv),
        ];
  }
  if (plan.clientCredentials !== undefined) {
    const { tokenUrl, scopes } = plan.clientCredentials;
    return [
      `# The document asks for a credential: ${comment(plan.scheme.name)} (${comment(plan.scheme.kind)}),`,
      "# with the client credentials flow. Instant MCP can get the access token",
      '# itself and renew it. To use that, remove the "# " from the lines below and',
      "# name the environment variables that hold the client id and the client",
      "# secret. Check tokenUrl first: it comes from the document, and the client",
      "# secret is sent there. If you have a long-lived token instead, run init again",
      "# with --token-env.",
      "# credentials:",
      "#   type: oauth2-client-credentials",
      `#   tokenUrl: ${yamlString(tokenUrl)}`,
      "#   clientIdEnv: YOUR_CLIENT_ID_VARIABLE",
      "#   clientSecretEnv: YOUR_CLIENT_SECRET_VARIABLE",
      ...(scopes.length === 0
        ? []
        : [`#   scopes: [${scopes.map(yamlString).join(", ")}]`]),
    ];
  }
  if (plan.authorizationCode !== undefined) {
    const { authorizationUrl, tokenUrl, scopes } = plan.authorizationCode;
    return [
      `# The document asks for a credential: ${comment(plan.scheme.name)} (${comment(plan.scheme.kind)}),`,
      "# which a person signs in to. If every call may act as one account, such as",
      "# yours on your own machine, Instant MCP can keep that sign-in and renew it:",
      "#  1. Register a client at the provider, with the redirect address",
      "#     http://127.0.0.1/oauth/callback, and put its id below.",
      '#  2. Remove the "# " from the lines from "# credentials:" on. Check both',
      "#     addresses first: they come from the document. Keep only the scopes you",
      "#     need, and add the one the provider wants for a refresh token, which is",
      "#     often offline_access.",
      '#  3. Set the store\'s key, made with "instant-mcp store key", and run',
      '#     "instant-mcp auth login" with this file.',
      "# See docs/how-to/sign-in-as-one-account.md, also for a server that several",
      "# people use. If you have a long-lived token instead, run init again with",
      "# --token-env.",
      "# credentials:",
      "#   type: oauth2-refresh-token",
      "#   provider:",
      `#     name: ${yamlString(new URL(authorizationUrl).hostname.slice(0, 100))}`,
      `#     authorizationEndpoint: ${yamlString(authorizationUrl)}`,
      `#     tokenEndpoint: ${yamlString(tokenUrl)}`,
      "#     clientId: YOUR_CLIENT_ID",
      ...(scopes.length === 0
        ? []
        : [`#     scopes: [${scopes.map(yamlString).join(", ")}]`]),
      "# store:",
      "#   path: ./instant-mcp.store",
      "#   keyEnv: INSTANT_MCP_STORE_KEY",
    ];
  }
  if (proposal.type === "query" || proposal.type === "cookie")
    return [
      `# The document asks for a credential: ${comment(plan.scheme.name)} (${comment(plan.scheme.kind)}).`,
      '# If your calls need it, remove the first "# " from the lines below and name',
      "# the environment variable that holds it, or run init again with --token-env.",
      ...section("YOUR_TOKEN_VARIABLE").map((line) => `# ${line}`),
    ];
  if (proposal.type === "basic")
    return [
      `# The document asks for a credential: ${comment(plan.scheme.name)} (${comment(plan.scheme.kind)}).`,
      '# If your calls need it, remove the first "# " from the lines below and name',
      "# the environment variables that hold the username and the password, or run",
      "# init again with --username-env and --token-env.",
      ...section("YOUR_PASSWORD_VARIABLE").map((line) => `# ${line}`),
    ];
  return [
    `# The document asks for a credential: ${comment(plan.scheme.name)} (${comment(plan.scheme.kind)}).`,
    '# If your calls need it, remove the "# " from the lines below and name the',
    "# environment variable that holds it, or run init again with --token-env.",
    ...section("YOUR_TOKEN_VARIABLE").map((line) => `# ${line}`),
  ];
}

/** The configuration file, ready to write. */
export function renderConfig(input: RenderInput): string {
  const { description, selected } = input;
  const reads = description.operations.filter((op) => !op.isWrite);
  const writes = description.operations.filter((op) => op.isWrite);
  const total = description.operations.length;

  const lines = [
    // First, where editors look for it. It gives completion and marks unknown
    // fields while the file is edited.
    ...(input.schemaUrl !== undefined
      ? [yamlSchemaComment(input.schemaUrl)]
      : []),
    `# Instant MCP configuration for ${comment(description.title, 80)} ${comment(description.version, 40)}.`,
    `# Written by "${input.generatedBy ?? "instant-mcp init"}". Check it with "instant-mcp validate".`,
    "version: 1",
    "",
    "api:",
    `  openapi: ${yamlString(input.openapi)}`,
  ];
  if (input.source !== undefined) {
    lines.push(
      "  # Where the document came from and the hash it is pinned to. serve and",
      '  # validate never download it; "instant-mcp refresh" does.',
      "  source:",
      `    url: ${yamlString(input.source.url)}`,
      // A hash with no letter but "e" would read as a number.
      `    sha256: ${/[a-df]/.test(input.source.sha256) ? input.source.sha256 : yamlString(input.source.sha256)}`,
    );
  }
  lines.push(`  baseUrl: ${yamlString(input.baseUrl)}`);
  if (input.maxDocumentBytes !== undefined)
    lines.push(`  maxDocumentBytes: ${input.maxDocumentBytes}`);

  lines.push("");
  if (selected.size === 0) {
    lines.push(
      "# No operation is selected yet, so validate and serve refuse this file.",
      `# The document has ${total} operation${total === 1 ? "" : "s"} (${reads.length} read, ${writes.length} write).`,
      '# To select a read operation, remove the "# " in front of its line.',
    );
  } else {
    lines.push(
      `# The tools an agent can see: ${selected.size} of the ${total} operation${total === 1 ? "" : "s"} in the document`,
      `# (${reads.length} read, ${writes.length} write). Everything else stays invisible.`,
    );
    if (selected.size < reads.length)
      lines.push(
        '# To add a read operation, remove the "# " in front of its line.',
      );
  }
  lines.push("operations:");
  for (const op of reads)
    lines.push(operationLine(op, selected.has(op.operationId)));
  if (writes.length > 0) {
    lines.push(
      "",
      "  # Write operations. init never selects these. To expose one, remove the",
      '  # "# " and give it "{ allowWrite: true }" as its value.',
    );
    for (const op of writes) lines.push(operationLine(op, false));
  }

  lines.push("", ...credentialLines(input.credentials));

  if (input.allowPrivateNetwork) {
    lines.push(
      "",
      "http:",
      "  # Set because of --allow-private-network. It lets calls reach",
      "  # private and loopback addresses; remove it for an API on the public internet.",
      "  allowPrivateNetwork: true",
    );
  }
  return `${lines.join("\n")}\n`;
}
