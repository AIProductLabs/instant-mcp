import { join } from "node:path";
import { appData, stdioEntry } from "./shared.js";
import type { FileClient } from "./types.js";

/**
 * The id of the prompt VS Code shows for the token. Inputs are shared by the
 * whole file and their values are kept, so each server has its own: two
 * servers must not be sent each other's token.
 */
const tokenInput = (name: string) => `${name}-token`;

export const vscode: FileClient = {
  kind: "file",
  id: "vscode",
  label: "VS Code",
  path: (where) => join(appData(where), "Code", "User", "mcp.json"),
  serversKey: "servers",
  entry: (command) => ({ type: "stdio", ...stdioEntry(command) }),
  afterChange:
    "No restart is needed: run 'MCP: List Servers' in VS Code and start the server.",
  link: (name, entry) =>
    `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name, ...entry }))}`,
  remote({ name, server, where }) {
    const path = this.path(where);
    if (server.auth === "bearer") {
      // The entry refers to an input, which is declared beside "servers", so
      // both are shown. VS Code asks for the token once and stores it.
      const document = {
        inputs: [
          {
            type: "promptString",
            id: tokenInput(name),
            description: `Token for the MCP server ${name}`,
            password: true,
          },
        ],
        servers: {
          [name]: {
            type: "http",
            url: server.url,
            headers: { Authorization: `Bearer \${input:${tokenInput(name)}}` },
          },
        },
      };
      return {
        ok: true,
        steps: [
          {
            text: `Add the input and the server to ${path}, beside what "inputs" and "servers" already hold:`,
            copy: JSON.stringify(document, null, 2),
          },
          {
            text: "VS Code asks for the token the first time it starts the server, and stores it.",
          },
          { text: this.afterChange },
        ],
      };
    }
    const entry = { type: "http", url: server.url };
    return {
      ok: true,
      steps: [
        {
          text: `Add this under "${this.serversKey}" in ${path}:`,
          copy: JSON.stringify({ [name]: entry }, null, 2),
        },
        {
          text: "Or open this link, which asks VS Code to add the same entry:",
          copy: this.link?.(name, entry) ?? "",
        },
        ...(server.auth === "oauth"
          ? [
              {
                text: "VS Code opens a browser to sign in the first time it starts the server.",
              },
            ]
          : []),
        { text: this.afterChange },
      ],
    };
  },
};
