#!/usr/bin/env node
import { run } from "./run.js";

run(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    // Name and message only: no stack, no request data.
    const message = error instanceof Error ? error.message : "unknown error";
    process.stderr.write(`instant-mcp: unexpected error: ${message}\n`);
    process.exitCode = 1;
  },
);
