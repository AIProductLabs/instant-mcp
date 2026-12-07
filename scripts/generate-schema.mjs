// Writes schema/instant-mcp.v1.schema.json from the loader's definitions.
//
//   npm run schema
//
// It reads the built module, so the npm script builds first. The test in
// test/config-json-schema.test.ts fails while the committed file differs from
// what this writes.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import {
  CONFIG_SCHEMA_FILE,
  renderConfigJsonSchema,
} from "../dist/config/json-schema.js";
import { ROOT } from "./smoke-lib.mjs";

const file = join(ROOT, "schema", CONFIG_SCHEMA_FILE);
mkdirSync(join(ROOT, "schema"), { recursive: true });
writeFileSync(file, renderConfigJsonSchema());
process.stdout.write(`wrote schema/${CONFIG_SCHEMA_FILE}\n`);
