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
       * The process to start. `value` gives what stands in for each
       * credential variable: empty in a file, to be filled in; a marker in
       * a command.
       */
      command(value: (name: string) => string): ServerCommand;
      /** The variables the server reads: those of its credential (none, one, or two), and the keys of its store. */
      readonly credentialEnvs: readonly string[];
      /** `instant-mcp auth login ...`, when an account has to be signed in once. */
      readonly signIn?: string;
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
  const { name, credentialEnvs } = target;
  const marker = (variable: string) => `<value of ${variable}>`;
  const markers = credentialEnvs.map(marker).join(" and ");
  const several = credentialEnvs.length > 1;
  const signIn =
    target.signIn === undefined
      ? []
      : [
          {
            text: "Sign in once, if you have not, in a shell with the same variables set:",
            copy: target.signIn,
          },
        ];
  if (client.kind === "hosted")
    return {
      ok: false,
      reason:
        `${client.label} cannot start a server on your machine: it connects to a URL. ` +
        "Serve over http at a public https address and run connect with --url.",
    };
  if (client.kind === "command") {
    return {
      ok: true,
      steps: [
        {
          text:
            credentialEnvs.length === 0
              ? "Run:"
              : `Run this, with the ${several ? "values" : "credential"} in place of ${markers}:`,
          copy: commandLine(
            [
              client.executable,
              ...client.addArgs(name, target.command(marker)),
            ],
            where.platform,
          ),
        },
        ...signIn,
        { text: client.afterChange },
      ],
    };
  }
  const entry = client.entry(target.command(() => ""));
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
      ...(credentialEnvs.length === 0
        ? []
        : [
            {
              text: `The server reads ${credentialEnvs.join(" and ")}: put the value${several ? "s" : ""} in "env" in the entry.`,
            },
          ]),
      ...signIn,
      { text: client.afterChange },
    ],
  };
}
