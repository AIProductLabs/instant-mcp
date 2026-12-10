// `instant-mcp/lambda`: the handler of an AWS Lambda function (see
// deploy/lambda/README.md). A function's own code is one line:
//
//   export { handler } from "instant-mcp/lambda";
//
// Unlike the library entry, importing this module does something: it reads
// the function's environment variables and builds the runtime from them,
// and the import is complete when that is done. Lambda imports the module
// while it initializes an execution environment, so the first invocation
// does not pay for it. A start that fails is written to the log, and every
// invocation is then answered `503`.
import { createLambdaFunction, type LambdaHandler } from "./handler.js";

export type { LambdaHandler } from "./handler.js";
export type {
  LambdaContext,
  LambdaHttpEvent,
  LambdaHttpResult,
} from "./event.js";

const lambda = createLambdaFunction({
  env: process.env,
  // Lambda sends a function's standard error to its log group.
  log: (line) => void process.stderr.write(line),
});

/**
 * Answers one invocation from a Lambda function URL or an API Gateway HTTP
 * API (payload format version 2.0). Set the function's handler to a module
 * that exports it.
 */
export const handler: LambdaHandler = lambda.handler;

await lambda.started;
