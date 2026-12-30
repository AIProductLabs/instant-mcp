// The same wait against a public API: UniProt's id mapping (no account).
import { parse } from "yaml";
import { validateConfig } from "../../dist/index.js";
import { createRuntime } from "../../dist/runtime/index.js";
import { NodeHttpClient } from "../../dist/executor/node-http-client.js";
import { waitCall } from "./wait.mjs";
const loaded = await validateConfig(
  parse(`
version: 1
api: { baseUrl: "https://rest.uniprot.org" }
operations:
  startMapping:
    description: Starts an id mapping.
    allowWrite: true
    request:
      method: POST
      path: /idmapping/run
      body: { form: { from: UniProtKB_AC-ID, to: UniRef90, ids: "{ids}" } }
      inputs: { ids: { type: string } }
  mappingStatus:
    description: The state of an id mapping.
    request: { method: GET, path: "/idmapping/status/{jobId}", inputs: { jobId: { type: string } } }
    response: { headers: [Retry-After] }
`),
  {},
);
if (loaded.issues?.length) throw new Error(JSON.stringify(loaded.issues));
const runtime = await createRuntime({
  config: loaded.config ?? loaded,
  httpClient: {
    inner: new NodeHttpClient({ allowPrivateNetwork: false }),
    send(r) {
      return this.inner.send({
        ...r,
        headers: { ...r.headers, accept: "application/json" },
      });
    },
  },
});
// Instant MCP's own Accept header ("application/json, */*;q=0.5") gets a 500 from
// UniProt, so this run sends another one.
const s = await fetch("https://rest.uniprot.org/idmapping/run", {
  method: "POST",
  headers: { accept: "application/json" },
  body: new URLSearchParams({
    from: "UniProtKB_AC-ID",
    to: "UniRef90",
    ids: process.argv[2] ?? "P05067,P12345",
  }),
});
s.body2 = await s.text();
console.log(s.status, s.body2);
const t = Date.now();
const w = await waitCall(
  () => runtime.callTool("mappingStatus", { jobId: JSON.parse(s.body2).jobId }),
  {
    state: "jobStatus",
    finished: ["FINISHED"],
    failed: ["ERROR"],
    everyMs: 1000,
    maxMs: 20000,
  },
);
console.log({
  why: w.why,
  state: w.state,
  checks: w.checks,
  ms: Date.now() - t,
  status: w.result.status,
  body: w.result.body.slice(0, 200),
});
