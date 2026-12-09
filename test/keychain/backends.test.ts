// The three keychains (specs/049-os-keychain), each against a stand-in for
// its platform's tool: what the tool is started with, that a secret is only
// ever on its standard input, and what each answer of the tool means. The
// real tools are run by `npm run smoke:keychain`.
import { describe, expect, it } from "vitest";
import {
  KeychainError,
  MacosKeychain,
  MARKER,
  SecretServiceKeychain,
  systemKeychain,
  WindowsCredentialKeychain,
  type Keychain,
} from "../../src/keychain/index.js";
import { parseSearch } from "../../src/keychain/linux.js";
import { parseDump, quoteForSecurity } from "../../src/keychain/macos.js";
import { script } from "../../src/keychain/windows.js";
import { fakeTool, type ToolCall } from "../helpers/keychain.js";

const NAME = { service: "instant-mcp", account: "github" };
const SECRET = "ghp_s3cret-Value.123";

function everyArgument(calls: readonly ToolCall[]): string {
  return calls.flatMap((call) => [call.file, ...call.args]).join("\n");
}

async function failure(action: Promise<unknown>): Promise<KeychainError> {
  const error = await action.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(KeychainError);
  return error as KeychainError;
}

describe("the macOS Keychain", () => {
  it("reads with find-generic-password, and takes one line break off", async () => {
    const tool = fakeTool({ stdout: `${SECRET}\n` });
    expect(await new MacosKeychain(tool.run).get(NAME)).toBe(SECRET);
    expect(tool.calls[0]?.file).toBe("/usr/bin/security");
    expect(tool.calls[0]?.args).toEqual([
      "find-generic-password",
      "-s",
      "instant-mcp",
      "-a",
      "github",
      "-w",
    ]);
  });

  it("has no entry when security exits with 44", async () => {
    const tool = fakeTool(
      { code: 44, stderr: "security: SecKeychainSearchCopyNext: not found" },
      { code: 44 },
    );
    const keychain = new MacosKeychain(tool.run);
    expect(await keychain.get(NAME)).toBeUndefined();
    expect(await keychain.delete(NAME)).toBe(false);
  });

  it("stores through security -i: the secret is on standard input only", async () => {
    const tool = fakeTool({});
    await new MacosKeychain(tool.run).set(NAME, SECRET);
    expect(tool.calls).toHaveLength(1);
    expect(tool.calls[0]?.args).toEqual(["-i"]);
    expect(everyArgument(tool.calls)).not.toContain(SECRET);
    expect(tool.calls[0]?.options.stdin).toBe(
      `add-generic-password -U -s instant-mcp -a github -D "${MARKER}" -w "${SECRET}"\n`,
    );
  });

  it("quotes a value so that security reads it back unchanged", () => {
    expect(quoteForSecurity('a "b" \\c\' d')).toBe('"a \\"b\\" \\\\c\' d"');
  });

  it("refuses a value its tool would cut, before starting it", async () => {
    const tool = fakeTool();
    const error = await failure(
      new MacosKeychain(tool.run).set(NAME, '"'.repeat(2048)),
    );
    expect(error.message).toContain("too long");
    expect(tool.calls).toHaveLength(0);
  });

  it("deletes with delete-generic-password", async () => {
    const tool = fakeTool({ stdout: "keychain: ...", stderr: "deleted." });
    expect(await new MacosKeychain(tool.run).delete(NAME)).toBe(true);
    expect(tool.calls[0]?.args).toEqual([
      "delete-generic-password",
      "-s",
      "instant-mcp",
      "-a",
      "github",
    ]);
  });

  const DUMP = [
    'keychain: "/Users/x/Library/Keychains/login.keychain-db"',
    "version: 512",
    'class: "genp"',
    "attributes:",
    '    0x00000007 <blob>="instant-mcp"',
    '    "acct"<blob>="github"',
    `    "desc"<blob>="${MARKER}"`,
    '    "svce"<blob>="instant-mcp"',
    'keychain: "/Users/x/Library/Keychains/login.keychain-db"',
    "version: 512",
    'class: "genp"',
    "attributes:",
    '    "acct"<blob>="someone"',
    '    "desc"<blob>=<NULL>',
    '    "svce"<blob>="another-app"',
    'keychain: "/Users/x/Library/Keychains/login.keychain-db"',
    "version: 512",
    'class: "inet"',
    "attributes:",
    '    "acct"<blob>="web"',
    `    "desc"<blob>="${MARKER}"`,
    '    "svce"<blob>="site"',
    'keychain: "/Users/x/Library/Keychains/login.keychain-db"',
    "version: 512",
    'class: "genp"',
    "attributes:",
    '    "acct"<blob>="a"',
    `    "desc"<blob>="${MARKER}"`,
    '    "svce"<blob>="acme.api"',
    'keychain: "/Users/x/Library/Keychains/login.keychain-db"',
    'class: "genp"',
    "attributes:",
    '    "acct"<blob>=0x6AC3A9  "j\\303\\251"',
    `    "desc"<blob>="${MARKER}"`,
    '    "svce"<blob>="instant-mcp"',
    "",
  ].join("\n");

  it("lists the generic passwords that carry its marker, by name", async () => {
    expect(parseDump(DUMP)).toEqual(["instant-mcp/github", "acme.api/a"]);
    const tool = fakeTool({ stdout: DUMP });
    expect(await new MacosKeychain(tool.run).list()).toEqual([
      "acme.api/a",
      "instant-mcp/github",
    ]);
    expect(tool.calls[0]?.args).toEqual(["dump-keychain"]);
  });

  it("says a locked keychain or a session without one is not available", async () => {
    for (const code of [36, 37, 50]) {
      const error = await failure(
        new MacosKeychain(fakeTool({ code }).run).get(NAME),
      );
      expect(error.code).toBe("unavailable");
      expect(error.message).toContain(`security exited with ${code}`);
    }
    const denied = await failure(
      new MacosKeychain(fakeTool({ code: 51 }).run).get(NAME),
    );
    expect(denied.code).toBe("failed");
    expect(denied.message).toContain("refused access");
  });

  it("reports any other failure with the tool's first line, never the secret", async () => {
    const tool = fakeTool({
      code: 1,
      stderr: `\nsecurity: something about ${SECRET}\nmore\n`,
    });
    const error = await failure(new MacosKeychain(tool.run).set(NAME, SECRET));
    expect(error.code).toBe("failed");
    expect(error.message).toBe(
      "the macOS Keychain cannot be used: security exited with 1 (security: something about ***)",
    );
  });
});

