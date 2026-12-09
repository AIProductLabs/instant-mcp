// Windows Credential Manager (generic credentials), through the Windows
// PowerShell that every supported Windows has. No command of Windows both
// reads and writes a credential without putting it in an argument, so the
// script calls the credential functions of advapi32 itself. The secret goes
// in on standard input and comes out on standard output, as base64.
import { MARKER, TOOL_TIMEOUT_MS, toolFailure } from "./failure.js";
import type { ToolResult, ToolRunner } from "./run.js";
import {
  formatSecretName,
  isSecretName,
  KeychainError,
  type Keychain,
  type KeychainReadOptions,
  type SecretName,
} from "./types.js";

const TOOL = "powershell.exe";
const LABEL = "Windows Credential Manager";

/** Exit codes of the script below. */
const NOT_FOUND = 3;
const NO_SESSION = 4;

// C# 5, which the compiler of .NET Framework 4 accepts. Strings in the
// structure are pointers, so nothing is marshalled behind the code's back.
const TYPES = `
using System;
using System.Runtime.InteropServices;

public static class InstantMcpCredential {
  [StructLayout(LayoutKind.Sequential)]
  private struct CREDENTIAL {
    public uint Flags;
    public uint Type;
    public IntPtr TargetName;
    public IntPtr Comment;
    public uint LastWrittenLow;
    public uint LastWrittenHigh;
    public uint CredentialBlobSize;
    public IntPtr CredentialBlob;
    public uint Persist;
    public uint AttributeCount;
    public IntPtr Attributes;
    public IntPtr TargetAlias;
    public IntPtr UserName;
  }

  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredReadW(string target, uint type, uint flags, out IntPtr credential);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredWriteW(ref CREDENTIAL credential, uint flags);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredDeleteW(string target, uint type, uint flags);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredEnumerateW(string filter, uint flags, out uint count, out IntPtr credentials);
  [DllImport("advapi32.dll")]
  private static extern void CredFree(IntPtr buffer);

  private const uint GENERIC = 1;
  private const uint LOCAL_MACHINE = 2;

  private static int Fail(string what, int error) {
    if (error == 1168) return ${NOT_FOUND};
    Console.Error.WriteLine(what + " failed with Windows error " + error);
    return error == 1312 ? ${NO_SESSION} : 1;
  }

  public static int Get(string target) {
    IntPtr found;
    if (!CredReadW(target, GENERIC, 0, out found)) return Fail("CredRead", Marshal.GetLastWin32Error());
    try {
      CREDENTIAL c = (CREDENTIAL)Marshal.PtrToStructure(found, typeof(CREDENTIAL));
      byte[] blob = new byte[c.CredentialBlobSize];
      if (blob.Length > 0) Marshal.Copy(c.CredentialBlob, blob, 0, blob.Length);
      Console.Out.Write(Convert.ToBase64String(blob));
    } finally {
      CredFree(found);
    }
    return 0;
  }

  public static int Set(string target, string user, string marker, string data) {
    byte[] blob = Convert.FromBase64String(data);
    CREDENTIAL c = new CREDENTIAL();
    c.Type = GENERIC;
    c.Persist = LOCAL_MACHINE;
    c.TargetName = Marshal.StringToCoTaskMemUni(target);
    c.Comment = Marshal.StringToCoTaskMemUni(marker);
    c.UserName = Marshal.StringToCoTaskMemUni(user);
    c.CredentialBlobSize = (uint)blob.Length;
    c.CredentialBlob = Marshal.AllocCoTaskMem(blob.Length);
    try {
      Marshal.Copy(blob, 0, c.CredentialBlob, blob.Length);
      if (!CredWriteW(ref c, 0)) return Fail("CredWrite", Marshal.GetLastWin32Error());
    } finally {
      Marshal.FreeCoTaskMem(c.TargetName);
      Marshal.FreeCoTaskMem(c.Comment);
      Marshal.FreeCoTaskMem(c.UserName);
      Marshal.FreeCoTaskMem(c.CredentialBlob);
    }
    return 0;
  }

  public static int Delete(string target) {
    if (!CredDeleteW(target, GENERIC, 0)) return Fail("CredDelete", Marshal.GetLastWin32Error());
    return 0;
  }

  public static int List(string marker) {
    uint count;
    IntPtr list;
    if (!CredEnumerateW(null, 0, out count, out list)) return Fail("CredEnumerate", Marshal.GetLastWin32Error());
    try {
      for (int i = 0; i < count; i++) {
        IntPtr item = Marshal.ReadIntPtr(list, i * IntPtr.Size);
        CREDENTIAL c = (CREDENTIAL)Marshal.PtrToStructure(item, typeof(CREDENTIAL));
        if (c.Type != GENERIC || c.Comment == IntPtr.Zero || c.TargetName == IntPtr.Zero) continue;
        if (Marshal.PtrToStringUni(c.Comment) != marker) continue;
        Console.Out.WriteLine(Marshal.PtrToStringUni(c.TargetName));
      }
    } finally {
      CredFree(list);
    }
    return 0;
  }
}
`;

