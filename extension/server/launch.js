// Turns the settings form of the Claude Desktop extension into the command
// line and environment of `instant-mcp serve --api`. See manifest.json: the
// client puts each form value in an environment variable.
//
// A setting the user left empty does not arrive as "not set". Depending on
// the client it arrives as an empty string, or as the placeholder text itself
// ("${user_config.api_token}"), because a client that has no value for a
// placeholder leaves it as written. Both mean "left empty" here. Without this
// the placeholder text would be sent to the API as its token.

/** The variables manifest.json fills from the form. */
export const FORM_VARIABLES = {
  api: "INSTANT_MCP_EXTENSION_API",
  operations: "INSTANT_MCP_EXTENSION_OPERATIONS",
  token: "INSTANT_MCP_EXTENSION_TOKEN",
  name: "INSTANT_MCP_EXTENSION_NAME",
};

/** The variable `serve --api` reads the API's credential from. */
export const TOKEN_VARIABLE = "INSTANT_MCP_TOKEN";

/** The variable `serve` reads the server's name from (server.name). */
export const NAME_VARIABLE = "INSTANT_MCP_NAME";

/** The names `serve` accepts: SERVER_NAME_PATTERN in src/config/schema.ts. */
const SERVER_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

const UNFILLED_PLACEHOLDER = /^\$\{user_config\.[^}]*\}$/;

/** A form value, or undefined when the user left the setting empty. */
function formValue(env, name) {
  const raw = env[name];
  if (typeof raw !== "string") return undefined;
  const value = raw.trim();
  if (value === "" || UNFILLED_PLACEHOLDER.test(value)) return undefined;
  return value;
}

/**
 * Works out how to start the server from the environment the client gave the
 * extension.
 *
 * Returns `{ args, env }`: the arguments for the instant-mcp CLI, and the
 * environment to run it with. `env` is a copy of the input without the form
 * variables. It has INSTANT_MCP_TOKEN only when the form has a token: one
 * inherited from the client's own environment is removed, so the form is the
 * only place a credential comes from. INSTANT_MCP_NAME is treated the same
 * way, for the server name.
 *
 * Returns `{ problem }` when the API URL is missing, or the server name is
 * not one `serve` accepts.
 */
export function launchPlan(env) {
  const removed = new Set([
    ...Object.values(FORM_VARIABLES),
    TOKEN_VARIABLE,
    NAME_VARIABLE,
  ]);
  const next = Object.fromEntries(
    Object.entries(env).filter(([name]) => !removed.has(name)),
  );

  const api = formValue(env, FORM_VARIABLES.api);
  if (api === undefined) {
    return {
      problem:
        "the API URL setting is empty. Open the extension's settings in Claude Desktop and enter the address of the API.",
    };
  }

  // `--name=value`, so that a value starting with "-" is never read as an
  // option.
  const args = ["serve", `--api=${api}`];

  // People separate a list with commas, spaces or new lines.
  const operations = (formValue(env, FORM_VARIABLES.operations) ?? "")
    .split(/[\s,]+/)
    .filter((id) => id !== "");
  if (operations.length > 0) args.push(`--operations=${operations.join(",")}`);

  const token = formValue(env, FORM_VARIABLES.token);
  if (token !== undefined) next[TOKEN_VARIABLE] = token;

  // Said here in the form's words: `serve` would name a configuration field.
  const name = formValue(env, FORM_VARIABLES.name);
  if (name !== undefined && !SERVER_NAME.test(name)) {
    return {
      problem:
        "the Server name setting can have letters, digits, - and _ only, at most 64, and must start with a letter or digit. Open the extension's settings in Claude Desktop and change it, or leave it empty.",
    };
  }
  if (name !== undefined) next[NAME_VARIABLE] = name;

  return { args, env: next };
}
