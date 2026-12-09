import js from "@eslint/js";
import tseslint from "typescript-eslint";

// The agent protocol boundary (docs/architecture.md, "Agent protocols"):
// only the front end in src/transport, and src/cli where it wires things
// together, may import the MCP SDK. Do not add a directory here to make an
// import pass; move the code that needs the SDK into src/transport.
const MCP_SDK_MESSAGE =
  "Import the MCP SDK only under src/transport, or under src/cli where it wires things together. The rest of src/ is independent of the agent protocol: see docs/architecture.md, 'Agent protocols'.";

export default tseslint.config(
  { ignores: ["dist/", "node_modules/", "coverage/"] },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    files: ["src/**"],
    ignores: ["src/transport/**", "src/cli/**"],
    rules: {
      // Static imports and re-exports, `import type` included.
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "^@modelcontextprotocol/sdk(/|$)",
              message: MCP_SDK_MESSAGE,
            },
          ],
        },
      ],
      // `await import(...)`, `import("...")` in a type, and `require(...)`,
      // which the rule above does not look at.
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "ImportExpression[source.value=/^@modelcontextprotocol\\u002Fsdk(\\u002F|$)/]",
          message: MCP_SDK_MESSAGE,
        },
        {
          selector:
            "TSImportType Literal[value=/^@modelcontextprotocol\\u002Fsdk(\\u002F|$)/]",
          message: MCP_SDK_MESSAGE,
        },
        {
          selector:
            "CallExpression[callee.name='require'] > Literal[value=/^@modelcontextprotocol\\u002Fsdk(\\u002F|$)/]",
          message: MCP_SDK_MESSAGE,
        },
      ],
    },
  },
);
