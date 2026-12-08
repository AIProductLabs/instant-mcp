import { join } from "node:path";
import { entryText, stdioEntry } from "./shared.js";
import type { FileClient } from "./types.js";

export const cursor: FileClient = {
  kind: "file",
  id: "cursor",
  label: "Cursor",
  path: (where) => join(where.home, ".cursor", "mcp.json"),
  serversKey: "mcpServers",
  entry: stdioEntry,
  afterChange:
    "Restart Cursor, or open its MCP settings and refresh, to load the change.",
  link: (name, entry) =>
    `cursor://anysphere.cursor-deeplink/mcp/install?name=${encodeURIComponent(name)}` +
    `&config=${encodeURIComponent(Buffer.from(JSON.stringify(entry)).toString("base64"))}`,
  remote({ name, server, where }) {
    const entry = {
      url: server.url,
      ...(server.auth === "bearer" && {
        // Cursor replaces ${env:NAME} with the variable's value when it
        // connects, so the token is not in the file.
        headers: { Authorization: `Bearer \${env:${server.tokenEnv}}` },
      }),
    };
    return {
      ok: true,
      steps: [
        {
          text: `Add this under "${this.serversKey}" in ${this.path(where)}:`,
          copy: entryText(name, entry),
        },
        {
          text: "Or open this link, which asks Cursor to add the same entry:",
          copy: this.link?.(name, entry) ?? "",
        },
        ...(server.auth === "bearer"
          ? [
              {
                text: `Cursor reads the token from the environment variable ${server.tokenEnv}: set it before Cursor starts.`,
              },
            ]
          : server.auth === "oauth"
            ? [
                {
                  text: "Cursor opens a browser to sign in the first time it connects.",
                },
              ]
            : []),
        { text: this.afterChange },
      ],
    };
  },
};