/**
 * The script for one call. `call` is a C# call whose arguments are
 * single-quoted PowerShell strings made only from a checked name and
 * constants, so nothing in it can end the string.
 */
export function script(call: string): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    "try {",
    "Add-Type -TypeDefinition @'",
    TYPES.trim(),
    "'@",
    `$code = [InstantMcpCredential]::${call}`,
    "} catch {",
    "[Console]::Error.WriteLine($_.Exception.Message)",
    "exit 1",
    "}",
    "exit $code",
  ].join("\n");
}

function quoted(text: string): string {
  // Names and the marker hold no quote; this is for the reader of the script.
  return `'${text.replace(/'/g, "''")}'`;
}

export class WindowsCredentialKeychain implements Keychain {
  readonly label = LABEL;
  readonly #file: string;

  constructor(
    private readonly run: ToolRunner,
    env: Readonly<Record<string, string | undefined>> = process.env,
  ) {
    // By its full path, so that no other powershell.exe on PATH is started.
    const root = env["SystemRoot"] ?? env["SYSTEMROOT"] ?? "C:\\Windows";
    this.#file = `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
  }

  #call(
    call: string,
    options: { stdin?: string; signal?: AbortSignal } = {},
  ): Promise<ToolResult> {
    return this.run(
      this.#file,
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(script(call), "utf16le").toString("base64"),
      ],
      { timeoutMs: TOOL_TIMEOUT_MS, ...options },
    );
  }

  #fail(result: ToolResult): KeychainError {
    return toolFailure(LABEL, TOOL, result, {
      ...(result.code === NO_SESSION && { code: "unavailable" as const }),
    });
  }

  async get(
    name: SecretName,
    options: KeychainReadOptions = {},
  ): Promise<string | undefined> {
    const result = await this.#call(
      `Get(${quoted(formatSecretName(name))})`,
      options.signal === undefined ? {} : { signal: options.signal },
    );
    if (result.code === NOT_FOUND) return undefined;
    if (result.code !== 0) throw this.#fail(result);
    return Buffer.from(result.stdout.trim(), "base64").toString("utf8");
  }

  async set(name: SecretName, value: string): Promise<void> {
    const result = await this.#call(
      `Set(${quoted(formatSecretName(name))}, ${quoted(name.account)}, ${quoted(MARKER)}, [Console]::In.ReadLine())`,
      { stdin: `${Buffer.from(value, "utf8").toString("base64")}\n` },
    );
    if (result.code !== 0) throw this.#fail(result);
  }

  async delete(name: SecretName): Promise<boolean> {
    const result = await this.#call(
      `Delete(${quoted(formatSecretName(name))})`,
    );
    if (result.code === NOT_FOUND) return false;
    if (result.code !== 0) throw this.#fail(result);
    return true;
  }

  async list(): Promise<readonly string[]> {
    const result = await this.#call(`List(${quoted(MARKER)})`);
    // With no credential at all, the enumeration itself finds nothing.
    if (result.code === NOT_FOUND) return [];
    if (result.code !== 0) throw this.#fail(result);
    return [
      ...new Set(
        result.stdout
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(isSecretName),
      ),
    ].sort();
  }
}
