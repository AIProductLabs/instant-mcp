// A tiny pet store API for the Instant MCP example. It listens on
// 127.0.0.1 only and checks a bearer token from PETSTORE_TOKEN.
//
//   PETSTORE_TOKEN=example-token node examples/petstore/mock-api.mjs
//
// PORT changes the port (default 4010). Requires Node.js 22.12 or later.
import http from "node:http";
import process from "node:process";
import { URL } from "node:url";

const PETS = [
  { id: 1, name: "Rex", tag: "dog" },
  { id: 2, name: "Tom", tag: "cat" },
  { id: 3, name: "Nibbles", tag: null },
];

function createMockApi(token) {
  return http.createServer((req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.headers["authorization"] !== `Bearer ${token}`) {
      return send(401, { error: "missing or wrong bearer token" });
    }
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/v1/pets" && req.method === "GET") {
      const limit = Number(url.searchParams.get("limit") ?? PETS.length);
      return send(200, PETS.slice(0, limit));
    }
    const match = /^\/v1\/pets\/([^/]+)$/.exec(url.pathname);
    if (match !== null && req.method === "GET") {
      const pet = PETS.find((p) => String(p.id) === match[1]);
      return pet === undefined
        ? send(404, { error: "no such pet" })
        : send(200, pet);
    }
    return send(404, { error: "not found" });
  });
}

const token = process.env["PETSTORE_TOKEN"];
if (!token) {
  process.stderr.write("mock-api: set PETSTORE_TOKEN first\n");
  process.exit(1);
}
const port = Number(process.env["PORT"] ?? 4010);
const server = createMockApi(token);
server.listen(port, "127.0.0.1", () => {
  const { port: bound } = server.address();
  process.stderr.write(
    `mock-api: listening on http://127.0.0.1:${bound}/v1 (Ctrl+C to stop)\n`,
  );
});
