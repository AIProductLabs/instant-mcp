// The operating system's keychain (see specs/049-os-keychain). Each
// platform's own command-line tool is used, so the package takes no native
// dependency.
import { SecretServiceKeychain } from "./linux.js";
import { MacosKeychain } from "./macos.js";
import { runTool, type ToolRunner } from "./run.js";
import { KeychainError, type Keychain } from "./types.js";
import { WindowsCredentialKeychain } from "./windows.js";

export { MARKER, TOOL_TIMEOUT_MS } from "./failure.js";
export { SecretServiceKeychain } from "./linux.js";
export { MacosKeychain } from "./macos.js";
export {
  runTool,
  type ToolOptions,
  type ToolResult,
  type ToolRunner,
} from "./run.js";
export {
  formatSecretName,
  isSecretName,
  KeychainError,
  MAX_SECRET_LENGTH,
  parseSecretName,
  SECRET_NAME_PATTERN,
  secretValueProblem,
  type Keychain,
  type KeychainErrorCode,
  type KeychainReadOptions,
  type SecretName,
} from "./types.js";
export { WindowsCredentialKeychain } from "./windows.js";

/** A platform with no keychain Instant MCP can use: every call says so. */
class NoKeychain implements Keychain {
  readonly label: string;
  constructor(private readonly platform: string) {
    this.label = `a keychain on ${platform}`;
  }
  #fail(): Promise<never> {
    return Promise.reject(
      new KeychainError(
        "unavailable",
        `no keychain can be used on ${this.platform}: Instant MCP uses the macOS Keychain, Windows Credential Manager, or the Secret Service on Linux`,
      ),
    );
  }
  get(): Promise<never> {
    return this.#fail();
  }
  set(): Promise<never> {
    return this.#fail();
  }
  delete(): Promise<never> {
    return this.#fail();
  }
  list(): Promise<never> {
    return this.#fail();
  }
}

export interface SystemKeychainOptions {
  /** Default: this process's platform. */
  readonly platform?: NodeJS.Platform;
  /** Read for the Windows directory only. Default: `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Runs the platform's tool. Default: starts it. */
  readonly run?: ToolRunner;
}

/**
 * The keychain of the operating system this process runs on. Nothing is
 * started until one of its methods is called.
 */
export function systemKeychain(options: SystemKeychainOptions = {}): Keychain {
  const platform = options.platform ?? process.platform;
  const run = options.run ?? runTool;
  switch (platform) {
    case "darwin":
      return new MacosKeychain(run);
    case "win32":
      return new WindowsCredentialKeychain(run, options.env ?? process.env);
    case "linux":
      return new SecretServiceKeychain(run);
    default:
      return new NoKeychain(platform);
  }
}
