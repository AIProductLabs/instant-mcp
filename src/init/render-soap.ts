// The configuration `init --wsdl` writes (specs/302-soap-snapshot). Like
// render.ts it is YAML written line by line. Text from the WSDL only ever
// lands in a quoted key, a quoted value or a comment.
import { yamlSchemaComment } from "../config/json-schema.js";
import { comment, yamlScalar, yamlString } from "./render.js";

export interface SoapRenderInput {
  /** `api.soap.url`. */
  readonly url: string;
  /** `api.soap.wsdl`, relative to the configuration file. */
  readonly wsdl: string;
  readonly sha256: string;
  /** Where the WSDL was downloaded from; absent for a local one. */
  readonly source?: string;
  readonly port?: string;
  readonly importOrigins: readonly string[];
  /** `api.maxDocumentBytes`, when the files need more than the default. */
  readonly maxDocumentBytes?: number;
  /** Every operation that can be listed. Name and text are untrusted. */
  readonly operations: readonly {
    readonly name: string;
    readonly about?: string;
  }[];
  /** Those that cannot be, with the rule. */
  readonly unusable: readonly {
    readonly name: string;
    readonly rule: string;
  }[];
  readonly credential?: {
    /** The variable of the username: HTTP Basic. Otherwise a bearer token. */
    readonly usernameEnv?: string;
    readonly secret: { readonly env: string } | { readonly keychain: string };
  };
  /** Write `http.allowPrivateNetwork: true`. */
  readonly allowPrivateNetwork: boolean;
  /** URL of the configuration's JSON Schema, for the editor comment line. */
  readonly schemaUrl?: string;
}

/** The configuration file, ready to write. */
export function renderSoapConfig(input: SoapRenderInput): string {
  const total = input.operations.length;
  const lines = [
    ...(input.schemaUrl !== undefined
      ? [yamlSchemaComment(input.schemaUrl)]
      : []),
    "# Instant MCP configuration for a SOAP service.",
    '# Written by "instant-mcp init --wsdl". Check it with "instant-mcp validate".',
    "# This version reads the service and lists its tools; it cannot call it yet.",
    "version: 1",
    "",
    "api:",
    "  soap:",
    "    # The only address calls go to. The one in the WSDL has no effect.",
    `    url: ${yamlString(input.url)}`,
    "    # The WSDL and every file it loads, as they were when this file was",
    "    # written, and the hash they are pinned to. serve and validate read the",
    '    # file and contact nothing; "instant-mcp refresh" shows what changed.',
    `    wsdl: ${yamlString(input.wsdl)}`,
    // A hash with no letter but "e" would read as a number.
    `    sha256: ${/[a-df]/.test(input.sha256) ? input.sha256 : yamlString(input.sha256)}`,
  ];
  if (input.source !== undefined)
    lines.push(
      "    # Where refresh downloads the WSDL from, without a credential.",
      `    source: ${yamlString(input.source)}`,
    );
  if (input.port !== undefined)
    lines.push(`    port: ${yamlString(input.port)}`);
  if (input.importOrigins.length > 0)
    lines.push(
      "    # Other origins that refresh may download files from.",
      "    importOrigins:",
      ...input.importOrigins.map((origin) => `      - ${yamlString(origin)}`),
    );
  if (input.maxDocumentBytes !== undefined)
    lines.push(`  maxDocumentBytes: ${input.maxDocumentBytes}`);

  lines.push(
    "",
    "# No operation is listed yet, so validate and serve refuse this file.",
    `# The service has ${total} that can be listed. To list one, remove the "# " in`,
    "# front of its line and say what it is, which a WSDL cannot:",
    "#   { access: read }      it only reads",
    "#   { allowWrite: true }  it changes something, and the agent may call it",
    "operations:",
    ...input.operations.map(({ name, about }) => {
      const text = about === undefined ? "" : comment(about, 100);
      return `  # ${yamlScalar(name)}: {}${text === "" ? "" : ` # ${text}`}`;
    }),
  );
  if (input.unusable.length > 0)
    lines.push(
      "",
      "  # These cannot be listed:",
      ...input.unusable.map(
        ({ name, rule }) =>
          `  # - ${comment(name, 100)}: ${comment(rule, 300)}`,
      ),
    );

  lines.push("");
  const { credential } = input;
  if (credential === undefined)
    lines.push(
      "# No credentials section: no variable was named. If the service needs a",
      "# credential, run init again with --token-env (and --username-env for HTTP",
      "# Basic), or see docs/how-to/add-credentials.md.",
    );
  else {
    const { secret, usernameEnv } = credential;
    lines.push(
      "keychain" in secret
        ? `# Store the keychain entry with: instant-mcp secret set ${secret.keychain}`
        : "# The names of the environment variables that hold the credential.",
      "# The value itself never goes in this file. It is sent to api.soap.url only.",
      "credentials:",
      ...(usernameEnv === undefined
        ? ["  type: bearer"]
        : ["  type: basic", `  usernameEnv: ${yamlScalar(usernameEnv)}`]),
      "keychain" in secret
        ? `  keychain: ${yamlScalar(secret.keychain)}`
        : `  env: ${yamlScalar(secret.env)}`,
    );
  }
  if (input.allowPrivateNetwork)
    lines.push(
      "",
      "http:",
      "  # Set because of --allow-private-network. It lets calls reach private",
      "  # and loopback addresses, and plain http; remove it for a service on the",
      "  # public internet that has https.",
      "  allowPrivateNetwork: true",
    );
  return `${lines.join("\n")}\n`;
}
