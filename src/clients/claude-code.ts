import { commandLine, quoteArg } from "./shared.js";
import type { CommandClient } from "./types.js";

export const claudeCode: CommandClient = {
  kind: "command",
  id: "claude-code",
  label: "Claude Code",
  executable: "claude",
  addArgs: (name, command) => [
    "mcp",
    "add",
    name,
    // Options go after the name: `-e` takes several values and would
    // otherwise take the name as one of them.
    ...Object.entries(command.env).flatMap(([key, value]) => [
      "-e",
      `${key}=${value}`,
    ]),
    "--",
    command.command,
    ...command.args,
  ],
  removeArgs: (name) => ["mcp", "remove", name],
  afterChange: "Start a new Claude Code session to load the server.",
  remote({ name, server, where }) {
    const { platform } = where;
    const add = commandLine(
      ["claude", "mcp", "add", "--transport", "http", name, server.url],
      platform,
    );
    if (server.auth === "bearer") {
      // Written by hand, not with quoteArg: the shell must expand the
      // variable, so the token itself is never part of the command.
      const posix = platform !== "win32";
      const header = posix
        ? `"Authorization: Bearer $${server.tokenEnv}"`
        : quoteArg("Authorization: Bearer <token>", platform);
      return {
        ok: true,
        steps: [
          {
            text: posix
              ? `With the token in ${server.tokenEnv} in this shell, run:`
              : "Run this, with the token in place of <token>:",
            copy: `${add} --header ${header}`,
          },
          { text: this.afterChange },
        ],
      };
    }
    return {
      ok: true,
      steps: [
        { text: "Run:", copy: add },
        ...(server.auth === "oauth"
          ? [
              {
                text: `In Claude Code, run /mcp, choose ${name}, and sign in in the browser it opens.`,
              },
            ]
          : [{ text: this.afterChange }]),
      ],
    };
  },
};
