// The steps to add a server to one client, from the client's data file.
import { commandLine, entryText } from "./shared.js";
import type {
  Client,
  ClientEnvironment,
  RemoteServer,
  ServerCommand,
  Steps,
} from "./types.js";

/** What the client is to be connected to. */
export type ConnectTarget =
  | {
      readonly transport: "stdio";
      readonly name: string;
      /**
       * The process to start. `value` is what stands in for the credential:
       * empty in a file, to be filled in; a marker in a command.
       */
      command(value: string): ServerCommand;
      /** The credential's variable, when the configuration names one. */
      readonly credentialEnv?: string;
      /** `instant-mcp install <client> ...` for the same entry. */
      install(client: string): string;
    }
  | {
      readonly transport: "http";
      readonly name: string;
      readonly server: RemoteServer;
    };

export function connectSteps(
  client: Client,
  target: ConnectTarget,
  where: ClientEnvironment,
): Steps {
  if (target.transport === "http")
    return client.remote({
      name: target.name,
      server: target.server,
      where,
    });
  const { name, credentialEnv } = target;
  if (client.kind === "hosted")
    return {
      ok: false,
      reason:
        `${client.label} cannot start a server on your machine: it connects to a URL. ` +
        "Serve over http at a public https address and run connect with --url.",
    };
  if (client.kind === "command") {
    const marker =
      credentialEnv === undefined ? "" : `<value of ${credentialEnv}>`;
    return {
      ok: true,
      steps: [
        {
          text:
            credentialEnv === undefined
              ? "Run:"
              : `Run this, with the credential in place of ${marker}:`,
          copy: commandLine(
            [
              client.executable,
              ...client.addArgs(name, target.command(marker)),
            ],
            where.platform,
          ),
        },
        { text: client.afterChange },
      ],
    };
  }
  const entry = client.entry(target.command(""));
  const path = client.path(where);
  return {
    ok: true,
    steps: [
      {
        text: `Add this under "${client.serversKey}" in ${path}:`,
        copy: entryText(name, entry),
      },
      ...(client.link === undefined
        ? []
        : [
            {
              text: `Or open this link, which asks ${client.label} to add the same entry:`,
              copy: client.link(name, entry),
            },
          ]),
      {
        text: "Or have install write the entry, after a backup of the file:",
        copy: target.install(client.id),
      },
      ...(credentialEnv === undefined
        ? []
        : [
            {
              text: `The configuration reads its credential from ${credentialEnv}: put the value in "env" in the entry.`,
            },
          ]),
      { text: client.afterChange },
    ],
  };
}
