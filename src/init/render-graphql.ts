// The files `init --graphql` writes (specs/228-graphql-kind): the
// configuration, and the operator's document with one commented example.
// Like render.ts the configuration is YAML written line by line. Nothing
// from the endpoint lands in either file but the address the operator gave.
import { yamlSchemaComment } from "../config/json-schema.js";
import { yamlScalar, yamlString } from "./render.js";

export interface GraphqlRenderInput {
  /** `api.graphql.url`. */
  readonly url: string;
  /** `api.graphql.schemaUrl`, when the schema was downloaded from one. */
  readonly schemaUrl?: string;
  /** `api.graphql.schema`, relative to the configuration file. */
  readonly schema: string;
  readonly sha256: string;
  /** `api.graphql.documents`, relative to the configuration file. */
  readonly documents: string;
  /** `api.maxDocumentBytes`, when the snapshot needs more than the default. */
  readonly maxDocumentBytes?: number;
  /** The bearer token's variable or keychain entry, when one was named. */
  readonly credential?:
    | { readonly env: string; readonly keychain?: undefined }
    | { readonly keychain: string; readonly env?: undefined };
  /** Write `http.allowPrivateNetwork: true`. */
  readonly allowPrivateNetwork: boolean;
  /** URL of the configuration's JSON Schema, for the editor comment line. */
  readonly schemaUrlOfConfig?: string;
}

/** The configuration file, ready to write. */
export function renderGraphqlConfig(input: GraphqlRenderInput): string {
  const lines = [
    ...(input.schemaUrlOfConfig !== undefined
      ? [yamlSchemaComment(input.schemaUrlOfConfig)]
      : []),
    "# Instant MCP configuration for a GraphQL endpoint.",
    '# Written by "instant-mcp init --graphql". Check it with "instant-mcp validate".',
    "version: 1",
    "",
    "api:",
    "  graphql:",
    "    # The only address requests go to.",
    `    url: ${yamlString(input.url)}`,
  ];
  if (input.schemaUrl !== undefined)
    lines.push(
      "    # Where refresh downloads the published schema from, without a credential.",
      `    schemaUrl: ${yamlString(input.schemaUrl)}`,
    );
  lines.push(
    "    # The schema as it was when this file was written, and the hash it is",
    "    # pinned to. serve and validate read the file and contact nothing;",
    '    # "instant-mcp refresh" shows what the schema is now.',
    `    schema: ${yamlString(input.schema)}`,
    // A hash with no letter but "e" would read as a number.
    `    sha256: ${/[a-df]/.test(input.sha256) ? input.sha256 : yamlString(input.sha256)}`,
    "    # Your queries and mutations. Only an operation written there, and",
    "    # listed under operations below, can be called.",
    `    documents: ${yamlString(input.documents)}`,
  );
  if (input.maxDocumentBytes !== undefined)
    lines.push(`  maxDocumentBytes: ${input.maxDocumentBytes}`);

  lines.push(
    "",
    "# No operation is listed yet, so validate and serve refuse this file.",
    `# Write a named query in ${input.documents}, then list its name here.`,
    "# A query is a read. A mutation is a write, and is exposed only with",
    "# allowWrite: true. A query that has an effect can say access: write.",
    "operations:",
    "  # TeamIssues: {}",
    "  # CreateIssue: { allowWrite: true }",
    "",
  );
  const credential = input.credential;
  if (credential === undefined)
    lines.push(
      "# No credentials section: no variable was named. If the endpoint needs a token,",
      "# run init again with --token-env, or see docs/how-to/add-credentials.md.",
    );
  else if (credential.keychain !== undefined)
    lines.push(
      "# The name of the entry in the operating system's keychain that holds the",
      `# credential. Store it with: instant-mcp secret set ${credential.keychain}`,
      "# The value itself never goes in this file.",
      "credentials:",
      '  type: bearer # sends "Authorization: Bearer <the value>" to api.graphql.url only',
      `  keychain: ${yamlScalar(credential.keychain)}`,
    );
  else
    lines.push(
      "# The name of the environment variable that holds the credential. The value",
      "# itself never goes in this file. For an API that takes the key without",
      '# "Bearer", use type: header with header: Authorization.',
      "credentials:",
      `  type: bearer # sends "Authorization: Bearer <value of ${credential.env}>" to api.graphql.url only`,
      `  env: ${yamlScalar(credential.env)}`,
    );

  if (input.allowPrivateNetwork)
    lines.push(
      "",
      "http:",
      "  # Set because of --allow-private-network. It lets calls reach private",
      "  # and loopback addresses, and plain http; remove it for an endpoint on",
      "  # the public internet.",
      "  allowPrivateNetwork: true",
    );
  return `${lines.join("\n")}\n`;
}

/** The document `init --graphql` writes: comments only, one example. */
export function renderGraphqlDocument(): string {
  return [
    "# Your GraphQL operations. Instant MCP sends only what is written here.",
    "#",
    "# - Each operation needs a name: it is the operationId you list under",
    "#   operations in the configuration. An operation not listed is never exposed.",
    "# - A query is a read. A mutation is a write, and needs allowWrite: true.",
    "# - The agent supplies the variables, and nothing else: never the query text.",
    "# - The comment lines directly above an operation are its tool's description.",
    "# - Fragments in this file can be used. Subscriptions, @defer and @stream cannot.",
    "# - Ask for narrow variables ($team: ID!) rather than whole filter objects:",
    "#   every variable's type is in the tool list an agent reads.",
    "#",
    "# An example, to adapt to the schema (the fields here are made up):",
    "#",
    "# # Open issues of one team.",
    "# query TeamIssues($team: ID!, $first: Int = 20) {",
    "#   team(id: $team) {",
    "#     issues(first: $first) {",
    "#       nodes {",
    "#         identifier",
    "#         title",
    "#       }",
    "#     }",
    "#   }",
    "# }",
    "",
  ].join("\n");
}
