import { hostedProblem } from "./shared.js";
import type { HostedClient } from "./types.js";

export const claudeWeb: HostedClient = {
  kind: "hosted",
  id: "claude-web",
  label: "Claude on the web",
  afterChange: "Turn the connector on in a chat, from the tools menu.",
  remote({ name, server }) {
    const problem = hostedProblem(this.label, server);
    if (problem !== undefined) return problem;
    return {
      ok: true,
      steps: [
        {
          text: `At claude.ai, open Settings, then Connectors, and choose "Add custom connector". Enter the name ${name} and this URL:`,
          copy: server.url,
        },
        {
          text:
            server.auth === "oauth"
              ? "Choose Connect on the new connector and sign in on the page it opens."
              : "No sign-in is asked for: the server accepts every caller.",
        },
        { text: this.afterChange },
      ],
    };
  },
};
