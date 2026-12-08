// The server entry of the Claude Desktop extension. It runs the instant-mcp
// CLI that is packed into the bundle (node_modules/instant-mcp), as
// `serve --api`, with the values of the settings form. launch.js does the
// mapping.
//
// The CLI runs in this process: there is no second process to start, stop or
// find a Node.js for.
import { readFileSync } from "node:fs";
import process from "node:process";
import { URL } from "node:url";
import { launchPlan } from "./launch.js";

const plan = launchPlan(process.env);
if (plan.problem !== undefined) {
  process.stderr.write(`instant-mcp extension: ${plan.problem}\n`);
  process.exitCode = 1;
} else {
  for (const name of Object.keys(process.env)) {
    if (!(name in plan.env)) Reflect.deleteProperty(process.env, name);
  }
  Object.assign(process.env, plan.env);

  // The file `npx instant-mcp` runs, taken from the package's own "bin".
  const packageUrl = new URL(
    "../node_modules/instant-mcp/package.json",
    import.meta.url,
  );
  const bin = JSON.parse(readFileSync(packageUrl, "utf8")).bin["instant-mcp"];
  const cli = new URL(bin, packageUrl);
  process.argv.splice(2, process.argv.length, ...plan.args);
  await import(cli.href);
}
