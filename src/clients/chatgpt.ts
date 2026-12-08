import { hostedProblem } from "./shared.js";
import type { HostedClient } from "./types.js";

export const chatgpt: HostedClient = {
  kind: "hosted",
  id: "chatgpt",
  label: "ChatGPT",
  afterChange: "Add the connector to a chat from the tools menu.",
  remote({ name, server }) {
    const problem = hostedProblem(this.label, server);
    if (problem !== undefined) return problem;
    return {
      ok: true,
      steps: [
        {
          text: 'At chatgpt.com, open Settings, then "Apps & Connectors", then Advanced settings, and turn on Developer mode.',
        },
        {
          text: `Back in "Apps & Connectors", choose Create. Enter the name ${name} and this MCP server URL:`,
          copy: server.url,
        },
        {
          text:
            server.auth === "oauth"
              ? "For Authentication choose OAuth, create the connector, and sign in on the page it opens."
              : 'For Authentication choose "No authentication", and create the connector.',
        },
        { text: this.afterChange },
      ],
    };
  },
};
