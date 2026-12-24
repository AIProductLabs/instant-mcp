// Measures how much of an agent's context an API takes when its operations
// become MCP tools: every operation as a tool, and only a few chosen ones.
//
//   npm run measure:tokens
//
// The two descriptions are fixed, so the figures are the same on every run of
// the same version:
//
// - GitHub's REST API, one revision of github/rest-api-description. It is
//   downloaded (14.7 MB) and checked against its hash.
// - The US National Weather Service API, from examples/nws.
//
// The size is that of the `tools` array of a `tools/list` result. Tokens are
// that size divided by 4, the estimate `instant-mcp validate` also uses. It is
// not a tokenizer: the real count depends on the model. Nothing is sent to
// either API, and no tool is called.
//
// For your own API, run `instant-mcp validate`: it prints the size of each
// tool.
import { Buffer } from "node:buffer";
import console from "node:console";
import { readFile } from "node:fs/promises";
import process from "node:process";
import { URL } from "node:url";
import { buildCatalog, loadApiDescription, validateConfig } from "instant-mcp";

const { AbortSignal, fetch } = globalThis;

const BYTES_PER_TOKEN = 4;
const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024;
const METHODS = ["get", "post", "put", "patch", "delete"];

const GITHUB_REVISION = "f95a79452bdf3101fda195f9f088f469158c705a";

const APIS = [
  {
    name: "GitHub",
    baseUrl: "https://api.github.com",
    sha256: "4dce9e1717057156657c7206ad42bff60f6ca1e6982a4525d75ad5fcc2f1ceb3",
    read: () =>
      download(
        `https://raw.githubusercontent.com/github/rest-api-description/${GITHUB_REVISION}/descriptions/api.github.com/api.github.com.json`,
      ),
    chosen: [
      "repos/get",
      "issues/list-for-repo",
      "issues/get",
      "issues/create",
    ],
  },
  {
    name: "US National Weather Service",
    baseUrl: "https://api.weather.gov",
    sha256: "0e2f7a9579e26062da8011de3a93d431beb57acfa611b986963ea522660d06d8",
    read: () =>
      readFile(
        new URL("../examples/nws/openapi.json", import.meta.url),
        "utf8",
      ),
    chosen: ["point", "gridpoint_forecast", "alerts_active_area"],
  },
];

async function download(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.text();
}

/** Every operation of the document that has an operationId. */
function listOperations(document) {
  return Object.values(document.paths).flatMap((path) =>
    METHODS.filter((method) => path[method]?.operationId !== undefined).map(
      (method) => ({ id: path[method].operationId, method }),
    ),
  );
}

/** The tools an agent is given for these operations, and their size. */
function measure(api, description, operations, mode) {
  const result = validateConfig({
    version: 1,
    api: { openapi: "./openapi.json", baseUrl: api.baseUrl },
    tools: { mode },
    operations: Object.fromEntries(
      operations.map(({ id, method }) => [
        id,
        method === "get" ? {} : { allowWrite: true },
      ]),
    ),
  });
  if (!result.ok) throw new Error(JSON.stringify(result.issues, null, 2));
  const { tools } = buildCatalog(result.config, description);
  // The fields a client is sent. JSON leaves out a title that is undefined.
  const listed = tools.map(
    ({ name, title, description, inputSchema, annotations }) => ({
      name,
      title,
      description,
      inputSchema,
      annotations,
    }),
  );
  return {
    tools: tools.length,
    bytes: Buffer.byteLength(JSON.stringify(listed), "utf8"),
  };
}

function print(label, { tools, bytes }) {
  const cell = (value, width) => value.toLocaleString("en-US").padStart(width);
  const tokens = Math.round(bytes / BYTES_PER_TOKEN);
  console.log(
    `  ${label.padEnd(26)}${cell(tools, 7)}${cell(bytes, 12)}${cell(tokens, 16)}`,
  );
}

const { version } = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8"),
);
console.log(`Instant MCP ${version}, Node.js ${process.versions.node}`);

for (const api of APIS) {
  const text = await api.read();
  // Rejects when the document is not the one the figures are for.
  const description = await loadApiDescription(
    { text },
    { maxDocumentBytes: MAX_DOCUMENT_BYTES, sha256: api.sha256 },
  );
  const all = listOperations(JSON.parse(text));
  const chosen = all.filter(({ id }) => api.chosen.includes(id));

  console.log(
    `\n${api.name.padEnd(28)}${"tools".padStart(7)}${"bytes".padStart(12)}${"approx. tokens".padStart(16)}`,
  );
  print("every operation", measure(api, description, all, "direct"));
  print("only the chosen ones", measure(api, description, chosen, "direct"));
  // A write stays a tool of its own in search mode, so the three search tools
  // stand for a whole API only where every operation is a read.
  if (all.every(({ method }) => method === "get")) {
    print("every one, search mode", measure(api, description, all, "search"));
  }
  console.log(`  chosen: ${api.chosen.join(", ")}`);
}