describe("the Secret Service", () => {
  it("reads with secret-tool lookup", async () => {
    const tool = fakeTool({ stdout: SECRET });
    expect(await new SecretServiceKeychain(tool.run).get(NAME)).toBe(SECRET);
    expect(tool.calls[0]?.file).toBe("secret-tool");
    expect(tool.calls[0]?.args).toEqual([
      "lookup",
      "service",
      "instant-mcp",
      "account",
      "github",
    ]);
  });

  it("has no entry when secret-tool exits with 1 and says nothing", async () => {
    const keychain = new SecretServiceKeychain(
      fakeTool({ code: 1 }, { code: 1 }).run,
    );
    expect(await keychain.get(NAME)).toBeUndefined();
    expect(await keychain.delete(NAME)).toBe(false);
  });

  it("stores through standard input, with its marker as an attribute", async () => {
    const tool = fakeTool({});
    await new SecretServiceKeychain(tool.run).set(NAME, SECRET);
    expect(tool.calls[0]?.args).toEqual([
      "store",
      "--label=Instant MCP: instant-mcp/github",
      "application",
      MARKER,
      "service",
      "instant-mcp",
      "account",
      "github",
    ]);
    // No line break: secret-tool would store it as part of the value.
    expect(tool.calls[0]?.options.stdin).toBe(SECRET);
    expect(everyArgument(tool.calls)).not.toContain(SECRET);
  });

  it("deletes with secret-tool clear", async () => {
    const tool = fakeTool({});
    expect(await new SecretServiceKeychain(tool.run).delete(NAME)).toBe(true);
    expect(tool.calls[0]?.args).toEqual([
      "clear",
      "service",
      "instant-mcp",
      "account",
      "github",
    ]);
  });

  it("lists the names among the attributes search prints, in any order", async () => {
    // Attributes go to the error output, in hash order, with no line
    // between two items.
    const stderr = [
      "attribute.account = github",
      `attribute.application = ${MARKER}`,
      "attribute.service = instant-mcp",
      "attribute.service = acme.api",
      "attribute.account = a",
      `attribute.application = ${MARKER}`,
      "attribute.account = not a name",
      "attribute.service = x",
      "",
    ].join("\n");
    expect(parseSearch(stderr)).toEqual(["instant-mcp/github", "acme.api/a"]);
    const tool = fakeTool({
      stdout: `[/1]\nlabel = l\nsecret = ${SECRET}\n[/2]\nlabel = m\n`,
      stderr,
    });
    expect(await new SecretServiceKeychain(tool.run).list()).toEqual([
      "acme.api/a",
      "instant-mcp/github",
    ]);
    expect(tool.calls[0]?.args).toEqual([
      "search",
      "--all",
      "application",
      MARKER,
    ]);
    // An item on one stream, as a version that prints them together would.
    expect(
      parseSearch(
        "[/1]\nattribute.service = s\nattribute.account = a\n[/2]\nattribute.service = t\n[/3]\nattribute.account = b\nattribute.service = u\n",
      ),
    ).toEqual(["s/a", "u/b"]);
    expect(await new SecretServiceKeychain(fakeTool({}).run).list()).toEqual(
      [],
    );
  });

  it("is not available without secret-tool or without a Secret Service", async () => {
    const missing = await failure(
      new SecretServiceKeychain(
        fakeTool({ code: undefined, missing: true }).run,
      ).get(NAME),
    );
    expect(missing.code).toBe("unavailable");
    expect(missing.message).toBe(
      "the Secret Service keyring cannot be used: the secret-tool command was not found",
    );
    for (const stderr of [
      "secret-tool: Cannot autolaunch D-Bus without X11 $DISPLAY",
      "secret-tool: The name org.freedesktop.secrets was not provided by any .service files",
    ]) {
      for (const act of [
        (k: Keychain) => k.get(NAME),
        (k: Keychain) => k.set(NAME, SECRET),
        (k: Keychain) => k.delete(NAME),
        (k: Keychain) => k.list(),
      ]) {
        const error = await failure(
          act(new SecretServiceKeychain(fakeTool({ code: 1, stderr }).run)),
        );
        expect(error.code).toBe("unavailable");
        expect(error.message).toContain(stderr);
      }
    }
  });

  it("reports a tool that ran out of time or was stopped", async () => {
    const slow = await failure(
      new SecretServiceKeychain(
        fakeTool({ code: undefined, timedOut: true }).run,
      ).get(NAME),
    );
    expect(slow.code).toBe("failed");
    expect(slow.message).toContain("did not answer within 20 seconds");
    const stopped = await failure(
      new SecretServiceKeychain(fakeTool({ code: undefined }).run).get(NAME),
    );
    expect(stopped.message).toContain("was stopped");
  });
});

