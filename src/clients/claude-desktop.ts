import { join } from "node:path";
import { appData, hostedProblem, stdioEntry } from "./shared.js";
import type { FileClient } from "./types.js";

export const claudeDesktop: FileClient = {
  kind: "file",
  id: "claude-desktop",
  label: "Claude Desktop",
  path: (where) => join(appData(where), "Claude", "claude_desktop_config.json"),
  serversKey: "mcpServers",
  entry: stdioEntry,
  afterChange:
    "Quit Claude Desktop completely and open it again to load the change.",
  // claude_desktop_config.json holds servers that Claude Desktop starts. A
  // server at a URL is a connector, added in the settings screen and called
  // from Anthropic's servers.
  remote({ name, server }) {
    const problem = hostedProblem(this.label, server);
    if (problem !== undefined)
      return {
        ok: false,
        reason: `${problem.reason} To use a server on this machine, add it over stdio: run connect with --transport stdio.`,
      };
    return {
      ok: true,
      steps: [
        {
          text: `Open Settings, then Connectors, and choose "Add custom connector". Enter the name ${name} and this URL:`,
          copy: server.url,
        },
        {
          text:
            server.auth === "oauth"
              ? "Choose Connect on the new connector and sign in in the browser it opens."
              : "No sign-in is asked for: the server accepts every caller.",
        },
      ],
    };
  },
};
