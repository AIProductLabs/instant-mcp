// The text of the configuration file `init --mcp` writes
// (specs/178-mcp-snapshot-config). Like render.ts it is YAML written line by
// line, so every tool can sit on its own line, commented out. Text from the
// MCP server only ever lands in a quoted key or a comment.
import { yamlSchemaComment } from "../config/json-schema.js";
import { comment, yamlScalar, yamlString } from "./render.js";

/** One tool of the server, as it is written under `operations`. */
export interface McpToolLine {
  readonly name: string;
  /** The server's own definition says `readOnlyHint: true`. A hint. */
  readonly saysReadOnly: boolean;
  /** One line about the tool, from the server. Untrusted. */
  readonly about?: string;
}

export interface McpRenderInput {
  /** What the server calls itself. Untrusted. */
  readonly server: { readonly name: string; readonly version: string };
  /** `api.mcp.url`. */
  readonly url: string;
  /** `api.mcp.tools`, relative to the configuration file. */
  readonly tools: string;
  readonly sha256: string;
  /** `api.maxDocumentBytes`, when the list needs more than the default. */
  readonly maxDocumentBytes?: number;
  /** Every tool that can be listed. */
  readonly lines: readonly McpToolLine[];
  /** Names to write without the comment mark. */
  readonly selected: ReadonlySet<string>;
  /** How many tools of the server cannot be listed, and are not written. */
  readonly unusable: number;
  /** The bearer token's variable or keychain entry, when one was named. */
  readonly credential?:
    | { readonly env: string; readonly keychain?: undefined }
    | { readonly keychain: string; readonly env?: undefined };
  /** Write `http.allowPrivateNetwork: true`. */
  readonly allowPrivateNetwork: boolean;
  /** URL of the configuration's JSON Schema, for the editor comment line. */
  readonly schemaUrl?: string;
}

function toolLine(tool: McpToolLine, selected: boolean): string {
  const entry = tool.saysReadOnly ? "{ access: read }" : "{ allowWrite: true }";
  const about =
    tool.about === undefined || comment(tool.about, 100) === ""
      ? ""
      : ` # ${comment(tool.about, 100)}`;
  return `  ${selected ? "" : "# "}${yamlScalar(tool.name)}: ${entry}${about}`;
}

/** The configuration file, ready to write. */
export function renderMcpConfig(input: McpRenderInput): string {
  const reads = input.lines.filter((tool) => tool.saysReadOnly);
  const others = input.lines.filter((tool) => !tool.saysReadOnly);
  const total = input.lines.length;
  const lines = [
    ...(input.schemaUrl !== undefined
      ? [yamlSchemaComment(input.schemaUrl)]
      : []),
    `# Instant MCP configuration for the MCP server ${comment(input.server.name, 80)} ${comment(input.server.version, 40)}.`,
    '# Written by "instant-mcp init --mcp". Check it with "instant-mcp validate".',
    "version: 1",
    "",
    "api:",
    "  mcp:",
    "    # The only address requests go to.",
    `    url: ${yamlString(input.url)}`,
    "    # The server's tool definitions as they were when this file was written,",
    "    # and the hash they are pinned to. serve and validate read the file and",
    '    # contact nothing; "instant-mcp refresh" shows what the server lists now.',
    `    tools: ${yamlString(input.tools)}`,
    // A hash with no letter but "e" would read as a number.
    `    sha256: ${/[a-df]/.test(input.sha256) ? input.sha256 : yamlString(input.sha256)}`,
  ];
  if (input.maxDocumentBytes !== undefined)
    lines.push(`  maxDocumentBytes: ${input.maxDocumentBytes}`);

  lines.push("");
  if (input.selected.size === 0)
    lines.push(
      "# No tool is selected yet, so validate and serve refuse this file.",
      `# The server lists ${total} tool${total === 1 ? "" : "s"}. To select one, remove the "# " in front of its line.`,
    );
  else
    lines.push(
      `# The tools an agent can see: ${input.selected.size} of the ${total} the server lists.`,
      "# Everything else stays invisible.",
      '# To add a tool, remove the "# " in front of its line.',
    );
  lines.push(
    "# A tool is a write unless its entry says access: read, whatever the server",
    "# says of it. A write is exposed only with allowWrite: true.",
    "operations:",
  );
  if (reads.length > 0) {
    lines.push(
      `  # The server marks these ${reads.length} as read-only (readOnlyHint). That is its own`,
      "  # word for it: check each one before you select it.",
    );
    for (const tool of reads)
      lines.push(toolLine(tool, input.selected.has(tool.name)));
  }
  if (others.length > 0) {
    if (reads.length > 0) lines.push("");
    lines.push(
      `  # The server does not mark these ${others.length} as read-only, so each is a write.`,
      "  # init never selects these. If you know that one only reads, give it",
      "  # { access: read } in place of { allowWrite: true }.",
    );
    for (const tool of others) lines.push(toolLine(tool, false));
  }
  if (input.unusable > 0)
    lines.push(
      "",
      `  # ${input.unusable} more tool${input.unusable === 1 ? "" : "s"} of the server cannot be listed; "instant-mcp operations --mcp" says why.`,
    );

  lines.push("");
  const credential = input.credential;
  if (credential === undefined)
    lines.push(
      "# No credentials section: no variable was named. If the server needs a token,",
      "# run init again with --token-env, or see docs/how-to/add-credentials.md.",
    );
  else if (credential.keychain !== undefined)
    lines.push(
      "# The name of the entry in the operating system's keychain that holds the",
      `# credential. Store it with: instant-mcp secret set ${credential.keychain}`,
      "# The value itself never goes in this file.",
      "credentials:",
      '  type: bearer # sends "Authorization: Bearer <the value>" to api.mcp.url only',
      `  keychain: ${yamlScalar(credential.keychain)}`,
    );
  else
    lines.push(
      "# The name of the environment variable that holds the credential. The value",
      "# itself never goes in this file.",
      "credentials:",
      `  type: bearer # sends "Authorization: Bearer <value of ${credential.env}>" to api.mcp.url only`,
      `  env: ${yamlScalar(credential.env)}`,
    );

  if (input.allowPrivateNetwork)
    lines.push(
      "",
      "http:",
      "  # Set because of --allow-private-network. It lets calls reach private",
      "  # and loopback addresses, and plain http; remove it for a server on the",
      "  # public internet.",
      "  allowPrivateNetwork: true",
    );
  return `${lines.join("\n")}\n`;
}