describe("Windows Credential Manager", () => {
  const decoded = (call: ToolCall | undefined) =>
    Buffer.from(call?.args.at(-1) ?? "", "base64").toString("utf16le");
  const windows = (...answers: Parameters<typeof fakeTool>) => {
    const tool = fakeTool(...answers);
    return {
      tool,
      keychain: new WindowsCredentialKeychain(tool.run, {
        SystemRoot: "D:\\Win",
      }),
    };
  };

  it("starts Windows PowerShell by its full path, with an encoded script", async () => {
    const { tool, keychain } = windows({
      stdout: Buffer.from(SECRET).toString("base64"),
    });
    expect(await keychain.get(NAME)).toBe(SECRET);
    expect(tool.calls[0]?.file).toBe(
      "D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    );
    expect(tool.calls[0]?.args.slice(0, -1)).toEqual([
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
    ]);
    expect(decoded(tool.calls[0])).toBe(script("Get('instant-mcp/github')"));
    expect(new WindowsCredentialKeychain(tool.run, {}).label).toBe(
      "Windows Credential Manager",
    );
  });

  it("never names the host's own input variable, which would take the secret", () => {
    // PowerShell reads standard input itself when a script mentions $input.
    expect(script("List('x')").toLowerCase()).not.toContain("$input");
  });

  it("stores through standard input, as base64", async () => {
    const { tool, keychain } = windows({});
    await keychain.set(NAME, SECRET);
    expect(tool.calls[0]?.options.stdin).toBe(
      `${Buffer.from(SECRET).toString("base64")}\n`,
    );
    const text = decoded(tool.calls[0]);
    expect(text).toContain(
      `[InstantMcpCredential]::Set('instant-mcp/github', 'github', '${MARKER}', [Console]::In.ReadLine())`,
    );
    expect(text).not.toContain(SECRET);
    expect(everyArgument(tool.calls)).not.toContain(SECRET);
  });

  it("has no entry when the script exits with 3", async () => {
    const { keychain } = windows({ code: 3 }, { code: 3 }, { code: 3 });
    expect(await keychain.get(NAME)).toBeUndefined();
    expect(await keychain.delete(NAME)).toBe(false);
    expect(await keychain.list()).toEqual([]);
  });

  it("deletes and lists", async () => {
    const { tool, keychain } = windows(
      {},
      { stdout: "instant-mcp/github\r\nacme.api/a\r\nnot a name\r\n" },
    );
    expect(await keychain.delete(NAME)).toBe(true);
    expect(await keychain.list()).toEqual(["acme.api/a", "instant-mcp/github"]);
    expect(decoded(tool.calls[0])).toContain("::Delete('instant-mcp/github')");
    expect(decoded(tool.calls[1])).toContain(`::List('${MARKER}')`);
  });

  it("is not available without a logon session, and fails otherwise", async () => {
    const none = await failure(
      windows({
        code: 4,
        stderr: "#< CLIXML\r\nCredRead failed with Windows error 1312\r\n",
      }).keychain.get(NAME),
    );
    expect(none.code).toBe("unavailable");
    expect(none.message).toBe(
      "Windows Credential Manager cannot be used: powershell.exe exited with 4 (CredRead failed with Windows error 1312)",
    );
    for (const act of [
      (k: Keychain) => k.get(NAME),
      (k: Keychain) => k.set(NAME, SECRET),
      (k: Keychain) => k.delete(NAME),
      (k: Keychain) => k.list(),
    ]) {
      const error = await failure(act(windows({ code: 1 }).keychain));
      expect(error.code).toBe("failed");
    }
  });
});

describe("systemKeychain", () => {
  it("is the keychain of the platform", () => {
    const { run } = fakeTool();
    expect(systemKeychain({ platform: "darwin", run })).toBeInstanceOf(
      MacosKeychain,
    );
    expect(systemKeychain({ platform: "linux", run })).toBeInstanceOf(
      SecretServiceKeychain,
    );
    expect(systemKeychain({ platform: "win32", run })).toBeInstanceOf(
      WindowsCredentialKeychain,
    );
    expect(systemKeychain().label).not.toBe("");
  });

  it("says so on a platform it has none for, and starts nothing", async () => {
    const tool = fakeTool();
    const keychain = systemKeychain({ platform: "freebsd", run: tool.run });
    for (const act of [
      () => keychain.get(NAME),
      () => keychain.set(NAME, SECRET),
      () => keychain.delete(NAME),
      () => keychain.list(),
    ]) {
      const error = await failure(act());
      expect(error.code).toBe("unavailable");
      expect(error.message).toContain("no keychain can be used on freebsd");
    }
    expect(tool.calls).toHaveLength(0);
  });
});
